// Exercise only the extracted application under test. Its PATH has no Node,
// compiler, package manager or network tools. Never print session links.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const app = resolve(process.argv[2]);
const program = join(app, 'writ-exchange');
const root = mkdtempSync(join(tmpdir(), 'writ-packaged-'));
const data = join(root, 'market with spaces');
const bin = join(root, 'bin');
mkdirSync(bin);
for (const command of ['dirname', 'sha256sum']) symlinkSync('/usr/bin/' + command, join(bin, command));
const env = { PATH: bin, HOME: root, TMPDIR: root };
const processes = new Set();
const check = (message, ok) => {
  assert.ok(ok, message);
  console.log('PASS:', message);
};
const execute = (...args) => execFileSync(program, args,
  { env, cwd: root, timeout: 15000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const operator = (...args) => execute('--data', data, ...args);
function run(...args) {
  const child = spawn(program, args, { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  const timeout = setTimeout(() => child.kill('SIGKILL'), 30000);
  const job = { child, exited, stop: async () => { child.kill('SIGTERM'); await exited; } };
  processes.add(job);
  child.once('exit', () => { clearTimeout(timeout); processes.delete(job); });
  return job;
}
async function launch(...args) {
  const job = run('--data', data, ...args);
  let output = '';
  for await (const chunk of job.child.stdout.iterator({ destroyOnReturn: false })) {
    output += chunk;
    if (!output.includes('Press Ctrl+C')) continue;
    const urls = output.match(/http:\/\/127\.0\.0\.1:\d+\/#[-\w]+/g);
    assert.equal(urls?.length, 4);
    const { origin, port } = new URL(urls[0]);
    const call = (path, auth, body) => fetch(origin + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST', body, signal: AbortSignal.timeout(8000),
      headers: { origin, 'content-type': 'application/octet-stream', ...auth }
    });
    const login = async index => {
      const r = await call('session', {}, new URL(urls[index]).hash.slice(1));
      assert.equal(r.status, 200);
      return { cookie: r.headers.get('set-cookie').split(';')[0], 'x-writ-session': await r.text() };
    };
    return { ...job, origin, port, call, login };
  }
  throw Error('Package exited before inviting local members.');
}
try {
  const first = await launch('--demo');
  const [mara, theo, inez] = await Promise.all([0, 1, 2].map(first.login));
  const board = await first.call('view', theo);
  check('extracted Linux x64 app launches a demo without Bend or a system Node',
    board.headers.get('X-Writ-Portable') === '1' && (await board.text()).includes('Bike station inventory') &&
    (await (await fetch(first.origin + '/')).text()).includes('Bounties'));
  check('private operator report is absent from the HTTP routes', (await first.call('summary', theo)).status === 404);
  check('packaged Drive file purchase reaches the buyer',
    (await first.call('file', theo, '0\tTAKE\t9\t1\t12\n')).ok &&
    (await (await first.call('inbox/1', theo)).text()).includes('Pier,10,yes,no'));
  check('packaged bounty pays once and returns the balance',
    (await first.call('file', inez, '5\tAWARD\t13\t9\t1\t12\n')).ok &&
    (await (await first.call('view', inez)).text()).includes('ME\t3\t6\t988\n') &&
    (await first.call('inbox/2', theo)).status === 404);
  assert.ok((await first.call('action', theo, '1\tFOLLOW\t6\t1\t4\t1\n')).ok);
  const publisher = run('--source', first.port, '6');
  let output = '', key;
  for await (const chunk of publisher.child.stderr.iterator({ destroyOnReturn: false })) {
    output += chunk;
    key = output.match(/^[0-9a-f]{64}$/m)?.[0];
    if (key) break;
  }
  assert.ok(key);
  assert.ok((await first.call('action', mara, '7\tLINK\t6\t1\t' + key + '\t1\tPUBLIC\n')).ok);
  publisher.child.stdin.end('Pier,5,5\nPier,4,6\n');
  check('packaged source and order deliver one signed line at their caps',
    (await publisher.exited)[0] === 0 && (await (await first.call('inbox/3', theo)).text()) === 'Pier,5,5');
  await first.stop();
  const summary = operator('--summary');
  const stats = new Map(summary.trim().split('\n').slice(1).map(line => line.split('\t')));
  check('operator report reconciles all receipts and excludes participant details',
    !/Mara|Theo|Inez|bike|Pier|http:/.test(summary) &&
    stats.get('paying_buyers') === '2' && stats.get('repeat_paying_buyers') === '1' &&
    stats.get('file_deliveries') === '2' && stats.get('paid_deliveries') === '3' &&
    stats.get('credits_traded') === '28' && stats.get('credits_available') === '3992' &&
    stats.get('credits_reserved') === '8' && stats.get('bounties_awarded') === '1' &&
    stats.get('signed_updates') === '1' && stats.get('active_orders') === '0');
  const second = await launch();
  const [buyer, sol] = await Promise.all([1, 3].map(second.login));
  check('restart invalidates old credentials and restores only the original inbox',
    (await second.call('view', theo)).status === 401 &&
    (await (await second.call('view', buyer)).text()).includes('ME\t2\t2\t984\n') &&
    (await (await second.call('inbox/1', buyer)).text()).includes('Pier,10,yes,no') &&
    (await (await second.call('inbox/3', buyer)).text()) === 'Pier,5,5');
  const item = join(root, 'bike stations.csv');
  const receipt = join(root, 'signed receipt.writ');
  const issuer = operator('--fingerprint').trim();
  const signed = await second.call('receipts/1', buyer);
  assert.ok(signed.ok);
  writeFileSync(receipt, await signed.text());
  writeFileSync(item, await (await second.call('inbox/1', buyer)).text());
  const verify = () => execute('--check-receipt', receipt, '--item', item, '--issuer', issuer);
  check('signed receipt verifies offline against the operator fingerprint and exact bytes',
    /^[a-f0-9]{64}$/.test(issuer) && verify().includes('Verified signed receipt and matching bytes.'));
  writeFileSync(item, 'another station\n');
  assert.throws(verify, /Receipt did not match/);
  check('changed file fails and another member cannot get the receipt',
    (await second.call('receipts/1', sol)).status === 404);
  const { readingLine } = await import(pathToFileURL(join(app, 'contrib/native-hosts/exchange/ui/reading.mjs')));
  const history = join(root, 'readings.ndjson');
  const proof = await (await second.call('receipts/3', buyer)).text();
  const line = readingLine(proof, Buffer.from('Pier,5,5').toString('base64'));
  writeFileSync(history, line + '\n');
  const read = () => execute('--check-history', history, '--issuer', issuer);
  check('the bundled offline checker accepts an authenticated reading', read().includes('in this file: 1'));
  writeFileSync(history, line.replace('Mara', 'Sol') + '\n');
  assert.throws(read, /History did not match/);
  const bill = await second.call('action', sol, '6\tBILL\t9\t1\tinvoice\t105\t-\n');
  assert.ok(bill.ok);
  const [, row] = operator('--invoices').trimEnd().split('\n');
  const [id, name, seller, amount, code, listing, version] = row.split('\t');
  check('operator can inspect the exact unpaid request while the server runs',
    [name, seller, amount, listing, version].join(',') === 'Sol,Mara,105,9,1' &&
    /^0x[0-9a-f]{40}$/.test(code) && (await second.call('inbox/' + id, sol)).status === 404);
  const confirm = cents => operator('--confirm-invoice', id, '--buyer', name, '--seller', seller,
    '--cents', cents, '--code', code, '--reference', 'pilot-001');
  assert.throws(() => confirm('106'), /confirmation refused/);
  assert.throws(() => operator('--lookup-reference', 'pilot-001'), /No committed invoice/);
  assert.ok(confirm(amount).includes('delivered invoice #' + id));
  assert.throws(() => confirm(amount), /confirmation refused/);
  check('the matching operator command delivers once, leaving credits and wallet untouched',
    (await (await second.call('inbox/' + id, sol)).text()).includes('Pier,10,yes,no') &&
    (await (await second.call('view', sol)).text()).includes('ME\t4\t8\t992\n') &&
    (await (await second.call('view', sol)).text()).includes('T\t10000\n') &&
    (await second.call('inbox/' + id, buyer)).status === 404);
  const backup = join(root, 'private backup'), recovery = join(root, 'restored');
  const snapshot = operator('--backup', backup);
  const hash = snapshot.match(/Backup SHA-256 ([a-f0-9]{64})/)?.[1];
  assert.ok(hash && snapshot.includes(issuer));
  await second.stop();
  check('a lost operator response can be reconciled without recording another payment',
    operator('--lookup-reference', 'pilot-001').includes('\n' + id + '\tSol\tMara\t105\t9\t1\t') &&
    operator('--invoices').trimEnd().split('\n').length === 1 &&
    operator('--summary').includes('invoice_cents_confirmed\t105\n'));
  const restore = pin => execute('--data', recovery, '--restore', backup, '--sha256', pin);
  assert.throws(() => restore('00'.repeat(32)), /mismatch/);
  check('a live packaged backup restores into a new workspace only with the expected checksum',
    restore(hash).includes('No listener') && execute('--data', recovery, '--fingerprint').trim() === issuer &&
    operator('--summary') === execute('--data', recovery, '--summary') &&
    operator('--lookup-reference', 'pilot-001') === execute('--data', recovery, '--lookup-reference', 'pilot-001'));
  console.log('ALL PACKAGED EXCHANGE CHECKS PASSED');
} finally {
  await Promise.all([...processes].map(job => job.stop()));
  rmSync(root, { recursive: true, force: true });
}
