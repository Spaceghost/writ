import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { authorizeOneDrive } from './onedrive-auth.mjs';
import { OneDriveGraph } from './onedrive.mjs';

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
  const summary = await client.review();
  assert.equal(summary.topFolders.length, 100);
  assert.equal(summary.moreFolders, true);
  assert.equal(summary.folders, 101);
  assert.equal(summary.files, 42);
  assert.equal(summary.topFiles.count, 21);
  assert.equal(summary.topFiles.entries.length, 20);
  assert.equal(summary.topFolders[0].count, 21);
  assert.equal(summary.topFolders[0].entries.length, 20);
});

const currentPath = '/v1.0/drives/b!Fixture/items/file1';
const currentRevision = '"fixture,4"';
const signedCurrent = 'https://fixture.1drv.com/get?ticket=temporary';
function currentMetadata(additions = {}) {
  return Response.json({
    id: 'file1', eTag: currentRevision, size: 3, file: {}, parentReference: { driveId: 'b!Fixture' },
    '@microsoft.graph.downloadUrl': signedCurrent, ...additions
  });
}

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
