## 1. Paid file and folder offers

- [ ] 1.1 Persist authenticated seller settings and immutable offer scopes.
- [ ] 1.2 Expose the same seller controls in Explorer, the app and the web.
- [ ] 1.3 Implement acceptance and counteroffers, with timed auction awards.

## 2. HTTP checkout

- [ ] 2.1 Render exact x402 v2 requirements and authenticate signed requests.
- [ ] 2.2 Verify settlement and bind the receipt to existing release admission.
- [ ] 2.3 Reconcile retries and failures with a durable consumption record.
- [ ] 2.4 Exercise file, folder and refusal paths on a supported test network.

`CheckoutTests.bend` verifies changed files, folder membership, seller terms,
buyer, invocation, and expiry against synthetic exact quotes. Public HTTP,
authenticated pricing writes, settlement and marketplace controls remain open.
All 14 checks ran with Bend 2.0.39 and with generated JavaScript on
OPTIPLEX3000. The combined drive suite matched the generated native CPU
output. The core suite and existing proof driver also passed.

`CheckoutPreviewTests.mjs` passed five real loopback HTTP checks on Linux
and OPTIPLEX3000. It verifies the two Bend-backed 402 responses, refused
payment, expiry, and an unknown route. The preview does not authenticate
or settle payments.
The x402 foundation's `@x402/core` 2.32.0 decoded and validated both HTTP
challenges, including the resource media types and synthetic EVM token metadata.

The Writ Drive file inspector can save and reopen a private price draft.
`ModelTests.bend`, `CheckoutTests.bend`, and `BrowserSmoke.mjs` check
exact decimal amounts, the file revision boundary, and refusal after edits.
This does not publish the price or change any file rules.
The OptiPlex passed 31 browser and 45 native checks against real fixture
storage, including a saved draft reopened at 1.05 USDC and an older draft
refused after a confirmed desktop edit. The initial probe did not await the
actual version transition. The corrected probe polls for the newer revision.

The folder draft includes an exact manifest of current file revisions.
`ModelTests.bend` checks path boundaries, revised members and connection root
isolation. `BrowserSmoke.mjs` reviews and saves a two-file folder, then checks
that adding a third file makes the old draft inapplicable.
The OptiPlex passed 34 browser and 45 native checks with these changes.
The folder browser adds a price action directly to the folder row and to the
open folder. `BrowserSmoke.mjs` exercises nested folders, keyboard navigation,
and uploads to the current folder. The first narrow-window probe exposed a
hidden storage selector. The corrected UI passed 39 browser checks and 45
native checks on the OptiPlex, including navigation at 390 px.

The Writ Drive file browser now opens the same private draft from a file or
folder's actions button or right-click menu. `BrowserSmoke.mjs` verifies
the folder scope, direct file pricing, keyboard navigation, focus return,
and fit in a 390-pixel window. The OptiPlex passed 57 browser checks and
47 native checks. Explorer shell integration, a public web editor and
publication remain open.

`AuctionTests.bend` exercises the Bend auction transitions with synthetic
monitor inputs. It covers the deadline, reserve, tie order, replayed events,
closing once, the exact snapshot and the winner's checkout identity. All 19
checks ran with Bend 2.0.39, generated C on Linux, and generated JavaScript on
OPTIPLEX3000. An authenticated bid endpoint, durable awards and seller and
buyer controls remain open.

`SettlementJournalTests.bend` covers a stale quote at dispatch, the inability
to dispatch again from an unresolved record, reconciliation of the exact
authorization, and refusal of receipts for a changed request. All 14 checks
matched across Bend 2.0.39, generated C on Linux, and generated JavaScript on
the OptiPlex. Unique durable keys, atomic journal updates, provider
authentication and release remain open.

`SettlementCatalogTests.bend` exercises revision checks, authorization reuse
across facilitators, duplicate quote and invocation identities, and receipt
reuse across purchases. All 14 checks matched across Bend 2.0.39, generated C
on Linux, and generated JavaScript on the OptiPlex. The host's atomic storage
and provider checks remain required for live payment handling.

The Writ Drive draft dialog now saves fixed prices, offer minimums and timed
auction reserves and durations. `CheckoutTests.bend` checks the persisted
record and compatibility with earlier amount-only drafts. The OptiPlex passed
42 browser and 45 native checks, including reopening a file's offer minimum
and a three-day auction draft for the reviewed folder. Publishing sales,
accepting bids in the app, and settlement remain open.

`PriceNegotiationTests.bend` covers a buyer proposal, a seller counter,
acceptance by the other party, the seller's minimum, stale proposal sequences,
and the scope and lifetime of the resulting buyer quote. All 18 checks matched
across Bend 2.0.39, generated C on Linux, and generated JavaScript on the
OptiPlex. Transport, durable agreements and seller and buyer controls remain
open.
