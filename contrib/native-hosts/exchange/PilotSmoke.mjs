// Follow docs/EXCHANGE-PILOT.md against the extracted application. Keep the
// four single-use invites in one browser and the operator outside the UI.
import assert from 'node:assert/strict';
import { launchBrowser } from './ProbeBrowser.mjs';
import { card, click, go, modal, confirm, workspace } from './ProbePackage.mjs';

const { run, report, launch, save, data, dispose } = workspace(process.argv[2]);
const bike = 'Bike station inventory', docks = 'Cedar Street bike docks';
let browser;
try {
  const { stop, local: invites } = await launch('--demo');
  assert.equal(invites?.length, 4);
  assert.equal(report().credits_reserved, '28');
  const issuer = run('--data', data, '--fingerprint');
  browser = await launchBrowser();
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  context.setDefaultTimeout(15000);
  const errors = [];
  const [mara, theo, inez, sol] = await Promise.all(invites.map(async url => {
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(url).catch(() => { throw Error('Cannot open pilot invitation.'); });
    await page.locator('article').first().waitFor();
    return page;
  }));
  await click(card(theo, bike), 'Buy for 12 cr');
  await confirm(theo);
  await go(theo, 'inbox');
  await click(theo, 'Open ' + bike + ' v1');
  await modal(theo).getByText(/Pier,10,yes,no/).waitFor();
  await click(theo, 'Done');
  console.log('PASS: Theo opens the 12-credit Drive revision in Inbox');

  await go(inez, 'bounties');
  await click(inez, 'Mine');
  await click(card(inez, 'Where can I park a bike?'), 'Review 1 reply');
  await modal(inez).getByText(bike).click();
  await confirm(inez);
  assert.equal(await inez.locator('#balance').innerText(), '988 credits');
  console.log('PASS: Inez awards the bounty and recovers 8 unused credits');

  await go(theo, 'market');
  await click(card(theo, docks), 'Follow');
  await modal(theo).getByRole('spinbutton').fill('2');
  await confirm(theo);
  await go(theo, 'inbox');
  await theo.getByLabel('Inbox view').selectOption('6');
  await theo.getByText(/Waiting for your first delivery/).waitFor();
  assert.equal(await theo.locator('#balance').innerText(), '988 credits');
  await go(mara, 'publishing');
  for (const row of ['Pier,5,5', 'Pier,6,4', 'Pier,4,6']) {
    await click(card(mara, docks), 'Post update');
    await modal(mara).getByLabel('New update').fill(row);
    await modal(mara).getByRole('checkbox').check();
    await confirm(mara);
  }
  await theo.getByText('2 verified readings').waitFor();
  assert.deepEqual(await theo.locator('.reading pre').allTextContents(), ['Pier,6,4', 'Pier,5,5']);
  assert.equal(await theo.locator('#balance').innerText(), '980 credits');
  const history = await save(theo, 'Export NDJSON');
  console.log('PASS: two of three new readings cost Theo 8 credits in total');

  await sol.setViewportSize({ width: 390, height: 844 });
  await click(card(sol, bike), 'Other ways to pay');
  await click(sol, 'Review payment');
  await click(sol, 'Sign & pay 1.05');
  await modal(sol).locator('pre').waitFor();
  const receipt = await save(sol, 'Save signed receipt'), item = await save(sol, 'Download file');
  await click(sol, 'Done');
  await go(sol, 'activity');
  await sol.getByText('Test wallet · 98.95 USD').waitFor();
  await go(mara, 'activity');
  await mara.getByText('Test wallet · 101.05 USD').waitFor();
  assert.equal(await mara.locator('#balance').innerText(), '1,032 credits');
  assert.deepEqual(errors, []);
  console.log('PASS: Sol signs on a mobile viewport and Mara sees both balances');

  const end = report();
  const expected = { paying_buyers: 3, repeat_paying_buyers: 1, earning_sellers: 1, paid_deliveries: 5,
    automatic_deliveries: 2, file_deliveries: 3, bounties_awarded: 1, credits_traded: 32,
    x402_cents_traded: 105, invoice_cents_confirmed: 0, credits_available: 3992, credits_reserved: 8 };
  for (const [key, value] of Object.entries(expected)) assert.equal(end[key], String(value), key);
  console.log('PASS: five deliveries reconcile with the private operator summary');
  await stop();
  assert.deepEqual(report(), end);
  assert.ok(run('--check-history', history, '--issuer', issuer).includes('in this file: 2'));
  assert.ok(run('--check-receipt', receipt, '--item', item, '--issuer', issuer).includes('Verified signed receipt and matching bytes.'));
  console.log('PASS: both downloaded artifacts verify after shutdown and the report is unchanged');
  console.log('ALL PACKAGED PILOT CHECKS PASSED');
} finally {
  await browser?.close();
  await dispose();
}
