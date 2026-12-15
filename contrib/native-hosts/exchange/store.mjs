// Local I/O only. The event log stores the inputs of the pinned deterministic
// Bend monitor. No native reconstruction of grants, balances or deliveries.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { authentic } from './signatures.mjs';
import { digestOf, driveModel, MAX_FILE } from './drive.mjs';
import { confirmed, observation, referenceDigest, signed } from './payments.mjs';
import { generateIssuer, issuer } from './receipts.mjs';

const source = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)));
const version = 'WRIT-EXCHANGE4';
const evmDigest = '23b136ef3f54e6ffa428f18849a58bad27fb41c9786435d0ffe402db213e9c5f';
const bounded = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;

function requireValid(ok) {
  if (!ok) throw Error('Exchange journal is inconsistent or belongs to another policy or roster.');
}

function seal(...fields) {
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

export async function loadPolicy(path, codec = process.env.WRIT_EXCHANGE_EVM) {
  const file = realpathSync(path);
  const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
  const { default: monitor } = await import(pathToFileURL(file));
  const bytes = readFileSync(codec);
  if (digestOf(bytes) !== evmDigest) throw Error('Expected the pinned EVM codec.');
  const { recover } = await import('data:text/javascript;base64,' + bytes.toString('base64'));
  return { monitor, hash, recover, bytes };
}

export function outsideCheckout(path) {
  const fromRoot = relative(source, path);
  if (!isAbsolute(fromRoot) && fromRoot !== '..' && !fromRoot.startsWith('..' + sep)) {
    throw Error('Choose a private data directory outside the source checkout.');
  }
}

function privateFile(directory, initialize) {
  const folder = resolve(directory);
  outsideCheckout(folder);
  let ancestor = folder;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  outsideCheckout(resolve(realpathSync(ancestor), relative(ancestor, folder)));
  if (initialize) mkdirSync(folder, { recursive: true, mode: 0o700 });
  const base = realpathSync(folder);
  outsideCheckout(base);
  const info = lstatSync(folder);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) {
    throw Error('The exchange needs an owner-only directory with mode 0700.');
  }
  const path = join(base, 'exchange.sqlite');
  // SQLite owns these files. Never open a shared sidecar, symlink or an
  // abandoned journal next to a newly created database.
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const aux = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (aux) requireValid(existsSync(path) && aux.isFile() && aux.nlink === 1 &&
      aux.uid === process.getuid() && !(aux.mode & 0o077));
  }
  let create = false;
  if (initialize) {
    try {
      closeSync(openSync(path, 'wx', 0o600));
      create = true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const file = lstatSync(path);
  requireValid(file.isFile() && file.nlink === 1 && file.uid === process.getuid() && !(file.mode & 0o077));
  return { path, create };
}

// A short printable header and a separate binary body. Reject controls and
// oversized fields before entering the generated runtime. Semantic parsing,
// sequence validation and all quotas on actions belong to Bend.
export function frame(bytes) {
  const separator = bytes.indexOf(10);
  if (separator < 1 || separator > 384 || bytes.length - separator - 1 > 4096) return;
  const header = bytes.subarray(0, separator).toString('latin1');
  if (/[^\t -~]/.test(header)) return;
  return { header, body: bytes.subarray(separator + 1).toString('hex') };
}

export function openStore(directory, { monitor, hash, recover, bytes: codec }, { names, samples } = {}) {
  if (!process.getuid) throw Error('The private journal currently requires a POSIX account.');
  const supplied = samples ? samples.members() : names;
  if (supplied !== undefined && (typeof supplied !== 'string' || supplied.length > 199 ||
      !monitor.member(monitor.initial(supplied), 1))) throw Error('Supply 2 to 8 unique member names.');
  const drive = driveModel(monitor);
  const { path, create } = privateFile(directory, supplied !== undefined);
  const db = new DatabaseSync(path);
  let roster, state, digest, demo, domain, signer, secret;
  function setup() {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=2500');
    // Use a SQLite release with the WAL reset fix. Keep all processes and
    // all sidecars on this host. Never change an unknown database's mode.
    const [major, minor, patch] = db.prepare('SELECT sqlite_version() AS v').get().v.split('.').map(Number);
    if (major < 3 || (major === 3 && (minor < 51 || (minor === 51 && patch < 3)))) {
      throw Error('The Exchange needs SQLite 3.51.3 or newer. Use the packaged runtime.');
    }
    const mode = db.prepare(create ? 'PRAGMA journal_mode=WAL' : 'PRAGMA journal_mode').get();
    requireValid(mode.journal_mode === 'wal');
    db.exec('PRAGMA synchronous=FULL');
    requireValid(db.prepare('PRAGMA synchronous').get().synchronous === 2);
    db.exec(create ? 'BEGIN IMMEDIATE' : 'BEGIN');
    if (create) {
      roster = supplied;
      demo = samples ? 1 : 0;
      secret = generateIssuer();
      domain = issuer(secret).domain;
      db.exec(`
        CREATE TABLE workspace (
          id INTEGER PRIMARY KEY CHECK(id=1), format TEXT NOT NULL, policy TEXT NOT NULL,
          names TEXT NOT NULL, demo INTEGER NOT NULL, domain TEXT NOT NULL CHECK(length(domain)=64),
          issuer BLOB NOT NULL CHECK(length(issuer)=48), revision INTEGER NOT NULL, digest TEXT NOT NULL
        ) STRICT;
        CREATE TABLE objects (
          digest TEXT PRIMARY KEY CHECK(length(digest)=64),
          bytes BLOB NOT NULL CHECK(length(bytes) BETWEEN 1 AND 16777216)
        ) STRICT;
        CREATE TABLE events (
          revision INTEGER PRIMARY KEY CHECK(revision BETWEEN 1 AND 1024),
          actor INTEGER NOT NULL CHECK(actor BETWEEN 0 AND 8),
          stamp INTEGER NOT NULL CHECK(stamp BETWEEN 0 AND 4294967295),
          header TEXT NOT NULL CHECK(length(header) BETWEEN 1 AND 384),
          payload BLOB NOT NULL CHECK(length(payload)<=4096), digest TEXT NOT NULL,
          proof TEXT NOT NULL CHECK((actor>0 AND length(proof)=0) OR (actor=0 AND length(proof)=256)),
          evidence TEXT NOT NULL CHECK(length(evidence)<=2100000)
        ) STRICT;`);
      db.prepare('INSERT INTO workspace VALUES(1,?,?,?,?,?,?,0,?)')
        .run(version, hash, roster, demo, domain, secret, seal(version, hash, evmDigest, roster, demo, domain));
    }
    const meta = db.prepare('SELECT * FROM workspace WHERE id=1').get();
    requireValid(meta?.format === version && meta.policy === hash && meta.names.length <= 199 &&
      (names === undefined || meta.names === names) && (!samples || meta.demo === 1));
    roster = meta.names;
    demo = meta.demo;
    domain = meta.domain;
    secret = Buffer.from(meta.issuer);
    signer = issuer(secret);
    requireValid(signer.domain === domain);
    state = monitor.workspace(roster, domain);
    requireValid(monitor.member(state, 1));
    digest = seal(version, hash, evmDigest, roster, demo, domain);
    refresh();
    if (create && samples) {
      const now = seconds();
      for (const line of samples.commands().trimEnd().split('\n')) {
        const [slot, ...fields] = line.split('\t');
        const body = fields.pop();
        requireValid(installed(append(Number(slot), now, { header: fields.join('\t'), body })) === 'OK');
      }
      for (const line of samples.files().trimEnd().split('\n')) {
        const [slot, ...fields] = line.split('\t');
        const content = fields.pop();
        const header = fields.join('\t');
        const plan = monitor.file_plan(state, Number(slot), now, header);
        const result = appendFile(Number(slot), now, header, plan, '',
          content === '-' ? null : Buffer.from(content, 'hex'));
        requireValid(installed(result) === 'OK');
      }
      for (const line of samples.requests().trimEnd().split('\n')) {
        const [slot, ...fields] = line.split('\t');
        requireValid(installed(append(Number(slot), now, { header: fields.join('\t'), body: '' })) === 'OK');
      }
    }
    db.exec('COMMIT');
  }
  function seconds() {
    const now = Math.floor(Date.now() / 1000);
    requireValid(bounded(now, 0xffffffff));
    return now;
  }
  function object(size, digest) {
    requireValid(size > 0 && bounded(size, MAX_FILE) && /^[a-f0-9]{64}$/.test(digest));
    const row = db.prepare('SELECT bytes FROM objects WHERE digest=? AND length(bytes)=?').get(digest, size);
    requireValid(row && digestOf(row.bytes) === digest);
    return Buffer.from(row.bytes);
  }
  function filePlan(previous, actor, stamp, header, proof) {
    return proof ? monitor.payment_plan(previous, actor, stamp, header, proof)
      : monitor.file_plan(previous, actor, stamp, header);
  }
  function fileChange(previous, actor, stamp, header, evidence) {
    const [plan, catalog, size, digest, payment] = JSON.parse(evidence);
    const proof = payment === null ? '' : observation(payment, header, recover);
    requireValid(plan && plan === filePlan(previous, actor, stamp, header, proof) &&
      JSON.stringify([plan, catalog, size, digest, payment]) === evidence);
    const restored = catalog ? drive.restore(catalog) : drive.empty();
    const content = digest ? object(size, digest) : null;
    const checked = [restored, size, digest, content?.length ?? 0, content ? digestOf(content) : ''];
    return proof ? monitor.payment_submit(previous, actor, stamp, header, proof, ...checked)
      : monitor.file_submit(previous, actor, stamp, header, ...checked);
  }
  function apply(previous, actor, stamp, header, body, proof, evidence) {
    let change;
    if (evidence) {
      requireValid(actor > 0 && !body && !proof);
      change = fileChange(previous, actor, stamp, header, evidence);
    } else if (actor === 0) change = monitor.push(previous, proof.slice(0, 64), stamp, header, body);
    else change = monitor.submit(previous, actor, stamp, header, body);
    const code = monitor.status(change);
    if (code !== 'OK') return { code };
    const next = monitor.next(change);
    requireValid(monitor.current(next) === monitor.current(previous) + 1);
    return { code, state: next };
  }
  // Verify the pinned monitor, contiguous records and the committed tip before
  // acting. A trusted second local process may have appended a suffix.
  function refresh() {
    const meta = db.prepare('SELECT * FROM workspace WHERE id=1').get();
    let revision = monitor.current(state);
    requireValid(meta?.format === version && meta.policy === hash && meta.names === roster && meta.demo === demo &&
      meta.domain === domain && secret.equals(meta.issuer) &&
      bounded(meta.revision, 1024) && revision <= meta.revision &&
      db.prepare('SELECT count(*) AS n FROM events').get().n === meta.revision);
    if (revision === meta.revision) {
      requireValid(meta.digest === digest);
      return;
    }
    let restored = state, previous = digest;
    const suffix = db.prepare('SELECT * FROM events WHERE revision > ? ORDER BY revision');
    for (const row of suffix.iterate(revision)) {
      const { actor, stamp, header, payload, proof, evidence } = row;
      requireValid(row.revision === ++revision && bounded(actor, 8) && bounded(stamp, 0xffffffff) &&
        header.length <= 384 && !/[^\t -~]/.test(header) && payload.length <= 4096);
      const body = Buffer.from(payload).toString('hex');
      previous = seal(previous, revision, actor, stamp, header, body, proof, evidence);
      requireValid(previous === row.digest);
      if (actor === 0) {
        requireValid(authentic({
          key: proof.slice(0, 64), challenge: proof.slice(64, 128), signature: proof.slice(128)
        }, Buffer.concat([Buffer.from(header + '\n', 'ascii'), payload])));
      } else requireValid(proof === '');
      const result = apply(restored, actor, stamp, header, body, proof, evidence);
      requireValid(result.code === 'OK');
      restored = result.state;
    }
    requireValid(revision === meta.revision && previous === meta.digest);
    state = restored;
    digest = previous;
  }
  function append(actor, stamp, { header, body }, proof = '', evidence = '') {
    const result = apply(state, actor, stamp, header, body, proof, evidence);
    if (result.code !== 'OK') return result;
    const revision = monitor.current(result.state);
    const next = seal(digest, revision, actor, stamp, header, body, proof, evidence);
    db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?,?,?)')
      .run(revision, actor, stamp, header, Buffer.from(body, 'hex'), next, proof, evidence);
    const changed = db.prepare('UPDATE workspace SET revision=?, digest=? WHERE revision=? AND digest=?')
      .run(revision, next, revision - 1, digest);
    requireValid(changed.changes === 1);
    return { ...result, digest: next };
  }
  function transaction(write, work) {
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      refresh();
      const result = work();
      db.exec(write && result.code !== 'OK' ? 'ROLLBACK' : 'COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }
  function installed(result) {
    if (result.code === 'OK') {
      state = result.state;
      digest = result.digest;
    }
    return result.code;
  }
  function record(actor, request, proof) {
    return installed(transaction(true, () => append(actor, seconds(), request, proof)));
  }
  function appendFile(actor, stamp, header, plan, catalog, data, payment = null, proof = '') {
    if (!plan || filePlan(state, actor, stamp, header, proof) !== plan) return { code: 'FILE_UNAVAILABLE' };
    let size = 0, digest = '';
    if (data) {
      if (!data.length || data.length > MAX_FILE) return { code: 'INVALID_FILE' };
      size = data.length;
      digest = digestOf(data);
      db.prepare('INSERT INTO objects VALUES(?,?) ON CONFLICT(digest) DO NOTHING').run(digest, data);
    } else if (plan.startsWith('TAKE\t')) {
      const fields = plan.split('\t');
      digest = fields[4];
      size = Number(fields[5]);
    }
    return append(actor, stamp, { header, body: '' }, '', JSON.stringify([plan, catalog, size, digest, payment]));
  }
  async function transfer(actor, header, bytes, drives, live, payment = null) {
    const proof = payment === null ? '' : observation(payment, header, recover);
    const plan = transaction(false, () => filePlan(state, actor, seconds(), header, proof));
    if (!plan) return 'FILE_UNAVAILABLE';
    const [op, place, owner, version] = plan.split('\t');
    if ((op === 'ADD') !== (bytes.length > 0)) return 'INVALID_FILE';
    let catalog = '', data = bytes.length ? bytes : null;
    if (place === 's3') {
      const link = drives.get(Number(owner));
      if (!link) return 'FILE_UNAVAILABLE';
      const before = await link.observe(drive);
      catalog = before.text;
      if (op === 'TAKE') {
        if (!live() || !transaction(false, () => proof
          ? monitor.payment_fetch(state, actor, seconds(), header, proof, before.catalog)
          : monitor.file_fetch(state, actor, seconds(), header, before.catalog))) {
          return 'FILE_UNAVAILABLE';
        }
        data = await link.fetch(before, Number(version));
        const after = await link.observe(drive);
        if (before.etag !== after.etag || before.text !== after.text) return 'FILE_UNAVAILABLE';
        catalog = after.text;
      }
    }
    // No SQLite lock spans network I/O. Recompute the requested operation
    // from the latest log and check the session before installing the sale.
    return installed(transaction(true, () => live()
      ? appendFile(actor, seconds(), header, plan, catalog, data, payment, proof) : { code: 'SIGN_IN' }));
  }
  try {
    setup();
    return {
      names: roster.split(','), demo: demo === 1, codec, domain,
      // Only a dedicated operator process calls this method. Hold a single
      // read snapshot so writes on a separate server connection can continue.
      async snapshot(destination) {
        outsideCheckout(resolve(destination));
        outsideCheckout(realpathSync(dirname(destination)));
        closeSync(openSync(destination, 'wx', 0o600));
        db.exec('BEGIN');
        try {
          refresh();
          const revision = monitor.current(state);
          await backup(db, destination, { rate: 512 });
          return { domain, revision, digest };
        } finally { db.exec('ROLLBACK'); }
      },
      integrity() {
        return transaction(false, () => {
          requireValid(db.prepare('PRAGMA quick_check(1)').get().quick_check === 'ok');
          return { domain, revision: monitor.current(state), digest };
        });
      },
      file(actor, header, bytes, drives, live) {
        return transfer(actor, header, bytes, drives, live);
      },
      challenge(actor, serial) {
        return transaction(false, () => monitor.challenge(state, actor, seconds(), serial));
      },
      async pay(actor, seq, serial, origin, encoded, drives, live) {
        let authorization;
        try {
          authorization = signed(origin + '/api/x402/' + serial, encoded, recover);
        } catch {
          return { code: 'FORBIDDEN' };
        }
        const code = await transfer(actor, seq + '\tPAY\t' + serial, Buffer.alloc(0), drives, live,
          ['x402', origin, encoded]);
        if (code !== 'OK') return { code };
        const receipt = transaction(false, () => monitor.transaction_id(state, actor, serial));
        requireValid(receipt);
        return { code, authorization, receipt };
      },
      invoices() {
        return transaction(false, () => monitor.invoices(state, seconds()));
      },
      confirmation(reference) {
        return transaction(false, () => monitor.confirmation(state, referenceDigest(reference)));
      },
      statement(actor, serial) {
        return transaction(false, () => signer.attest(monitor.statement(state, actor, serial)));
      },
      confirm(buyer, serial, seller, cents, code, reference, drives = new Map()) {
        return transfer(buyer, 'CONFIRM\t' + serial, Buffer.alloc(0), drives, () => true,
          confirmed(seller, cents, code, reference));
      },
      async files(actor, link) {
        if (!link) return transaction(false, () => monitor.local_files(state, actor));
        const observation = await link.observe(drive);
        return transaction(false, () => monitor.linked_files(state, actor, observation.catalog));
      },
      submit(actor, request) {
        requireValid(actor > 0 && bounded(actor, 8));
        return record(actor, request);
      },
      deviceSubmit(actor, request) {
        requireValid(actor > 0 && bounded(actor, 8));
        if (!monitor.device_allowed(request.header, request.body)) return 'INVALID_REQUEST';
        return record(actor, request);
      },
      // The transport supplies its own challenge. Retain the signature for
      // replay and never interpret these requests as member commands.
      source(proof, bytes) {
        if (!authentic(proof, bytes)) return { status: 403, text: 'FORBIDDEN' };
        const request = frame(bytes);
        if (!request) return { status: 400, text: 'INVALID_REQUEST' };
        const { key, challenge, signature } = proof;
        const query = /^INFO\t([1-9][0-9]{0,8})$/.exec(request.header);
        if (query && !request.body) {
          const scope = transaction(false, () => monitor.source_info(state, key, seconds(), Number(query[1])));
          return { status: 200, text: scope || 'WAIT' };
        }
        const text = record(0, request, key + challenge + signature);
        return { status: text === 'OK' ? 200 : 409, text };
      },
      view(actor) {
        return transaction(false, () => monitor.view(state, actor, seconds()));
      },
      summary() {
        return transaction(false, () => {
          let history = monitor.report_start();
          for (const { header } of db.prepare('SELECT header FROM events ORDER BY revision').iterate())
            history = monitor.report_event(history, header);
          const result = monitor.report(state, history, seconds());
          requireValid(result);
          return result;
        });
      },
      inbox(actor, serial) {
        return transaction(false, () => {
          const authorized = monitor.inbox(state, actor, serial);
          if (!authorized.startsWith('FILE\t')) return authorized;
          const [, size, digest] = authorized.split('\t');
          return object(Number(size), digest);
        });
      },
      close() { db.close(); }
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
