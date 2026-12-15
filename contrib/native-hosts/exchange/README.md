# Writ Exchange

Mara can sell a specific Drive revision to Theo for 12 credits. Inez can
reserve 20 credits for a request and accept the same file for 12. Theo
can then buy just the next two dock readings. A Drive price draft by
itself does none of this. The exchange handles the listing, buyer approval,
payment and recoverable delivery in one private market.

Use permitted **public samples only**. An operator controls the roster,
database, clock, storage and issuer key. The app has three ways to pay in
a test market. There is no bank transfer, blockchain submission, real
payout, public account registration or protected-data service.

[Field trial](../../../docs/EXCHANGE-PILOT.md) ·
[Bend monitor](../../../writfs/exchange/README.md) ·
[Contract and traceability](../../../openspec/traceability/local-feed-exchange.md) ·
[Verification](../../../verification/local-feed-exchange/README.md)

## Run the demo

In the extracted Linux x64 package, run

```sh
./writ-exchange --demo
```

From a source checkout on Linux, use [Bend 2.0.39](../../../docs/INSTALL.md),
Node 22.23.4 with its bundled SQLite, npm and Python 3.12 or later.

```sh
node contrib/native-hosts/exchange/run.mjs --demo
```

The source launcher compiles into a new temporary directory, loads the
generated modules and removes that build. It installs locked signature
dependencies there with npm lifecycle scripts disabled. Set `WRIT_BEND`
to the verified compiler path if needed. For repeat runs, build the codec
once in a **new directory outside this checkout** and point
`WRIT_EXCHANGE_EVM` at the file. The launcher checks its pinned digest.

```sh
build=$(mktemp -d)
export WRIT_EXCHANGE_EVM="$build/evm.mjs"
python3 contrib/native-hosts/exchange/crypto-tools/Build.py "$WRIT_EXCHANGE_EVM"
node contrib/native-hosts/exchange/run.mjs --demo
```

Keep the terminal private. The program prints its data directory, public
receipt issuer fingerprint and a **one-use link per seat**. Open each link
in a different tab on the host. A local link gives whoever redeems it that
seat. Invitations and sessions are process-local. A session needs the
cookie and tab secret and lasts up to eight hours. Use a private browser
profile on a trusted machine. Scanning a link in another program can
consume the invitation. Restart with the original directory for new links.

1. **Sell a file.** As Theo, buy **Bike station inventory**. Check
   `bike-stations.csv` in Inbox. As Mara, check Activity, then choose
   **Sell a file → Add a file to Drive**. Saving is private to the seat.
   Listing takes another approval, for the exact version, price and audience.
   Try saving a restricted sample and observe that it cannot be offered.
2. **Award a bounty.** As Inez, open **Bounties → Mine**. Review Mara's
   reply to the bike parking request. Paying 12 releases the remaining 8.
   As Theo, try posting another request. A seller can suggest an eligible
   current listing or create one. Replies are visible to that seller and
   buyer only. Answering moves no funds. A buyer can withdraw the request.
3. **Buy future readings.** As Theo, follow **Cedar Street bike docks**
   for two updates at 4 credits each. Choose that feed in Inbox. As Mara,
   post three readings from **Selling**. The first two arrive and cost
   8 credits total. Use **Export NDJSON** for signed copies in version order.

Closing a tab or signing out leaves orders, holds and publisher approvals
in place. Use the relevant stop, cancel or disconnect control. Closing a
listing stops future sales. A copy already delivered stays with the buyer.

## Run a private market

Commands below use the package. In a checkout substitute
`node contrib/native-hosts/exchange/run.mjs` for `./writ-exchange`, except
for the separate source command shown later.

```sh
market="$HOME/writ-pilot"
./writ-exchange --data "$market" --members Mara,Theo,Inez,Sol
```

Create the market once with 2–8 unique names. Use short aliases of 1–24
printable ASCII characters without commas or leading or trailing spaces.
The roster is fixed for the workspace. Use an owner-only directory on
local storage outside the app. Use Ctrl+C to stop. Keep the same build
and data directory to resume. The compiled monitor digest is pinned.
Never run two restored copies as independent markets with the same issuer.

