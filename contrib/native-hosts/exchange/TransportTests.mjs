// Native boundary probes only. The decisions being exercised are generated
// from writfs/exchange/Exchange.bend, including the restart replay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, chmodSync, symlinkSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { loadPolicy, openStore, frame } from './store.mjs';
import { serve } from './server.mjs';
import { ephemeral } from './signatures.mjs';
import { MAX_FILE } from './drive.mjs';
import { verifyReceipt, verifyHistory } from './receipts.mjs';
import { readingLine } from './ui/reading.mjs';
import { saveBackup, restoreBackup } from './snapshots.mjs';

const policy = await loadPolicy(process.env.WRIT_EXCHANGE_POLICY);
const names = 'Mara,Theo,Inez';
const open = '0\tOPEN\tMobility\tStation report\tEmpty docks\t4\t0\tPUBLIC\n';
const buy = '0\tBUY\t1\t1\t4\n';
const sample = 'hour,count\r\n10:00,4\r\n';
const post = '1\tPOST\t1\t1\tPUBLIC\n12:00,7';
const submit = (db, actor, text) => db.submit(actor, frame(Buffer.from(text)));

function folder(t) {
  const path = mkdtempSync(join(tmpdir(), 'writ-test-exchange-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
async function start(t) {
  const db = openStore(folder(t), policy, { names });
  const server = await serve(db);
  t.after(async () => { await server.close(); db.close(); });
  return server;
}

function call(origin, path, auth = {}, body, headers = {}, timeout = 5000) {
  const method = body === undefined ? 'GET' : 'POST';
  return fetch(origin + '/api/' + path, {
    method, body, signal: AbortSignal.timeout(timeout),
    headers: { origin, 'content-type': 'application/octet-stream', ...auth, ...headers }
  });
}
async function login(link) {
  const { origin, hash } = new URL(link);
  const response = await call(origin, 'session', {}, hash.slice(1));
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie');
  assert.ok(cookie.includes('HttpOnly') && cookie.includes('SameSite=Strict'));
  return { cookie: cookie.split(';')[0], 'x-writ-session': await response.text() };
}

const addFile = '0\tADD\tstation.bin\t0\topen\tPUBLIC';
const requestFile = '0\tASK\tMobility\tStation data\tPlease send a file\t20\tPUBLIC\n';
const answerFile = '2\tANSWER\t3\t1\t1\n';
const awardFile = '1\tAWARD\t3\t1\t1\t12';
const file = (store, actor, header, bytes = Buffer.alloc(0), live = () => true) =>
  store.file(actor, header, bytes, new Map(), live);
const listing = scope => '1\tLIST\tlocal\t1\t' + scope + '\tMobility\tStations\tInventory\t12\t2\tPUBLIC';
const hex = bytes => createHash('sha256').update(bytes).digest('hex');
async function listed(store, bytes) {
  assert.equal(await file(store, 1, addFile, bytes), 'OK');
  const scope = (await store.files(1)).split('\n')[1].split('\t')[7];
  assert.equal(await file(store, 1, listing(scope)), 'OK');
}

test('signed receipt survives restart and rejects a changed file, issuer, signature or statement offline', async t => {
  const path = folder(t);
  const store = openStore(path, policy, { names });
  const bytes = randomBytes(1234);
  const server = await serve(store);
  const pin = store.domain;
  let text;
  try {
    const [seller, buyer, outsider] = await Promise.all(server.links.map(item => login(item.url)));
    const statement = auth => call(server.origin, 'receipts/1', auth);
    await listed(store, bytes);
    assert.equal((await statement(buyer)).status, 404);
    assert.equal(await file(store, 2, '0\tTAKE\t1\t1\t12'), 'OK');
    text = await (await statement(buyer)).text();
    assert.match(text, /^WRIT-EXCHANGE-RECEIPT1\nIssuer\t[a-f0-9]{64}\n/);
    assert.ok(!text.includes(bytes.toString('hex')));
    assert.equal(await (await statement(seller)).text(), text);
    assert.equal((await statement(outsider)).status, 404);
    assert.equal((await call(server.origin, 'inbox/1', seller)).status, 404);
    assert.equal((await call(server.origin, 'receipts/1', buyer, text)).status, 404);
    assert.equal(submit(store, 1, '2\tCLOSE\t1\t1\n'), 'OK');
    assert.equal(await (await statement(buyer)).text(), text);
  } finally { await server.close(); store.close(); }
  const restarted = openStore(path, policy);
  try {
    assert.equal(restarted.domain, pin);
    assert.equal(restarted.statement(2, 1), text);
    assert.equal(restarted.statement(3, 1), '');
  } finally { restarted.close(); }
  const receipt = join(path, 'receipt.writ'), item = join(path, 'sample.bin');
  const verify = (body, data, expected = pin) => {
    writeFileSync(receipt, body);
    writeFileSync(item, data);
    return verifyReceipt(policy.monitor, receipt, item, expected);
  };
  assert.equal(verify(text, bytes), text.slice(0, text.lastIndexOf('Ed25519\t')));
  assert.equal(verify(text, bytes, '00'.repeat(32)), '');
  assert.equal(verify(text, bytes.subarray(1)), '');
  assert.equal(verify(text, Buffer.from(bytes).reverse()), '');
  assert.equal(verify(text.replace('Theo', 'Inez'), bytes), '');
  assert.equal(verify(text.slice(0, -2) + (text.at(-2) === 'f' ? '0' : 'f') + '\n', bytes), '');
  assert.equal(verify(text + 'extra', bytes), '');
  const db = new DatabaseSync(join(path, 'exchange.sqlite'));
  try { db.exec('UPDATE workspace SET issuer=zeroblob(48)'); } finally { db.close(); }
  assert.throws(() => openStore(path, policy));
});

test('a signed batch binds every field and byte, rejecting edits, mixtures and reordered rows', t => {
  const root = folder(t);
  const store = openStore(root, policy, { names });
  try {
    assert.equal(submit(store, 1, open + sample), 'OK');
    assert.equal(submit(store, 2, buy), 'OK');
    assert.equal(submit(store, 2, '1\tFOLLOW\t1\t1\t4\t2\n'), 'OK');
    assert.equal(submit(store, 1, post), 'OK');
    assert.equal(submit(store, 1, '2\tPOST\t1\t2\tPUBLIC\n14:00,8'), 'OK');
    assert.equal(submit(store, 3, '0\tBUY\t1\t3\t4\n'), 'OK');
    const line = (actor, id) => readingLine(store.statement(actor, id), Buffer.from(store.inbox(actor, id), 'hex').toString('base64'));
    const [a, b, c, other] = [line(2, 1), line(2, 2), line(2, 3), line(3, 4)];
    const path = join(root, 'feed.ndjson');
    const verify = (rows, issuer = store.domain) => {
      writeFileSync(path, rows.join('\n') + '\n');
      return verifyHistory(policy.monitor, path, issuer);
    };
    assert.equal(verify([a, b, c]), 3);
    assert.equal(verify([a, c]), 2);
    assert.equal(verify([other]), 1);
    assert.equal(verify([a, b], 'aa'.repeat(32)), 0);
    for (const changed of [other, b, a, '', '[]', '{"unknown":1}', c.replace('Theo', 'Inez'), c.replace('"amount":4', '"amount":5'),
      c.replace('"size":', '"size":7,"size":'), c.replace('Ed25519', 'Ed25518'),
      c.replace('"base64":"', '"base64":"AA'), c.replace('"base64":"', '"base64":" '), c + ' ']) {
      assert.equal(verify([a, b, changed]), 0);
    }
    assert.equal(verify([a, c, b]), 0);
    assert.equal(verify([a, '{}', c]), 0);
    assert.equal(verify([a.repeat(2)]), 0);
    assert.equal(verify(Array(26).fill(a)), 0);
  } finally { store.close(); }
});

test('a directed binary file up to 16 MiB can be delivered, withdrawn and recovered byte for byte', async t => {
  const { origin, links } = await start(t);
  const [owner, buyer, other] = await Promise.all(links.map(o => login(o.url)));
  const upload = Buffer.alloc(MAX_FILE);
  randomBytes(512).copy(upload);
  upload[MAX_FILE - 1] = 255;
  const header = Buffer.from(addFile + '\n');
  const add = bytes => call(origin, 'file', owner, Buffer.concat([header, bytes]));
  const act = (person, text) => call(origin, 'file', person, text + '\n');
  assert.equal((await add(Buffer.alloc(0))).status, 409);
  assert.equal((await add(Buffer.alloc(MAX_FILE + 1))).status, 400);
  assert.equal((await add(upload)).status, 200);
  const own = await (await call(origin, 'files', owner)).text();
  const scope = own.split('\n')[1].split('\t')[7];
  assert.ok(own.includes(hex(upload)) && own.includes('station.bin'));
  assert.equal(await (await call(origin, 'files', buyer)).text(), 'WRIT-DRIVE-PICKER1\n');
  assert.equal((await act(owner, listing(scope))).status, 200);
  const view = async who => (await call(origin, 'view', who)).text();
  assert.ok(!(await view(other)).includes('station.bin'));
  assert.ok(!(await view(buyer)).includes(hex(upload)));
  const take = '0\tTAKE\t1\t1\t12';
  assert.equal((await act(other, take)).status, 409);
  assert.equal((await call(origin, 'file', buyer, take + '\nextra')).status, 409);
  assert.equal((await call(origin, 'action', buyer, '0\tBUY\t1\t1\t12\n')).status, 409);
  const race = await Promise.all([act(buyer, take), act(buyer, take)]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  assert.equal((await call(origin, 'action', owner, '2\tCLOSE\t1\t1\n')).status, 200);
  assert.match(await view(buyer), /ME\t2\t1\t988/);
  assert.match(await view(owner), /ME\t1\t3\t1012/);
  const response = await call(origin, 'inbox/1', buyer);
  assert.equal(response.headers.get('content-type'), 'application/octet-stream');
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(upload));
  for (const auth of [owner, other]) assert.equal((await call(origin, 'inbox/1', auth)).status, 404);
});

test('failed Drive inserts, denied paths and ended sessions leave no orphan objects', async t => {
  const root = folder(t);
  const store = openStore(root, policy, { names });
  const raw = new DatabaseSync(join(root, 'exchange.sqlite'));
  const content = Buffer.from([0, 10, 255, 1, 127]);
  const before = store.view(1);
  try {
    assert.equal(await file(store, 1, addFile, content, () => false), 'SIGN_IN');
    assert.equal(await file(store, 1, addFile.replace('station.bin', '../station.bin'), content), 'INVALID_FILE');
    raw.exec("CREATE TRIGGER fail BEFORE UPDATE ON workspace BEGIN SELECT RAISE(ABORT,'injected'); END");
    await assert.rejects(file(store, 1, addFile, content), /injected/);
    assert.equal(store.view(1), before);
    for (const table of ['objects', 'events'])
      assert.equal(raw.prepare('SELECT count(*) n FROM ' + table).get().n, 0);
    raw.exec('DROP TRIGGER fail');
    await listed(store, content);
    assert.equal(await file(store, 1, '2\tADD\tblocked.bin\t0\trestricted\tPUBLIC', content), 'OK');
    assert.match(await store.files(1), /blocked.bin.*RESTRICTED/);
    assert.equal(raw.prepare('SELECT count(*) n FROM objects').get().n, 1);
  } finally { raw.close(); store.close(); }
  const next = openStore(root, policy);
  assert.match(await next.files(1), /blocked.bin.*RESTRICTED/);
  next.close();
});

test('an interrupted award restores the full hold and the buyer can retry once after restart', async t => {
  const root = folder(t);
  const first = openStore(root, policy, { names });
  const bytes = randomBytes(255);
  await listed(first, bytes);
  assert.equal(submit(first, 2, requestFile), 'OK');
  const unrelated = first.view(3);
  assert.equal(submit(first, 1, answerFile), 'OK');
  assert.equal(first.view(3), unrelated);
  const before = first.view(2);
  assert.match(before, /ME\t2\t1\t980/);
  const raw = new DatabaseSync(join(root, 'exchange.sqlite'));
  try {
    raw.exec("CREATE TRIGGER fail BEFORE UPDATE ON workspace BEGIN SELECT RAISE(ABORT,'lost'); END");
    await assert.rejects(file(first, 2, awardFile), /lost/);
    assert.equal(first.view(2), before);
    assert.equal(first.inbox(2, 1), '');
    assert.equal(raw.prepare('SELECT count(*) n FROM events').get().n, 4);
    raw.exec('DROP TRIGGER fail');
  } finally { raw.close(); first.close(); }
  const retry = openStore(root, policy);
  assert.equal(retry.view(2), before);
  assert.equal(await file(retry, 2, awardFile), 'OK');
  assert.equal(await file(retry, 2, awardFile), 'FILE_UNAVAILABLE');
  retry.close();
  const replay = openStore(root, policy);
  assert.match(replay.view(2), /ME\t2\t2\t988/);
  assert.match(replay.view(2), /\tB3\t255\t/);
  assert.match(replay.view(1), /ME\t1\t3\t1012/);
  assert.ok(replay.inbox(2, 1).equals(bytes));
  replay.close();
});

test('two competing award clicks produce one receipt, one seller and one refund of the remainder', async t => {
  const { origin, links } = await start(t);
  const [first, buyer, second] = await Promise.all(links.map(o => login(o.url)));
  const action = (who, body) => call(origin, 'action', who, body);
  assert.equal((await action(buyer, requestFile)).status, 200);
  assert.equal((await action(first, open + 'first')).status, 200);
  assert.equal((await action(second, open.replace('4\t0', '7\t0') + 'second')).status, 200);
  assert.equal((await action(first, '1\tANSWER\t1\t1\t1\n')).status, 200);
  assert.equal((await action(second, '1\tANSWER\t1\t2\t1\n')).status, 200);
  const award = (n, price) => call(origin, 'file', buyer, '1\tAWARD\t1\t' + n + '\t1\t' + price + '\n');
  const results = await Promise.all([award(1, 4), award(2, 7)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const won = results[0].ok;
  assert.equal(await (await call(origin, 'inbox/1', buyer)).text(), won ? 'first' : 'second');
  assert.equal((await call(origin, 'inbox/2', buyer)).status, 404);
  const view = async who => (await call(origin, 'view', who)).text();
  assert.ok((await view(buyer)).includes('ME\t2\t2\t' + (won ? 996 : 993) + '\n'));
  assert.ok((await view(first)).includes('ME\t1\t2\t' + (won ? 1004 : 1000) + '\n'));
  assert.ok((await view(second)).includes('ME\t3\t2\t' + (won ? 1000 : 1007) + '\n'));
  assert.ok(!(await view(first)).includes('\nQ\t'));
});

test('changed or missing file bytes block checkout, inbox retrieval and journal replay', async t => {
  for (const mutation of ["UPDATE objects SET bytes=x'616263'", 'DELETE FROM objects']) {
    const root = folder(t);
    const market = openStore(root, policy, { names });
    await listed(market, Buffer.from('xyz'));
    const raw = new DatabaseSync(join(root, 'exchange.sqlite'));
    try {
      const before = market.view(2);
      raw.exec(mutation);
      await assert.rejects(file(market, 2, '0\tTAKE\t1\t1\t12'), /inconsistent/);
      assert.equal(market.view(2), before);
      raw.prepare('INSERT OR REPLACE INTO objects VALUES(?,?)').run(hex('xyz'), Buffer.from('xyz'));
      assert.equal(await file(market, 2, '0\tTAKE\t1\t1\t12'), 'OK');
      raw.exec(mutation);
      assert.throws(() => market.inbox(2, 1), /inconsistent/);
    } finally { raw.close(); market.close(); }
    assert.throws(() => openStore(root, policy), /inconsistent/);
  }
});

test('one-use invitations, cookie and tab pairing, expiry on logout', async t => {
  const { origin, links } = await start(t);
  const mara = await login(links[0].url), theo = await login(links[1].url);
  assert.equal((await call(origin, 'session', {}, new URL(links[0].url).hash.slice(1))).status, 403);
  for (const auth of [{}, { cookie: mara.cookie }, { ...mara, cookie: theo.cookie }])
    assert.equal((await call(origin, 'view', auth)).status, 401);
  const view = await call(origin, 'view', mara);
  assert.equal(view.headers.get('cache-control'), 'no-store');
  assert.match(await view.text(), /ME\t1\t0\t1000/);
  assert.equal((await call(origin, 'logout', mara, 'exit')).status, 200);
  assert.equal((await call(origin, 'view', mara)).status, 401);
  assert.equal((await call(origin, 'view', theo)).status, 200);
});

test('loopback Host, mutation Origin, content type and bounded frames', async t => {
  const { origin, links } = await start(t);
  const auth = await login(links[0].url);
  const hostStatus = await new Promise((resolve, reject) => {
    request(origin + '/', { headers: { Host: 'foreign.example' } }, res => {
      res.resume(); resolve(res.statusCode);
    }).on('error', reject).end();
  });
  assert.equal(hostStatus, 403);
  assert.equal((await call(origin, 'action', auth, open + sample, { origin: 'https://foreign.example' })).status, 403);
  assert.equal((await call(origin, 'action', auth, open + sample, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await call(origin, 'action', auth, 'x'.repeat(5000))).status, 400);
  assert.equal((await call(origin, 'action', auth, open + 'x'.repeat(4097))).status, 400);
  assert.equal((await call(origin, 'action', auth, '0\tOPEN\0\n')).status, 400);
  assert.equal((await call(origin, 'action', auth, '0\tBUY\t1\t1\t4\t2\n')).status, 409);
  assert.equal((await call(origin, 'action', auth, open + sample)).status, 200);
  assert.equal((await fetch(origin + '/store.mjs', { headers: auth })).status, 404);
});

test('the only buyer gets bytes, exactly once in the journal after concurrent clicks', async t => {
  const { origin, links } = await start(t);
  const [mara, theo, inez] = await Promise.all(links.map(o => login(o.url)));
  const digest = createHash('sha256').update(sample).digest('hex');
  assert.equal((await call(origin, 'action', mara, open + sample)).status, 200);
  const before = await (await call(origin, 'view', theo)).text();
  assert.ok(!before.includes('10:00,4') && !before.includes(digest));
  const race = await Promise.all([call(origin, 'action', theo, buy), call(origin, 'action', theo, buy)]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  const view = await (await call(origin, 'view', theo)).text();
  assert.ok(view.includes(digest) && view.includes('ME\t2\t1\t996\n'));
  assert.match(await (await call(origin, 'view', mara)).text(), /ME\t1\t1\t1004/);
  assert.equal(await (await call(origin, 'view', inez)).text().then(v => v.includes(digest)), false);
  assert.equal((await call(origin, 'action', mara, post)).status, 200);
  assert.equal(await (await call(origin, 'inbox/1', theo)).text(), sample);
  for (const auth of [mara, inez]) assert.equal((await call(origin, 'inbox/1', auth)).status, 404);
  assert.equal((await call(origin, 'inbox/01', theo)).status, 404);
});

test('interleaved stores see the same committed sequence and exact digest after reopen', t => {
  const root = folder(t);
  const first = openStore(root, policy, { names }), second = openStore(root, policy);
  assert.equal(statSync(join(root, 'exchange.sqlite')).mode & 0o777, 0o600);
  assert.equal(submit(first, 1, open + sample), 'OK');
  assert.equal(submit(second, 2, buy), 'OK');
  assert.equal(submit(first, 2, buy), 'STALE_REQUEST');
  assert.equal(submit(first, 1, post), 'OK');
  assert.equal(first.view(2), second.view(2));
  const expected = first.view(2);
  first.close(); second.close();
  const third = openStore(root, policy);
  assert.equal(third.view(2), expected);
  assert.equal(third.inbox(2, 1), Buffer.from(sample).toString('hex'));
  third.close();
});

test('an online backup pins the original WAL snapshot despite concurrent commits on another connection', async t => {
  const root = folder(t), active = join(root, 'active'), saved = join(root, 'backup'), destination = join(root, 'restored');
  const server = openStore(active, policy, { names });
  const bytes = randomBytes(3 * 1024 * 1024);
  await listed(server, bytes);
  assert.equal(await file(server, 2, '0\tTAKE\t1\t1\t12'), 'OK');
  const operator = openStore(active, policy);
  const signed = server.statement(2, 1), view = server.view(2);
  let result;
  try {
    const raw = new DatabaseSync(join(active, 'exchange.sqlite'));
    try { assert.equal(raw.prepare('PRAGMA journal_mode').get().journal_mode, 'wal'); }
    finally { raw.close(); }
    const copy = saveBackup(operator, active, saved, policy);
    assert.equal(submit(server, 1, '2\tCLOSE\t1\t1\n'), 'OK');
    result = await copy;
    assert.equal(result.revision, 3);
    assert.equal(result.domain, operator.domain);
    assert.equal(server.integrity().revision, 4);
    assert.notEqual(server.view(2), view);
    await assert.rejects(saveBackup(operator, active, saved, policy), /EEXIST/);
    await assert.rejects(saveBackup(operator, active, join(active, 'nested'), policy), /separate/);
    await assert.rejects(operator.snapshot(join(saved, 'exchange.snapshot')), /EEXIST/);
    assert.throws(() => openStore(saved, policy));
  } finally { operator.close(); server.close(); }
  const target = join(saved, 'exchange.snapshot');
  assert.equal(statSync(target).mode & 0o777, 0o600);
  assert.throws(() => restoreBackup(saved, destination, '00'.repeat(32), policy), /mismatch/);
  assert.throws(() => restoreBackup(saved, active, result.sha256, policy), /EEXIST/);
  const tip = restoreBackup(saved, destination, result.sha256, policy);
  assert.equal(tip.digest, result.digest);
  const recovered = openStore(destination, policy);
  try {
    assert.equal(recovered.view(2), view);
    assert.equal(recovered.statement(2, 1), signed);
    assert.deepEqual(recovered.inbox(2, 1), bytes);
    assert.equal(recovered.inbox(3, 1), '');
    assert.notEqual(await file(recovered, 2, '0\tTAKE\t1\t1\t12'), 'OK');
  } finally { recovered.close(); }
  chmodSync(target, 0o644);
  assert.throws(() => restoreBackup(saved, join(root, 'bad'), result.sha256, policy), /private/);
  chmodSync(target, 0o600);
  writeFileSync(target, 'altered');
  assert.throws(() => restoreBackup(saved, join(root, 'bad'), result.sha256, policy), /mismatch/);
});

test('an unknown journal or nonprivate SQLite sidecar cannot be opened as a workspace', t => {
  const root = folder(t), path = join(root, 'exchange.sqlite');
  const raw = new DatabaseSync(path);
  raw.exec('CREATE TABLE legacy (data TEXT)');
  raw.close();
  chmodSync(path, 0o600);
  assert.throws(() => openStore(root, policy), /inconsistent/);
  const inspect = new DatabaseSync(path);
  try { assert.equal(inspect.prepare('PRAGMA journal_mode').get().journal_mode, 'delete'); }
  finally { inspect.close(); }
  const workspace = folder(t), file = join(workspace, 'exchange.sqlite');
  openStore(workspace, policy, { names }).close();
  symlinkSync(path, file + '-shm');
  assert.throws(() => openStore(workspace, policy), /inconsistent/);
});

test('a storage error after insert leaves the ledger and inbox unchanged', t => {
  const root = folder(t);
  const shop = openStore(root, policy, { names });
  assert.equal(submit(shop, 1, open + sample), 'OK');
  const before = shop.view(2);
  const db = new DatabaseSync(join(root, 'exchange.sqlite'));
  db.exec("CREATE TRIGGER fail BEFORE UPDATE ON workspace BEGIN SELECT RAISE(ABORT,'injected'); END");
  assert.throws(() => submit(shop, 2, buy), /injected/);
  assert.equal(shop.view(2), before);
  assert.equal(shop.inbox(2, 1), '');
  assert.equal(db.prepare('SELECT count(*) n FROM events').get().n, 1);
  db.exec('DROP TRIGGER fail');
  db.close(); shop.close();
  const restored = openStore(root, policy);
  assert.equal(restored.view(2), before);
  assert.equal(submit(restored, 2, buy), 'OK');
  restored.close();
});

test('refuse altered payload, missing log suffix, mismatched policy and changed roster', t => {
  for (const mutation of ["UPDATE events SET payload=x'00' WHERE revision=1", 'DELETE FROM events WHERE revision=2']) {
    const root = folder(t);
    const store = openStore(root, policy, { names });
    assert.equal(submit(store, 1, open + sample), 'OK');
    assert.equal(submit(store, 2, buy), 'OK');
    store.close();
    assert.throws(() => openStore(root, policy, { names: 'Mara,Inez,Theo' }), /inconsistent/);
    assert.throws(() => openStore(root, { ...policy, hash: 'changed' }), /inconsistent/);
    const db = new DatabaseSync(join(root, 'exchange.sqlite'));
    db.exec(mutation); db.close();
    assert.throws(() => openStore(root, policy), /inconsistent/);
  }
});

test('a shared directory or linked store is refused', t => {
  const root = folder(t);
  chmodSync(root, 0o755);
  assert.throws(() => openStore(root, policy, { names }), /owner-only/);
  chmodSync(root, 0o700);
  symlinkSync(join(root, 'missing'), join(root, 'exchange.sqlite'));
  assert.throws(() => openStore(root, policy, { names }), /inconsistent/);
});

// Use the real operator entry point without printing its ephemeral links.
async function launch(t, root, fresh) {
  const cli = fileURLToPath(new URL('./run.mjs', import.meta.url));
  const child = spawn(process.execPath, [cli, '--data', root, ...(fresh ? ['--members', names] : [])],
    { stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  t.after(async () => { if (child.exitCode === null && !child.signalCode) child.kill(); await exited; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
  let output = '';
  try {
    for await (const data of child.stdout.iterator({ destroyOnReturn: false })) {
      output += data.toString();
      if (output.includes('Press Ctrl+C')) {
        const urls = output.match(/http:\/\/127\.0\.0\.1:\d+\/#[-\w]+/g);
        assert.equal(urls?.length, 3);
        return { child, exited, urls, origin: new URL(urls[0]).origin };
      }
    }
    throw Error('Launcher exited before accepting clients.');
  } finally { clearTimeout(timer); }
}

test('process loss after a committed order resumes the exact delivery with fresh sessions', async t => {
  const root = folder(t);
  const first = await launch(t, root, true);
  const seller = await login(first.urls[0]), buyer = await login(first.urls[1]);
  assert.equal((await call(first.origin, 'action', seller, open + sample)).status, 200);
  assert.equal((await call(first.origin, 'action', buyer, '0\tFOLLOW\t1\t1\t4\t2\n')).status, 200);
  assert.equal((await call(first.origin, 'action', seller, post)).status, 200);
  first.child.kill('SIGKILL');
  await first.exited;
  const second = await launch(t, root, false);
  assert.equal((await call(second.origin, 'view', buyer)).status, 401);
  const recovered = await login(second.urls[1]);
  assert.equal(await (await call(second.origin, 'inbox/1', recovered)).text(), '12:00,7');
  const board = await (await call(second.origin, 'view', recovered)).text();
  assert.match(board, /ME\t2\t1\t996/);
  assert.match(board, /O\t1\t4\t1\t/);
  second.child.kill();
  await second.exited;
});

test('a bad roster or missing store creates no empty journal', t => {
  const root = folder(t);
  assert.throws(() => openStore(root, policy, { names: 'Mara,Mara' }), /unique member/);
  assert.throws(() => openStore(root, policy), /ENOENT/);
  const store = openStore(root, policy, { names });
  assert.equal(store.view(1).includes('ME\t1\t0\t1000'), true);
  store.close();
  assert.throws(() => openStore(fileURLToPath(new URL('.', import.meta.url)), policy, { names }), /outside/);
});

const challenge = async origin => (await fetch(origin + '/api/source/challenge')).text();
function signed(origin, nonce, signer, text, bytes = text, overrides = {}) {
  return fetch(origin + '/api/source', {
    method: 'POST', body: Buffer.from(bytes), redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: {
      'content-type': 'application/octet-stream',
      'x-writ-key': signer.key, 'x-writ-signature': signer.signature(nonce, Buffer.from(text)), ...overrides
    }
  });
}

test('every source byte is signed and the key confers no member access', async t => {
  const { origin, links } = await start(t);
  const seller = await login(links[0].url);
  const buyer = await login(links[1].url);
  const nonce = await challenge(origin);
  const signer = ephemeral(), other = ephemeral();
  const info = 'INFO\t1\n', update = 'PUSH\t1\t3\t1\nrow,5';
  assert.match(nonce, /^[0-9a-f]{64}$/);
  assert.equal((await call(origin, 'source/challenge')).status, 403);
  assert.equal((await call(origin, 'action', seller, open + sample)).status, 200);
  assert.equal((await call(origin, 'action', buyer, '0\tFOLLOW\t1\t1\t4\t2\n')).status, 200);
  assert.equal(await (await signed(origin, nonce, signer, info)).text(), 'WAIT');
  assert.equal((await call(origin, 'action', seller, '1\tLINK\t1\t1\t' + signer.key + '\t2\tPUBLIC\n')).status, 200);
  assert.match(await (await signed(origin, nonce, signer, info)).text(), /^3\t1\t2\t[0-9]+$/);
  assert.equal(await (await signed(origin, nonce, other, info)).text(), 'WAIT');
  for (const headers of [seller, { origin }, { 'x-writ-key': other.key }, { 'x-writ-signature': 'invalid' }]) {
    assert.equal((await signed(origin, nonce, signer, update, update, headers)).status, 403);
  }
  assert.equal((await signed(origin, nonce, signer, update, update + '0')).status, 403);
  assert.equal((await signed(origin, nonce, signer, update, update.replace('1\t3', '2\t3'))).status, 403);
  assert.equal((await signed(origin, nonce, other, update)).status, 409);
  assert.equal((await signed(origin, nonce, signer, buy)).status, 409);
  assert.equal((await call(origin, 'action', seller, update)).status, 409);
  assert.equal((await call(origin, 'inbox/1', { 'x-writ-key': signer.key })).status, 401);
  assert.match(await (await signed(origin, nonce, signer, info)).text(), /^3\t1\t2\t/);
  const race = await Promise.all([signed(origin, nonce, signer, update), signed(origin, nonce, signer, update)]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  assert.equal(await (await call(origin, 'inbox/1', buyer)).text(), 'row,5');
  assert.match(await (await signed(origin, nonce, signer, info)).text(), /^3\t2\t1\t/);
  assert.equal((await call(origin, 'action', seller, '2\tUNLINK\t1\t3\n')).status, 200);
  assert.equal((await signed(origin, nonce, signer, 'PUSH\t1\t3\t2\nrow,6')).status, 409);
  assert.match(await (await call(origin, 'view', buyer)).text(), /ME\t2\t1\t996/);
});

test('eight HTTP members fill the journal and recover every paid update under their original seats',
  { timeout: 480000 }, async t => {
    const root = folder(t);
    const db = openStore(root, policy, { names: 'Mara,Theo,Inez,Sol,Jae,Ada,Alex,Lin' });
    const server = await serve(db);
    const { origin } = server;
    const [seller, ...buyers] = await Promise.all(server.links.map(item => login(item.url)));
    const nonce = await challenge(origin), signer = ephemeral();
    const latency = [];
    const post = async (auth, frame) => {
      const start = performance.now();
      try {
        // Match the interactive client's action deadline under sustained
        // disk traffic. A timed-out proposal is never silently resubmitted.
        const r = await call(origin, 'action', auth, frame, {}, 12000);
        assert.equal(await r.text(), 'OK');
        latency.push(performance.now() - start);
      } catch (error) {
        t.diagnostic('Action ' + latency.length + ' failed after ' + Math.round(performance.now() - start) +
          ' ms with ' + error.name + ' at event ' + db.integrity().revision);
        throw error;
      }
    };
    let previous, receipt, expected, summary;
    try {
      await post(seller, '0\tOPEN\tMobility\tStation counts\tPublic test rows\t1\t0\tPUBLIC\ninitial');
      // Concurrent followers, three independent finite approvals, one signed
      // reading per version. Request fresh scope for each group of readings.
      let version = 1;
      for (const [i, quantity] of [25, 10, 11].entries()) {
        const readers = i === 2 ? buyers.slice(0, 1) : buyers;
        await Promise.all(readers.map(auth => post(auth, [i, 'FOLLOW', 1, version, 1, quantity].join('\t') + '\n')));
        await post(seller, [i + 1, 'LINK', 1, version, signer.key, quantity, 'PUBLIC'].join('\t') + '\n');
        const scope = await (await signed(origin, nonce, signer, 'INFO\t1\n')).text();
        const [gen, head, left] = scope.split('\t');
        assert.deepEqual([+head, +left], [version, quantity]);
        for (let n = 0; n < quantity; n++) {
          const header = ['PUSH', 1, gen, version].join('\t');
          const bytes = header + '\nPier,' + ++version;
          const result = await signed(origin, nonce, signer, bytes);
          assert.equal(await result.text(), 'OK');
          previous = bytes;
        }
        assert.equal(await (await signed(origin, nonce, signer, 'INFO\t1\n')).text(), 'WAIT');
        assert.equal((await signed(origin, nonce, signer, previous)).status, 409);
      }
      assert.equal(version, 47);
      const auth = buyers[0];
      receipt = await (await call(origin, 'receipts/256', auth)).text();
      assert.match(receipt, /\nListing\t1\t47\tStation counts\n/);
      assert.equal(await (await call(origin, 'inbox/256', auth)).text(), 'Pier,47');
      assert.equal((await call(origin, 'inbox/256', buyers[1])).status, 404);
      assert.equal((await call(origin, 'action', buyers[1], '2\tBUY\t1\t47\t1\n')).status, 409);
      assert.match(db.summary(), /\nevents\t65\n/);
      let sequence = 4;
      for (let i = 2; i <= 48; i++) {
        await post(seller, [sequence++, 'OPEN', 'Other', 'Public index ' + i, 'Series', 0, 0, 'PUBLIC'].join('\t') + '\n0');
      }
      for (let i = 112; i < 1024; i++) {
        await post(seller, [sequence++, 'POST', 1, version++, 'PUBLIC'].join('\t') + '\nrow');
      }
      latency.sort((a, b) => a - b);
      t.diagnostic('Member action ms, median / p95 / max = ' +
        [latency[Math.floor(latency.length / 2)], latency[Math.floor(latency.length * 0.95)], latency.at(-1)]
          .map(n => Math.round(n)).join(' / '));
      assert.equal(await (await call(origin, 'action', seller,
        [sequence, 'POST', 1, version, 'PUBLIC'].join('\t') + '\nover')).text(), 'FULL');
      expected = [];
      for (const [index, auth] of buyers.entries()) {
        const view = await (await call(origin, 'view', auth)).text();
        const rows = view.split('\n').filter(row => row.startsWith('R\t')).map(row => row.split('\t'));
        assert.equal(rows.length, index ? 35 : 46);
        expected.push(rows.map(row => [+row[1], +row[3]]));
      }
      assert.equal(new Set(expected.flat().map(([id]) => id)).size, 256);
      summary = db.summary();
      const stats = new Map(summary.trimEnd().split('\n').slice(1).map(row => row.split('\t')));
      for (const [key, value] of Object.entries({ members: 8, events: 1024, events_remaining: 0, listings_remaining: 0,
        deliveries_remaining: 0, active_sources: 0, active_orders: 0, signed_updates: 46, repeat_paying_buyers: 7,
        paid_deliveries: 256, automatic_deliveries: 256, credits_traded: 256, credits_available: 8000 })) {
        assert.equal(stats.get(key), String(value), key);
      }
    } finally {
      await server.close();
      db.close();
    }
    const replay = openStore(root, policy);
    try {
      assert.equal(replay.summary(), summary);
      assert.equal(replay.statement(2, 256), receipt);
      assert.match(replay.view(1), /\nME\t1\t963\t1256\n/);
      for (const [index, rows] of expected.entries()) {
        const buyer = index + 2;
        for (const [id, version] of rows) {
          assert.equal(replay.inbox(buyer, id), Buffer.from('Pier,' + version).toString('hex'));
          assert.equal(replay.inbox(buyer === 8 ? 2 : buyer + 1, id), '');
        }
      }
    } finally { replay.close(); }
  });

test('source deliveries replay with their signatures and a new server challenge', async t => {
  const root = folder(t);
  const signer = ephemeral();
  const first = openStore(root, policy, { names });
  const server = await serve(first);
  const nonce = await challenge(server.origin);
  try {
    assert.equal(submit(first, 1, open + sample), 'OK');
    assert.equal(submit(first, 2, '0\tFOLLOW\t1\t1\t4\t2\n'), 'OK');
    assert.equal(submit(first, 1, '1\tLINK\t1\t1\t' + signer.key + '\t2\tPUBLIC\n'), 'OK');
    assert.equal((await signed(server.origin, nonce, signer, 'PUSH\t1\t3\t1\nrow,5')).status, 200);
  } finally { await server.close(); first.close(); }
  const second = openStore(root, policy);
  const restarted = await serve(second);
  try {
    const next = await challenge(restarted.origin);
    assert.notEqual(next, nonce);
    assert.equal(second.inbox(2, 1), Buffer.from('row,5').toString('hex'));
    const update = 'PUSH\t1\t3\t2\nrow,6';
    assert.equal((await signed(restarted.origin, nonce, signer, update)).status, 403);
    assert.equal((await signed(restarted.origin, next, signer, update)).status, 200);
    assert.equal(second.inbox(2, 2), Buffer.from('row,6').toString('hex'));
    assert.match(second.view(2), /ME\t2\t1\t992/);
  } finally { await restarted.close(); second.close(); }
  const db = new DatabaseSync(join(root, 'exchange.sqlite'));
  db.prepare('UPDATE events SET proof=? WHERE revision=4').run('0'.repeat(256));
  db.close();
  assert.throws(() => openStore(root, policy), /inconsistent/);
});
