# Local Exchange verification

In the [four-person pilot](../../docs/EXCHANGE-PILOT.md), Mara earns 32
credits and 1.05 test USD. Five copies reach three buyers. A third new
reading earns nothing after Theo's two-update limit. The
[packaged browser probe](../../contrib/native-hosts/exchange/PilotSmoke.mjs)
checked both wallets, the return of 8 unused bounty credits, the operator
totals before and after shutdown and the downloaded file and reading page
offline. Another request still holds 8 credits. The separate confirmed
invoice test records a payment observation without moving either balance.

The [empty market probe](../../contrib/native-hosts/exchange/FieldSmoke.mjs)
initialized three new members without demo listings and enrolled a device
using the packaged commands. The buyer posted a 15-credit bounty over
HTTPS. A seller added and directed a new 9-credit file to the buyer,
then paired a local publisher. Two further deliveries cost 4 credits
in total while the buyer was offline. The buyer recovered the CSV and
signed readings with a new certificate after restart. The same report
and 987 remaining credits were observed. See the
[second walkthrough](../../docs/EXCHANGE-PILOT.md#start-from-an-empty-market).

This record covers one operator, public samples and test funds. It cannot
establish seller rights, genuine demand, enforceable control of a downloaded
copy or receipt of cash. See the [contract](../../openspec/specs/local-feed-exchange/spec.md),
[traceability](../../openspec/traceability/local-feed-exchange.md),
[host inventory](../../contrib/native-hosts/exchange/README.md#source-and-trust-inventory)
and [remaining gates](../../openspec/FEATURE-ACCEPTANCE.md#exchange-launch-gates).

## Results

Run on 2026-12-15 UTC on Linux x86-64, kernel 7.1.10-200.fc44.x86_64.
Bend 2.0.39, Clang 21.1.8, Python 3.15.2, npm 11.19.1 and OpenSSL 4.1.0.
The Linux package used Node 22.23.4 with SQLite 3.53.4. The default CI
command also ran locally on Node 24.22.1. No remote workflow or public
service was started.

| Check | Observed result |
| --- | --- |
| [Bend output](bend.txt) | 122 exchange assertions, 5 capacity checks and 10 example outcomes passed. Each output was byte-identical on the default JavaScript backend and compiled native CPU with four threads and the GPU disabled. |
| [Exchange laws](../../writfs/exchange/LAWS.bend) | 22 named [proofs](../../writfs/exchange/PROOF.bend) passed the ordinary checker and the Lean 4.34.0-built BendTT kernel with `--verdict`. A separate run with `BENDTT=/bin/false` exited 1 for a missing verdict. |
| [Library](../../Tests.bend) and [Drive](../../writfs/drive/Tests.bend) | 3,136 and 222 assertions respectively. Native CPU and default output matched for each. The existing 39 [core laws](../../PROOF.bend) passed both checks. No core law or core assertion count changed. |
| [Transport and journal](transport.txt) | 21 checks including concurrent buyers, 16 MiB binary data, missing bytes, process loss, interrupted writes, live backup and capacity recovery. |
| [Payment transports](../../contrib/native-hosts/exchange/PaymentTests.mjs) | 5 checks with independent `@x402/core` and `@x402/evm` 2.32.0 and `viem` 2.58.13. Signed exact EVM test authorization, rejection, replay, insufficient funds, rollback and operator-only invoice confirmation. No chain or payment provider. |
| [S3 fixture](../../contrib/native-hosts/drive/S3Fixture.py) | 25 [exchange checks](../../contrib/native-hosts/exchange/S3Tests.mjs) and 24 Drive checks against real loopback SeaweedFS 4.53. Includes edit, retraction and cancellation during reads, preserved origin restrictions, signed payment, offline recovery and credential exclusion. |
| [Application](application.txt) | 14 package checks without a system Node, compiler or package manager on the application PATH. Chromium 159.0.8154.6 ran 56 browser checks, 11 payment checks, 3 device checks, 6 packaged demo checks and 4 empty-market checks. |
| [Isolated matrix](browser-matrix.txt) | Chromium 158.0.8127.18, Firefox 159.0 and WebKit 27.2 each passed the same 80 checks. The complete named result lists matched the host run. Market widths covered 1440, 1024, 768, 390 and 320 CSS pixels. |
| [Specification](../../openspec/specs/local-feed-exchange/spec.md) | OpenSpec 1.16.0 strict validation passed for 54 items. This checks structure only. |

The proof scope is the named Bend propositions. It excludes host I/O,
cryptographic implementations, SQLite, browser code and the truth of
observations. The failed-kernel control checks the response to infrastructure failure.
It does not exercise an invalid mathematical proof. No physical GPU test
was performed.

The browser probes used [Playwright 1.65.0](../../contrib/native-hosts/drive/browser-tools/package-lock.json).
The isolated run used `mcr.microsoft.com/playwright:v1.65.0-noble` at
`sha256:f6fe3cf9a493670b9a20f33597a807262abb25c40c31839ba4ac1dbc51fe7366`
with external networking disabled, a private read-only copy of the probes,
the generated modules and extracted package, and the packaged Node runtime.
The device test used a real client certificate, PKCS#12 import and TLS 1.3
on a second loopback address. No physical mobile device, routed LAN,
Windows or macOS host was qualified.

The attached text extracts retain check names and outcomes. Runtime
warnings, temporary paths, process IDs and test runner timing are omitted.
Node marked `node:sqlite` experimental. The aggregate matrix lists counts
after matching names. Never publish the fixture workspaces, private logs,
source grants, invitations or signing keys.

## Capacity and recovery

Eight separate HTTP members filled 48 listings, 256 deliveries and 1,024
accepted events. The probe reopened the workspace, recovered every copy
as the original buyer and checked refusal for another seat. A separate
native capacity case covered one manual and 255 automatic deliveries.
On a local disk one standalone HTTP run took about 115 seconds, with
median, 95th percentile and maximum member action times of 74, 252 and
4,056 ms. These figures describe that run only. Storage and competing
work materially change the result. They are no service guarantee.

An earlier disk run under concurrent load hit a five-second probe timeout.
The current probe uses the client's twelve-second request budget without
retry. The local store uses a fully synchronized write-ahead log. A
concurrent backup test pins the earlier read snapshot despite a later
commit. The application restores only into a new private destination
after independent checksum verification and monitor replay. Loss of
power, durable recovery on another host, independent rollback detection,
storage beyond these caps and multiple independent operators remain open.

Host WebKit lacked its required runtime libraries. The isolated distribution
above supplied them. An earlier combined build stopped during the transport
phase after the CPU comparisons and kernel check. A separate clean CPU run
with `--native --verdict` completed through transport and payment tests.
Another command received SIGTERM during the packaged browser walkthrough.
A fresh export of the delivery sources completed the entire application
run including both packaged browser workflows and the two S3 suites.
The two archives built there matched the previous application archive,
and the test, capacity and example outputs matched the completed CPU run.
Incomplete runs do not count as passing checks.

Initial strict specification validation flagged three overlong requirements.
Moving example context to scenarios cleared those warnings. The archive
command also suggested splitting the 24 additions. They form one local
profile with shared acceptance tests. All 24 are indexed separately in
traceability.

## Reproduce the checks

From a source checkout with [Bend installed](../../docs/INSTALL.md), use
Linux x86-64, Python 3.12+, npm and a Node build with SQLite 3.51.3 or newer.
Choose a new output directory outside the checkout. The driver installs
locked npm inputs there with lifecycle scripts disabled. Add `--offline`
when the npm cache is already populated.

```sh
out=$(mktemp -d)
python3 contrib/native-hosts/exchange/Check.py --output "$out/check"
```

For native comparison add `--native`. For independent mathematical checking
follow the [kernel setup](../../docs/INSTALL.md#reproduce-the-lean-built-bendtt-verdict)
and export `BENDTT` and `LEAN_STACK_SIZE_KB=4194304` in this shell. The
pinned `bendtt.lean` used here had SHA-256
`d7268ff461de974bd4cd875d9766c71c62ee6b2e6411b9bab84839870db68a80`.

For the full application and storage run, set `NODE_ARCHIVE` to the
[Node 22.23.4 Linux archive](../../contrib/native-hosts/linux/public-sync/release/toolchains.json)
and `S3_ARCHIVE` to the [Linux SeaweedFS archive](../../contrib/native-hosts/drive/fixture-pins.json).
The builders verify both digests. Install compatible Playwright browsers
on the test host. `WRIT_CHROME` can select an existing Chromium executable.
Add `--browser firefox --browser webkit` where their runtimes are installed.
Use OpenSSL 3+ for the device checks.

```sh
python3 contrib/native-hosts/exchange/Check.py \
  --output "$out/release" --node-archive "$NODE_ARCHIVE" \
  --s3-archive "$S3_ARCHIVE" --browser chromium --verdict
python3 contrib/native-hosts/exchange/Check.py \
  --output "$out/cpu" --native --verdict
```

The [runner](../../contrib/native-hosts/exchange/Check.py) checks process
exit, expected counts and completion markers. It rejects incomplete or
skipped TAP suites. Deliberately shortened, duplicated, skipped and failed
transport output each failed the check. A clean private output directory
is required for every run.

The additional regression commands used the same compiler, kernel and
native CPU profile. The C file and binaries belong in the build directory.

```sh
bend Tests.bend > "$out/core.log"
python3 utils/verification/check_core.py "$out/core.log"
bend Tests.bend -o "$out/core.c"
cc -std=gnu11 -O0 -g0 -pthread "$out/core.c" -lm -o "$out/core"
"$out/core" +RTS --threads 4 --gpu off > "$out/core-native.log"
python3 utils/verification/check_core.py "$out/core-native.log"
cmp "$out/core.log" "$out/core-native.log"
bend PROOF.bend
bend PROOF.bend --verdict
bend writfs/drive/Tests.bend > "$out/drive.log"
bend writfs/drive/Tests.bend -o "$out/drive"
"$out/drive" +RTS --threads 4 --gpu off > "$out/drive-native.log"
cmp "$out/drive.log" "$out/drive-native.log"
openspec validate --all --strict --no-interactive
```

## Artifact identity

Two separate builds produced byte-identical Linux archives. The extracted
application was checked against its file inventory, its generated Bend
modules and the separately built crypto bundle. The digest below identifies
one local build. It provides no independent authentication of its publisher.

| Artifact or output | SHA-256 |
| --- | --- |
| `writ-exchange-linux-x64.tar.gz` | `7b37e5354a54f71f24ebc83b4d4af7130a2a736864d23bef518d6f760e922377` |
| `generated/exchange.mjs` | `b066957a64d47a431315df7317bf7410637e506df57c220edf821a485e7ae201` |
| `generated/samples.mjs` | `cadeb28e02d3db42c1cec1c71e817d1e4176a63ffe55e6560ad1647d669ae7c5` |
| `generated/evm.mjs` | `23b136ef3f54e6ffa428f18849a58bad27fb41c9786435d0ffe402db213e9c5f` |
| Core test output | `bb6896d103be01ac0942e5bd10ce3ebdbe423bdec835dc16eebae60c48e7ab9b` |
| Drive test output | `6600d9b00c1a18f3bcbf869c810db904df6af9f04ebac154dd215e6917eaac3a` |
| Exchange test output | `df65aaf15c95ff7d80996ed587303f27a42440b947482e67f16ece334a60abd8` |
| Capacity output | `5e29c7ba6dac0a75a18b5daa2012c3f6c1c0a19bed1e41b4f76c25391741bfdb` |
| Example output | `e1dcc6a7a235536ce42f8900c4b4994bbb9a60fa9a5b0360c8989bdf9c8572d1` |

The [source manifest](../source-sha256.txt) identifies the delivery tree
and excludes itself. The clean export used the repository copy of
`AGENTS.md`, excluding machine-local tool configuration. The original
baseline manifest also verified against a separate export of
`4e22abe2ae524954b954d1c29559c09f3a9f1e96`. Generated applications,
credentials and workspaces are kept outside the delivery sources.