```sh
./writ-exchange --data "$market"
./writ-exchange --data "$market" --summary
```

Run operator commands in another terminal while the server runs or with
the server stopped. `--summary` replays the journal and prints TSV without
names, content, credentials or links. Review available and reserved credits,
buyers, repeat buyers, answers, awards, automatic sales and capacity.
`credits_traded`, `x402_cents_traded` and `invoice_cents_confirmed` are
separate totals. A repeat buyer has multiple paid receipts. An automatic
delivery counts. The operator report has no member HTTP route.

| Limit | Behavior |
| --- | --- |
| 48 listings, 256 deliveries, 1,024 accepted events | Lifetime totals include closed listings and free deliveries. At the event limit the market becomes read-only. Existing buyers can still recover their copies. |
| 1–16,777,216 bytes per file | The local picker accepts a simple name up to 120 printable ASCII characters without a path. A new revision closes earlier local listings. |
| 1–4,096 bytes per reading | One complete line from a source or one explicitly supplied update. A feed keeps its credit price and audience. |
| 0–1,000 whole credits per copy | Zero is a free share. Each seat begins with 1,000 credits. There is no conversion or redemption. |
| 1–25 future updates | The buyer approves an order for at most 24 hours. No automatic renewal. Each delivery rechecks funds. An unaffordable order stops. |
| Three active bounties per buyer | A bounty reserves its whole budget for up to 24 hours. A zero budget requests a free copy. The as-of balance reflects expiry. |
| Four pending alternative checkouts per buyer | Each covers one version. Replacement, withdrawal, expiry or another purchase can invalidate it. |
| Two file or checkout operations at a time | Slow downloads count toward the shared bound. A busy response carries no permission to retry an uncertain charge. Reconcile first. |

Check `events_remaining`, `listings_remaining` and `deliveries_remaining`
before accepting new work. Batch publication and all resulting paid copies
commit together. A capacity failure can block publication. Let existing
orders end before a market fills. A new pilot has a fresh roster, issuer and
balances. There is no rollover, import of old authority or deletion of
individual historical records.

## Three payment methods

The seller sets a credit price at publication. On a live paid listing,
**Selling → Add payment methods** lets that owner additionally offer one
fixed test USD price between 0.01 and 100.00 for the current version. Select
wallet, invoice or both. A later version needs a new opt-in. Bounties and
automatic orders use credits only. The pilot charges no platform fee.

### x402 test wallet

In a fresh demo choose the wallet option on the bike inventory as Theo.
Review 1.05, then **Sign & pay 1.05**. The local test wallet starts at
100.00 test USD per member. Check the buyer and seller wallet totals
in Activity. Paying this way leaves credits alone. The signing key is
temporary and stays in the tab. If the tab reloads, check Inbox and
Activity, cancel a remaining checkout and start again. A fresh ticket lasts
up to five minutes. A charge still requires a current signature at commit.

