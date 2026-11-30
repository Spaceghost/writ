import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { authorizeOneDrive } from './onedrive-auth.mjs';
import { OneDriveGraph, reviewFolderOptions } from './onedrive.mjs';

const fixtureClient = '01234567-89ab-cdef-0123-456789abcdef';
const fixtureToken = 'synthetic-graph-token';
const tokenProvider = () => fixtureToken;
const base = 'https://graph.microsoft.com/v1.0/drives/b!Fixture';
const firstPage = base + '/root/delta';
const secondPage = base + "/delta(token='encoded%2Fcontinuation')";
const later = base + '/root/delta?token=fixture-cursor';

test('desktop sign-in binds the callback and exchanges only the matching PKCE code', async () => {
  let authorization;
  const token = await authorizeOneDrive(fixtureClient, async url => {
    authorization = new URL(url);
    assert.equal(authorization.origin, 'https://login.microsoftonline.com');
    assert.equal(authorization.searchParams.get('scope'), 'https://graph.microsoft.com/Files.Read');
    assert.equal(authorization.searchParams.get('prompt'), 'select_account');
    assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
    const callback = new URL(authorization.searchParams.get('redirect_uri'));
    assert.equal(callback.hostname, 'localhost');
    assert.equal(callback.pathname, '/onedrive/callback');
    callback.searchParams.set('code', 'synthetic-code');
    callback.searchParams.set('state', 'wrong-callback');
    assert.equal((await fetch(callback)).status, 400);
    callback.searchParams.set('state', authorization.searchParams.get('state'));
    const reply = await fetch(callback);
    assert.equal(reply.status, 200);
    assert.equal(reply.headers.get('cache-control'), 'no-store');
    assert(!((await reply.text()).includes('synthetic-code')));
    assert.equal((await fetch(callback)).status, 400);
  }, { request: async (url, options) => {
    assert.equal(url.href, 'https://login.microsoftonline.com/common/oauth2/v2.0/token');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.body.get('code'), 'synthetic-code');
    assert.equal(options.body.get('redirect_uri'), authorization.searchParams.get('redirect_uri'));
    assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'),
      authorization.searchParams.get('code_challenge'));
    assert(!options.body.has('client_secret'));
    return Response.json({ access_token: fixtureToken, token_type: 'Bearer', scope: 'Files.Read' });
  }});
  assert.equal(token, fixtureToken);
});

test('the write probe asks for separate consent and refuses a read-only grant', async () => {
  for (const granted of ['Files.Read', 'Files.ReadWrite']) {
    const signIn = authorizeOneDrive(fixtureClient, async url => {
      const browser = new URL(url);
      assert.equal(browser.searchParams.get('scope'), 'https://graph.microsoft.com/Files.ReadWrite');
      const callback = new URL(browser.searchParams.get('redirect_uri'));
      callback.searchParams.set('code', 'synthetic-code');
      callback.searchParams.set('state', browser.searchParams.get('state'));
      assert.equal((await fetch(callback)).status, 200);
    }, { write: true, request: async (_url, options) => {
      assert.equal(options.body.get('scope'), 'https://graph.microsoft.com/Files.ReadWrite');
      return Response.json({ access_token: fixtureToken, token_type: 'Bearer', scope: granted });
    } });
    if (granted === 'Files.ReadWrite') assert.equal(await signIn, fixtureToken);
    else await assert.rejects(signIn, { code: 'GRAPH_SIGN_IN_EXCHANGE_FAILED' });
  }
});

