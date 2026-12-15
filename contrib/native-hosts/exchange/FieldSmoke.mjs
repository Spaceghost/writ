// Exercise a first sale on an empty market through packaged commands. All
// participants, devices and original public observations are test fixtures.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { launchBrowser } from './ProbeBrowser.mjs';
import { card, click, go, modal, confirm, workspace } from './ProbePackage.mjs';

const { root, data, run, report, start, launch, save, dispose } = workspace(process.argv[2]);
const before = getCACertificates('default');
const need = 'Public garden rain totals', file = 'Garden precipitation in May', feed = 'Garden rain gauge';
const csv = Buffer.from('day,total_mm\n1,4\n2,5\n');
const faults = [];
let browser;

async function open(url, name, certs) {
  const options = certs ? {
    viewport: { width: 375, height: 812 },
    clientCertificates: [{ origin: new URL(url).origin,
      pfx: readFileSync(join(certs, 'device-1.p12')),
      passphrase: readFileSync(join(certs, 'device-1.password'), 'utf8').trim() }]
  } : {};
  const page = await browser.newPage(options);
  page.setDefaultTimeout(15000);
  page.on('pageerror', e => faults.push(e.message));
  await page.goto(url).catch(() => { throw Error('Could not open the assigned invitation.'); });
  await page.locator('#profile[title="' + name + '"]').waitFor();
  return page;
}

function enroll(dir) {
  const certs = join(root, dir);
  const out = run('--data', data, '--make-devices', certs, '--address', '127.0.0.2', '--device', 'Nora');
  assert.ok(out.includes('device-1.p12'));
  setDefaultCACertificates([...before, readFileSync(join(certs, 'authority.pem'), 'utf8')]);
  return certs;
}

try {
  const initial = await launch('--members', 'Luca,Nora,Pia');
  assert.equal(initial.local.length, 3);
  assert.equal(initial.remote.length, 0);
  await initial.stop();
  const first = report(), issuer = run('--data', data, '--fingerprint');
  assert.equal(first.paid_deliveries, '0');
  assert.equal(first.listings_remaining, '48');
  assert.equal(first.credits_available, '3000');
  const certs = enroll('first');
  const server = await launch('--devices', certs);
  assert.equal(server.remote.length, 1);
  browser = await launchBrowser();
  const buyer = await open(server.remote[0], 'Nora', certs);
  const seller = await open(server.local[0], 'Luca');
  const peer = await open(server.local[2], 'Pia');
  await buyer.getByText('The market is open').waitFor();
  assert.match(await buyer.locator('#mode').innerText(), /Private device/i);
  console.log('PASS: a fresh three-member market enrolls a private browser with no demo data');

  await go(buyer, 'bounties');
  await go(seller, 'bounties');
  await click(buyer, 'Post a bounty');
  const ask = modal(buyer), offer = modal(seller);
  await ask.getByLabel('What do you need?').fill(need);
  await ask.getByLabel('Public description').fill('Daily rainfall in mm for May 1 and 2. CSV.');
  await ask.getByLabel('Topic').selectOption('Environment');
  await ask.getByRole('spinbutton').fill('15');
  await ask.getByRole('checkbox').check();
  await confirm(buyer);
  await click(card(seller, need), 'Reply to bounty');
  await click(offer, 'List a file');
  await click(offer, 'Add a file to Drive');
  await offer.locator('input[type=file]').setInputFiles({ name: 'rain.csv', mimeType: 'text/csv', buffer: csv });
  await offer.getByLabel(/I have permission to store/).check();
  await click(offer, 'Save and review');
  await offer.getByLabel('Listing title').fill(file);
  await offer.getByLabel('Description').fill('Garden gauge. Public test sample. Day of May and mm.');
  assert.equal(await offer.getByLabel('Audience').inputValue(), '2');
  assert.equal(await offer.getByRole('spinbutton').inputValue(), '15');
  await offer.getByRole('spinbutton').fill('9');
  await offer.getByRole('checkbox').check();
  await click(offer, 'List file');
  await click(offer, 'Send reply');
  await click(card(buyer, need), 'Review 1 reply');
  await ask.getByText(file).click();
  await confirm(buyer);
  assert.equal(await buyer.locator('#balance').innerText(), '991 credits');
  assert.equal(report().credits_reserved, '0');
  await peer.reload();
  await peer.getByText('The market is open').waitFor();
  assert.equal(await card(peer, file).count(), 0);
  console.log('PASS: an original Drive file answers a device bounty for 9 of 15 credits with a directed listing');

  await go(seller, 'publishing');
  await click(seller, 'Publish a feed');
  await offer.getByLabel('Feed title').fill(feed);
  await offer.getByLabel('Public description').fill('Day of May and total precipitation in millimeters.');
  await offer.getByRole('spinbutton').fill('2');
  await offer.getByLabel('First update').fill('2,5');
  await offer.getByRole('checkbox').check();
  await confirm(seller);
  await go(buyer, 'market');
  await click(card(buyer, feed), 'Follow');
  await ask.getByRole('spinbutton').fill('2');
  await confirm(buyer);
  await buyer.close();
  await click(card(seller, feed), 'Connect source');
  const command = await offer.locator('pre').innerText();
  const id = command.split(' ').at(-1), port = new URL(server.local[0]).port;
  assert.equal(command, './writ-exchange --source ' + port + ' ' + id);
  const { child, exited } = start('--source', port, id);
  let output = '', key;
  for await (const chunk of child.stderr.iterator({ destroyOnReturn: false })) {
    output += chunk;
    key = output.match(/^[0-9a-f]{64}$/m)?.[0];
    if (key) break;
  }
  assert.ok(key);
  await offer.getByLabel('Public key from your terminal').fill(key);
  await offer.getByRole('spinbutton').fill('2');
  await offer.getByRole('checkbox').check();
  await confirm(seller);
  child.stdin.end('3,8\n4,1\n5,2\n');
  assert.equal((await exited)[0], 0);
  const end = report();
  assert.equal(end.credits_traded, '13');
  assert.equal(end.automatic_deliveries, '2');
  assert.equal(end.signed_updates, '2');
  assert.equal(end.active_orders, '0');
  console.log('PASS: the packaged publisher delivers two signed updates with the buyer offline and stops at its cap');

  await browser.close();
  await server.stop();
  const replacement = enroll('replacement');
  const resumed = await launch('--devices', replacement);
  browser = await launchBrowser();
  const returning = await open(resumed.remote[0], 'Nora', replacement);
  await go(returning, 'inbox');
  await click(returning, 'Open ' + file + ' v1');
  assert.deepEqual(readFileSync(await save(returning, 'Download file')), csv);
  await click(returning, 'Done');
  await returning.getByLabel('Inbox view').selectOption(id);
  await returning.getByText('2 verified readings').waitFor();
  assert.deepEqual(await returning.locator('.reading pre').allTextContents(), ['4,1', '3,8']);
  const history = await save(returning, 'Export NDJSON');
  assert.equal(await returning.locator('#balance').innerText(), '987 credits');
  assert.deepEqual(report(), end);
  assert.ok(run('--check-history', history, '--issuer', issuer).includes('in this file: 2'));
  assert.deepEqual(faults, []);
  console.log('PASS: re-enrollment after restart recovers the exact file and signed readings without a further debit');
  console.log('ALL EMPTY MARKET CHECKS PASSED');
} finally {
  setDefaultCACertificates(before);
  await browser?.close();
  await dispose();
}
