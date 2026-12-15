// Native browser probe. Dependencies, generated policy, screenshots and
// the private fixture database stay outside the checkout.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadPolicy, openStore } from './store.mjs';
import { serve } from './server.mjs';
import { launchBrowser } from './ProbeBrowser.mjs';
import { verifyHistory } from './receipts.mjs';

const { default: samples } = await import(pathToFileURL(process.env.WRIT_EXCHANGE_SAMPLES));
const policy = await loadPolicy(process.env.WRIT_EXCHANGE_POLICY);
const root = mkdtempSync(join(tmpdir(), 'writ-exchange-browser-'));
const store = openStore(root, policy, { samples });
const market = await serve(store);
const browser = await launchBrowser();
const errors = [];
const context = await browser.newContext({ viewport: { width: 1280, height: 880 }, acceptDownloads: true });
context.setDefaultTimeout(10000);
const check = (message, value) => {
  assert.ok(value, message);
  console.log('PASS:', message);
};
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const card = (page, title) => page.locator('article').filter({ hasText: title });
const modal = page => page.getByRole('dialog');
const confirm = async page => {
  await page.locator('#confirm').click();
  await modal(page).waitFor({ state: 'hidden' });
};
const go = async (page, route) => {
  await page.locator('nav a[href="#' + route + '"]').click();
  await page.locator('nav a[href="#' + route + '"][aria-current]').waitFor();
};
async function connect(index) {
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', e => {
    if (e.type() === 'error' && !e.text().includes('409')) errors.push('unexpected browser console error');
  });
  await page.goto(market.links[index].url);
  await page.locator('article').first().waitFor();
  assert.equal(new URL(page.url()).hash, '#market');
  return page;
}
async function fits(page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll('article, dialog[open], header, main')].every(n => n.scrollWidth <= n.clientWidth + 1));
}
async function post(page, title, value) {
  await button(card(page, title), 'Post update').click();
  await modal(page).getByLabel('New update').fill(value);
  await modal(page).getByRole('checkbox').check();
  await confirm(page);
}
async function follow(page, title, quantity) {
  await button(card(page, title), 'Follow').click();
  await modal(page).getByRole('spinbutton').fill(String(quantity));
}

async function runSource(publisher, title) {
  await button(card(publisher, title), 'Connect source').click();
  const dialog = modal(publisher);
  const port = new URL(market.origin).port;
  const command = await dialog.locator('pre').innerText();
  const id = command.split(' ').at(-1);
  assert.equal(command, 'node contrib/native-hosts/exchange/source.mjs ' + port + ' ' + id);
  const cli = fileURLToPath(new URL('./source.mjs', import.meta.url));
  const child = spawn(process.execPath, [cli, port, id], { stdio: ['pipe', 'ignore', 'pipe'] });
  const exited = once(child, 'exit');
  const timer = setTimeout(() => child.kill('SIGKILL'), 25000);
  let key;
  try {
    let output = '';
    for await (const chunk of child.stderr.iterator({ destroyOnReturn: false })) {
      output += chunk;
      key = output.match(/^[0-9a-f]{64}$/m)?.[0];
      if (key) break;
    }
    assert.ok(key, 'the local source prints its public key');
    await dialog.getByLabel('Public key from your terminal').fill(key);
    await dialog.getByRole('spinbutton').fill('2');
    check('source consent is required and the terminal command fits', await fits(publisher) &&
      !(await publisher.locator('#form').evaluate(n => n.checkValidity())));
    await dialog.getByRole('checkbox').check();
    await confirm(publisher);
    await card(publisher, title).getByText(/Source · 2 left/).waitFor();
    child.stdin.write('Pier,6,4\r\n');
    await card(publisher, title).getByText(/Source · 1 left/).waitFor();
    check('signed line advances the head and consumes one source update',
      (await card(publisher, title).innerText()).includes('v5 · 8 bytes'));
    child.stdin.end('Pier,5,5\nPier,4,6\n');
    const [status] = await exited;
    assert.equal(status, 0);
    await button(card(publisher, title), 'Post update').waitFor();
    check('the line publisher exits at its cap and ignores excess input',
      (await card(publisher, title).innerText()).includes('v6 · 8 bytes'));
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && !child.signalCode) child.kill();
    await exited;
  }
  await button(card(publisher, title), 'Connect source').click();
  await dialog.getByLabel('Public key from your terminal').fill(key);
  await dialog.getByRole('checkbox').check();
  await confirm(publisher);
  await button(card(publisher, title), 'Disconnect').click();
  check('disconnect review identifies the approved key and remaining count',
    (await dialog.innerText()).includes(key) && await fits(publisher));
  await confirm(publisher);
  await button(card(publisher, title), 'Post update').waitFor();
}

