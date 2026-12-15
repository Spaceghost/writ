import { existsSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { openStore } from './store.mjs';
import { serve } from './server.mjs';
import { driveLinks } from './drive.mjs';
import { makeDevices, loadDevices } from './devices.mjs';
import { verifyReceipt, verifyHistory } from './receipts.mjs';
import { saveBackup, restoreBackup } from './snapshots.mjs';

const root = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)));
const sourceUsage = `Writ Exchange · public samples, local credits and test payments

  node contrib/native-hosts/exchange/run.mjs --demo
  node contrib/native-hosts/exchange/run.mjs --data DIR --members Mara,Theo,Inez
  node contrib/native-hosts/exchange/run.mjs --data DIR
  node contrib/native-hosts/exchange/run.mjs --data DIR --summary
  node contrib/native-hosts/exchange/run.mjs --data DIR --backup NEW_PRIVATE_BACKUP_DIR
  node contrib/native-hosts/exchange/run.mjs --data NEW_DIR --restore BACKUP_DIR --sha256 TRUSTED_DIGEST
  node contrib/native-hosts/exchange/run.mjs --data DIR --invoices
  node contrib/native-hosts/exchange/run.mjs --data DIR --lookup-reference pilot-001
  node contrib/native-hosts/exchange/run.mjs --data DIR --fingerprint
  node contrib/native-hosts/exchange/run.mjs --check-receipt receipt.writ --item FILE --issuer PUBLIC_FINGERPRINT
  node contrib/native-hosts/exchange/run.mjs --check-history readings.ndjson --issuer PUBLIC_FINGERPRINT
  node contrib/native-hosts/exchange/run.mjs --data DIR --confirm-invoice ID --buyer Theo --seller Mara --cents 105 --code CODE --reference pilot-001
  node contrib/native-hosts/exchange/run.mjs --data DIR --drive Mara=DRIVE_STATE_DIR
  node contrib/native-hosts/exchange/run.mjs --data DIR --make-devices PRIVATE_DIR --address 127.0.0.2 --device Theo --device Inez
  node contrib/native-hosts/exchange/run.mjs --data DIR --devices PRIVATE_DIR --device-port 9443

Use an operator-private directory outside the checkout. --members initializes
a new exchange. --demo creates a separate fictional market. Restart an existing
exchange with --data alone. --port selects a loopback port (default random).
Only use --drive with the owner's permission and a public sample catalog.
This gives that member read-only access to the selected Drive for file sales.
Only --devices adds a private HTTPS listener. Issuing new credentials uses
OpenSSL 3 or newer. Pair each device privately with its own certificate.
Use local storage only. Backups include the private receipt signing key.
Keep each checksum separately. Stop the old server before restoring a copy.
Invoicing records an independently observed test payment. Use a unique opaque
reference of 1 to 64 lowercase letters, digits, underscores or hyphens.
Never pass account details or confidential values on the command line.
Use --summary on an existing workspace for an aggregate report without opening a listener.`;

