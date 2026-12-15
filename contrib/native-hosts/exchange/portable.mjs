// Entry point for a package built by Package.py. The packaged monitor and
// samples are fixed by the checksums included with the local application.
import { fileURLToPath } from 'node:url';
import { loadPolicy } from './store.mjs';
import { launch, stop } from './cli.mjs';

async function bundled(demo) {
  const policy = await loadPolicy(fileURLToPath(new URL('../../../generated/exchange.mjs', import.meta.url)),
    fileURLToPath(new URL('../../../generated/evm.mjs', import.meta.url)));
  const samples = demo ? (await import('../../../generated/samples.mjs')).default : undefined;
  return { policy, samples };
}

launch(bundled, true).catch(stop);