test('a cancelled or expired sign-in has no token exchange', async () => {
  const forbidden = async () => { assert.fail('unexpected token exchange'); };
  await assert.rejects(authorizeOneDrive(fixtureClient, async url => {
    const authorize = new URL(url);
    const callback = new URL(authorize.searchParams.get('redirect_uri'));
    callback.searchParams.set('error', 'access_denied');
    callback.searchParams.set('state', authorize.searchParams.get('state'));
    assert.equal((await fetch(callback)).status, 200);
  }, { request: forbidden }), { code: 'GRAPH_SIGN_IN_NOT_COMPLETED' });
  await assert.rejects(authorizeOneDrive(fixtureClient, () => {}, { request: forbidden, timeout: 25 }),
    { code: 'GRAPH_SIGN_IN_NOT_COMPLETED' });
  const controller = new AbortController();
  let callback;
  await assert.rejects(authorizeOneDrive(fixtureClient, url => {
    callback = new URL(new URL(url).searchParams.get('redirect_uri'));
    controller.abort();
  }, { request: forbidden, signal: controller.signal }), { code: 'GRAPH_SIGN_IN_NOT_COMPLETED' });
  await assert.rejects(fetch(callback));
});

test('drive discovery and a complete delta expose only bounded observations and the final cursor', async () => {
  const requests = [];
  const client = new OneDriveGraph(tokenProvider, async (url, options) => {
    requests.push(url.href);
    assert.equal(options.headers.Authorization, 'Bearer ' + fixtureToken);
    assert.equal(options.redirect, 'manual');
    if (url.pathname === '/v1.0/me/drive') return Response.json({ id: 'b!Fixture', name: 'Fixture', driveType: 'personal' });
    if (url.href === secondPage) return Response.json({
      value: [{ id: 'file2', deleted: {} }], '@odata.deltaLink': later
    });
    assert.equal(url.href.split('?')[0], firstPage);
    return Response.json({
      value: [
        { id: 'file1', name: 'Notes.txt', size: 12, eTag: 'fixture-version', file: {},
          '@microsoft.graph.downloadUrl': 'https://fixture.1drv.com/private' }
      ], '@odata.nextLink': secondPage
    });
  });
  const drive = await client.drive();
  const batch = await client.delta(drive.id);
  assert.deepEqual(batch.observations.map(item => [item.id, item.deleted]), [['file1', false], ['file2', true]]);
  assert.equal(batch.observations[0].revision, 'fixture-version');
  assert(!JSON.stringify(batch).includes('fixture.1drv.com'));
  assert.equal(batch.cursor, later);
  assert.equal(requests.length, 3);
  assert(requests.every(url => !url.endsWith('/content')));
});

test('foreign, cross-drive, repeated and expired continuations cannot commit a batch', async () => {
  for (const next of ['https://foreign.example/v1.0/drives/b!Fixture/root/delta',
    'https://graph.microsoft.com/v1.0/drives/b!Other/root/delta']) {
    let requests = 0;
    const client = new OneDriveGraph(tokenProvider, async () => {
      ++requests;
      return Response.json({ value: [{ id: 'file1' }], '@odata.nextLink': next });
    });
    await assert.rejects(client.delta('b!Fixture'), { code: 'GRAPH_UNTRUSTED_CONTINUATION' });
    assert.equal(requests, 1);
  }
  const repeating = new OneDriveGraph(tokenProvider,
    async url => Response.json({ value: [], '@odata.nextLink': url.href }));
  await assert.rejects(repeating.delta('b!Fixture'), { code: 'GRAPH_REPEATED_CONTINUATION' });
  const expired = new OneDriveGraph(tokenProvider, async () => new Response(null, { status: 410 }));
  await assert.rejects(expired.delta('b!Fixture', later), { code: 'GRAPH_RESYNC_REQUIRED' });
  const incomplete = new OneDriveGraph(tokenProvider, async () => Response.json({ value: [{ id: 'file1' }] }));
  await assert.rejects(incomplete.delta('b!Fixture'), { code: 'GRAPH_INCOMPLETE_INVENTORY' });
});

