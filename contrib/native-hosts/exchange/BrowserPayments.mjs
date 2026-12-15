// Real browser and operator UI probes. Never contact a wallet service.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadPolicy, openStore } from './store.mjs';
import { serve } from './server.mjs';
import { launchBrowser } from './ProbeBrowser.mjs';
import { verifyReceipt } from './receipts.mjs';

const { default: samples } = await import(pathToFileURL(process.env.WRIT_EXCHANGE_SAMPLES));
const policy = await loadPolicy(process.env.WRIT_EXCHANGE_POLICY);
const root = mkdtempSync(join(tmpdir(), 'writ-browser-payments-'));
const store = openStore(root, policy, { samples });
const market = await serve(store);
const browser = await launchBrowser();
const errors = [], payments = [];
const check = (message, ok) => {
  assert.ok(ok, message);
  console.log('PASS:', message);
};
const button = (page, name) => page.getByRole('button', { name, exact: true });
const dialog = page => page.getByRole('dialog');
const card = (page, title) => page.locator('article').filter({ hasText: title });
const go = (page, route) => page.locator('nav a[href="#' + route + '"]').click();
const click = (page, text) => button(page, text).click();
const fits = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
  [...document.querySelectorAll('article, dialog[open], header, main')].every(n => n.scrollWidth <= n.clientWidth + 1));
async function session(seat, width) {
  const page = await browser.newPage({ viewport: { width, height: 740 } });
  page.setDefaultTimeout(12000);
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', r => { if (r.url().includes('/api/x402/')) payments.push(r.status()); });
  await page.goto(market.links[seat].url);
  await page.locator('article').first().waitFor();
  return page;
}
try {
  const seller = await session(0, 1280), buyer = await session(1, 320);
  const bike = 'Bike station inventory', solar = 'Rooftop solar output';
  const pay = async title => {
    await click(card(buyer, title), 'Other ways to pay');
    await click(dialog(buyer), 'Review payment');
    await dialog(buyer).getByText('Local test wallet').waitFor();
  };
  await pay(bike);
  check('reviewing the exact payment does not sign or deliver',
    await fits(buyer) && (await dialog(buyer).innerText()).includes('1.05 test USD') && !payments.length &&
    store.inbox(2, 20019) === '');
  await buyer.reload();
  await click(card(buyer, bike), 'Finish checkout');
  check('reload discards the temporary signing key but preserves a cancelable ticket',
    (await dialog(buyer).innerText()).includes('key is gone') && !payments.length);
  await click(buyer, 'Cancel checkout');
  await click(buyer, 'Confirm cancellation');
  await pay(bike);
  await click(buyer, 'Sign & pay 1.05');
  await dialog(buyer).locator('pre').waitFor();
  const receipt = await dialog(buyer).innerText();
  check('one explicit signature returns one independently hashed mobile delivery',
    payments.join(',') === '402,200' && receipt.includes('Payment ID') && receipt.includes('Pier,10,yes,no') && await fits(buyer));
  const save = async label => (await Promise.all([buyer.waitForEvent('download'), click(buyer, label)]))[0];
  const statement = await save('Save signed receipt'), item = await save('Download file');
  check('downloaded mobile receipt verifies offline with the delivered file and independent fingerprint',
    /^writ-receipt-\d+\.writ$/.test(statement.suggestedFilename()) && item.suggestedFilename() === 'bike-stations.csv' &&
    !!verifyReceipt(policy.monitor, await statement.path(), await item.path(), store.domain));
  await click(buyer, 'Done');
  await go(buyer, 'activity');
  await buyer.getByText('Test wallet · 98.95 USD').waitFor();
  check('the wallet is separate from credit activity', await fits(buyer) &&
    (await buyer.locator('.metric strong').allTextContents()).join(',') === '1,000,0,0,0');
  await go(seller, 'publishing');
  await click(card(seller, solar), 'Add payment methods');
  await dialog(seller).getByLabel('Also accept').selectOption('invoice');
  await dialog(seller).getByLabel('Price in test USD').fill('0.73');
  await click(dialog(seller), 'Add to listing');
  await card(seller, solar).getByText('Invoice · 0.73 test USD').waitFor();
  await go(buyer, 'market');
  await click(card(buyer, solar), 'Other ways to pay');
  check('the buyer sees only the alternate methods the owner enabled',
    await dialog(buyer).locator('option').count() === 1 && await fits(buyer));
  await click(dialog(buyer), 'Request invoice');
  const [file] = await Promise.all([buyer.waitForEvent('download'), click(buyer, 'Download invoice')]);
  const text = readFileSync(await file.path(), 'utf8');
  const [, id, , , , , , , code] = store.invoices().trimEnd().split('\t');
  check('downloadable invoice identifies exact terms without releasing the sample',
    text.includes('Pilot invoice #' + id) && text.includes('0.73 test USD') && text.includes(code) &&
    text.includes('Buyer\tTheo') && text.includes('Seller\tMara') && !text.includes('kWh') &&
    await fits(buyer) && store.inbox(2, Number(id)) === '');
  await click(buyer, 'Done');
  await go(buyer, 'activity');
  await go(seller, 'activity');
  await click(seller, 'View invoice');
  check('seller sees the same invoice and cannot confirm or cancel it',
    (await dialog(seller).innerText()).includes(code) && await button(seller, 'Cancel invoice').count() === 0);
  await click(seller, 'Done');
  const operator = openStore(root, policy);
  try {
    assert.equal(await operator.confirm(2, id, 1, '73', code, 'synthetic-001'), 'OK');
  } finally { operator.close(); }
  await buyer.locator('.wallet-totals').getByText(/0.73 paid/).waitFor();
  await seller.locator('.wallet-totals').getByText(/0.73 received/).waitFor();
  check('both sides receive confirmation without debiting either balance',
    await buyer.locator('.pending').count() === 0 && await fits(buyer) &&
    (await seller.locator('.wallet-totals').innerText()).includes('101.05 USD') &&
    (await buyer.locator('.wallet-totals').innerText()).includes('98.95 USD'));
  await go(buyer, 'inbox');
  await click(buyer, 'Open ' + solar + ' v1');
  await dialog(buyer).locator('pre').waitFor();
  check('confirmed invoice reaches the buyer inbox', (await dialog(buyer).innerText()).includes('Invoice') && !errors.length);
  await click(buyer, 'Done');
  assert.equal(store.submit(1, { header: '8\tOPEN\tMobility\tAnnual station survey\tBulk sample\t30\t0\tPUBLIC',
    body: '616263' }), 'OK');
  assert.equal(store.submit(1, { header: '9\tPRICE\t10\t1\tboth\t100.00', body: '' }), 'OK');
  await go(buyer, 'market');
  await click(card(buyer, 'Annual station survey'), 'Other ways to pay');
  const short = await button(dialog(buyer), 'Review payment').isDisabled();
  await dialog(buyer).getByLabel('Payment method').selectOption('invoice');
  check('a short test wallet disables signing while leaving the invoice choice available',
    short && await button(dialog(buyer), 'Request invoice').isEnabled() && payments.join(',') === '402,200' &&
    await fits(buyer) && !errors.length);
  console.log('ALL EXCHANGE BROWSER PAYMENT CHECKS PASSED');
} finally {
  await browser.close();
  await market.close();
  store.close();
  rmSync(root, { recursive: true, force: true });
}
