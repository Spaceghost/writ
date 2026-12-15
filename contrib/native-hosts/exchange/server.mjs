// Fixed loopback routes, plus a separate opt-in certificate-bound listener.
// A client never chooses its slot. No cookie or invite is stored in the DB.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { frame } from './store.mjs';
import { MAX_FILE } from './drive.mjs';
import { required, settled } from './payments.mjs';

const token = () => randomBytes(32).toString('base64url');
const lifetime = 8 * 60 * 60;
const active = new WeakMap();
const content = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/reading.mjs', ['reading.mjs', 'text/javascript; charset=utf-8']],
  ['/checkout.js', ['checkout.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/writ.svg', ['writ.svg', 'image/svg+xml']]
]);
const headers = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
};

async function read(request, maximum) {
  const length = Number(request.headers['content-length']);
  if (!Number.isSafeInteger(length) || length < 1 || length > maximum || request.headers['transfer-encoding']) return;
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > length) return;
    chunks.push(chunk);
  }
  if (size === length) return Buffer.concat(chunks);
}

export async function serve(store, { port = 0, drives = new Map(), portable = false, devices } = {}) {
  const challenge = randomBytes(32).toString('hex');
  const address = devices?.host || '127.0.0.1';
  const protocol = devices ? 'https://' : 'http://';
  const secure = devices ? '; Secure' : '';
  const members = devices?.members || store.names.map((name, i) => ({ name, slot: i + 1 }));
  const invitations = new Map(members.map(member => [token(), member]));
  const sessions = new Map();
  const files = new Map();
  for (const [route, [name, type]] of content) {
    files.set(route, { type, bytes: readFileSync(new URL('./ui/' + name, import.meta.url)) });
  }
  files.set('/evm.mjs', { type: 'text/javascript; charset=utf-8', bytes: store.codec });

  let host;
  function session(request) {
    const entry = sessions.get(request.headers['x-writ-session']);
    if (!entry || entry.expires <= performance.now() || (devices && entry.pin !== devices.peer(request.socket))) return;
    const cookies = (request.headers.cookie || '').split(/;\s*/);
    if (cookies.includes(entry.cookie)) return entry;
  }
  async function handle(request, response) {
    const { method, url } = request;
    const post = method === 'POST';
    const reply = (status, body = '', type = 'text/plain; charset=utf-8', extra = {}) => {
      response.writeHead(status, { ...headers, 'Content-Type': type, ...extra });
      response.end(body);
    };
    function deliver(member, serial, extra = {}) {
      const data = store.inbox(member.slot, Number(serial));
      if (!data) return reply(404, 'UNAVAILABLE');
      if (!Buffer.isBuffer(data) && !/^(?:[a-f0-9]{2}){1,4096}$/.test(data)) throw Error('Invalid monitor response');
      return reply(200, Buffer.isBuffer(data) ? data : Buffer.from(data, 'hex'), 'application/octet-stream', {
        'Content-Disposition': 'attachment; filename="writ-' + serial + '.bin"', ...extra
      });
    }
    try {
      const origin = request.headers.origin;
      const source = url === '/api/source' || url === '/api/source/challenge';
      if ((devices && (source || !devices.peer(request.socket))) ||
          request.headersDistinct.host?.length !== 1 || request.headers.host !== host ||
          (source ? (origin != null || request.headers.cookie || request.headers['x-writ-session'])
            : ((post || origin != null) && origin !== protocol + host)) ||
          (request.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(request.headers['sec-fetch-site']))) {
        return reply(403, 'FORBIDDEN');
      }
      if (method !== 'GET' && !post) return reply(405);
      if (!post && (request.headers['transfer-encoding'] || request.headers['content-length'])) return reply(400);
      if (!post && files.has(url)) {
        const file = files.get(url);
        return reply(200, file.bytes, file.type);
      }
      if (post && request.headers['content-type'] !== 'application/octet-stream') return reply(415);
      if (source) {
        if (!post && url === '/api/source/challenge') return reply(200, challenge);
        if (!post || url !== '/api/source') return reply(405);
        const bytes = await read(request, 64 + 1 + 4096);
        if (!bytes) return reply(400, 'INVALID_REQUEST');
        const result = store.source({
          key: request.headers['x-writ-key'], signature: request.headers['x-writ-signature'], challenge
        }, bytes);
        return reply(result.status, result.text);
      }
      if (post && url === '/api/session') {
        const key = (await read(request, 43))?.toString('latin1');
        const member = invitations.get(key);
        if (!member || (devices && member.pin !== devices.peer(request.socket))) return reply(403, 'INVALID_INVITE');
        invitations.delete(key);
        // Distinct names support multiple invited members in different tabs.
        // The cookie alone cannot be used from another local origin.
        const tab = token();
        const name = (devices ? '__Secure-writ_' : 'writ_') + token();
        const cookie = name + '=' + token();
        sessions.set(tab, { ...member, cookie, name, expires: performance.now() + lifetime * 1000 });
        return reply(200, tab, undefined, {
          'Set-Cookie': cookie + '; Path=/api; HttpOnly; SameSite=Strict; Max-Age=' + lifetime + secure
        });
      }
      if (post && url === '/api/action') {
        const action = await read(request, 384 + 1 + 4096);
        const member = session(request);
        if (!member) return reply(401, 'SIGN_IN');
        const requestFrame = action && frame(action);
        if (!requestFrame) return reply(400, 'INVALID_REQUEST');
        const result = devices ? store.deviceSubmit(member.slot, requestFrame) : store.submit(member.slot, requestFrame);
        return reply(result === 'OK' ? 200 : 409, result);
      }
      const member = session(request);
      if (!member) return reply(401, 'SIGN_IN');
      const signed = !post && /^\/api\/receipts\/([1-9][0-9]{0,8})$/.exec(url);
      if (signed) {
        const text = store.statement(member.slot, Number(signed[1]));
        if (!text) return reply(404, 'UNAVAILABLE');
        return reply(200, text, 'application/octet-stream', {
          'Content-Disposition': 'attachment; filename="writ-receipt-' + signed[1] + '.writ"'
        });
      }
      const checkout = post && /^\/api\/x402\/([1-9][0-9]{0,8})$/.exec(url);
      const item = !post && /^\/api\/inbox\/([1-9][0-9]{0,8})$/.exec(url);
      if (checkout || item || (!post && (url === '/api/files' || url === '/api/files/linked')) ||
          (post && url === '/api/file')) {
        if (active.get(store) >= 2) return reply(429, 'BUSY');
        active.set(store, (active.get(store) || 0) + 1);
        try {
          const live = () => session(request) === member;
          if (item) return deliver(member, item[1]);
          if (checkout) {
            const serial = Number(checkout[1]);
            const seq = (await read(request, 10))?.toString('latin1');
            if (!seq || !/^(0|[1-9][0-9]{0,9})$/.test(seq)) return reply(400, 'INVALID_REQUEST');
            if (!live()) return reply(401, 'SIGN_IN');
            const signatures = request.headersDistinct['payment-signature'];
            if (!signatures) {
              const terms = store.challenge(member.slot, serial);
              if (!terms) return reply(404, 'UNAVAILABLE');
              return reply(402, 'TEST_PAYMENT_REQUIRED', undefined, { 'PAYMENT-REQUIRED': required(origin + url, terms) });
            }
            if (signatures.length !== 1) return reply(400, 'INVALID_REQUEST');
            const result = await store.pay(member.slot, seq, serial, origin, signatures[0], drives, live);
            if (result.code !== 'OK') return reply(result.code === 'FORBIDDEN' ? 403 : 409, result.code);
            if (!live()) return reply(401, 'SIGN_IN');
            return deliver(member, serial, { 'PAYMENT-RESPONSE': settled(result.authorization, result.receipt) });
          }
          if (!post) {
            const link = drives.get(member.slot);
            const linked = url.endsWith('/linked');
            if (linked && !link) return reply(404, 'FILE_UNAVAILABLE');
            const files = await store.files(member.slot, linked ? link : null);
            if (!live()) return reply(401, 'SIGN_IN');
            return reply(200, files, undefined, { 'X-Writ-Linked': link ? '1' : '0' });
          }
          const bytes = await read(request, MAX_FILE + 385);
          const end = bytes?.indexOf(10);
          if (!bytes || end < 1 || end > 384 || bytes.length - end - 1 > MAX_FILE) return reply(400, 'INVALID_FILE');
          const header = bytes.subarray(0, end).toString('latin1');
          if (/[^\t -~]/.test(header)) return reply(400, 'INVALID_REQUEST');
          if (!live()) return reply(401, 'SIGN_IN');
          const result = await store.file(member.slot, header, bytes.subarray(end + 1), drives, live);
          return reply(result === 'OK' ? 200 : 409, result);
        } finally {
          // Keep the shared limit through slow, buffered downloads too.
          const done = () => active.set(store, active.get(store) - 1);
          if (response.writableFinished || response.destroyed) done();
          else response.once('close', done);
        }
      }
      if (post && url === '/api/logout') {
        sessions.delete(request.headers['x-writ-session']);
        return reply(200, 'OK', undefined, {
          'Set-Cookie': member.name + '=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0' + secure
        });
      }
      if (!post && url === '/api/view') {
        const board = store.view(member.slot);
        if (!board) return reply(503, 'UNAVAILABLE');
        return reply(200, board, undefined, { 'X-Writ-Issuer': store.domain, 'X-Writ-Samples': store.demo ? '1' : '0',
          'X-Writ-Portable': portable ? '1' : '0', 'X-Writ-Device': devices ? '1' : '0' });
      }
      return reply(404, 'UNAVAILABLE');
    } catch {
      // A lost acknowledgement is resolved by reading the board. Never
      // replay on a transport error or echo request details in diagnostics.
      if (!response.headersSent && !response.destroyed) reply(503, 'UNAVAILABLE');
      else response.destroy();
    }
  }

  const config = { maxHeaderSize: 16384, requestTimeout: 10000, headersTimeout: 5000,
    connectionsCheckingInterval: 1000, requireHostHeader: true };
  const server = devices ? createSecureServer({ ...config, ...devices.tls }, handle) : createServer(config, handle);
  server.maxConnections = 48;
  server.maxRequestsPerSocket = 200;
  server.setTimeout(15000, socket => socket.destroy());
  server.on('checkContinue', (_, response) => response.writeHead(417, headers).end());
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, address, resolve);
  });
  const origin = new URL(protocol + address + ':' + server.address().port).origin;
  host = new URL(origin).host;
  return {
    origin, links: [...invitations].map(([key, { name, device }]) => ({ name, device, url: origin + '/#' + key })),
    close() {
      sessions.clear();
      invitations.clear();
      return new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      });
    }
  };
}