test('review shows surviving names from the selected drive without making content requests', async () => {
  const folder = (id, name, parent = 'root', driveId = 'b!Fixture') =>
    ({ id, name, folder: {}, parentReference: { id: parent, driveId } });
  const file = (id, name, parent = 'docs', driveId = 'b!Fixture') =>
    ({ id, name, file: {}, parentReference: { id: parent, driveId } });
  const requests = [];
  const client = new OneDriveGraph(tokenProvider, async url => {
    requests.push(url.pathname);
    if (url.pathname === '/v1.0/me/drive') {
      assert.match(url.searchParams.get('$select'), /\bowner\b/);
      return Response.json({ id: 'b!Fixture', driveType: 'personal', owner: { user: { id: 'private-account-id', displayName: 'Mara <test>' } } });
    }
    if (url.pathname === '/v1.0/drives/b!Fixture/root') return Response.json({ id: 'root', folder: {} });
    if (url.href === secondPage) return Response.json({
      value: [folder('docs', 'Documents'), { id: 'gone', deleted: {} }, { id: 'removed-file', deleted: {} }],
      '@odata.deltaLink': later
    });
    assert.equal(url.href.split('?')[0], firstPage);
    return Response.json({
      value: [folder('docs', 'Old name'), folder('gone', 'Removed'), folder('nested', 'Nested', 'docs'),
        folder('foreign', 'Other drive', 'root', 'b!Another'), file('file1', 'Notes.txt'),
        file('removed-file', 'Removed.txt', 'root'), file('inside-nested', 'Deeper.txt', 'nested'), file('root-file', 'Inbox.txt', 'root'),
        file('foreign-file', 'Other.txt', 'docs', 'b!Another')],
      '@odata.nextLink': secondPage
    });
  });
  assert.deepEqual(await client.review(), {
    files: 3, folders: 2, moreFolders: false, driveType: 'personal', ownerName: 'Mara <test>',
    topFiles: { count: 1, entries: ['Inbox.txt'] }, topFolders: [{
      name: 'Documents', count: 2, entries: [{ name: 'Nested', folder: true }, { name: 'Notes.txt', folder: false }]
    }]
  });
  assert.equal(requests.length, 4);
});

test('root and folder previews keep their counts and send bounded lists of names', async () => {
  const folders = Array.from({ length: 101 }, (_, index) => ({
    id: 'folder' + index, name: 'Folder ' + String(index).padStart(3, '0'),
    folder: {}, parentReference: { id: 'root' }
  }));
  const files = Array.from({ length: 21 }, (_, index) => ({
    id: 'file' + index, name: 'File ' + String(index).padStart(3, '0'),
    file: {}, parentReference: { id: 'folder0' }
  }));
  const topFiles = files.map(item => ({ ...item, id: 'top-' + item.id, parentReference: { id: 'root' } }));
  const client = new OneDriveGraph(tokenProvider, async url => {
    if (url.pathname === '/v1.0/me/drive') return Response.json({ id: 'b!Fixture' });
    if (url.pathname === '/v1.0/drives/b!Fixture/root') return Response.json({ id: 'root', folder: {} });
    assert.equal(url.href.split('?')[0], firstPage);
    return Response.json({ value: [...folders, ...files, ...topFiles], '@odata.deltaLink': later });
  });
  const snapshot = await client.reviewSnapshot();
  const { summary } = snapshot;
  assert.equal(summary.topFolders.length, 100);
  assert.equal(summary.moreFolders, true);
  assert.equal(summary.folders, 101);
  assert.equal(summary.files, 42);
  assert.equal(summary.topFiles.count, 21);
  assert.equal(summary.topFiles.entries.length, 20);
  assert.equal(summary.topFolders[0].count, 21);
  assert.equal(summary.topFolders[0].entries.length, 20);
  const first = reviewFolderOptions(snapshot, 0);
  assert.equal(first.choices.length, 100);
  assert.equal(first.next, 100);
  const last = reviewFolderOptions(snapshot, 0, first.next);
  assert.equal(last.choices.length, 1);
  assert.equal(last.choices[0].name, 'Folder 100');
  assert.equal(last.previous, 0);
  assert.equal(last.next, null);
  assert.throws(() => reviewFolderOptions(snapshot, 0, 200), { code: 'GRAPH_FOLDER_COMPARISON_UNAVAILABLE' });
});

