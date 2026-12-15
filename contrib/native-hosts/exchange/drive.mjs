// Read-only binding for an operator-selected, existing Writ Drive. Only
// GET the signed catalog and the exact object requested by Bend. Never
// accept a connection, object key or credential from the member browser.
import { constants, lstatSync, closeSync, openSync, fstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load, rows } from '../drive/policy.mjs';
import { S3, sha256 } from '../drive/s3.mjs';

export const MAX_FILE = 16 * 1024 * 1024;
export const digestOf = sha256;

// Use the exact Drive implementation compiled into the exchange for both
// current observations and replay. load checks a canonical dump round trip.
export function driveModel(monitor) {
  const entries = ['empty', 'configure', 'status', 'next', 'reserve', 'load_file', 'dump'];
  const model = Object.fromEntries(entries.map(name => [name, monitor['../drive/Model:' + name]]));
  if (entries.some(name => typeof model[name] !== 'function')) throw Error('Missing Drive monitor.');
  return { empty: model.empty, restore: text => load(model, text) };
}

function privateEntry(info) {
  return info.uid === process.getuid() && !(info.mode & 0o077);
}

function connections(directory) {
  const info = lstatSync(directory);
  if (!info.isDirectory() || !privateEntry(info)) throw Error('Use a private Writ Drive state directory.');
  const fd = openSync(join(directory, 'connections'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.nlink !== 1 || !privateEntry(file) || file.size > 1048576) throw Error('Invalid Drive file.');
    const bytes = readFileSync(fd);
    if (bytes.length !== file.size) throw Error('Drive configuration changed.');
    const config = JSON.parse(bytes);
    if (!Array.isArray(config.connections) || config.connections.length > 16) throw Error('Invalid Drive configuration.');
    return config.connections;
  } finally {
    closeSync(fd);
  }
}

function client(config, id, expected) {
  const matches = config.filter(c => c.id === id);
  if (matches.length !== 1) throw Error('Missing Drive connection.');
  const s3 = new S3(matches[0]);
  const c = s3.connection;
  if (expected && expected !== sha256(JSON.stringify([c.endpoint, c.region, c.bucket, c.prefix]))) {
    throw Error('Drive storage identity changed.');
  }
  return s3;
}

export function linkedDrive(directory) {
  // Read credentials afresh so replacing or removing a connection does not
  // leave a server-side credential cache. Nothing here writes into Drive.
  return {
    async observe(model) {
      const config = connections(directory);
      const { bytes, etag } = await client(config, 1).catalog();
      if (!bytes || bytes.length > 1048576) throw Error('Missing Drive catalog.');
      const text = bytes.toString('utf8');
      const catalog = model.restore(text);
      const parsed = rows(text);
      const primary = parsed.connections.find(c => c.id === 1);
      if (!primary) throw Error('Missing primary storage.');
      client(config, 1, primary.binding);
      return { text, etag, catalog };
    },
    async fetch(observation, version) {
      const parsed = rows(observation.text);
      const file = parsed.files.find(item => item.version === version);
      if (!file || file.size > MAX_FILE) throw Error('Unexpected file.');
      const link = parsed.connections.find(c => c.id === file.connection);
      const source = client(connections(directory), link.id, link.binding);
      const key = source.key('objects/' + file.id + '-' + file.version + '-' + file.digest);
      const result = await source.get(key, { maxBytes: file.size, timeout: 30000 });
      return result.body;
    }
  };
}

export function driveLinks(names, options) {
  const drives = new Map();
  for (const link of options) {
    const split = link.indexOf('=');
    const slot = names.indexOf(link.slice(0, split)) + 1;
    if (split < 1 || !slot || !link.slice(split + 1) || drives.has(slot)) throw Error('Use --drive MEMBER=STATE_DIRECTORY once per linked owner.');
    drives.set(slot, linkedDrive(link.slice(split + 1)));
  }
  return drives;
}
