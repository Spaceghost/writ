// Operator-only TLS provisioning. This binding translates an authenticated
// peer certificate to an assigned local member. No network input selects a
// roster entry. The CA signing key is discarded before issuing any links.
import { execFileSync } from 'node:child_process';
import { createPrivateKey, randomBytes, X509Certificate } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { outsideCheckout } from './store.mjs';

const fail = () => { throw Error('Invalid, expired or mismatched device credentials.'); };
const unique = () => randomBytes(16).toString('hex');
const maxDevices = 16;

function address(text) {
  if (typeof text !== 'string' || !isIPv4(text) ||
      !/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)/.test(text))
    throw Error('Choose one loopback or private IPv4 address for the HTTPS listener.');
  return text;
}

function privatePath(path, directory) {
  const st = lstatSync(path);
  if (!(directory ? st.isDirectory() : st.isFile() && st.nlink === 1 && st.size <= 32768) ||
      st.uid !== process.getuid() || (st.mode & 0o077)) fail();
  return path;
}

function generate(root, host, slots, workspace) {
  const temp = join(root, 'issuance');
  mkdirSync(temp, { mode: 0o700 });
  const write = (name, data) => writeFileSync(join(root, name), data, { mode: 0o600, flag: 'wx' });
  const openssl = (args, input = '') => execFileSync('openssl', args, {
    cwd: temp, stdio: ['pipe', 'ignore', 'pipe'], input, timeout: 20000
  });
  const key = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-noenc'];
  const ca = '../authority.pem';
  try {
    openssl(['req', '-x509', '-new', ...key, '-days', '31', '-keyout', 'issuer.key', '-out', ca,
      '-subj', '/CN=Writ Exchange ' + unique(), '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0',
      '-addext', 'keyUsage=critical,keyCertSign,cRLSign']);
    function issue(name, server) {
      const file = '../' + name + '.pem';
      const secret = server ? '../server.key' : name + '.key';
      write('issuance/' + name + '.ext', [
        'basicConstraints=critical,CA:FALSE', 'keyUsage=critical,digitalSignature',
        server ? 'extendedKeyUsage=serverAuth' : 'extendedKeyUsage=clientAuth',
        server ? 'subjectAltName=IP:' + host : '', ''
      ].join('\n'));
      openssl(['req', '-new', ...key, '-keyout', secret, '-out', name + '.csr', '-subj', '/CN=Writ ' + name]);
      openssl(['x509', '-req', '-in', name + '.csr', '-CA', ca, '-CAkey', 'issuer.key',
        '-set_serial', '0x' + unique(), '-days', '30', '-extfile', name + '.ext', '-out', file]);
      if (!server) {
        const password = randomBytes(24).toString('base64url');
        openssl(['pkcs12', '-export', '-inkey', secret, '-in', file, '-name', 'Writ ' + name,
          '-out', '../' + name + '.p12', '-passout', 'stdin'], password + '\n');
        write(name + '.password', password + '\n');
      }
    }
    issue('server', true);
    for (let i = 1; i <= slots.length; i++) issue('device-' + i, false);
    write('devices.json', JSON.stringify({ workspace, host, slots }) + '\n');
  } finally {
    rmSync(temp, { force: true, recursive: true });
  }
}

export function makeDevices(directory, host, members, store) {
  address(host);
  if (!members.length || members.length > maxDevices || members.some(name => !store.names.includes(name)))
    throw Error('Select 1 to 16 devices with --device MEMBER for each.');
  const root = resolve(directory);
  outsideCheckout(root);
  outsideCheckout(realpathSync(dirname(root)));
  mkdirSync(root, { mode: 0o700 });
  generate(root, host, members.map(name => store.names.indexOf(name) + 1), store.domain);
  return loadDevices(root, store);
}

function valid(cert, now) {
  return cert && now >= Date.parse(cert.validFrom) && now < Date.parse(cert.validTo);
}

// Read a private operator configuration at start only. Reject expired,
// duplicate, non-leaf or wrong-purpose credentials before listening.
export function loadDevices(directory, store) {
  const root = realpathSync(privatePath(resolve(directory), true));
  outsideCheckout(root);
  const read = name => readFileSync(privatePath(join(root, name), false));
  const { workspace, host, slots } = JSON.parse(read('devices.json'));
  address(host);
  if (workspace !== store.domain || !Array.isArray(slots) || !slots.length || slots.length > maxDevices) fail();
  const ca = read('authority.pem'), cert = read('server.pem'), key = read('server.key');
  const issuer = new X509Certificate(ca), leaf = new X509Certificate(cert);
  const issued = (item, usage) => !item.ca && item.keyUsage?.length === 1 &&
    item.keyUsage[0] === '1.3.6.1.5.5.7.3.' + usage && valid(item, Date.now()) &&
    item.checkIssued(issuer) && item.verify(issuer.publicKey);
  if (!issuer.ca || !valid(issuer, Date.now()) || !issued(leaf, '1') || leaf.checkIP(host) !== host ||
      !leaf.checkPrivateKey(createPrivateKey(key))) fail();
  const pins = new Map();
  for (const [i, slot] of slots.entries()) {
    const device = i + 1;
    if (!Number.isInteger(slot) || slot < 1 || slot > store.names.length) fail();
    const client = new X509Certificate(read('device-' + device + '.pem'));
    const pin = client.fingerprint256;
    if (!issued(client, '2') || pins.has(pin)) fail();
    pins.set(pin, { name: store.names[slot - 1], slot, device, pin });
  }
  return {
    host, authority: issuer.fingerprint256, members: [...pins.values()],
    tls: { ca, cert, key, requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.3', handshakeTimeout: 5000 },
    peer(socket) {
      if (!socket.authorized) return;
      const peer = socket.getPeerX509Certificate();
      const now = Date.now();
      if (valid(peer, now) && valid(leaf, now) && valid(issuer, now) && pins.has(peer.fingerprint256))
        return peer.fingerprint256;
    }
  };
}