const currentPath = '/v1.0/drives/b!Fixture/items/file1';
const currentRevision = '"fixture,4"';

function comparisonFixture(extra = [], changes = [], overrides = {}) {
  const location = id => ({ id, driveId: 'b!Fixture' });
  const members = [
    { id: 'saved', name: 'Documents', folder: {}, parentReference: location('root') },
    { id: 'other', name: 'Other folder', folder: {}, parentReference: location('root') },
    { id: 'empty', name: 'Empty', folder: {}, parentReference: location('saved') },
    { id: 'samesize', name: 'Same size.txt', file: {}, parentReference: location('saved'), size: 4, eTag: currentRevision },
    { id: 'equal', name: 'Exact.txt', file: {}, parentReference: location('saved'), size: 4, eTag: currentRevision },
    { id: 'cloud', name: 'Cloud only.txt', file: {}, parentReference: location('saved'), size: 6, eTag: currentRevision },
    { id: 'size', name: 'Other size.txt', file: {}, parentReference: location('saved'), size: 5, eTag: currentRevision },
    { id: 'outside', name: 'Exact.txt', file: {}, parentReference: location('other'), size: 4, eTag: currentRevision },
    ...extra
  ];
  const downloads = [];
  const graph = new OneDriveGraph(tokenProvider, async (url, options) => {
    if (url.hostname === 'fixture.1drv.com') {
      assert.equal(options.headers.Authorization, undefined);
      assert.match(url.pathname, /^\/(?:equal|samesize)$/);
      downloads.push(url.pathname);
      return new Response('data');
    }
    assert.equal(options.headers.Authorization, 'Bearer ' + fixtureToken);
    if (url.pathname === '/v1.0/me/drive') return Response.json({ id: 'b!Fixture' });
    if (url.pathname === '/v1.0/drives/b!Fixture/root') return Response.json({ id: 'root', folder: {} });
    if (url.href === later) return Response.json({ value: changes, '@odata.deltaLink': later });
    if (url.href.split('?')[0] === firstPage) return Response.json({ value: members, '@odata.deltaLink': later });
    const [, id, content] = /\/items\/(samesize|equal)(\/content)?$/.exec(url.pathname) ?? [];
    assert(id, url.pathname);
    if (content) {
      assert.equal(options.headers['If-None-Match'], currentRevision);
      return new Response(null, { status: overrides.contentStatus ?? 304 });
    }
    return Response.json({ ...members.findLast(member => member.id === id), ...overrides.metadata,
      '@microsoft.graph.downloadUrl': 'https://fixture.1drv.com/' + id });
  });
  return { graph, downloads };
}

const fixtureEntry = (text) => ({
  folder: false, size: text.length, sha256: createHash('sha256').update(text).digest('hex')
});

test('folder comparison checks exact scoped paths and file bytes, including same-length edits', async () => {
  const { graph, downloads } = comparisonFixture();
  const snapshot = await graph.reviewSnapshot();
  assert(!JSON.stringify(snapshot.summary).includes('fixture-cursor'));
  assert.deepEqual(downloads, []);
  const local = new Map([
    ['Empty', { folder: true }], ['Exact.txt', fixtureEntry('data')], ['Same size.txt', fixtureEntry('edit')],
    ['Other size.txt', fixtureEntry('different')], ['Local only.txt', fixtureEntry('local')]
  ]);
  assert.deepEqual(await graph.compareFolder(snapshot, 1, local),
    { matching: 2, changed: 2, onlyOnPc: 1, onlyInOneDrive: 1 });
  assert.deepEqual(downloads, ['/equal', '/samesize']);
  await assert.rejects(graph.compareFolder(snapshot, 0, local), { code: 'GRAPH_FOLDER_COMPARISON_UNAVAILABLE' });
});

