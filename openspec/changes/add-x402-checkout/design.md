## Example

Mara sets a price on a folder containing two printable designs. The public
link offers a checkout for those exact two versions. A new file appears in
the folder before a buyer pays. Writ can invalidate the old quote and show
the new contents for review. It cannot take payment for the old quote and
send the new folder.

## Seller and buyer flow

Use the same **Set price** action in Explorer, Writ Drive and on the web.
Show the exact file or folder snapshot, price, and payout account before
publishing. Fixed pricing is one offer on a published version. With
negotiation enabled, the buyer proposes an amount and the seller accepts or
counters. An agreement creates an exact quote for that buyer. An auction
uses a disclosed deadline, reserve and tie rule. A durable award creates the
winner's exact quote. The initial design collects no funds at bid submission.

The Bend auction model uses a trusted clock and the monitor's admitted event
order. Bidding ends at the deadline. The highest bid at or above the reserve
wins, and the first admitted bid wins a tie. The monitor must persist closure
and its single optional quote atomically. If closure misses the checkout
window, it produces no quote. A changed offer or folder invalidates the award.
The model has no bid transport, persistent journal or payment integration.

The Bend negotiation model lets an authenticated buyer propose a price and
either party counter the other. Only the recipient can accept the current
proposal. Acceptance checks its exact sequence, the live seller settings and
the configured minimum. It creates one quote at the agreed amount for the
buyer and the reviewed scope. The monitor still needs a durable write that
commits the decision and its quote together.

Writ Drive now saves local file and folder price drafts. A file draft names
its connection, identity, revision and verified content digest. A folder
draft covers its exact connection, relative path and current member manifest.
The dialog shows the included paths and revisions. Saving checks the
requested scope against the app's current catalog and a fresh storage read.
The Writ Drive file browser opens the same draft from each file or folder's
actions button or right-click menu. The open folder's toolbar and the file
inspector also link to their respective drafts.
The decimal USDC amount is stored as integer hundredths on this device.
The draft can record a fixed price, a negotiation minimum, or an auction
reserve and duration of one, three, or seven days. Earlier amount-only drafts
reopen as fixed prices. Saving a duration does not start bidding.
Drafts carry no payout address or public listing. Explorer and web seller
controls and publication remain open.

## HTTP and authority

Return HTTP 402 with a v2 `PAYMENT-REQUIRED` header for a live exact quote.
Treat the buyer's `PAYMENT-SIGNATURE` as a request. A trusted settlement
adapter must authenticate its scope, asset, amount, recipient and network
before any receipt is issued. A successful response can include
`PAYMENT-RESPONSE` only after settlement is recorded. The actual bytes still
pass the existing transfer admission and backplane commit. If authorization
flow is used, prepare the resource privately between verification and
settlement. The outward response contains no bytes until the commit.

The authoritative monitor supplies the buyer, invocation, current offer
generation and trusted time. Bind each exact payment authorization to its
one checkout using a network-specific method with authenticated request
binding. A durable settlement consumption key prevents replay and reconciles
an ambiguous network response before any retry that can charge again. A
settled request that cannot deliver needs an explicit remedy.

`SettlementJournal.bend` models one monitor-owned attempt. The monitor must
insert the prepared record under unique keys for the authorization and
invocation. It must atomically move the current record to unresolved before
sending once. An unresolved record can be looked up with the same facilitator
and authorization. It cannot authorize another submission. An authenticated
result must match the original request before its receipt is recorded, even
when the quote has since expired. The model issues no payment witness.
Durable storage, provider authentication and the release bridge remain open.

`SettlementCatalog.bend` applies the per-request transitions to a trusted
catalog revision. It rejects reuse of an authorization even across
facilitators, and independently rejects duplicate invocation, quote and
settlement-evidence identities. An evidence identity names one transfer,
including its index if a transaction can include multiple transfers. The
monitor must install the returned revision atomically before acting on it.

The Bend model in `writfs/drive/Checkout.bend` compares exact terms. Asset and
payee identities name trusted canonical provider configuration. It does not
allocate quote identifiers, authenticate a payment or issue a witness.

Run the loopback preview to inspect the HTTP challenge from synthetic file
and folder quotes. It uses Bend terms, dummy identifiers and a synthetic token
domain, and includes the media type for each resource. It refuses payment
attempts and serves no file or folder payload. From the repository
root, using Bend 2.0.39:

```sh
writ_preview="$(mktemp -d)"
bend examples/drive/CheckoutPreview.bend -o "$writ_preview/checkout-policy.mjs"
node contrib/native-hosts/drive/CheckoutPreview.mjs "$writ_preview/checkout-policy.mjs"
```

The command prints two local URLs. Send a GET to either URL to inspect
the HTTP 402 and its base64 `PAYMENT-REQUIRED` header. The preview expires
two minutes after start. It is a development example outside the installer.

[x402 v2 specification](https://github.com/x402-foundation/x402/blob/main/specs/x402-specification-v2.md)
· [HTTP transport](https://github.com/x402-foundation/x402/blob/main/specs/transports-v2/http.md)
· [Exact scheme](https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact.md)
