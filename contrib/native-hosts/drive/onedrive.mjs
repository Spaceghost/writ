// Microsoft Graph I/O for the OneDrive adapter. The caller owns its delegated
// session. A completed inventory batch is an observation, never a Writ grant.
import { createHash } from 'node:crypto';

const graph = 'https://graph.microsoft.com';
const maximumPages = 64;
const maximumItems = 16384;
const maximumMetadataBytes = 2 * 1024 * 1024;
const maximumContentBytes = 64 * 1024 * 1024;
const uploadFragmentBytes = 10 * 1024 * 1024;
const previewFolderLimit = 100;
const previewEntryLimit = 20;
const reviewFolderDepth = 64;
const comparisonMemberLimit = 4095;
const comparisonFileLimit = 128;
const comparisonByteLimit = 128 * 1024 * 1024;
const signedStorageDomains = ['sharepoint.com', '1drv.com', 'onedrive.com', 'livefilestore.com', 'storage.live.com'];

export class GraphError extends Error {
  constructor(code, status = 0) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

function fail(code) { throw new GraphError(code); }
function segment(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9!_~.-]{1,256}$/.test(value) ||
      value === '.' || value === '..') fail('GRAPH_INVALID_IDENTITY');
  return encodeURIComponent(value);
}
function urlFrom(value) {
  if (typeof value !== 'string' || value.length > 8192) fail('GRAPH_INVALID_URL');
  try { return new URL(value); }
  catch { return fail('GRAPH_INVALID_URL'); }
}
function deltaUrl(value, drive) {
  const url = urlFrom(value);
  if (url.origin !== graph || url.username || url.password || url.hash) fail('GRAPH_UNTRUSTED_CONTINUATION');
  const parts = url.pathname.split('/');
  const [, version, prefix, id, first, second] = parts;
  let decoded;
  try { decoded = decodeURIComponent(id || ''); }
  catch { return fail('GRAPH_UNTRUSTED_CONTINUATION'); }
  const action = first === 'root' && parts.length === 6 ? second : parts.length === 5 ? first : '';
  if (version !== 'v1.0' || prefix !== 'drives' || decoded !== drive ||
      !/^delta(?:\(token=(?:'[A-Za-z0-9_%+.=-]+'|[A-Za-z0-9_%+.=-]+)\))?$/.test(action))
    fail('GRAPH_UNTRUSTED_CONTINUATION');
  return url;
}
function providerUrl(value, code) {
  const url = urlFrom(value);
  const trusted = signedStorageDomains.some(domain => url.hostname === domain || url.hostname.endsWith('.' + domain));
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || !trusted)
    fail(code);
  return url;
}
function validFileName(value) {
  return typeof value === 'string' && !!value && value.length <= 255 && value.isWellFormed() &&
    !/[\\/:*?"<>|\u0000-\u001f\u007f]|[. ]$|^ /.test(value);
}
function fileName(value) {
  if (!validFileName(value)) fail('GRAPH_INVALID_FILE_NAME');
  return encodeURIComponent(value);
}
async function boundedBody(response, maximum) {
  if (!response.body) fail('GRAPH_EMPTY_RESPONSE');
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximum)) {
    await response.body.cancel().catch(() => {});
    fail('GRAPH_RESPONSE_LIMIT');
  }
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maximum) fail('GRAPH_RESPONSE_LIMIT');
      chunks.push(value);
    }
    return Buffer.concat(chunks, size);
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof GraphError) throw error;
    return fail('GRAPH_TRANSFER_INTERRUPTED');
  } finally { reader.releaseLock(); }
}
async function requireStatus(response, expected, code) {
  if (response.status === expected) return;
  await response.body?.cancel().catch(() => {});
  throw new GraphError(code, response.status);
}
async function json(response) {
  const bytes = await boundedBody(response, maximumMetadataBytes);
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { return fail('GRAPH_INVALID_METADATA'); }
}
function optionalText(value, limit) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > limit || /[\u0000-\u001f\u007f]/.test(value))
    fail('GRAPH_INVALID_METADATA');
  return value;
}
function observation(item) {
  segment(item?.id);
  const size = item.size ?? null;
  if (size !== null && (!Number.isSafeInteger(size) || size < 0)) fail('GRAPH_INVALID_METADATA');
  return {
    id: item.id,
    name: optionalText(item.name, 512),
    revision: optionalText(item.eTag, 1024),
    contentRevision: optionalText(item.cTag, 1024),
    parent: optionalText(item.parentReference?.id, 256),
    parentDrive: optionalText(item.parentReference?.driveId, 256),
    size,
    root: !!item.root,
    folder: !!item.folder,
    file: !!item.file,
    deleted: !!item.deleted,
    indirect: !!item.remoteItem || !!item.package,
    quickXorHash: optionalText(item.file?.hashes?.quickXorHash, 64)
  };
}