async function sellFile(seller, buyer, observer) {
  const contents = Buffer.from('week,total\r\n1,280\r\n2,349\r\n');
  const name = 'inventory.csv', title = 'Market weekly inventory';
  const dialog = modal(seller);
  const upload = async bytes => {
    await button(seller, 'Sell a file').click();
    await button(seller, 'Add a file to Drive').click();
    await dialog.locator('input[type=file]').setInputFiles({ name, mimeType: 'text/csv', buffer: bytes });
    await dialog.getByLabel(/I have permission to store/).check();
  };
  await upload(contents);
  await seller.locator('#confirm').click();
  await dialog.getByLabel('Listing title').waitFor();
  check('saving a personal Drive file requires a second review before listing',
    await fits(seller) && (await dialog.innerText()).includes('SHA-256') &&
    !(await seller.locator('#form').evaluate(n => n.checkValidity())));
  await dialog.getByLabel('Listing title').fill(title);
  await dialog.getByLabel('Description').fill('Weekly totals for the market stand.');
  await dialog.getByLabel('Audience').selectOption({ label: 'Only Theo' });
  await dialog.getByLabel('Topic').selectOption('Markets');
  await dialog.getByRole('spinbutton').fill('11');
  await dialog.getByRole('checkbox').check();
  await confirm(seller);
  await card(seller, title).waitFor();
  await go(buyer, 'market');
  await button(buyer, 'Files').click();
  await card(buyer, title).waitFor();
  await observer.reload();
  await card(observer, 'Bike station inventory').waitFor();
  check('a directed file has no follow action and stays out of another seat’s market',
    await button(card(buyer, title), 'Follow').count() === 0 && await card(observer, title).count() === 0);
  await button(card(buyer, title), 'Buy for 11 cr').click();
  check('file checkout pins the exact name, revision and audience on mobile',
    (await modal(buyer).innerText()).includes('v2 · ' + contents.length + ' bytes') &&
    (await modal(buyer).innerText()).includes('Only Theo') && await fits(buyer));
  await confirm(buyer);
  await button(card(buyer, title), 'Open file').click();
  const [file] = await Promise.all([buyer.waitForEvent('download'), button(buyer, 'Download file').click()]);
  check('the browser downloads the exact purchased file and name', file.suggestedFilename() === name &&
    readFileSync(await file.path()).equals(contents) && await buyer.locator('#balance').innerText() === '970 credits');
  await button(buyer, 'Done').click();
  await upload(Buffer.from('week,total\n3,410\n'));
  await dialog.getByLabel(/Replace the current version/).check();
  await seller.locator('#confirm').click();
  await dialog.getByLabel('Listing title').waitFor();
  await button(seller, 'Cancel').click();
  await card(buyer, title).waitFor({ state: 'hidden' });
  await go(buyer, 'inbox');
  await button(buyer, 'Open ' + title + ' v2').click();
  const [original] = await Promise.all([buyer.waitForEvent('download'), button(buyer, 'Download file').click()]);
  check('a new local revision closes the listing but keeps the first delivery unchanged',
    readFileSync(await original.path()).equals(contents));
  await button(buyer, 'Done').click();
}

