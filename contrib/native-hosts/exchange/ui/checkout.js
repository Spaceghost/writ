// The tab keeps only a temporary signing key. No extension, key import,
// wallet service or RPC is involved. A user explicitly approves each retry.
import { makeWallet } from './evm.mjs';
export { makeWallet };

export async function checkout(tab, ticket, sequence, wallet) {
  const url = location.origin + '/api/x402/' + ticket.id;
  const post = (extra = {}) => fetch(url, {
    method: 'POST', body: String(sequence), redirect: 'error', cache: 'no-store',
    signal: AbortSignal.timeout(60000),
    headers: { 'X-Writ-Session': tab, 'Content-Type': 'application/octet-stream', ...extra }
  });
  const first = await post();
  if (first.status !== 402) throw Error('This checkout is unavailable. Check your activity.');
  const challenge = JSON.parse(atob(first.headers.get('payment-required')));
  const accepted = challenge.accepts[0];
  // Never let a challenge redirect a click to another asset, address or
  // amount. The server independently validates every signed and HTTP field.
  if (challenge.x402Version !== 2 || challenge.accepts.length !== 1 || challenge.resource.url !== url ||
      accepted.scheme !== 'exact' || accepted.payTo !== ticket.code || accepted.network !== 'eip155:31337' ||
      accepted.asset !== '0x5752495400000000000000000000000000000001' || accepted.extra.name !== 'Writ Test USD' ||
      accepted.extra.version !== '1' || accepted.maxTimeoutSeconds !== 60 ||
      accepted.extra.assetTransferMethod !== 'eip3009' || accepted.amount !== String(ticket.cents * 10000)) {
    throw Error('The payment request changed. Nothing was signed.');
  }
  const now = Math.floor(Date.parse(first.headers.get('date')) / 1000);
  if (!Number.isInteger(now) || ticket.until <= now) throw Error('The payment window ended.');
  const payload = wallet.sign(accepted, String(now - 60), String(Math.min(now + 60, ticket.until)));
  const signature = btoa(JSON.stringify({ x402Version: 2, resource: challenge.resource, accepted, payload }));
  const response = await post({ 'PAYMENT-SIGNATURE': signature });
  if (!response.ok) throw Error('Checkout did not complete here. Check Activity for a receipt before trying again.');
  const payment = JSON.parse(atob(response.headers.get('payment-response')));
  if (payment.success !== true || payment.network !== accepted.network || payment.payer !== wallet.address ||
      !/^0x[0-9a-f]{64}$/.test(payment.transaction)) throw Error('Check your inbox for the verified receipt.');
  return { delivered: await response.arrayBuffer(), transaction: payment.transaction.slice(2) };
}
