// Private stdio bridge for the Windows Cloud Files projection. Bend decides
// eligibility and revision; the child only maps those decisions to OS I/O.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';

const maximumFiles = 512;
const maximumBytes = 64 * 1024 * 1024;
const refused = 0xffffffff;

function word(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}
function manifestFrame(files) {
  if (files.length > maximumFiles) throw Error('Too many files for the Explorer view.');
  const chunks = [Buffer.from('WRO1'), word(files.length)];
  for (const file of files) {
    const path = Buffer.from(`${file.connection}/${file.path}`, 'ascii');
    if (path.length > 523 || file.version < 1 || file.size > maximumBytes ||
        !/^[a-f0-9]{64}$/.test(file.digest)) throw Error('Invalid generated Explorer metadata.');
    chunks.push(word(file.version), word(file.size), word(path.length), Buffer.from(file.digest, 'hex'), path);
  }
  return Buffer.concat(chunks);
}
function send(stream, bytes) {
  return new Promise((accept, reject) => stream.write(bytes, error => error ? reject(error) : accept()));
}

export async function serveExplorer(broker, executable, root, onReady = () => {}) {
  const files = await broker.exclusive(() => broker.explorerManifest());
  const versions = new Set(files.map(file => file.version));
  const child = spawn(resolve(executable), [resolve(root)], {
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true
  });
  const exit = once(child, 'close');
  // A pipe write error is reported by the write callback. Keep the stream
  // error from becoming an uncaught event while the process exits.
  child.stdin.on('error', () => {});
  exit.catch(() => {});
  let ready = false;
  async function finish() {
    await send(child.stdin, manifestFrame(files));
    let line = '';
    for await (const chunk of child.stdout) {
      for (const byte of chunk) {
        if (byte !== 10) {
          if (line.length >= 32 || byte < 32 || byte > 126) throw Error('Invalid Explorer transport frame.');
          line += String.fromCharCode(byte);
          continue;
        }
        if (!ready && line === 'READY') {
          ready = true;
          onReady();
        } else {
          const match = /^READ ([1-9][0-9]{0,9})$/.exec(line);
          if (!ready || !match) throw Error('Unexpected Explorer transport frame.');
          const version = Number(match[1]);
          let bytes;
          if (versions.has(version)) {
            try { bytes = await broker.exclusive(() => broker.readExplorerVersion(version)); }
            catch { /* The callback receives a refusal and no payload. */ }
          }
          await send(child.stdin, word(bytes ? bytes.length : refused));
          if (bytes?.length) await send(child.stdin, bytes);
        }
        line = '';
      }
    }
    if (line) throw Error('Incomplete Explorer transport frame.');
    const [code] = await exit;
    if (!ready || code !== 0) throw Error('The Explorer view could not complete.');
  }
  const done = finish().finally(() => { if (!child.stdin.destroyed) child.stdin.end(); });
  done.catch(() => {});
  return { done, stop: () => child.stdin.end() };
}