test('nested browsing and comparison bind an exact reviewed branch without exposing provider identities', async () => {
  const location = id => ({ id, driveId: 'b!Fixture' });
  const folder = (id, name, parent) => ({ id, name, parentReference: location(parent), folder: {} });
  const { graph, downloads } = comparisonFixture([
    folder('old', 'OldDrive', 'root'), folder('pics', 'Pictures', 'old'), folder('otherPics', 'Pictures', 'other'),
    { ...folder('shortcut', 'Remote shortcut', 'old'), remoteItem: {} },
    { ...folder('foreign', 'Foreign folder', 'old'), parentReference: { id: 'old', driveId: 'b!Other' } },
    folder('duplicate', 'Duplicate', 'old'), folder('duplicate2', 'Duplicate', 'old'),
    { id: 'equal', name: 'Exact.txt', file: {}, parentReference: location('pics'), size: 4, eTag: currentRevision }
  ]);
  const snapshot = await graph.reviewSnapshot();
  const root = reviewFolderOptions(snapshot, 0);
  const old = root.choices.find(choice => choice.name === 'OldDrive');
  const inside = reviewFolderOptions(snapshot, old.folder);
  assert.deepEqual(inside.path, ['OneDrive', 'OldDrive']);
  assert.equal(inside.parent, 0);
  assert.deepEqual(inside.choices.map(choice => choice.name), ['Pictures']);
  const [pictures] = inside.choices;
  assert.deepEqual(reviewFolderOptions(snapshot, pictures.folder).path, ['OneDrive', 'OldDrive', 'Pictures']);
  assert.doesNotMatch(JSON.stringify(inside), /fixture-cursor|b!Fixture|otherPics/);
  assert.deepEqual(downloads, []);
  assert.deepEqual(await graph.compareFolder(snapshot, pictures.folder, new Map([['Exact.txt', fixtureEntry('data')]])),
    { matching: 1, changed: 0, onlyOnPc: 0, onlyInOneDrive: 0 });
  assert.deepEqual(downloads, ['/equal']);
});

test('folder comparison reports no result if a revision or delta cursor no longer confirms the review', async () => {
  const local = new Map([['Exact.txt', fixtureEntry('data')]]);
  for (const [changes, overrides, code] of [
    [[{ id: 'equal', deleted: {} }], {}, 'GRAPH_FOLDER_COMPARISON_STALE'],
    [[], { contentStatus: 200 }, 'GRAPH_REVISION_UNCONFIRMED'],
    [[], { metadata: { parentReference: { id: 'other', driveId: 'b!Fixture' } } }, 'GRAPH_UPLOAD_UNCONFIRMED']
  ]) {
    const { graph } = comparisonFixture([], changes, overrides);
    await assert.rejects(graph.compareFolder(await graph.reviewSnapshot(), 1, local), { code });
  }
});

test('folder comparison refuses shortcuts, duplicate paths and oversized downloads before reading content', async () => {
  const member = { id: 'extra', name: 'Extra.txt', file: {}, parentReference: { id: 'saved' }, eTag: currentRevision };
  for (const [extra, size, code] of [
    [{ ...member, remoteItem: {} }, 0, 'GRAPH_FOLDER_COMPARISON_UNAVAILABLE'],
    [{ ...member, name: 'Exact.txt' }, 0, 'GRAPH_FOLDER_COMPARISON_UNAVAILABLE'],
    [{ ...member, size: 67108865 }, 67108865, 'GRAPH_FOLDER_COMPARISON_LIMIT']
  ]) {
    const { graph, downloads } = comparisonFixture([extra]);
    const local = new Map([[extra.name, { ...fixtureEntry(''), size }]]);
    await assert.rejects(graph.compareFolder(await graph.reviewSnapshot(), 1, local), { code });
    assert.deepEqual(downloads, []);
  }
});
const signedCurrent = 'https://fixture.1drv.com/get?ticket=temporary';
const signedUpload = 'https://fixture.up.1drv.com/up/sample?ticket=synthetic';
const copyName = 'Draft – copy.txt';
const copyLocation = { driveId: 'b!Fixture', id: 'parent' };
const copyPath = '/v1.0/drives/b!Fixture/items/parent:/' + encodeURIComponent(copyName) + ':/createUploadSession';
function currentMetadata(additions = {}) {
  return Response.json({
    id: 'file1', eTag: currentRevision, size: 3, file: {}, parentReference: { driveId: 'b!Fixture' },
    '@microsoft.graph.downloadUrl': signedCurrent, ...additions
  });
}