function windowsName(name) {
  return validFileName(name) && !/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu.test(name);
}

// Index only folders reachable through the observed parents in this
// drive inventory. Indices are local to this review and expose no Graph IDs.
function comparisonTree(current, drive, root) {
  const children = new Map();
  for (const item of current) {
    if (!children.has(item.parent)) children.set(item.parent, []);
    children.get(item.parent).push(item);
  }
  const nodes = [{ item: { id: root, name: 'OneDrive' }, parent: null, children: [], depth: 0 }];
  for (const [index, node] of nodes.entries()) {
    if (node.depth >= reviewFolderDepth) continue;
    const siblings = (children.get(node.item.id) ?? []).filter(item => item.parentDrive === null || item.parentDrive === drive);
    const counts = new Map();
    for (const { name } of siblings) counts.set(name, (counts.get(name) ?? 0) + 1);
    for (const item of siblings.filter(item => item.folder && !item.file && !item.indirect &&
      counts.get(item.name) === 1 && windowsName(item.name)).sort((a, b) => a.name.localeCompare(b.name))) {
      node.children.push(nodes.length);
      nodes.push({ item, parent: index, children: [], depth: node.depth + 1 });
    }
  }
  return { nodes, children };
}

export function reviewFolderOptions(snapshot, folder, offset = 0) {
  const { nodes } = snapshot.tree;
  if (!Number.isInteger(folder) || folder < 0 || !nodes[folder] || !Number.isInteger(offset) ||
      offset < 0 || offset % previewFolderLimit || (offset !== 0 && offset >= nodes[folder].children.length))
    fail('GRAPH_FOLDER_COMPARISON_UNAVAILABLE');
  const node = nodes[folder], path = [];
  for (let part = node; part; part = part.parent === null ? null : nodes[part.parent])
    path.unshift(part.item.name);
  return { folder, path, parent: node.parent,
    previous: offset ? offset - previewFolderLimit : null,
    next: offset + previewFolderLimit < node.children.length ? offset + previewFolderLimit : null,
    choices: node.children.slice(offset, offset + previewFolderLimit).map(index => ({
      folder: index, name: nodes[index].item.name, hasFolders: nodes[index].children.length > 0
    })) };
}

function folderMembers(snapshot, selection) {
  const { nodes, children } = snapshot.tree;
  const folder = Number.isInteger(selection) && selection > 0 ? nodes[selection]?.item : null;
  if (!folder || (children.get(null) ?? []).some(item => item.parentDrive === null || item.parentDrive === snapshot.drive))
    fail('GRAPH_FOLDER_COMPARISON_UNAVAILABLE');
  const members = new Map(), pending = [[folder, '', 0]];
  while (pending.length) {
    const [parent, prefix, depth] = pending.pop();
    for (const item of children.get(parent.id) ?? []) {
      if (item.indirect || item.folder === item.file || (item.parentDrive !== null && item.parentDrive !== snapshot.drive))
        fail('GRAPH_FOLDER_COMPARISON_UNAVAILABLE');
      if (!windowsName(item.name)) fail('GRAPH_FOLDER_COMPARISON_UNAVAILABLE');
      const path = prefix + item.name;
      if (members.has(path) || members.size >= comparisonMemberLimit || depth >= 64)
        fail('GRAPH_FOLDER_COMPARISON_UNAVAILABLE');
      members.set(path, item);
      if (item.folder) pending.push([item, path + '/', depth + 1]);
    }
  }
  return members;
}

