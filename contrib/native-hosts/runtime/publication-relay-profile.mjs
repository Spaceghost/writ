// Synthetic reader and witness for check-publication-slot. All paths are
// private to the invoking probe; the bridge receives only the profile path.
import { spawnSync } from 'node:child_process';
import { openSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { supervisorPublicationHandler } from './publication-commit.mjs';
import { list } from './publication-recovery.mjs';

export async function fixture(config) {
  const { root, sha, store, outcome, keyFile, publicKey, slotHelper, witnessHelper, runner } = config;
  const [receiver, recovery, commit, authority, supervisor] = await Promise.all([
    config.receiverPath, config.recoveryPath, config.commitPath, config.authorityPath, config.supervisorPath,
  ].map(async path => (await import(pathToFileURL(path).href)).default));
  const initial = supervisor.relay_fixture(authority.parse_code(list(Buffer.from(sha, 'hex').swap32())).value);
  const signer = openSync(join(root, 'signer'), 'r');
  const key = openSync(keyFile, 'r');
  const anchor = { $: 'Anchor', store: authority.parse_code(list(Buffer.from(store, 'hex'))).value,
    key: list(Buffer.from(publicKey, 'hex')) };
  const invoke = (operation, input) => {
    const result = spawnSync(process.execPath, [runner, config.authorityPath, witnessHelper, store, operation],
      { input, stdio: ['pipe', 'pipe', 'pipe', signer, key] });
    if (result.status !== 0) throw Error('fixture witness failed');
    return result.stdout;
  };
  const recipient = openSync(join(root, 'recipient'), 'r');
  const binding = {
    receiver, recovery, commit,
    outbox: { helper: slotHelper, parseCode: authority.parse_code, directory: openSync(join(root, 'sender'), 'r') },
    witness: {
      anchor,
      observe: bytes => invoke('observe', bytes),
      advance(bytes) {
        if (outcome === 'uncertain') throw Error('fixture witness stopped before advance');
        invoke('advance', bytes);
      },
    },
    slotFor: key => ({ directory: recipient, key, sink: initial.resources.policy.sink }),
  };
  const policy = {
    initial: () => initial.owner, dispatch: supervisor.relay_dispatch, next: supervisor.relay_next, reply: supervisor.relay_reply,
  };
  const publication = Object.fromEntries(['begin', 'finish', 'parse_request', 'publication_step']
    .map(name => [name, supervisor[`SupervisorPublication:${name}`]]));
  const resources = outcome === 'denied' ? {
    ...initial.resources, reader: { ...initial.resources.reader, session: initial.file.session },
  } : initial.resources;
  const publish = supervisorPublicationHandler(binding, publication, (_owner, _file, sample) => ({
    sampleClock: () => sample, candidate: initial.candidate, resources,
    before: { $: 'Genesis', head: resources.head },
  }));
  return { policy, publish };
}