function createdCopy(size) {
  return Response.json({ id: 'file1', eTag: currentRevision, size, file: {} }, { status: 201 });
}

test('new-file upload fails on conflicts, sends ordered ranges and verifies the exact resulting file', async () => {
  const fragment = 10 * 1024 * 1024;
  const payload = Buffer.alloc(fragment + 3, 97);
  const expected = Buffer.from(payload);
  let tokens = 0, requests = 0;
  const client = new OneDriveGraph(() => { tokens++; return fixtureToken; }, async (url, options) => {
    requests++;
    assert.equal(options.redirect, 'manual');
    assert.equal(options.cache, 'no-store');
    if (requests === 1) {
      assert.equal(url.origin, 'https://graph.microsoft.com');
      assert.equal(url.pathname, copyPath);
      assert.equal(options.method, 'POST');
      assert.equal(options.headers.Authorization, 'Bearer ' + fixtureToken);
      assert.deepEqual(JSON.parse(options.body), { item: { name: copyName, '@microsoft.graph.conflictBehavior': 'fail' } });
      payload.fill(98); // The retryable caller's local buffer can change independently.
      return Response.json({ uploadUrl: signedUpload });
    }
    if (requests === 2 || requests === 3) {
      const first = requests === 2 ? 0 : fragment, next = requests === 2 ? fragment : expected.length;
      assert.equal(url.href, signedUpload);
      assert.equal(options.method, 'PUT');
      assert.deepEqual(options.headers, {
        'Content-Length': String(next - first), 'Content-Range': `bytes ${first}-${next - 1}/${expected.length}`
      });
      assert(options.body.equals(expected.subarray(first, next)));
      return requests === 2 ? Response.json({ nextExpectedRanges: [fragment + '-'] }, { status: 202 }) : createdCopy(expected.length);
    }
    if (requests === 4) {
      assert.equal(url.pathname, currentPath);
      assert.equal(options.headers.Authorization, 'Bearer ' + fixtureToken);
      return currentMetadata({ size: expected.length, name: copyName, parentReference: copyLocation });
    }
    if (requests === 5) {
      assert.equal(url.href, signedCurrent);
      assert.deepEqual(options.headers, {});
      return new Response(expected);
    }
    assert.equal(url.pathname, currentPath + '/content');
    assert.deepEqual(options.headers, { Authorization: 'Bearer ' + fixtureToken, 'If-None-Match': currentRevision });
    return new Response(null, { status: 304 });
  });
  assert.deepEqual(await client.saveNewFile('b!Fixture', 'parent', copyName, payload), {
    drive: 'b!Fixture', parent: 'parent', name: copyName, item: 'file1', revision: currentRevision,
    size: expected.length, sha256: createHash('sha256').update(expected).digest('hex')
  });
  assert.equal(requests, 6);
  assert.equal(tokens, 1);
});

test('a conflict at session creation or the final upload preserves the local bytes without retrying', async () => {
  for (const [stage, expectedStatus] of [[1, 412], [2, 409]]) {
    const local = Buffer.from('abc');
    let requests = 0;
    const client = new OneDriveGraph(tokenProvider, async () => ++requests === stage
      ? new Response(null, { status: expectedStatus }) : Response.json({ uploadUrl: signedUpload }));
    await assert.rejects(client.saveNewFile('b!Fixture', 'parent', copyName, local),
      { code: 'GRAPH_UPLOAD_CONFLICT', status: expectedStatus });
    assert.equal(requests, stage);
    assert.equal(local.toString(), 'abc');
  }
});

