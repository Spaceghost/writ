// Native browser and HTTPS transport for a Microsoft public client. Tokens
// remain with the caller. This module does not issue Writ authority.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { GraphError } from './onedrive.mjs';

const signIn = 'https://login.microsoftonline.com/common/oauth2/v2.0/';
const callbackPath = '/onedrive/callback';
const graphScope = 'https://graph.microsoft.com/';

export function validOneDriveClientId(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}

function same(value, expected) {
  const actual = Buffer.from(value || '');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
function respond(response, status, message, complete) {
  response.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'"
  });
  response.end(message, complete);
}
async function exchange(request, credentials, signal) {
  try {
    const response = await request(new URL('token', signIn), {
      method: 'POST', body: new URLSearchParams(credentials),
      redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(20000)])
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw Error();
    }
    if (!response.body) throw Error();
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > 65536) throw Error();
        chunks.push(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally { reader.releaseLock(); }
    const { access_token: token, token_type: type, scope } = JSON.parse(Buffer.concat(chunks, length).toString('utf8'));
    const requested = credentials.scope.slice(graphScope.length);
    if (typeof token !== 'string' || !/^[\x21-\x7e]{1,16384}$/.test(token) ||
        typeof type !== 'string' || type.toLowerCase() !== 'bearer' ||
        typeof scope !== 'string' || !scope.split(' ').some(value => value === requested || value === credentials.scope))
      throw Error();
    return token;
  } catch { throw new GraphError('GRAPH_SIGN_IN_EXCHANGE_FAILED'); }
}

export async function authorizeOneDrive(clientId, openBrowser, {
  request = fetch, timeout = 180000, signal = new AbortController().signal, write = false
} = {}) {
  if (!validOneDriveClientId(clientId))
    throw new GraphError('GRAPH_CLIENT_ID_REQUIRED');
  const scope = graphScope + (write === true ? 'Files.ReadWrite' : 'Files.Read');
  const state = randomBytes(32).toString('base64url');
  const expected = Buffer.from(state);
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  let finish, settled = false, origin;
  const reply = new Promise(resolve => { finish = resolve; });
  const server = createServer({ maxHeaderSize: 8192 }, (request, response) => {
    if (request.method !== 'GET' || request.headers.host !== origin?.host ||
        !request.url?.startsWith(callbackPath + '?') || request.url.length > 8192) {
      respond(response, 404, 'Open Microsoft sign-in from Writ.');
      return;
    }
    const query = new URL(request.url, origin).searchParams;
    if (settled || query.getAll('state').length !== 1 || !same(query.get('state'), expected)) {
      respond(response, 400, 'This sign-in response does not match Writ.');
      return;
    }
    const code = query.get('code');
    const granted = query.getAll('code').length === 1 && /^[\x21-\x7e]{1,4096}$/.test(code || '') && !query.has('error');
    settled = true;
    respond(response, 200, granted ? 'Microsoft responded. Return to Writ.' : 'Sign-in was not completed. Return to Writ to retry.',
      () => finish(granted ? code : null));
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 10000;
  server.maxConnections = 8;
  const cancel = () => { settled = true; finish(null); };
  let timer;
  try {
    if (signal.aborted) throw new GraphError('GRAPH_SIGN_IN_NOT_COMPLETED');
    signal.addEventListener('abort', cancel, { once: true });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    if (signal.aborted) throw new GraphError('GRAPH_SIGN_IN_NOT_COMPLETED');
    origin = new URL('http://localhost:' + server.address().port);
    const redirect = new URL(callbackPath, origin).href;
    const authorize = new URL('authorize', signIn);
    authorize.search = new URLSearchParams({
      client_id: clientId, redirect_uri: redirect, response_type: 'code',
      response_mode: 'query', scope, state, prompt: 'select_account',
      code_challenge: challenge, code_challenge_method: 'S256'
    });
    timer = setTimeout(cancel, timeout);
    await openBrowser(authorize.href);
    const code = await reply;
    if (!code || signal.aborted) throw new GraphError('GRAPH_SIGN_IN_NOT_COMPLETED');
    return await exchange(request, {
      client_id: clientId, redirect_uri: redirect, grant_type: 'authorization_code',
      scope, code, code_verifier: verifier
    }, signal);
  } catch (error) {
    if (error instanceof GraphError) throw error;
    throw new GraphError('GRAPH_SIGN_IN_UNAVAILABLE');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    settled = true;
    server.close();
    server.closeAllConnections();
  }
}
