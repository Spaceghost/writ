// Loopback HTTP example for synthetic Bend quotes. No content or payment
// authority is present, and this server is not included in the installer.
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

export async function startCheckoutPreview(policy, elapsed = () => Math.floor(process.uptime())) {
  let origin;
  const server = createServer({ maxHeaderSize: 8192 }, (request, response) => {
    const json = (status, body, headers = {}) => {
      response.writeHead(status, {
        'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers
      });
      response.end(JSON.stringify(body));
    };
    if (request.headers.host !== new URL(origin).host) return json(403, { error: 'Unknown preview host.' });
    if (request.method !== 'GET') return json(405, { error: 'Use GET to inspect an example.' }, { Allow: 'GET' });
    const path = request.url;
    if (path !== '/checkout/file' && path !== '/checkout/folder')
      return json(404, { error: 'Choose /checkout/file or /checkout/folder.' });
    if (request.headersDistinct['payment-signature'])
      return json(501, { error: 'This preview does not accept payments.' });
    try {
      const now = elapsed();
      const folder = path === '/checkout/folder';
      const terms = policy.terms(folder, now);
      if (!terms) return json(410, { error: 'This preview quote expired.' });
      const match = /^([1-9][0-9]{0,19})\t([0-9]{1,10})\t(eip155:[0-9]{1,10})\t(0x[0-9a-f]{40})\t(0x[0-9a-f]{40})\n$/.exec(terms);
      if (!match) throw Error();
      const [, amount, deadline, network, asset, payTo] = match;
      const message = 'Preview only. Do not send a payment.';
      const challenge = {
        x402Version: 2, error: message,
        resource: {
          url: origin + path, description: folder ? 'Example folder snapshot' : 'Example file revision',
          mimeType: folder ? 'application/zip' : 'application/octet-stream'
        },
        accepts: [{ scheme: 'exact', network, asset, payTo, amount, maxTimeoutSeconds: Number(deadline) - now,
          extra: { assetTransferMethod: 'eip3009', name: 'Writ Demo Token', version: '1' } }]
      };
      return json(402, { error: message }, { 'PAYMENT-REQUIRED': Buffer.from(JSON.stringify(challenge)).toString('base64') });
    } catch {
      return json(503, { error: 'The preview quote could not be prepared.' });
    }
  });
  server.maxConnections = 8;
  await new Promise((accept, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', accept);
  });
  origin = 'http://127.0.0.1:' + server.address().port;
  return { origin, close: () => new Promise((accept, reject) => server.close(error => error ? reject(error) : accept())) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [model] = process.argv.slice(2);
  if (!model || process.argv.length !== 3) throw Error('Pass the generated CheckoutPreview.mjs Bend module.');
  const { default: policy } = await import(pathToFileURL(resolve(model)));
  const { origin } = await startCheckoutPreview(policy);
  console.log(`Synthetic x402 preview (no payment)\n${origin}/checkout/file\n${origin}/checkout/folder`);
}