export class OneDriveGraph {
  constructor(accessToken, request = fetch, signal = new AbortController().signal) {
    this.accessToken = accessToken;
    this.request = request;
    this.signal = signal;
  }
  async #send(url, options, failure = 'GRAPH_UNAVAILABLE', timeout = 20000) {
    try {
      this.signal.throwIfAborted();
      return await this.request(url, { ...options, redirect: 'manual', cache: 'no-store',
        signal: AbortSignal.any([this.signal, AbortSignal.timeout(timeout)]) });
    } catch { return fail(failure); }
  }
  async #get(url, headers = {}) {
    return this.#send(url, { method: 'GET', headers });
  }
  async #authorization() {
    const token = await this.accessToken();
    if (typeof token !== 'string' || !/^[\x21-\x7e]{1,16384}$/.test(token))
      fail('GRAPH_SIGN_IN_REQUIRED');
    return { Authorization: 'Bearer ' + token };
  }
  async #authorized(url) {
    return this.#get(url, await this.#authorization());
  }
  async drive() {
    const response = await this.#authorized(new URL(graph + '/v1.0/me/drive?$select=id,name,driveType,owner'));
    await requireStatus(response, 200, 'GRAPH_DRIVE_UNAVAILABLE');
    const result = await json(response);
    segment(result?.id);
    return { id: result.id, name: optionalText(result.name, 512), type: optionalText(result.driveType, 32),
      ownerName: optionalText(result.owner?.user?.displayName, 512) };
  }
  async root(drive) {
    const url = new URL(graph + '/v1.0/drives/' + segment(drive) + '/root?$select=id,folder');
    const response = await this.#authorized(url);
    await requireStatus(response, 200, 'GRAPH_DRIVE_UNAVAILABLE');
    const root = await json(response);
    segment(root?.id);
    if (!root.folder) fail('GRAPH_INVALID_METADATA');
    return root.id;
  }
  async delta(drive, cursor = null) {
    const path = '/v1.0/drives/' + segment(drive) + '/root/delta';
    let page = cursor === null
      ? new URL(graph + path + '?$select=id,name,eTag,cTag,size,parentReference,root,file,folder,deleted,remoteItem,package')
      : deltaUrl(cursor, drive);
    const authorization = await this.#authorization();
    const observations = [], seen = new Set();
    for (let count = 0; count < maximumPages; count++) {
      if (seen.has(page.href)) fail('GRAPH_REPEATED_CONTINUATION');
      seen.add(page.href);
      const response = await this.#get(page, authorization);
      await requireStatus(response, 200, response.status === 410 ? 'GRAPH_RESYNC_REQUIRED' : 'GRAPH_INVENTORY_UNAVAILABLE');
      const result = await json(response);
      if (!Array.isArray(result?.value) || result.value.length + observations.length > maximumItems)
        fail('GRAPH_INVENTORY_LIMIT');
      for (const item of result.value) observations.push(observation(item));
      const more = result['@odata.nextLink'], nextCursor = result['@odata.deltaLink'];
      if (more !== undefined && nextCursor === undefined) {
        page = deltaUrl(more, drive);
      } else if (nextCursor !== undefined && more === undefined) {
        return { drive, observations, cursor: deltaUrl(nextCursor, drive).href };
      } else fail('GRAPH_INCOMPLETE_INVENTORY');
    }
    return fail('GRAPH_INVENTORY_LIMIT');
  }
  // A presentation summary for a fresh, complete scan. Opaque identities,
  // continuation URLs, and credentials stay on the native side.
  async review() {
    return (await this.reviewSnapshot()).summary;
  }

  async reviewSnapshot() {
    const drive = await this.drive();
    const root = await this.root(drive.id);
    const { observations, cursor } = await this.delta(drive.id);
    const current = [...new Map(observations.map(item => [item.id, item])).values()].filter(item =>
      !item.deleted && !item.root && item.id !== root);
    const inDrive = current.filter(item => item.parentDrive === null || item.parentDrive === drive.id);
    const folders = inDrive.filter(item => item.folder);
    const files = inDrive.filter(item => item.file);
    const byName = (a, b) => a.name.localeCompare(b.name);
    const top = folders.filter(item => item.name && item.parent === root).sort(byName);
    const rootFiles = files.filter(item => item.name && item.parent === root).sort(byName);
    const shown = top.slice(0, previewFolderLimit);
    const previews = new Map(shown.map(item => [item.id, []]));
    for (const item of inDrive) {
      if (item.name && (item.folder || item.file)) previews.get(item.parent)?.push(item);
    }
    const topFolders = shown.map(item => {
      const children = previews.get(item.id).sort(byName);
      return { name: item.name, count: children.length, entries: children.slice(0, previewEntryLimit)
        .map(child => ({ name: child.name, folder: child.folder })) };
    });
    const summary = { files: files.length, folders: folders.length, driveType: drive.type, ownerName: drive.ownerName,
      topFiles: { count: rootFiles.length, entries: rootFiles.slice(0, previewEntryLimit).map(item => item.name) },
      topFolders, moreFolders: top.length > previewFolderLimit };
    return { summary, drive: drive.id, cursor, tree: comparisonTree(current, drive.id, root) };
  }

  // Compare against the private inventory of the folder selected in this session.
  // These counts are observations for review and carry no cutover authority.
  async compareFolder(snapshot, selection, local) {
    const members = folderMembers(snapshot, selection);
    const counts = { matching: 0, changed: 0, onlyOnPc: 0, onlyInOneDrive: 0 };
    const candidates = [];
    let bytes = 0;
    for (const [path, entry] of local) {
      const item = members.get(path);
      if (!item) { counts.onlyOnPc++; continue; }
      members.delete(path);
      if (item.folder !== entry.folder || (!entry.folder && item.size !== entry.size)) {
        counts.changed++;
      } else if (entry.folder) {
        counts.matching++;
      } else {
        bytes += item.size;
        if (item.size > maximumContentBytes || bytes > comparisonByteLimit || candidates.length >= comparisonFileLimit)
          fail('GRAPH_FOLDER_COMPARISON_LIMIT');
        candidates.push([item, entry.sha256]);
      }
    }
    counts.onlyInOneDrive = members.size;
    const authorization = await this.#authorization();
    for (const [item, sha256] of candidates) {
      const checked = await this.#readCurrent(snapshot.drive, item.id, item.revision, item.size, authorization,
        { parent: item.parent, name: item.name });
      if (checked.sha256 === sha256) counts.matching++;
      else counts.changed++;
    }
    const delta = await this.delta(snapshot.drive, snapshot.cursor);
    if (delta.observations.length) fail('GRAPH_FOLDER_COMPARISON_STALE');
    return counts;
  }
  // These checks fence the download with Graph observations. They do not
  // make the signed URL immutable or let an unverified checksum authorize
  // hydration. Only the existing Writ gate can release admitted bytes.
  async currentCandidate(drive, item, revision, size) {
    return this.#readCurrent(drive, item, revision, size);
  }

  async #readCurrent(drive, item, revision, size, authorization, location) {
    if (typeof revision !== 'string' || !/^"[!#-~]{1,1022}"$/.test(revision))
      fail('GRAPH_INVALID_REVISION');
    if (!Number.isInteger(size) || size < 0 || size > maximumContentBytes) fail('GRAPH_RESPONSE_LIMIT');
    const path = '/v1.0/drives/' + segment(drive) + '/items/' + segment(item);
    const metadata = new URL(graph + path);
    metadata.searchParams.set('$select', 'id,name,eTag,size,file,parentReference,deleted,remoteItem,package,@microsoft.graph.downloadUrl');
    authorization ??= await this.#authorization();
    const snapshot = await this.#get(metadata, authorization);
    await requireStatus(snapshot, 200, 'GRAPH_ITEM_UNAVAILABLE');
    const result = await json(snapshot);
    if (result?.id !== item || result.eTag !== revision || result.size !== size ||
        !result.file || result.deleted || result.remoteItem ||
        (result.parentReference?.driveId != null && result.parentReference.driveId !== drive))
      fail('GRAPH_REVISION_CHANGED');
    if (location && (result.package || result.name !== location.name || result.parentReference?.id !== location.parent ||
        result.parentReference?.driveId !== drive)) fail('GRAPH_UPLOAD_UNCONFIRMED');
    const bytes = await this.#downloadCandidate(result['@microsoft.graph.downloadUrl'], size);
    const current = await this.#get(new URL(graph + path + '/content'), { ...authorization, 'If-None-Match': revision });
    await requireStatus(current, 304, 'GRAPH_REVISION_UNCONFIRMED');
    return { drive, item, revision, bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
  }

  async #downloadCandidate(location, size) {
    // The signed URL is short lived and receives no Graph bearer.
    const content = await this.#get(providerUrl(location, 'GRAPH_UNTRUSTED_DOWNLOAD'));
    await requireStatus(content, 200, 'GRAPH_CONTENT_UNAVAILABLE');
    const bytes = await boundedBody(content, size);
    if (bytes.length !== size) fail('GRAPH_CONTENT_LENGTH_CHANGED');
    return bytes;
  }

  // Native transport for one admitted new-file publication. The caller owns
  // the write-enabled session, destination approval and durable local bytes.
  // An interrupted or unverifiable result may already have reached OneDrive.
  async saveNewFile(drive, parent, name, admittedBytes) {
    const path = '/v1.0/drives/' + segment(drive) + '/items/' + segment(parent) + ':/' + fileName(name) + ':/createUploadSession';
    if (!Buffer.isBuffer(admittedBytes) || !admittedBytes.length || admittedBytes.length > maximumContentBytes)
      fail('GRAPH_INVALID_UPLOAD_LENGTH');
    // Use one stable payload across asynchronous fragments and readback.
    const bytes = Buffer.from(admittedBytes);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const authorization = await this.#authorization();
    const session = await this.#send(new URL(graph + path), {
      method: 'POST', headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ item: { name, '@microsoft.graph.conflictBehavior': 'fail' } })
    });
    await requireStatus(session, 200, session.status === 409 || session.status === 412
      ? 'GRAPH_UPLOAD_CONFLICT' : 'GRAPH_UPLOAD_SESSION_UNAVAILABLE');
    const upload = providerUrl((await json(session))?.uploadUrl, 'GRAPH_UNTRUSTED_UPLOAD');
    for (let first = 0; first < bytes.length; first += uploadFragmentBytes) {
      const next = Math.min(first + uploadFragmentBytes, bytes.length);
      const result = await this.#send(upload, {
        method: 'PUT', headers: {
          'Content-Length': String(next - first),
          'Content-Range': 'bytes ' + first + '-' + (next - 1) + '/' + bytes.length
        }, body: bytes.subarray(first, next)
      }, 'GRAPH_UPLOAD_UNCONFIRMED', 120000);
      if (result.status === 409 || result.status === 412) {
        await result.body?.cancel().catch(() => {});
        throw new GraphError('GRAPH_UPLOAD_CONFLICT', result.status);
      }
      await requireStatus(result, next === bytes.length ? 201 : 202, 'GRAPH_UPLOAD_UNCONFIRMED');
      try {
        const value = await json(result);
        if (next < bytes.length) {
          const ranges = value?.nextExpectedRanges;
          if (!Array.isArray(ranges) || ranges.length !== 1 || ranges[0] !== next + '-')
            fail('GRAPH_UPLOAD_UNCONFIRMED');
          continue;
        }
        if (!value?.file || value.deleted || value.remoteItem || value.id === parent || value.size !== bytes.length)
          fail('GRAPH_UPLOAD_UNCONFIRMED');
        const verified = await this.#readCurrent(drive, value.id, value.eTag, bytes.length, authorization, { parent, name });
        if (verified.sha256 !== sha256) fail('GRAPH_UPLOAD_UNCONFIRMED');
        return { drive, parent, name, item: verified.item, revision: verified.revision, size: bytes.length, sha256 };
      } catch {
        return fail('GRAPH_UPLOAD_UNCONFIRMED');
      }
    }
    return fail('GRAPH_UPLOAD_UNCONFIRMED');
  }
  // A historical version download is a private candidate. The caller must
  // still bind verified bytes to an admitted Writ revision before release.
  async historicalCandidate(drive, item, version, size) {
    if (!Number.isInteger(size) || size < 0 || size > maximumContentBytes) fail('GRAPH_RESPONSE_LIMIT');
    const path = '/v1.0/drives/' + segment(drive) + '/items/' + segment(item) + '/versions/' + segment(version) + '/content';
    const response = await this.#authorized(new URL(graph + path));
    await requireStatus(response, 302, 'GRAPH_VERSION_UNAVAILABLE');
    const location = response.headers.get('location');
    await response.body?.cancel().catch(() => {});
    return this.#downloadCandidate(location, size);
  }
}