async function bounty(seller, buyer, observer) {
  const title = 'Cedar Street station amenities';
  const listing = 'Bike station inventory';
  const ask = async (subject, amount) => {
    await button(buyer, 'Post a bounty').click();
    const dialog = modal(buyer);
    await dialog.getByLabel('What do you need?').fill(subject);
    await dialog.getByLabel('Public description').fill('File of public bike stations with capacity and repair stands.');
    await dialog.getByLabel('Topic').selectOption('Mobility');
    await dialog.getByRole('spinbutton').fill(String(amount));
    await dialog.getByRole('checkbox').check();
  };
  await go(buyer, 'bounties');
  await go(seller, 'bounties');
  await go(observer, 'bounties');
  await ask(title, 20);
  check('buyer sees a 24-hour reservation and the remaining balance before posting',
    await fits(buyer) && (await modal(buyer).innerText()).includes('950 credits'));
  await confirm(buyer);
  await button(buyer, 'Mine').click();
  await card(buyer, title).getByText('Awaiting replies').waitFor();
  check('one funded request appears under Mine and reduces available credits',
    await buyer.locator('article').count() === 1 && await buyer.locator('#balance').innerText() === '950 credits');
  await go(buyer, 'activity');
  check('activity shows reserved credits separately from settled spending',
    await buyer.locator('.metric strong').allTextContents().then(all => all.join(',') === '950,20,0,30') && await fits(buyer));
  await go(buyer, 'bounties');
  await seller.locator('#search-text').fill('amenities');
  const offer = async () => {
    await button(card(seller, title), 'Reply to bounty').click();
    await modal(seller).getByLabel('Your matching listings').selectOption({ label: listing + ' · 12 credits' });
    await confirm(seller);
    await button(card(buyer, title), 'Review 1 reply').waitFor();
  };
  await offer();
  await button(seller, 'Answered').click();
  await card(seller, title).getByText(/Your reply/).waitFor();
  check('seller can search and filter their own replies', await seller.locator('article').count() === 1 && await fits(seller));
  await observer.reload();
  await card(observer, title).waitFor();
  check('unrelated member sees the request without the reply or count',
    await button(card(observer, title), 'Reply to bounty').count() === 1 &&
    !/inventory|Review|1 reply/.test(await card(observer, title).innerText()));
  await button(card(seller, title), 'Retract reply').click();
  await confirm(seller);
  await card(buyer, title).getByText('Awaiting replies').waitFor();
  check('retraction keeps the reservation', await buyer.locator('#balance').innerText() === '950 credits');
  await button(seller, 'All').click();
  await offer();
  await button(card(buyer, title), 'Review 1 reply').click();
  await modal(buyer).getByText(listing).click();
  const review = await modal(buyer).innerText();
  check('mobile award shows the current file, payout and returned difference',
    await fits(buyer) && review.includes('bike-stations.csv') && review.includes('Pay 12 credits') && review.includes('8 credits'));
  await confirm(buyer);
  await card(seller, title).waitFor({ state: 'hidden' });
  check('bounty closes and only the awarded price moves to the seller',
    await buyer.locator('#balance').innerText() === '958 credits' && await seller.locator('#balance').innerText() === '1,042 credits');
  await go(buyer, 'inbox');
  await button(buyer, 'Open ' + listing + ' v1').click();
  const [file] = await Promise.all([buyer.waitForEvent('download'), button(buyer, 'Download file').click()]);
  check('the receipt identifies the bounty and recovers the exact Drive revision',
    /Bounty #\d+/.test(await modal(buyer).innerText()) && file.suggestedFilename() === 'bike-stations.csv' &&
    readFileSync(await file.path(), 'utf8').includes('Pier,10,yes,no'));
  await button(buyer, 'Done').click();
  await go(buyer, 'bounties');
  const pending = 'Station capacity on Sundays';
  await ask(pending, 7);
  await confirm(buyer);
  await seller.locator('#search-text').fill('');
  await button(card(seller, pending), 'Reply to bounty').click();
  await button(modal(seller), 'List a file').click();
  await modal(seller).getByText('inventory.csv').click();
  check('creating a new listing from a request starts with its buyer, topic and budget',
    await modal(seller).getByLabel('Audience').inputValue() === '2' &&
    await modal(seller).getByLabel('Topic').inputValue() === 'Mobility' &&
    await modal(seller).getByRole('spinbutton').inputValue() === '7');
  await button(seller, 'Cancel').click();
  await button(card(buyer, pending), 'Cancel bounty').click();
  await confirm(buyer);
  await card(buyer, pending).waitFor({ state: 'hidden' });
  check('cancel returns the entire second reservation', await buyer.locator('#balance').innerText() === '958 credits');
}

