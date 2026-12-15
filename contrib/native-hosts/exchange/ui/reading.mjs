// One deterministic wire projection for the browser and offline reader.
// A row is display data. Only the signed statement and measured bytes feed
// Bend's history checks. Re-encoding also catches altered extra JSON fields.
export function readingLine(attestation, base64) {
  const [, , receipt, listing, , seller, buyer, audience, published, delivered, order, payment, artifact] =
    attestation.split('\n').map(line => line.split('\t'));
  return JSON.stringify({
    format: 'writ.exchange.reading.v1', receipt: +receipt[1], listing: +listing[1], title: listing[3],
    version: +listing[2], publisher: seller[2], buyer: buyer[2], audience: audience[1] === '0' ? null : buyer[2],
    published: new Date(+published[1] * 1000).toISOString(), delivered: new Date(+delivered[1] * 1000).toISOString(),
    method: payment[1], amount: +payment[2], unit: payment[3], payment: payment[4] === '-' ? null : payment[4],
    automatic: order[1] === 'automatic', bounty: order[1] === 'bounty' ? +order[2] : null,
    size: +artifact[1], sha256: artifact[2], base64, attestation
  });
}

export function signedParts(text) {
  return /^([\t\n -~]{1,1535}\n)Ed25519\t([0-9a-f]{64})\t([0-9a-f]{128})\n$/.exec(text);
}