test('unsupported new-file names and lengths cannot start an upload', async () => {
  const client = new OneDriveGraph(tokenProvider, async () => { assert.fail('unvalidated input reached Graph'); });
  for (const name of ['../other.txt', 'folder\\file.txt', 'saved.txt ', '\ud800'])
    await assert.rejects(client.saveNewFile('b!Fixture', 'parent', name, Buffer.from('abc')), { code: 'GRAPH_INVALID_FILE_NAME' });
  await assert.rejects(client.saveNewFile('b!Fixture', 'parent', copyName, Buffer.alloc(0)), { code: 'GRAPH_INVALID_UPLOAD_LENGTH' });
});
test('an untrusted upload URL never receives file bytes', async () => {
  for (const uploadUrl of ['https://fixture.1drv.com.example.test/up/private', 'http://fixture.1drv.com/up/private',
    'https://user@fixture.1drv.com/up/private', 'https://fixture.1drv.com:444/up/private']) {
    let requests = 0;
    const client = new OneDriveGraph(tokenProvider, async () => { requests++; return Response.json({ uploadUrl }); });
    await assert.rejects(client.saveNewFile('b!Fixture', 'parent', copyName, Buffer.from('abc')), { code: 'GRAPH_UNTRUSTED_UPLOAD' });
    assert.equal(requests, 1);
  }
});

test('a skipped range or a lost upload response stays unconfirmed without another write', async () => {
  for (const mode of ['unexpected range', 'transport lost', 'replacement status']) {
    let requests = 0;
    const client = new OneDriveGraph(tokenProvider, async () => {
      if (++requests === 1) return Response.json({ uploadUrl: signedUpload });
      if (mode === 'unexpected range') return Response.json({ nextExpectedRanges: ['1-'] }, { status: 202 });
      if (mode === 'replacement status') return Response.json({ id: 'file1', file: {} });
      throw Error('synthetic response loss');
    });
    const bytes = mode === 'unexpected range' ? Buffer.alloc(10 * 1024 * 1024 + 1) : Buffer.from('abc');
    await assert.rejects(client.saveNewFile('b!Fixture', 'parent', copyName, bytes), { code: 'GRAPH_UPLOAD_UNCONFIRMED' });
    assert.equal(requests, 2);
  }
});

test('a completed new upload needs exact name, parent, revision and byte readback', async () => {
  for (const [metadata, download, fence, expectedRequests] of [
    [{ name: 'Renamed.txt' }, 'abc', 304, 3],
    [{ parentReference: { ...copyLocation, id: 'other' } }, 'abc', 304, 3],
    [{ eTag: '"later,5"' }, 'abc', 304, 3],
    [{}, 'xyz', 304, 5],
    [{}, 'abc', 200, 5]
  ]) {
    let requests = 0;
    const client = new OneDriveGraph(tokenProvider, async () => {
      switch (++requests) {
        case 1: return Response.json({ uploadUrl: signedUpload });
        case 2: return createdCopy(3);
        case 3: return currentMetadata({ name: copyName, parentReference: copyLocation, ...metadata });
        case 4: return new Response(download);
        default: return new Response(null, { status: fence });
      }
    });
    await assert.rejects(client.saveNewFile('b!Fixture', 'parent', copyName, Buffer.from('abc')), { code: 'GRAPH_UPLOAD_UNCONFIRMED' });
    assert.equal(requests, expectedRequests);
  }
});