async function watch(seller, buyer) {
  const title = 'Rooftop solar output';
  await go(seller, 'publishing');
  await go(buyer, 'market');
  await follow(buyer, title, 2);
  await confirm(buyer);
  await go(buyer, 'inbox');
  await buyer.getByLabel('Inbox view').selectOption('2');
  await buyer.getByText(/Waiting for your first delivery/).waitFor();
  check('watching an order never purchases the prior head', await buyer.locator('.reading').count() === 0 &&
    await buyer.locator('#balance').innerText() === '958 credits' && await fits(buyer));
  await post(seller, title, '13:15,4.26');
  await buyer.getByText('1 verified reading').waitFor();
  check('first live reading arrives without refreshing', await buyer.locator('.reading pre').innerText() === '13:15,4.26');
  await post(seller, title, '13:30,4.12');
  await buyer.getByText('2 verified readings').waitFor();
  await post(seller, title, '13:45,3.98');
  await buyer.waitForResponse(r => r.url().endsWith('/api/view') && r.ok());
  check('exhaustion stops the stream at two paid readings', await fits(buyer) &&
    (await buyer.locator('.reading pre').allTextContents()).join('|') === '13:30,4.12|13:15,4.26' &&
    await buyer.locator('#balance').innerText() === '946 credits');
  const [exported] = await Promise.all([buyer.waitForEvent('download'), button(buyer, 'Export NDJSON').click()]);
  const records = readFileSync(await exported.path(), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  const bytes = item => Buffer.from(item.base64, 'base64');
  check('NDJSON contains only purchased observations in version order with matching receipts',
    records.length === 2 && records[0].version === 2 && records[1].version === 3 &&
    records.map(r => bytes(r).toString()).join('|') === '13:15,4.26|13:30,4.12' &&
    records.every(r => r.publisher === 'Mara' && r.buyer === 'Theo' && r.automatic && r.amount === 6 &&
      r.sha256 === createHash('sha256').update(bytes(r)).digest('hex') && r.size === bytes(r).length &&
      bytes(r).toString('hex') === store.inbox(2, r.receipt)));
  check('the whole browser export verifies offline against the independent workspace fingerprint',
    verifyHistory(policy.monitor, await exported.path(), store.domain) === records.length);
  const path = '**/api/inbox/' + records[0].receipt;
  await buyer.getByLabel('Inbox view').selectOption('0');
  await buyer.route(path, route => route.fulfill({ body: 'wrong data' }));
  await buyer.getByLabel('Inbox view').selectOption('2');
  await buyer.getByText(/Export paused/).waitFor();
  check('a substituted reading is hidden and blocks the batch download',
    await button(buyer, 'Export NDJSON').isDisabled() && !(await buyer.locator('.readings').innerText()).includes('wrong data'));
  await buyer.unroute(path);
  const signed = '**/api/receipts/' + records[0].receipt;
  await buyer.route(signed, route => route.fulfill({ body: records[1].attestation }));
  await button(buyer, 'Retry').click();
  await buyer.getByText(/Export paused/).waitFor();
  check('even a valid signature for a different version cannot authenticate the substituted row',
    await button(buyer, 'Export NDJSON').isDisabled() && await buyer.locator('.reading pre').count() === 1);
  await buyer.unroute(signed);
  await button(buyer, 'Retry').click();
  await buyer.getByText('2 verified readings').waitFor();
  check('readback retry recovers the batch without a payment', await button(buyer, 'Export NDJSON').isEnabled() &&
    await buyer.locator('#balance').innerText() === '946 credits');
}

try {
  const publisher = await connect(0);
  const buyer = await connect(1);
  const observer = await connect(2);
  check('different members share one browser without mixing seats', (await publisher.locator('#profile').getAttribute('title')) === 'Mara' &&
    (await buyer.locator('#profile').getAttribute('title')) === 'Theo');
  const bike = 'Cedar Street bike docks';
  const tide = 'North pier tide watch';
  for (const width of [1440, 1024, 768, 390, 320]) {
    await buyer.setViewportSize({ width, height: 860 });
    check('market fits at width ' + width, await fits(buyer));
  }
  await button(buyer, 'Free').click();
  check('free filter finds only free samples', await buyer.locator('article').count() === 3);
  await buyer.locator('#search-text').fill('tide');
  check('search combines with the active filter', await buyer.locator('article').count() === 1);
  await button(card(buyer, tide), 'Collect free').click();
  await confirm(buyer);
  await button(card(buyer, tide), 'Open update').waitFor();
  check('collecting a free update keeps the balance', await buyer.locator('#balance').innerText() === '1,000 credits');
  await buyer.locator('#search-text').fill('');
  await button(buyer, 'All').click();
  await button(card(buyer, bike), 'Buy for 4 cr').click();
  check('checkout pins the reviewed version and cost', (await modal(buyer).innerText()).includes('Pay 4 credits') &&
    (await modal(buyer).innerText()).includes('1 · 59 bytes'));
  await confirm(buyer);
  await button(card(buyer, bike), 'Open update').click();
  await modal(buyer).locator('pre').waitFor();
  check('the buyer sees the delivered CSV and a verified download', (await modal(buyer).innerText()).includes('Market,4,8') && await fits(buyer));
  const [download] = await Promise.all([buyer.waitForEvent('download'), button(buyer, 'Download update').click()]);
  check('download contains the exact version', readFileSync(await download.path(), 'utf8') === 'station,bikes,empty_docks\nPier,7,3\nMarket,4,8\nOrchard,11,1\n');
  await button(buyer, 'Done').click();
  await follow(buyer, bike, 2);
  const terms = await modal(buyer).innerText();
  check('order shows count, maximum cost and deadline', terms.includes('8 credits') && terms.includes('24 hours'));
  await confirm(buyer);
  await button(buyer, 'Following').click();
  await card(buyer, bike).getByText(/2 left/).waitFor();
  check('no payment at enrollment', await buyer.locator('#balance').innerText() === '996 credits');
  await go(publisher, 'publishing');
  await post(publisher, bike, 'second update');
  await card(buyer, bike).getByText(/1 left/).waitFor();
  check('automatic order arrives without refreshing the buyer', await buyer.locator('#balance').innerText() === '992 credits');
  await button(card(buyer, bike), 'Stop following').click();
  await confirm(buyer);
  await buyer.getByText('No matching orders').waitFor();
  await button(buyer, 'All').click();
  await post(publisher, bike, 'third update');
  await card(buyer, bike).getByText(/v3 ·/).waitFor();
  check('cancellation prevents the next debit', await buyer.locator('#balance').innerText() === '992 credits');
  await button(card(buyer, bike), 'Buy for 4 cr').click();
  await post(publisher, bike, 'fourth update');
  await buyer.locator('#confirm').click();
  await buyer.locator('#error').getByText(/feed changed/).waitFor();
  check('stale review stays open without charging', await buyer.locator('#balance').innerText() === '992 credits');
  await button(buyer, 'Cancel').click();
  await go(buyer, 'inbox');
  await button(buyer, 'Open ' + bike + ' v2').click();
  await modal(buyer).locator('pre').waitFor();
  check('earlier automatic update remains recoverable', await modal(buyer).locator('pre').innerText() === 'second update');
  await button(buyer, 'Done').click();
  await buyer.reload();
  await button(buyer, 'Open ' + bike + ' v2').waitFor();
  check('tab refresh restores only its inbox', await buyer.locator('.row').count() === 3);
  await publisher.setViewportSize({ width: 390, height: 780 });
  await button(publisher, 'Publish a feed').click();
  const direct = 'Glasshouse humidity';
  const fields = modal(publisher);
  await fields.getByLabel('Feed title').fill(direct);
  await fields.getByLabel('Public description').fill('Station A <img src=x onerror=alert(1)>');
  await fields.getByLabel('Audience').selectOption({ label: 'Only Theo' });
  await fields.getByRole('spinbutton').fill('3');
  const local = Buffer.from('room,humidity\r\nEast,55%\r\n');
  await fields.locator('input[type=file]').setInputFiles({ name: 'reading.csv', mimeType: 'text/csv', buffer: local });
  await fields.getByText(local.length + ' / 4,096 bytes').waitFor();
  check('mobile posting requires consent and fits the screen', await fits(publisher) &&
    !(await publisher.locator('#form').evaluate(n => n.checkValidity())));
  await fields.getByRole('checkbox').check();
  await confirm(publisher);
  await card(publisher, direct).waitFor();
  await go(buyer, 'market');
  await card(buyer, direct).waitFor();
  await observer.reload();
  await card(observer, bike).getByText(/v4 ·/).waitFor();
  check('only the named reader sees the new listing and markup remains text',
    await card(observer, direct).count() === 0 && await card(buyer, direct).locator('img').count() === 0);
  await button(card(buyer, direct), 'Buy for 3 cr').click();
  await confirm(buyer);
  await button(card(buyer, direct), 'Open update').click();
  const [file] = await Promise.all([buyer.waitForEvent('download'), button(buyer, 'Download update').click()]);
  check('file import preserves original CRLF bytes', readFileSync(await file.path()).equals(local));
  await button(buyer, 'Done').click();
  await button(card(publisher, direct), 'Close feed').click();
  await confirm(publisher);
  await card(buyer, direct).waitFor({ state: 'hidden' });
  await go(publisher, 'activity');
  check('seller activity reports the exact three receipts', await publisher.locator('.row').count() === 3 &&
    await publisher.locator('#balance').innerText() === '1,011 credits' && await fits(publisher));
  await go(buyer, 'inbox');
  await button(buyer, 'Open ' + direct + ' v1').click();
  await modal(buyer).locator('pre').waitFor();
  check('closing a feed keeps committed copies', (await modal(buyer).innerText()).includes('East,55%'));
  await button(buyer, 'Done').click();
  await go(buyer, 'market');
  await follow(buyer, bike, 2);
  await confirm(buyer);
  await go(publisher, 'publishing');
  await runSource(publisher, bike);
  await card(buyer, bike).getByText(/v6 ·/).waitFor();
  check('automatic purchases of signed lines debit and credit the two members once each',
    await buyer.locator('#balance').innerText() === '981 credits' &&
    await publisher.locator('#balance').innerText() === '1,019 credits');
  await go(buyer, 'inbox');
  await button(buyer, 'Open ' + bike + ' v5').click();
  await modal(buyer).locator('pre').waitFor();
  check('the automatic receipt has the first signed line without the CRLF delimiter',
    await modal(buyer).locator('pre').innerText() === 'Pier,6,4' && await buyer.locator('.row').count() === 6);
  await button(buyer, 'Done').click();
  await sellFile(publisher, buyer, observer);
  await bounty(publisher, buyer, observer);
  await watch(publisher, buyer);
  await button(buyer, 'Member and session').click();
  await confirm(buyer);
  await buyer.locator('#gate').waitFor();
  check('signing out one tab leaves the other member active', await publisher.locator('#desk').isVisible());
  check('no uncaught errors or unexpected console errors', !errors.length);
  console.log('ALL EXCHANGE BROWSER CHECKS PASSED');
} finally {
  await browser.close();
  await market.close();
  store.close();
  rmSync(root, { recursive: true, force: true });
}
