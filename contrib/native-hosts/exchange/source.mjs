// A foreground line transport. Never open a file, sensor, inbox or member
// session. A partial final line is not a publication. No automatic retries.
import { setTimeout as delay } from 'node:timers/promises';
import { ephemeral } from './signatures.mjs';

const usage = 'Usage: node contrib/native-hosts/exchange/source.mjs PORT FEED_ID\n' +
  'Supply one original public sample per line on standard input. No personal or protected data.';

async function* lines(input) {
  let pending = Buffer.alloc(0);
  for await (const chunk of input) {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      const part = chunk.subarray(start, end < 0 ? chunk.length : end);
      if (pending.length + part.length > 4097) throw Error('Line too long. Stopped before posting it.');
      pending = Buffer.concat([pending, part]);
      if (end < 0) break;
      if (pending.at(-1) === 13) pending = pending.subarray(0, -1);
      if (!pending.length || pending.length > 4096) throw Error('A line must contain 1 to 4096 bytes.');
      yield pending;
      pending = Buffer.alloc(0);
      start = end + 1;
    }
  }
  if (pending.length) throw Error('Missing final newline. The incomplete line was not posted.');
}

async function main([port, feed, ...extra]) {
  if (port === '--help') return console.log(usage);
  if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535 ||
      !/^[1-9][0-9]{0,8}$/.test(feed) || extra.length) throw Error(usage);
  const url = 'http://127.0.0.1:' + port + '/api/source';
  const local = { redirect: 'error', credentials: 'omit' };
  const response = await fetch(url + '/challenge', { ...local, signal: AbortSignal.timeout(5000) });
  const challenge = await response.text();
  if (!response.ok || !/^[0-9a-f]{64}$/.test(challenge)) throw Error('No local exchange challenge.');
  const signer = ephemeral();
  async function send(header, reading = Buffer.alloc(0)) {
    const body = Buffer.concat([Buffer.from(header + '\n', 'ascii'), reading]);
    const reply = await fetch(url, {
      ...local, method: 'POST', body, signal: AbortSignal.timeout(10000),
      headers: {
        'content-type': 'application/octet-stream',
        'x-writ-key': signer.key, 'x-writ-signature': signer.signature(challenge, body)
      }
    });
    if (!reply.ok) throw Error('Exchange refused the request. Check the feed before posting again.');
    return reply.text();
  }
  async function cursor() {
    const scope = await send('INFO\t' + feed);
    if (scope === 'WAIT') return;
    if (!/^\d{1,10}\t\d{1,10}\t\d{1,10}\t\d{1,10}$/.test(scope)) throw Error('Invalid source reply.');
    const [generation, head, remaining, until] = scope.split('\t');
    return { generation, head, remaining, until };
  }

  console.error('Approve this public key on feed #' + feed + ' in Selling → Connect source.');
  console.error(signer.key);
  let scope;
  const end = performance.now() + 300000;
  while (performance.now() < end) {
    scope = await cursor();
    if (scope) break;
    await delay(1000);
  }
  if (!scope) throw Error('Pairing timed out. Start again for a new key.');
  console.error('Connected. Up to ' + scope.remaining + ' public lines before ' +
    new Date(Number(scope.until) * 1000).toISOString() + '. Press Ctrl+C to stop.');
  const expiry = setTimeout(() => process.stdin.destroy(), Math.max(1, Number(scope.until) * 1000 - Date.now()));
  try {
    for await (const reading of lines(process.stdin)) {
      const result = await send(['PUSH', feed, scope.generation, scope.head].join('\t'), reading);
      if (result !== 'OK') throw Error('Uncertain response. Check the feed before posting again.');
      console.error('Posted ' + reading.length + ' bytes to feed #' + feed + '.');
      const next = await cursor();
      if (!next || next.generation !== scope.generation) {
        console.error('Approval ended. No more lines will be sent.');
        return;
      }
      scope = next;
    }
    console.error('Input ended. Disconnect this source in Selling to resume manual posts.');
  } finally {
    clearTimeout(expiry);
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error('Source stopped.', error.message);
  process.exitCode = 1;
});