test('current bytes are private until the exact Graph revision is observed again', async () => {
  let requests = 0, tokens = 0;
  const client = new OneDriveGraph(() => { tokens++; return fixtureToken; }, async (url, options) => {
    requests++;
    assert.equal(options.cache, 'no-store');
    if (requests === 1) {
      assert.equal(url.pathname, currentPath);
      assert.equal(options.headers.Authorization, 'Bearer ' + fixtureToken);
      return currentMetadata();
    }
    if (requests === 2) {
      assert.equal(url.href, signedCurrent);
      assert.deepEqual(options.headers, {});
      return new Response('abc');
    }
    assert.equal(url.pathname, currentPath + '/content');
    assert.equal(options.headers['If-None-Match'], currentRevision);
    assert.equal(options.headers.Authorization, 'Bearer ' + fixtureToken);
    return new Response(null, { status: 304 });
  });
  const result = await client.currentCandidate('b!Fixture', 'file1', currentRevision, 3);
  assert.deepEqual(result, {
    drive: 'b!Fixture', item: 'file1', revision: currentRevision, bytes: Buffer.from('abc'),
    sha256: createHash('sha256').update('abc').digest('hex')
  });
  assert.equal(requests, 3);
  assert.equal(tokens, 1);
});

test('a changed revision, foreign identity or unsafe URL cannot start a current download', async () => {
  for (const [metadata, code] of [
    [{ eTag: '"fixture,5"' }, 'GRAPH_REVISION_CHANGED'],
    [{ id: 'file2' }, 'GRAPH_REVISION_CHANGED'],
    [{ parentReference: { driveId: 'b!Another' } }, 'GRAPH_REVISION_CHANGED'],
    [{ remoteItem: {} }, 'GRAPH_REVISION_CHANGED'],
    [{ '@microsoft.graph.downloadUrl': 'https://fixture.1drv.com.evil.test/temporary' }, 'GRAPH_UNTRUSTED_DOWNLOAD']
  ]) {
    let requests = 0;
    const client = new OneDriveGraph(tokenProvider, async () => { requests++; return currentMetadata(metadata); });
    await assert.rejects(client.currentCandidate('b!Fixture', 'file1', currentRevision, 3), { code });
    assert.equal(requests, 1);
    await assert.rejects(client.currentCandidate('b!Fixture', 'file1', '*', 3), { code: 'GRAPH_INVALID_REVISION' });
    assert.equal(requests, 1);
  }
});

test('a replacement or revoked read after download discards the private candidate', async () => {
  for (const status of [302, 403, 404]) {
    let requests = 0;
    const client = new OneDriveGraph(tokenProvider, async url => {
      requests++;
      if (url.pathname === currentPath) return currentMetadata();
      if (url.href === signedCurrent) return new Response('abc');
      assert.equal(url.pathname, currentPath + '/content');
      return new Response(null, { status, headers: { location: 'https://fixture.1drv.com/another-ticket' } });
    });
    await assert.rejects(client.currentCandidate('b!Fixture', 'file1', currentRevision, 3),
      { code: 'GRAPH_REVISION_UNCONFIRMED', status });
    assert.equal(requests, 3);
  }
});

test('an immutable historical candidate uses a credential-free signed download', async () => {
  const signed = 'https://fixture.sharepoint.com/download?signed=fixture';
  const client = new OneDriveGraph(tokenProvider, async (url, options) => {
    if (url.origin === 'https://graph.microsoft.com') {
      assert.equal(url.href, base + '/items/file1/versions/1.0/content');
      assert.equal(options.headers.Authorization, 'Bearer ' + fixtureToken);
      return Response.redirect(signed, 302);
    }
    assert.equal(url.href, signed);
    assert.deepEqual(options.headers, {});
    assert.equal(options.redirect, 'manual');
    return new Response('exact payload');
  });
  assert.equal((await client.historicalCandidate('b!Fixture', 'file1', '1.0', 13)).toString(), 'exact payload');
  await assert.rejects(client.historicalCandidate('b!Fixture', 'file1', '1.0', 12), { code: 'GRAPH_RESPONSE_LIMIT' });
  let calls = 0;
  const untrusted = new OneDriveGraph(tokenProvider, async () => {
    ++calls;
    return Response.redirect('https://sharepoint.com.foreign.example/download', 302);
  });
  await assert.rejects(untrusted.historicalCandidate('b!Fixture', 'file1', '1.0', 13), { code: 'GRAPH_UNTRUSTED_DOWNLOAD' });
  assert.equal(calls, 1);
});
