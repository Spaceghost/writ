// Native browser/control-channel probe. Credentials stay in local variables;
// screenshots are captured only after the connection form has been cleared.
import assert from 'node:assert/strict';
import { lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
const [playwrightPath, data, connectionFile, evidence] = process.argv.slice(2);
const { chromium } = await import(pathToFileURL(playwrightPath));
const session = JSON.parse(await readFile(join(data, 'session.json')));
const config = JSON.parse(await readFile(connectionFile));
const browser = await chromium.launch({ headless: true, channel: process.env.WRIT_BROWSER_CHANNEL || undefined });
const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } });
const errors = []; page.on('pageerror', error => errors.push(error.message));
const checks = [];
function check(name, condition = true) { assert(condition, name); checks.push(name); console.log('PASS ' + name); }
try {
  if (process.platform === 'win32') {
    const reviewUrl = new URL(session.url);
    reviewUrl.searchParams.set('onedrive', '');
    await page.goto(reviewUrl.href);
    const review = page.getByRole('dialog', { name: 'Review a move from OneDrive' });
    await review.waitFor();
    check('Windows setup opens the OneDrive review with a separate sign-in action',
      (await review.textContent()).includes('OneDrive keeps syncing as usual') &&
      (await review.locator('#onedrive-sign-in').isVisible() || await review.locator('#onedrive-unavailable').isVisible()) &&
      new URL(page.url()).hash === '');
    check('opening the review does not start sign-in', !await review.locator('#onedrive-status').isVisible());
    const local = review.locator('#onedrive-local');
    await local.waitFor();
    check('review reads the current user’s Windows folder locations',
      (await local.locator('dt').allTextContents()).join(',') === 'Desktop,Documents,Pictures' &&
      (await local.locator('dd').allTextContents()).every(location => location.length > 0));
    check('Windows folder locations require the private app session',
      (await fetch(new URL('/api/windows-folder-locations', session.url))).status === 401);
    const folderScan = page.waitForResponse(response => new URL(response.url()).pathname === '/api/inspect-windows-folders');
    await review.getByRole('button', { name: 'Check sync providers and files' }).click();
    await review.getByText('Windows reported these providers and top-level file attributes. Sync may still be pending.', { exact: true }).waitFor();
    check('the review checks registered providers and local metadata after the explicit action',
      (await folderScan).ok() && (await review.locator('[data-folder-check]:visible').count()) === 3);
    const staleCopy = await page.evaluate(async () => {
      const request = await fetch('/api/create-recovery-copy', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder: 'documents', expectedPath: 'C:\\old-documents-path' })
      });
      return { status: request.status, result: await request.json() };
    });
    check('recovery refuses a changed Windows folder location',
      staleCopy.status === 409 && staleCopy.result.error.includes('folder moved'));
    if (process.env.WRIT_RECOVERY_FIXTURE) {
      const observed = await page.evaluate(() => fetch('/api/windows-folder-locations').then(response => response.json()));
      assert.equal(observed.documents, process.env.WRIT_RECOVERY_FIXTURE, 'copy only the disposable test folder');
      check('the review identifies the disposable Documents folder as outside a recorded sync root',
        (await review.locator('[data-folder-check="documents"]').textContent()).includes('No Cloud Files provider found'));
      const recovered = page.waitForResponse(response => new URL(response.url()).pathname === '/api/create-recovery-copy');
      await review.getByLabel('Back up a folder from this PC').selectOption('documents');
      await review.getByRole('button', { name: 'Create recovery copy', exact: true }).click();
      await review.getByText('Documents recovery copy verified and saved.', { exact: true }).waitFor();
      const reply = await recovered;
      const { name } = await reply.json();
      const copy = join(data, 'Recovery', name, 'files', 'Recovery draft.txt');
      const openCopy = review.getByRole('button', { name: /Open Documents recovery copy/ });
      await openCopy.waitFor();
      check('actual recovery action copies the selected Windows folder and preserves the original',
        reply.ok() &&
        (await readFile(copy, 'utf8')) === (await readFile(join(observed.documents, 'Recovery draft.txt'), 'utf8')));
      const staleComparison = await page.evaluate(async name => {
        const response = await fetch('/api/compare-recovery-copy', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, folder: 'documents', expectedPath: 'C:\\old-documents-path' })
        });
        return { status: response.status, ...await response.json() };
      }, name);
      check('the recovery comparison refuses an old Windows folder location',
        staleComparison.status === 409 && staleComparison.error.includes('folder moved'));
      const copyRow = review.locator('#onedrive-recovery-list li')
        .filter({ has: page.getByRole('button', { name: /Open Documents recovery copy/ }) });
      const compare = copyRow.getByRole('button', { name: /Check changes since the Documents recovery copy/ });
      await compare.click();
      await copyRow.getByText('This copy matches the current Documents folder.', { exact: true }).waitFor();
      check('the review shows the comparison beside the selected recovery copy', await copyRow.getByRole('status').isVisible());
      const original = join(observed.documents, 'Recovery draft.txt');
      const originalBytes = await readFile(original);
      try {
        await writeFile(original, Buffer.alloc(originalBytes.length, 88));
        await compare.click();
        await copyRow.getByText('This copy is out of date (1 changed). Create a new recovery copy.', { exact: true }).waitFor();
        check('the review detects same-length edits to the Windows folder after backup');
        await page.screenshot({ path: join(evidence, 'onedrive-recovery-changes.png'), fullPage: true });
      } finally { await writeFile(original, originalBytes); }
      try {
        await writeFile(copy, Buffer.alloc(originalBytes.length, 89));
        await compare.click();
        await copyRow.getByText('The recovery copy was changed (1 changed). Create a new recovery copy.', { exact: true }).waitFor();
        check('the review distinguishes edits inside the saved recovery copy');
      } finally { await writeFile(copy, originalBytes); }
      await copyRow.getByRole('button', { name: /Restore a file from the Documents recovery copy/ }).click();
      await copyRow.getByLabel('Saved file').selectOption('Recovery draft.txt');
      const restore = copyRow.getByRole('button', { name: 'Restore missing file' });
      const restoreReply = async () => {
        const reply = page.waitForResponse(response => new URL(response.url()).pathname === '/api/restore-recovery-file');
        await restore.click();
        const response = await reply;
        return { status: response.status(), ...await response.json() };
      };
      assert.deepEqual(await restoreReply(), { status: 409, error: 'A file already exists at that location. It was preserved.' });
      await copyRow.getByText('A file already exists at that location. It was preserved.', { exact: true }).waitFor();
      check('the recovery restore preserves an existing file', (await readFile(original)).equals(originalBytes));
      await unlink(original);
      try {
        await writeFile(copy, Buffer.alloc(originalBytes.length, 89));
        assert.deepEqual(await restoreReply(), { status: 409, error: 'The saved file differs from its inventory. Writ couldn’t restore it.' });
        await copyRow.getByText('The saved file differs from its inventory. Writ couldn’t restore it.', { exact: true }).waitFor();
        await assert.rejects(lstat(original), { code: 'ENOENT' });
        check('a changed backup member cannot be restored');
      } finally { await writeFile(copy, originalBytes); }
      assert.deepEqual(await restoreReply(), { status: 200, restored: true });
      await copyRow.getByText('Restored Recovery draft.txt to Documents.', { exact: true }).waitFor();
      check('the disposable Windows Documents folder receives the exact verified bytes',
        (await readFile(original)).equals(originalBytes) && (await readFile(copy)).equals(originalBytes));
      await page.screenshot({ path: join(evidence, 'onedrive-restore.png'), fullPage: true });
      const incomplete = 'OneDrive-pictures-2020-01-01-00-00-00-0000000000';
      await mkdir(join(data, 'Recovery', incomplete, 'files'), { recursive: true });
      await page.keyboard.press('Escape');
      await review.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: 'Review OneDrive', exact: true }).click();
      await openCopy.waitFor();
      await local.waitFor();
      check('reopening the review finds the saved copy and hides interrupted copies',
        (await review.locator('#onedrive-recovery-list li').count()) === 1 &&
        !await review.getByRole('button', { name: /Open Pictures recovery copy/ }).isVisible());
    }
    await page.screenshot({ path: join(evidence, 'onedrive-review.png'), fullPage: true });
    await page.keyboard.press('Escape');
    await review.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Review OneDrive', exact: true }).click();
    await review.waitFor();
    check('the dashboard can reopen the review after Escape');
    // Exercise the signed-in presentation with fixture data. Protocol tests
    // cover the native browser callback and Graph requests separately.
    await page.route('**/api/status', async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), oneDriveReady: true } });
    });
    let requests = 0;
    const rootChoices = { folder: 0, path: ['OneDrive'], parent: null, previous: null, next: null, choices: [
      { folder: 1, name: 'Documents', hasFolders: false }, { folder: 2, name: 'Ideas <draft>', hasFolders: true }
    ] };
    await page.route('**/api/onedrive-review', route => {
      requests++;
      return route.fulfill({ json: { files: 3, folders: 2, moreFolders: false, ownerName: 'Mara <test>', driveType: 'business',
        comparisonKey: 'synthetic-comparison-key', folderOptions: rootChoices,
        topFiles: { count: 2, entries: ['Inbox <draft>.txt', 'Read this.txt'] }, topFolders: [
        { name: 'Documents', count: 1, entries: [{ name: 'Meeting notes.txt', folder: false }] },
        { name: 'Ideas <draft>', count: 0, entries: [] }
      ] } });
    });
    await page.goto(reviewUrl.href);
    const signIn = review.getByRole('button', { name: 'Sign in with Microsoft' });
    await signIn.waitFor();
    check('configured review waits for an explicit Microsoft sign-in', requests === 0);
    await signIn.click();
    await review.getByText('3 files and 2 folders found in the inventory.', { exact: true }).waitFor();
    await local.waitFor();
    check('review shows successful counts and treats folder names as text', requests === 1 &&
      await review.locator('summary').filter({ hasText: 'Ideas <draft>' }).isVisible());
    const topFiles = review.locator('#onedrive-top-files summary');
    await topFiles.press('Enter');
    check('OneDrive review shows the drive owner and opens root names without another request', requests === 1 &&
      await review.getByText('Mara <test> · Work or school OneDrive', { exact: true }).isVisible() &&
      await review.getByText('Inbox <draft>.txt', { exact: true }).isVisible() &&
      await review.getByRole('button', { name: 'Choose a Microsoft account', exact: true }).isVisible());
    const documents = review.locator('summary').filter({ hasText: 'Documents' });
    await documents.focus();
    await documents.press('Enter');
    check('keyboard opens a folder metadata preview without another request',
      await review.getByText('Meeting notes.txt', { exact: true }).isVisible() && requests === 1);
    await page.screenshot({ path: join(evidence, 'onedrive-inventory-fixture.png'), fullPage: true });
    if (process.env.WRIT_RECOVERY_FIXTURE) {
      await page.route('**/api/onedrive-folder-options', route => {
        const input = route.request().postDataJSON();
        assert.deepEqual(input, { cloud: input.cloud, offset: 0, comparisonKey: 'synthetic-comparison-key' });
        assert([0, 2].includes(input.cloud));
        return route.fulfill({ json: input.cloud ? { folder: 2, path: ['OneDrive', 'Ideas <draft>'],
          parent: 0, previous: null, next: null, choices: [{ folder: 3, name: 'Pictures', hasFolders: false }] } : rootChoices });
      });
      await page.route('**/api/onedrive-compare', async route => {
        const input = route.request().postDataJSON();
        assert.deepEqual(input, {
          name: input.name, folder: 'documents', expectedPath: process.env.WRIT_RECOVERY_FIXTURE,
          cloud: 3, comparisonKey: 'synthetic-comparison-key'
        });
        assert.match(input.name, /^OneDrive-documents-/);
        await route.fulfill({ json: { matching: 2, changed: 1, onlyOnPc: 1, onlyInOneDrive: 3 } });
      });
      await review.getByLabel('Recovery copy on this PC').selectOption({ index: 1 });
      const cloudPicker = review.getByLabel('OneDrive folder', { exact: true });
      const open = review.getByRole('button', { name: 'Browse inside' });
      await cloudPicker.selectOption({ label: 'Ideas <draft>' });
      await open.click();
      await review.getByText('OneDrive / Ideas <draft>', { exact: true }).waitFor();
      check('the OneDrive picker shows the exact parent path and can select the opened folder itself',
        await cloudPicker.inputValue() === '2');
      await review.getByRole('button', { name: 'Up one level' }).click();
      await cloudPicker.selectOption({ label: 'Ideas <draft>' });
      await open.click();
      await cloudPicker.selectOption({ label: 'Pictures' });
      await review.getByText('OneDrive / Ideas <draft> / Pictures', { exact: true }).waitFor();
      await review.getByRole('button', { name: 'Compare folders' }).click();
      await review.getByText('2 matching · 1 different · 1 only on this PC · 3 only in OneDrive', { exact: true }).waitFor();
      check('the selected recovery copy and nested cloud folder show the comparison counts');
      await page.screenshot({ path: join(evidence, 'onedrive-comparison-fixture.png'), fullPage: true });
      await page.unroute('**/api/onedrive-compare');
      await page.unroute('**/api/onedrive-folder-options');
    }
    const closed = page.waitForRequest(request => new URL(request.url()).pathname === '/api/onedrive-review-close');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#onedrive-account').textContent &&
      !document.querySelector('#onedrive-top-files ul').childElementCount && !document.querySelector('#onedrive-folders').childElementCount);
    check('closing the OneDrive review removes the drive name and file preview from the page');
    check('closing clears the folder selections and asks the desktop app to discard the session',
      (await closed).postDataJSON().comparisonKey === 'synthetic-comparison-key' &&
      !await review.locator('#onedrive-compare-cloud option').count());
    await page.goto('about:blank');
    await page.unroute('**/api/status');
    await page.unroute('**/api/onedrive-review');
  }
  await page.goto(session.url); await page.locator('#first-connect').waitFor({ state: 'visible' });
  check('normal launch starts in Writ Drive without opening the OneDrive review', !await page.locator('#onedrive-dialog').isVisible());
  check('first run offers to connect storage before showing file actions', !await page.locator('#upload').isVisible());
  await page.screenshot({ path: join(evidence, 'welcome.png'), fullPage: true });
  const prefix = config.prefix + '/browser-' + randomBytes(10).toString('hex');
  async function connect(name, suffix, clearance, first = false) {
    await page.locator(first ? '#first-connect' : '#connect').click();
    for (const [field, value] of Object.entries({ ...config, name, prefix: prefix + '/' + suffix })) {
      const control = page.locator(`#connection-form [name="${field}"]`);
      if (await control.count()) await control.fill(value);
    }
    await page.locator('#connection-form [name=clearance]').selectOption(String(clearance));
    await page.locator('#connection-form [type=submit]').click();
    await page.locator('#connection-dialog').waitFor({ state: 'hidden', timeout: 60000 });
  }
  await connect('Private workspace', 'private', 3, true);
  await connect('Public destination', 'public', 0);
  check('connection form verifies two real storage destinations');
  await page.locator('[data-connection="1"]').click(); await page.locator('#examples').click();
  const openExamples = page.getByRole('button', { name: 'Open Examples', exact: true });
  await openExamples.waitFor({ state: 'visible', timeout: 60000 });
  await page.screenshot({ path: join(evidence, 'folder-browser.png'), fullPage: true });
  let mount, initialOnlineRoot;
  if (process.platform === 'win32') {
    mount = () => page.evaluate(async () => {
      const response = await fetch('/api/online-folder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"open":false}' });
      return { status: response.status, body: await response.json() };
    });
    const { status, body } = await mount();
    initialOnlineRoot = body.root;
    check('Windows dashboard offers an online folder and opens a native projection',
      await page.locator('#online-folder').isVisible() && status === 200 &&
      (await lstat(join(body.root, '1', 'Examples', 'project-notes.txt'))).size > 0);
    const again = await mount();
    check('opening again reuses the same online folder', again.status === 200 && again.body.root === body.root);
  } else check('Linux dashboard leaves the Windows online folder control hidden', !await page.locator('#online-folder').isVisible());
  const price = page.getByRole('dialog', { name: 'Set a price draft' });
  const actionMenu = page.getByRole('menu', { name: 'File and folder actions' });
  const setPrice = actionMenu.getByRole('menuitem', { name: 'Set price…', exact: true });
  const folderActions = page.getByRole('button', { name: 'Actions for Examples', exact: true });
  await folderActions.press('ArrowDown');
  await setPrice.press('ArrowDown');
  const keyboardOpen = await actionMenu.getByRole('menuitem', { name: 'Open folder' }).evaluate(item => item === document.activeElement);
  await page.keyboard.press('Escape');
  check('the row menu supports arrows and Escape returns focus to the trigger', keyboardOpen &&
    await folderActions.evaluate(button => button === document.activeElement && button.getAttribute('aria-expanded') === 'false'));
  const folderDraft = page.waitForResponse(response => new URL(response.url()).pathname === '/api/folder-price-draft');
  await openExamples.click({ button: 'right' });
  await setPrice.click();
  const reviewedFolder = await (await folderDraft).json();
  await price.getByText('2 files in this snapshot', { exact: true }).click();
  check('right-clicking a folder opens a draft for its exact revisions without navigating into it',
    reviewedFolder.members.length === 2 && await page.locator('[data-folder="Examples"]').isVisible() &&
    await price.getByText(/Examples\/project-notes.txt · version/).isVisible());
  await price.getByLabel('Sale format').selectOption('auction');
  await price.getByLabel('Reserve price (USDC)').fill('2.50');
  await price.getByLabel(/Auction duration/).selectOption('72');
  await price.getByRole('button', { name: 'Save draft' }).click();
  await price.waitFor({ state: 'hidden' });
  await openExamples.press('Enter');
  const trail = page.getByRole('navigation', { name: 'Folder path' });
  const fileButton = page.getByRole('button', { name: 'project-notes.txt', exact: true });
  check('keyboard opens a folder with its name and breadcrumb',
    await page.locator('#folder-heading').evaluate(heading => heading.textContent === 'Examples' && heading === document.activeElement) &&
    await trail.locator('[aria-current="location"]').textContent() === 'Examples' && await fileButton.isVisible());
  await trail.getByRole('button', { name: 'Private workspace', exact: true }).click();
  check('breadcrumb returns to the storage root', await openExamples.isVisible() && !await fileButton.isVisible());
  await openExamples.click();
  const fileActions = page.getByRole('button', { name: 'Actions for project-notes.txt', exact: true });
  await fileActions.click();
  await actionMenu.waitFor();
  await page.screenshot({ path: join(evidence, 'file-action-menu.png'), fullPage: true });
  await setPrice.click();
  check('a file row can open its price draft directly without opening the inspector',
    /Examples\/project-notes.txt · version \d+/.test(await price.locator('#price-file').textContent()) &&
    !await page.locator('#inspector').isVisible());
  await price.getByLabel('Price (USDC)').fill('1.05');
  await price.getByRole('button', { name: 'Save draft' }).click();
  await price.waitFor({ state: 'hidden' });
  check('closing a row price draft restores its action button focus',
    await fileActions.evaluate(button => button === document.activeElement));
  await fileButton.focus();
  await fileButton.press('Enter');
  check('keyboard selection keeps file focus and exposes its details', await fileButton.evaluate(button =>
    button === document.activeElement && button.getAttribute('aria-expanded') === 'true'));
  await page.getByRole('button', { name: 'Set price…', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#price-form [name=price]').value === '1.05');
  check('file price draft saves and reloads the exact decimal for the current version');
  await price.getByLabel('Sale format').selectOption('offers');
  await price.getByLabel('Minimum price (USDC)').fill('1.10');
  await price.getByRole('button', { name: 'Save draft' }).click();
  await price.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Set price…', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#price-form [name=price]').value === '1.10');
  check('accept-offers draft reopens with the minimum price and no auction duration',
    await price.getByLabel('Sale format').inputValue() === 'offers' && !await price.getByLabel(/Auction duration/).isVisible());
  await page.screenshot({ path: join(evidence, 'price-draft.png'), fullPage: true });
  await page.keyboard.press('Escape');
  await price.waitFor({ state: 'hidden' });
  const folderPrice = page.getByRole('button', { name: 'Set folder price…', exact: true });
  await folderPrice.click();
  await page.waitForFunction(() => document.querySelector('#price-form [name=price]').value === '2.50');
  await price.getByText('2 files in this snapshot', { exact: true }).click();
  check('folder auction draft reopens with the exact snapshot, reserve and duration',
    await price.getByLabel('Sale format').inputValue() === 'auction' &&
    await price.getByLabel(/Auction duration/).inputValue() === '72' &&
    await price.getByLabel('Reserve price (USDC)').inputValue() === '2.50');
  await page.screenshot({ path: join(evidence, 'folder-price-draft.png'), fullPage: true });
  await page.keyboard.press('Escape');
  await price.waitFor({ state: 'hidden' });
  check('file browsing keeps transfer counters in Activity', !await page.locator('#downloaded').isVisible());
  await page.locator('#copy').click(); await page.locator('#copy-destination').selectOption('2');
  await page.locator('#copy-form [type=submit]').click();
  await page.waitForFunction(() => document.querySelector('#copy-form .form-error').textContent.includes('No file contents were uploaded'));
  check('actual copy control displays a pre-upload policy denial');
  await page.screenshot({ path: join(evidence, 'denied-copy.png'), fullPage: true });
  await page.locator('#copy-dialog [data-close]').click();
  await page.locator('#copy').click(); await page.locator('#copy-destination').selectOption('1');
  await page.locator('#copy-form [type=submit]').click();
  await page.locator('#copy-dialog').waitFor({ state: 'hidden', timeout: 60000 });
  check('same copy control persists an approved destination copy');
  const afterCopy = await page.evaluate(async snapshot => {
    const params = new URLSearchParams({ connection: 1, path: 'Examples' });
    const current = await fetch('/api/folder-price-draft?' + params).then(response => response.json());
    const attempted = await fetch('/api/folder-price-draft', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ connection: 1, path: 'Examples', snapshot, price: '2.60' }) });
    return { current, status: attempted.status, code: (await attempted.json()).code };
  }, reviewedFolder.snapshot);
  check('adding a folder member withdraws the draft from the new snapshot and refuses the old snapshot',
    afterCopy.current.members.length === 3 && afterCopy.current.cents === null && afterCopy.current.mode === 'fixed' &&
    afterCopy.current.snapshot !== reviewedFolder.snapshot && afterCopy.status === 400 && afterCopy.code === 'STALE_PRICE_DRAFT');
  await page.locator('#file-picker').setInputFiles({ name: 'folder-upload.txt', mimeType: 'text/plain', buffer: Buffer.from('Saved in Examples.\n') });
  await page.getByRole('button', { name: 'folder-upload.txt', exact: true }).waitFor();
  const added = await page.evaluate(() => fetch('/api/status').then(response => response.json()));
  check('Add files uploads into the folder currently open', added.files.some(file => file.connection === 1 && file.path === 'Examples/folder-upload.txt'));
  await page.locator('#keep-local').click();
  await page.waitForFunction(() => document.querySelector('#notice').textContent.includes('available in your working folder'));
  const status = await page.evaluate(() => fetch('/api/status').then(r => r.json()));
  const initial = status.files.find(f => f.path === 'Examples/project-notes.txt');
  const local = join(status.folder, '1', 'Examples', 'project-notes.txt');
  await writeFile(local, 'Edited through an ordinary filesystem file.\n');
  let updatedFile;
  for (let attempt = 0; attempt < 120; attempt++) {
    const current = await page.evaluate(() => fetch('/api/status').then(response => response.json()));
    updatedFile = current.files.find(file => file.id === initial.id && file.version > initial.version);
    if (updatedFile) break;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  check('background watcher observes a real desktop file edit and publishes it', !!updatedFile);
  const stalePrice = await page.evaluate(async version => {
    const response = await fetch('/api/price-draft', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version, price: '1.06' }) });
    return { status: response.status, body: await response.json() };
  }, initial.version);
  assert.deepEqual(stalePrice, { status: 400, body: { error: 'STALE_PRICE_DRAFT', code: 'STALE_PRICE_DRAFT' } });
  check('an edit makes the earlier file version ineligible for price drafts');
  await page.locator('#refresh').click();
  if (mount) {
    await page.getByText('Workspace refreshed. Browse online files to open the updated view.').waitFor();
    const updated = await mount();
    check('refresh makes the next Explorer open use the latest workspace snapshot',
      updated.status === 200 && updated.body.root !== initialOnlineRoot);
  }
  await page.locator(`[data-restore="${initial.version}"]`).waitFor({ state: 'visible', timeout: 30000 });
  await page.locator('#tighten').selectOption('2'); await page.locator('#apply-rule').click();
  await page.waitForFunction(() => document.querySelector('#notice').textContent.includes('Restriction added'));
  await page.locator(`[data-restore="${initial.version}"]`).click();
  await page.waitForFunction(() => document.querySelector('#notice').textContent.includes('Historical bytes restored'));
  check('history control restores actual old bytes without dropping newer restrictions', await page.locator('#inspector .badge').first().textContent() === 'Private + region');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: join(evidence, 'files-and-provenance.png'), fullPage: true });
  await page.locator('#copy').click();
  await page.locator('#copy-form [name=path]').fill('Examples/Archive/notes.txt');
  await page.locator('#copy-form [type=submit]').click();
  await page.locator('#copy-dialog').waitFor({ state: 'hidden', timeout: 60000 });
  await page.getByRole('button', { name: 'Open Archive', exact: true }).click();
  check('nested folders show only immediate children and expose the parent breadcrumb',
    await trail.locator('[aria-current="location"]').textContent() === 'Archive' &&
    await trail.getByRole('button', { name: 'Examples', exact: true }).isVisible() &&
    await page.getByRole('button', { name: 'notes.txt', exact: true }).isVisible() && !await fileButton.isVisible());
  await page.locator('#activity-tab').click();
  check('Activity shows transfer totals and announces its active view', await page.locator('#downloaded').isVisible()
    && await page.locator('#activity-tab').getAttribute('aria-current') === 'page');
  check('activity records both denied and verified operations', (await page.locator('#activity').textContent()).includes('denied') && (await page.locator('#activity').textContent()).includes('synced'));
  await page.screenshot({ path: join(evidence, 'activity.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: join(evidence, 'mobile.png'), fullPage: true });
  check('narrow window has no horizontal page overflow', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.locator('[data-connection="1"]').click();
  await openExamples.click();
  check('narrow folder view retains the breadcrumb and stays within the window',
    await trail.isVisible() && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await fileActions.evaluate(button => button.scrollIntoView({ block: 'center' }));
  await fileActions.click();
  await actionMenu.waitFor();
  check('the action button and open menu fit in a 390-pixel window', await actionMenu.evaluate(menu => {
    const box = menu.getBoundingClientRect();
    const list = document.querySelector('.file-list');
    return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight &&
      list.scrollWidth <= list.clientWidth;
  }));
  await page.screenshot({ path: join(evidence, 'file-action-menu-narrow.png') });
  assert(await actionMenu.isVisible(), 'the narrow action menu stays open after the viewport settles');
  await page.keyboard.press('Escape');
  const origin = new URL(session.url).origin;
  check('unauthenticated API calls are refused', (await fetch(origin + '/api/status')).status === 401);
  const token = new URL(session.url).hash.split('=')[1];
  check('cross-origin mutations are refused', (await fetch(origin + '/api/pause', { method: 'POST', headers: { origin: 'https://foreign.example', cookie: `writ=${token}`, 'Content-Type': 'application/json' }, body: '{"paused":true}' })).status === 403);
  const visible = await page.evaluate(() => fetch('/api/status').then(r => r.text()));
  check('control API does not expose storage credentials', !visible.includes(config.secretKey) && !visible.includes(config.accessKey));
  check('no browser runtime errors', errors.length === 0);
  await writeFile(join(evidence, 'browser-check.json'), JSON.stringify({ browser: await browser.version(), checks, errors }, null, 2));
} catch (error) {
  let message = error.stack || String(error);
  // Browser call logs may include the launch URL on navigation failure.
  // Neither that local bearer nor any storage credential belongs in evidence.
  for (const secret of [session.url, new URL(session.url).hash.slice('#token='.length),
    config.accessKey, config.secretKey, config.sessionToken].filter(Boolean))
    message = message.replaceAll(secret, '[redacted]');
  process.stderr.write(message + '\n'); process.exitCode = 1;
} finally { await browser.close(); }
