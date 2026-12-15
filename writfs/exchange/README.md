# Exchange monitor

Theo reserves 20 credits for a station directory. Mara offers a permitted
12-credit revision. Missing readback must leave the whole hold available,
and a good readback must pay Mara exactly once. Publishing a private Drive
price draft alone supplies neither buyer authority nor file evidence.
Run `bend examples/exchange/Trade.bend` from the repository root for the
[checked example](../../examples/README.md#7-a-file-sale-and-two-paid-readings).

This is a synchronous in-process monitor for original public sample files
and observations. See the [contract](../../openspec/specs/local-feed-exchange/spec.md),
[traceability](../../openspec/traceability/local-feed-exchange.md) and
[host inventory](../../contrib/native-hosts/exchange/README.md#source-and-trust-inventory).
The native adapter performs authenticated I/O and serialization. Only
successful Bend transitions become visible, after persistence.

## Public integration surface

Call [Exchange.bend](Exchange.bend) through one trusted host. Never expose
a generated module, `State`, arbitrary constructor or raw effect primitive as
an RPC. The JS backend exports additional implementation helpers. They are
for composition and checking inside the same trusted boundary.

| Entry points | Host responsibility | Monitor result |
| --- | --- | --- |
| `workspace`, `member`, `current` | Supply a fixed roster once and the SHA-256 of a fresh Ed25519 issuer public key. | Initial state, valid member slot and accepted event number. `initial` is for synthetic credit-only examples. |
| `view`, `submit`, `status`, `next` | Establish the member, latest serialized state and trusted time. Pass one bounded header and body. Check `status` before installing `next`. | Member-specific board or an admitted transition. A refusal preserves the exact prior state. |
| `device_allowed` | Apply to a device session before ordinary command submission. | Excludes local publisher pairing. It grants no positive authority. |
| `local_files`, `linked_files`, `file_plan`, `file_fetch`, `file_submit` | Select the operator-bound Drive. Before S3 I/O, check what is requested and whether the fresh catalog permits fetching. Submit current catalog, observed bytes and exact readback under the write transaction. | Scoped picker, I/O plan or admitted file, listing, sale or award. Planning alone can never deliver bytes. |
| `source_info`, `push` | Verify Ed25519 over the server challenge and exact signed frame. Use the verified key instead of a member session. | Only that key's cursor or a bounded publication plus all resulting orders. |
| `challenge`, `payment_plan`, `payment_fetch`, `payment_submit`, `transaction_id` | Recover the typed signer or obtain the operator's independently observed invoice confirmation. Keep member requests separate from the trusted observation. Use the same storage discipline as file checkout. | Current test challenge, checked storage plan, admitted payment and copy, or the buyer's committed transaction identifier. |
| `inbox`, `statement` | Establish the actor and look up one committed receipt. Rehash any native object before returning it. Sign only a nonempty statement. | Buyer-only reading bytes in hex or `FILE` with size and digest. Either party can receive limited signed metadata. |
| `check_statement`, `history_start`, `history_line`, `history_count` | Independently pin the issuer. Verify the signature, re-encode the wire record and measure the original bytes. | An offline evidence check. A rejected history row invalidates the entire page. These functions confer no authority. |
| `invoices`, `confirmation`, `report_start`, `report_event`, `report` | Local operator only. Fold the accepted headers in order from the same read transaction. | Current invoice list, confirmed invoice by hashed reference or reconciled aggregate report. |

## Authority and accounting

- [Catalog](Catalog.bend) holds the roster, member sequences, personal
  Drives, immutable listing terms, version heads, orders, requests,
  ledgers and retained deliveries. Host principal slots are 1–8.
  Audience 0 means all members. A signed source has no member slot.
- [Market](Market.bend) parses member choices. A state change checks the
  sequence, clock, resource, version, scope and capacity. [Source](Source.bend)
  and [Stream](Stream.bend) fence a publisher by key, generation, feed,
  current head, count and expiry. A seller's new approval gets a new
  generation even if the same public key is supplied.
- [Library](Library.bend) and [Files](Files.bend) use the Drive reserve,
  confirmation and copy checks. The snapshot fingerprint binds catalog
  scope, storage identity, revision, name, size and inherited rules.
  A changed or restricted source cannot be listed by clearing labels.
  Replacing a local revision withdraws its former offers. The same buyer
  cannot be charged again for a relisted copy of the same file scope.
- [Requests](Requests.bend) and [Bounties](Bounties.bend) reserve the
  full ceiling on a public request. Only eligible replies reach the two
  parties. An award provisionally returns the hold, closes the request and
  purchases the exact copy at its own price. Any refusal discards that
  staged state. Expiry releases the budget in the as-of projection and
  the next successful change.
- [Orders](Orders.bend) admits each one-off, automatic, awarded or
  externally observed sale through [Delivery](Delivery.bend). A local
  purchase uses `Ledger.reserve` and `Ledger.commit` and credits the
  seller in the same provisional result. A free receipt still consumes
  its unique invocation. A failed commit publishes neither the debit nor
  the receipt. Approving a follow does not reserve its maximum price.
- [Tender](Tender.bend), [Billing](Billing.bend) and
  [PaymentProof](PaymentProof.bend) bind test transfers and invoice
  confirmations to an exact ticket and a unique observed settlement.
  A paid receipt must match an observed entry in the
  [Drive settlement catalog](../drive/SettlementCatalog.bend). Preparing
  or dispatching alone never satisfies a payment obligation. Test wallets
  have a separate ledger. Confirmed test invoices move no internal funds.
- [Verify](Verify.bend) and `Exchange.recover` recheck retained origin
  rules, subject, label, charge and effect scope, session, zero-cost
  compute expense, size and artifact. [Receipt](Receipt.bend) supplies
  the party-scoped statement and settlement evidence. [History](History.bend)
  checks a single ordered page of observations. [Report](Report.bend)
  reconciles both local supplies and checks active holds before reporting.

All sales enter `DataOS.commit_from_capability`. The registry, graph,
candidate, paired transfer grants, DLM and scoped network intent are
constructed and checked inside the monitor. File copies retain every
inherited origin. The exchange charge is separate from the zero-cost
copy operation. Logical instants within one synchronous delivery model
do not replace the trusted outer clock that limits grants, orders,
quotes and requests. The operator must serialize the exact final state
with persistence, then deliver only from the committed inbox.

## Wire boundary

The local host accepts a printable ASCII header of at most 384 bytes
with tab-separated fields and an LF before any raw body. It supplies the
actor separately. The ordinary dispatcher receives lowercase hex for
reading bytes. File data is measured by the host. Blank bodies stay empty.
The latest board is `WRIT-EXCHANGE1`. It contains scoped metadata and
buyer or seller receipts, never another member's payload.

A member action begins with the reviewed member sequence. For example,
with tabs shown as `\t`, `0\tFOLLOW\t6\t1\t4\t2` means that this buyer
requests two future updates on listing 6 after version 1 for 4 credits
each. Posting this request twice does not buy a second order. Each
member must refresh after a stale sequence or version. Never replay a
request whose storage outcome is unknown merely because HTTP failed.

| Authenticated input | Commands |
| --- | --- |
| Member, `/api/action` | `OPEN`, `POST`, `BUY`, `FOLLOW`, `CANCEL`, `CLOSE`, `LINK`, `UNLINK`, `ASK`, `WITHDRAW`, `ANSWER`, `RETRACT`, `PRICE`, `BILL`, `VOID` |
| Member and trusted storage, `/api/file` | `ADD`, `LIST`, `TAKE`, `AWARD` |
| Verified local publisher, `/api/source` | `INFO` and `PUSH`. No member sequence. |
| Member and typed signature, `/api/x402/ID` | The host supplies `PAY` with a verified proof observation. The unsigned request returns only a current payment challenge. |
| Trusted local operator | `CONFIRM` with exact observed invoice fields and the reference digest. No HTTP equivalent. |

The `1–256` receipt numbers for credit and free sales follow book order.
Bounty holds use `10000 + request ID`. External invocations use
`20000 + issue event`. The ranges are disjoint under the event limit.
Signed copies identify their own workspace. Never interpret a receipt
number, payment response or file hash as a transferable credential.

[LAWS.bend](LAWS.bend) and [PROOF.bend](PROOF.bend) state and prove
selected pure properties. They do not prove that OS, identity, payment,
storage or cryptography inputs are honest. See the
[verification record](../../verification/local-feed-exchange/README.md)
for runnable commands and coverage.
