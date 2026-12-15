import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadPolicy } from './store.mjs';
import { launch, stop } from './cli.mjs';

const root = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)));

function build(out, file, target) {
  const installed = join(homedir(), '.local/share/writ-toolchains/bend-2.0.39/bend/bin/bend');
  const bend = process.env.WRIT_BEND || (existsSync(installed) ? installed : 'bend');
  const options = { cwd: root, env: { ...process.env, BEND_NO_TELEMETRY: '1' }, timeout: 120000, encoding: 'utf8' };
  if (execFileSync(bend, ['version'], options).trim() !== 'bend 2.0.39') throw Error('Bend 2.0.39 is required.');
  const path = join(out, target);
  execFileSync(bend, [file, '-o', path], options);
  return path;
}

async function compile(demo, temporary, offline = false) {
  const out = mkdtempSync(join(temporary, 'writ-exchange-build-'));
  try {
    const compiled = build(out, 'writfs/exchange/Exchange.bend', 'policy.mjs');
    if (offline) return { policy: { monitor: (await import(pathToFileURL(compiled))).default } };
    const codec = process.env.WRIT_EXCHANGE_EVM || join(out, 'evm.mjs');
    if (!process.env.WRIT_EXCHANGE_EVM) execFileSync('python3',
      [fileURLToPath(new URL('./crypto-tools/Build.py', import.meta.url)), codec], { timeout: 160000 });
    const policy = await loadPolicy(compiled, codec);
    const samples = demo
      ? (await import(pathToFileURL(build(out, 'examples/exchange/Samples.bend', 'samples.mjs')))).default
      : undefined;
    return { policy, samples };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

launch(compile).catch(stop);