export async function launch(load, portable = false) {
  const usage = portable ? sourceUsage.replaceAll('node contrib/native-hosts/exchange/run.mjs', './writ-exchange')
    + '\n  ./writ-exchange --source PORT FEED_ID' :
    sourceUsage + '\nSet WRIT_BEND to the path of a verified Bend 2.0.39 executable if needed.';
  const { values } = parseArgs({ options: {
    summary: { type: 'boolean' }, data: { type: 'string' }, members: { type: 'string' }, demo: { type: 'boolean' },
    backup: { type: 'string' }, restore: { type: 'string' }, sha256: { type: 'string' },
    invoices: { type: 'boolean' }, 'confirm-invoice': { type: 'string' },
    fingerprint: { type: 'boolean' }, 'lookup-reference': { type: 'string' },
    'check-receipt': { type: 'string' }, 'check-history': { type: 'string' },
    item: { type: 'string' }, issuer: { type: 'string' },
    buyer: { type: 'string' }, seller: { type: 'string' }, cents: { type: 'string' },
    code: { type: 'string' }, reference: { type: 'string' },
    'make-devices': { type: 'string' }, address: { type: 'string' }, devices: { type: 'string' },
    device: { type: 'string', multiple: true, default: [] }, 'device-port': { type: 'string', default: '0' },
    drive: { type: 'string', multiple: true, default: [] },
    port: { type: 'string', default: '0' }, help: { type: 'boolean', short: 'h' }
  } });
  const confirm = values['confirm-invoice'];
  const supplied = [values.buyer, values.seller, values.cents, values.code, values.reference];
  const provision = values['make-devices'], remotePort = values['device-port'];
  const history = values['check-history'], check = history ?? values['check-receipt'];
  const reference = values['lookup-reference'];
  const { backup, restore, sha256 } = values;
  const admin = [values.summary, values.invoices, values.fingerprint, reference !== undefined, backup !== undefined, restore !== undefined,
    confirm !== undefined, provision !== undefined].filter(Boolean).length;
  if (backup === '' || (restore !== undefined ? !restore || !/^[a-f0-9]{64}$/.test(sha256) : sha256 !== undefined)) throw Error(usage);
  if (history !== undefined && (values.item !== undefined || values['check-receipt'] !== undefined)) throw Error(usage);
  if (check === undefined ? (values.item !== undefined || values.issuer !== undefined) :
      (!check || (!history && !values.item) || !/^[a-f0-9]{64}$/.test(values.issuer) || admin || values.demo || values.data !== undefined ||
        values.devices !== undefined || values.drive.length || values.members !== undefined || values.port !== '0')) throw Error(usage);
  if (provision !== undefined ? (!provision || !values.address || !values.device.length) :
      (values.address !== undefined || values.device.length)) throw Error(usage);
  if (values.devices !== undefined ? (!values.devices || admin || values.demo || !values.data || values.members !== undefined) :
      remotePort !== '0') throw Error(usage);
  if (admin && (admin !== 1 || !values.data || values.demo || values.members !== undefined ||
      (!confirm && values.drive.length) || values.port !== '0')) throw Error('Select one operator command with --data DIR.');
  if (confirm === undefined ? supplied.some(x => x !== undefined) :
      (!/^[1-9][0-9]{0,8}$/.test(confirm) || !supplied.every(Boolean) ||
        !/^[1-9][0-9]{0,4}$/.test(values.cents) || !/^0x[a-f0-9]{40}$/.test(values.code))) throw Error(usage);
  if (values.help || (!values.demo && !values.data && !check)) return console.log(usage);
  if (values.demo && (values.members !== undefined || values.drive.length)) throw Error(usage);
  for (const port of [values.port, remotePort]) {
    if (!/^(0|[1-9][0-9]{0,4})$/.test(port) || Number(port) > 65535) throw Error(usage);
  }
  if (!process.getuid) throw Error('This local profile requires POSIX file modes.');
  process.umask(0o077);
  const temporary = realpathSync(tmpdir());
  const fromRoot = relative(root, temporary);
  if (fromRoot !== '..' && !fromRoot.startsWith('..' + sep)) throw Error('Set TMPDIR outside the checkout.');
  if (check) {
    const { policy } = await load(false, temporary, true);
    if (history) {
      const count = verifyHistory(policy.monitor, history, values.issuer);
      if (!count) throw Error('History did not match the trusted issuer, signed readings or version order.');
      console.log('Verified signed readings in this file:', count);
      console.log('This checks individual deliveries. Other readings may be absent.');
      return;
    }
    const text = verifyReceipt(policy.monitor, check, values.item, values.issuer);
    if (!text) throw Error('Receipt did not match the trusted issuer, signature or file.');
    process.stdout.write('Verified signed receipt and matching bytes. No access or resale rights granted.\n' + text);
    return;
  }
  const directory = values.data ? resolve(values.data) : mkdtempSync(join(temporary, 'writ-demo-'));
  if (restore) {
    const { policy } = await load(false, temporary);
    const tip = restoreBackup(restore, directory, sha256, policy);
    console.log('Restored through event', tip.revision, 'in', directory);
    console.log('Issuer SHA-256', tip.domain);
    console.log('No listener was started. Reconcile later activity before using this copy. Keep the old server stopped.');
    return;
  }
  if (!values.demo && !values.members && !existsSync(join(directory, 'exchange.sqlite'))) throw Error(usage);

  const { policy, samples } = await load(values.demo, temporary);
  const store = openStore(directory, policy, { names: values.members, samples });
  const running = [];
  try {
    if (backup) {
      const tip = await saveBackup(store, directory, backup, policy);
      console.log('Private backup through event', tip.revision, 'in', resolve(backup));
      console.log('Issuer SHA-256', tip.domain);
      console.log('Save this checksum separately. Backup SHA-256', tip.sha256);
      return;
    }
    if (values.fingerprint) {
      console.log(store.domain);
      return;
    }
    if (reference !== undefined) {
      const row = store.confirmation(reference);
      if (!row) throw Error('No committed invoice for this reference in this workspace.');
      const [, id, buyer, seller, cents, listing, version, at, proof] = row.trimEnd().split('\t');
      console.log('invoice\tbuyer\tseller\tcents\tlisting\tversion\tconfirmed_utc\tpayment_id');
      console.log([id, store.names[buyer - 1], store.names[seller - 1], cents, listing, version,
        new Date(Number(at) * 1000).toISOString(), proof].join('\t'));
      return;
    }
    if (provision) {
      const group = makeDevices(provision, values.address, values.device, store);
      console.log('Created 30-day device credentials in', resolve(provision));
      console.log('Verify the SHA-256 fingerprint of authority.pem separately', group.authority);
      for (const { device, name } of group.members) console.log(name.padEnd(24), 'device-' + device + '.p12');
      console.log('Share only the public authority and each assigned bundle privately. Send its password separately.');
      console.log('Keep server.key and the rest of this directory private. No listener was started.');
      return;
    }
    if (values.summary) {
      process.stdout.write(store.summary());
      return;
    }
    if (values.invoices) {
      console.log('invoice\tbuyer\tseller\tcents\tcode\tlisting\tversion\tuntil_utc');
      for (const row of store.invoices().trimEnd().split('\n').filter(Boolean)) {
        const [, serial, id, version, , seller, buyer, cents, code, until] = row.split('\t');
        console.log([serial, store.names[buyer - 1], store.names[seller - 1], cents, code,
          id, version, new Date(Number(until) * 1000).toISOString()].join('\t'));
      }
      return;
    }
    if (store.demo && values.drive.length) throw Error('Use a separate member workspace to link Writ Drive.');
    const drives = driveLinks(store.names, values.drive);
    if (confirm) {
      const buyer = store.names.indexOf(values.buyer) + 1, seller = store.names.indexOf(values.seller) + 1;
      if (!buyer || !seller) throw Error('Unknown buyer or seller.');
      const result = await store.confirm(buyer, confirm, seller, values.cents, values.code, values.reference, drives);
      if (result !== 'OK') throw Error('Invoice unavailable or confirmation refused. Check its status and reference.');
      console.log('Recorded test payment and delivered invoice #' + confirm + '.');
      return;
    }
    const devices = values.devices ? loadDevices(values.devices, store) : undefined;
    const server = await serve(store, { port: Number(values.port), drives, portable });
    running.push(server);
    if (devices) running.push(await serve(store, { port: Number(remotePort), devices, drives, portable }));
    console.log('\nWrit Exchange · credits and test payments' + (store.demo ? ' · fictional samples' : ''));
    console.log('Private data directory', directory);
    console.log('Public receipt issuer SHA-256', store.domain);
    console.log('Open each one-use link in a separate tab. Anyone with a link can take that seat.');
    for (const { name, url } of server.links) console.log(name.padEnd(24), url);
    if (devices) {
      console.log('Private HTTPS links require each assigned device certificate.');
      for (const { name, device, url } of running[1].links) console.log(name.padEnd(24), 'device-' + device, url);
    }
    console.log('Press Ctrl+C to stop. Restart with --data and the same directory for fresh links.');
    await new Promise(resolve => {
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    });
  } finally {
    await Promise.all(running.map(server => server.close()));
    store.close();
  }
}

export function stop(error) {
  console.error(error.message);
  process.exitCode = 1;
}