The [HTTP 402 flow](https://docs.x402.org/core-concepts/http-402) uses
v2 `PAYMENT-REQUIRED`, `PAYMENT-SIGNATURE` and `PAYMENT-RESPONSE` headers.
The client signs the [exact EVM authorization](https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_evm.md)
using [EIP-3009](https://eips.ethereum.org/EIPS/eip-3009) and
[EIP-712](https://eips.ethereum.org/EIPS/eip-712). The asset and balances
exist only in this test profile. There is no wallet import, RPC, deployed
contract or external facilitator. The response transaction identifies
the local observed payment. Never send assets to a displayed destination.

### Test invoice

As Sol choose the invoice on the same file. Download it and compare its
buyer, seller, item, cents, code and deadline with the operator's pending
row. Both parties can review it in Activity. Only the buyer can cancel it.
The operator has up to 24 hours, subject to the same live offer and storage
checks. Use the actual directory printed at launch for `market`.

```sh
./writ-exchange --data "$market" --invoices
./writ-exchange --data "$market" --confirm-invoice ID \
  --buyer Sol --seller Mara --cents 105 --code CODE --reference pilot-001
./writ-exchange --data "$market" --lookup-reference pilot-001
```

Replace `ID` and `CODE` with the exact row. Only record a separately observed
test payment. A buyer message is insufficient. Use a new, non-sensitive
reference starting with a lowercase letter or digit, followed by up to 63
lowercase letters, digits, underscores or hyphens. Command arguments may be
visible to local users. Never use a bank reference or secret. The journal
retains a digest of the reference. **If confirmation is interrupted, look up
the original reference before doing anything else.** Verify the issued copy
and balances in Activity. Confirmation records a test event. It performs no
transfer through either local balance.

## Link an existing Writ Drive

Obtain the owner's permission. Use an isolated [Writ Drive](../drive/README.md)
state directory containing only public samples, with the owner's canonical
S3 catalog and private `connections` file. This is the state directory,
distinct from the user's editable working folder. Keep the Drive idle
during listing and checkout.

```sh
./writ-exchange --data "$market" --drive "Mara=$HOME/test-drive-state"
```

Supply `--drive MEMBER=STATE_DIRECTORY` once per owner every time the
market restarts, including when confirming an S3 invoice. In the owner's
file picker select the linked Drive, review a current permitted version
and approve a public sample with its own terms. A directed offer still
requires permission for public export. A private price draft never becomes
a listing automatically.

The adapter only reads. It checks the canonical catalog, storage binding,
enabled connection, current object and its digest, and compares the
catalog and ETag again after fetching. Keep the owner and server under
one trusted operator. There is no distributed lock spanning S3 and SQLite.
A change after the final observation is outside that guarantee. The host
retains private catalog evidence and the purchased object locally, so
recovery after a sale works without the original service. Do not supply
a personal or production catalog containing unrelated sensitive metadata.

## Publish a stream

From a host tab, choose **Selling → Connect source** on a feed you own.
Use the command shown there. For example, if the server is listening on
port 8123 and the demo feed is number 6, run one of these commands.

```sh
./writ-exchange --source 8123 6
node contrib/native-hosts/exchange/source.mjs 8123 6
```

Compare the new public key printed in the terminal. Paste that key into
the seller's approval, choose 1–25 posts and explicitly confirm public
publication. Within five minutes the source must observe its approval.
Once paired, type complete lines like `Pier,5,5` and press Enter. A trusted
program can supply its own approved public readings through standard input.

The foreground process uses a new in-memory signing key. The server
verifies a challenge and every byte of the frame. The grant covers one
feed, the current version, a fresh generation and at most one hour.
Each accepted line can cost followers credits. A CRLF or LF terminator
is removed. Empty, oversized and unterminated lines are refused.
No files, devices, cameras or location services are opened by the source.

**Disconnect** ends that grant. To resume manual posting after ending
input early, disconnect in Selling or wait for expiry. A source has no
member cookie or inbox privileges. A failed or interrupted submission is
never automatically replayed. Check the latest version before resuming.

## Check a signed copy offline

The buyer and seller can use **Save signed receipt**. Only the buyer
can download the inbox payload. Verify the unmodified file, including
line endings, with the separately obtained issuer fingerprint. Never
trust a fingerprint taken from the file being checked. The operator can
obtain it from the private workspace with the first command.

```sh
./writ-exchange --data "$market" --fingerprint
./writ-exchange --check-receipt writ-receipt-1.writ \
  --item bike-stations.csv --issuer HEX
./writ-exchange --check-history writ-feed-6-through-v3.ndjson --issuer HEX
```

Use the actual file names and replace `HEX` with the public receipt
issuer SHA-256. The last two commands need neither a running server nor
a workspace. A match authenticates the statement and exact bytes under
the pinned key. It proves no human identity, truth, permission to resell
or right to read another copy. A receipt or export includes both aliases.

**Inbox → select a feed** shows an order and up to 25 recent deliveries.
Earlier pages are available separately. A live tab verifies each body
and its signature before enabling export. NDJSON contains one signed
reading per line, oldest first. Each `writ.exchange.reading.v1` row
includes receipt, listing, title, version, publisher, buyer, audience,
published and delivered UTC times, payment terms, order type, size,
SHA-256, original bytes in `base64` and the complete signed `attestation`.
Keep the original file for verification. Reformatting, mixing feeds or
buyers, or changing the order invalidates a page. Purchases can skip
versions. Neither the signatures nor the verifier prove that an export
includes every purchase.

## Use another device

Localhost is the default. The optional second listener requires an
existing market and an operator-provisioned client certificate. Use
OpenSSL 3 or newer for issuance. The example keeps both listeners on
the host. To use another computer, replace `127.0.0.2` with the server's
actual private IPv4 address on a trusted local network. Keep the host
firewall scoped to the intended clients. No public listener, relay or
port forwarding is part of the pilot.

```sh
keys="$HOME/writ-pilot-devices"
./writ-exchange --data "$market" --make-devices "$keys" \
  --address 127.0.0.2 --device Theo --device Mara
./writ-exchange --data "$market" --devices "$keys" --device-port 9443
```

1. Use a new private directory. Choose up to 16 devices. Repeat the same
   name for two devices sharing one seat. Issuance opens no listener.
2. Verify the printed CA certificate fingerprint through a separate
   trusted channel. Trust `authority.pem` only in a dedicated client
   profile. This is a different fingerprint from the receipt issuer.
3. Give each device only its assigned `device-N.p12` and the public
   authority. Deliver that device's `device-N.password` separately.
   Import the bundle as a personal certificate. Keep `server.key`,
   other bundles and the directory private.
4. Start the server with the device configuration. Open the matching
   one-use **HTTPS** link, selecting that device certificate if asked.
   Never bypass certificate warnings. Device sessions can trade and
   stop the owner's source. Pair new publishers on the local host.
5. Credentials last 30 days. To revoke a device, stop the process. Start
   locally or issue a new set for the remaining devices in another fresh
   directory. Remove old client trust. The old directory retains
   credentials, so never reuse it after revocation.

The host requires TLS 1.3, valid peer trust, an exact leaf certificate
pin, the operator's fixed seat assignment, the invite and both session
secrets. The issuance key is removed after provisioning. This is an
operator assertion of device ownership. Private key copying, operator
compromise and identity proof across organizations remain open risks.
The [verification record](../../../verification/local-feed-exchange/README.md)
distinguishes local browser engines from physical device qualification.

## Make and restore a backup

Run the backup while the server is up or stopped. Choose a new directory
with an existing parent. Record the event number, issuer and backup SHA-256
separately. Protect this backup like the running market. The snapshot
includes the issuer **private key**, journal, private catalog observations,
payment evidence and local copies. It excludes active sessions, linked
storage credentials and device configuration.

```sh
archive="$HOME/writ-pilot-backup"
./writ-exchange --data "$market" --backup "$archive"
```

The operator takes one SQLite read transaction, copies that snapshot,
replays the accepted history through a new monitor, checks the event tip
and publishes `exchange.snapshot` only after verification. Later concurrent
commits belong to the next backup. Do not copy just `exchange.sqlite`.
The host uses [SQLite write-ahead logging](https://sqlite.org/wal.html)
on local storage with [full synchronization](https://sqlite.org/pragma.html#pragma_synchronous).
Keep the WAL and shared memory sidecars with the database. Never run
this market on a remote filesystem or in a two-way synced directory.

For recovery, stop the original process first. Use the original application,
a **new directory** and the separately saved backup hash, distinct from
the issuer fingerprint. A failed operation may leave an incomplete private
directory. Preserve it for review. Choose a new destination for another attempt.

```sh
recovery="$HOME/writ-pilot-recovered"
./writ-exchange --data "$recovery" --restore "$archive" --sha256 HEX
./writ-exchange --data "$recovery" --summary
./writ-exchange --data "$recovery" --fingerprint
```

Restore verifies the checksum before opening a private staged copy, then
replays it. No server starts. Compare the issuer, event count, outstanding
orders and invoice references with independent records before resuming.
Reconfigure linked storage and device access deliberately. An authentic
older snapshot can omit later payments, revocations and replay records.
There is **no independent rollback detection**. Never run the original
and restored histories as two active markets. If the latest state is
uncertain, keep both offline and reconcile before further trading.

## Build the Linux x64 package

Use the verified Linux x64 Node archive specified in
[toolchains.json](../linux/public-sync/release/toolchains.json), a verified
Bend compiler, npm and Python 3.12+. The program checks the archive digest
before extracting Node and its license. Choose a new output directory.

```sh
out=$(mktemp -d)
python3 contrib/native-hosts/exchange/Package.py \
  --node-archive /path/to/node-v22.23.4-linux-x64.tar.xz \
  --output "$out/release"
cd "$out/release"
sha256sum --strict -c SHA256SUMS
./writ-exchange-linux-x64/writ-exchange --demo
```

The tarball contains the same folder, `README.txt`, license texts and
`BUILD-INFO.json`. The launcher needs `/bin/sh`, `dirname` and `sha256sum`.
It checks file checksums and starts the included runtime. No compiler,
npm install or external download runs at launch. Checksums detect changed
files against a trusted inventory. They cannot authenticate a malicious
replacement of the whole package. Retain your trusted original.

## Source and trust inventory

| Source | Responsibility and trust |
| --- | --- |
| [Bend monitor](../../../writfs/exchange/README.md) | Owns authorization, orders, accounting, scope, proof observations, replay admission, commit and recovery. The host supplies authenticated or explicitly trusted observations. |
| `cli.mjs`, `run.mjs`, `portable.mjs` | Parse operator arguments, compile verified sources or load the packaged monitor, own listeners and close the journal. The source launcher trusts the toolchain and temporary directory. |
| `store.mjs`, `snapshots.mjs` | Private SQLite storage and readback, local time, SHA-256, ordered event replay, snapshot I/O, synchronization and operator-only restore. The local OS account and disk are trusted. SQLite 3.51.3 or newer is required. |
| `server.mjs`, `devices.mjs` | Fixed routes, bounded requests, Host and Origin checks, private links, paired session secrets, explicit device provisioning and TLS. The host owns the roster and credential mapping. |
| `drive.mjs`, [Drive bindings](../drive/README.md) | Loads the canonical Bend catalog through `policy.mjs`, uses `s3.mjs` to read only the selected Drive catalog and object. Network credentials and observed storage facts are trusted. |
| `signatures.mjs`, `source.mjs`, `receipts.mjs` | Node cryptography for ephemeral publishers and workspace receipt signatures. Offline checks read bounded regular files. No generic signing endpoint exists. |
| `payments.mjs`, `crypto-tools/` | Serialize x402 headers and observed invoice references. Recover typed secp256k1 signatures using pinned `@noble/curves` and `@noble/hashes` 2.5.0. esbuild 0.28.2 produces the digest-pinned browser and server codec in a private build directory. |
| `ui/` | Local HTML, CSS, SVG decoration and browser I/O. `app.js` renders scoped results and checks received bytes, `checkout.js` signs a reviewed test payment and `reading.mjs` projects a signed statement into canonical JSON. The client cannot declare a committed sale. |
| `Package.py`, `Quickstart.txt` | Build and launch the local Linux package with fixed metadata and checksums. |
| `Check.py`, `*Tests.mjs`, `BrowserSmoke.mjs`, `BrowserPayments.mjs`, `PilotSmoke.mjs`, `FieldSmoke.mjs`, `ProbeBrowser.mjs`, `ProbePackage.mjs`, `compat-tools/` | Native transport, persistence, packaged application, independent x402 client, S3 and browser probes. With both package and browser options the checks exercise the four-person demo and an empty market on the extracted application. Locked client packages and Playwright are test inputs only. |

[Run the checks](../../../verification/local-feed-exchange/README.md#reproduce-the-checks).
Generated modules, workspaces, npm trees, credentials, archives and native
binaries belong outside the source tree.
