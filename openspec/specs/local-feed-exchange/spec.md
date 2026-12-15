# Local feed exchange

## Purpose

Mara can list a Drive revision for 12 credits, answer a funded request
and earn 4 credits for each of the next two dock counts Theo orders. A
Drive price draft alone authorizes no sale. This contract connects
explicit offers and buyer decisions to verified copies, limited future
orders and recoverable payment records for public samples.

The operator is trusted. All settlement is local and uses test funds or
operator-confirmed test invoices. See the
[design](../../changes/archive/2026-12-14-add-local-feed-exchange/design.md),
[traceability](../../traceability/local-feed-exchange.md) and
[open launch requirements](../../FEATURE-ACCEPTANCE.md#exchange-launch-gates).

## Requirements

### Requirement: LFE-001 Member scope

The local exchange SHALL bind each action and board projection to the host-established member and the feed's immutable audience.

#### Scenario: An observer guesses a restricted feed

- **GIVEN** Mara offered a feed to Theo alone
- **WHEN** another member browses or requests that feed
- **THEN** they see no listing, payload or receipt and cannot buy or post to it

#### Scenario: A browser submits a principal

- **WHEN** a client includes a replacement member, balance or grant in a request
- **THEN** the request is refused with no state change

### Requirement: LFE-002 Exact publication

The exchange SHALL accept only bounded, explicitly authorized original public sample updates from the publisher at the expected feed version.

#### Scenario: Two editors append

- **GIVEN** two publisher sessions reviewed version 1
- **WHEN** one appends successfully and the other submits its older expectation
- **THEN** version 2 stays intact and no duplicate delivery is made

### Requirement: LFE-003 Single delivery

A purchase SHALL commit exactly the reviewed live version to the named buyer through the existing capability gate with the complete origin, artifact and payment rule.

#### Scenario: A purchase races a new version

- **GIVEN** a buyer reviewed version 2
- **WHEN** version 3 replaces it before purchase
- **THEN** the old request fails without debiting the buyer or delivering either version

#### Scenario: Exact available funds

- **GIVEN** a buyer has the exact price in local credits
- **WHEN** the paid copy commits
- **THEN** only the seller receives that amount and the buyer has zero left
- **AND** the buyer can retrieve the committed bytes and proof of scope from their inbox

#### Scenario: Free share

- **WHEN** the intended buyer collects a zero-price update
- **THEN** the same commit gate checks the copy and neither balance changes

### Requirement: LFE-004 Bounded future orders

The exchange SHALL limit an explicit order to the agreed number of new updates at the agreed price strictly before expiry, stopping on cancellation, exhausted funds or closure.

#### Scenario: A reader approves two more updates

- **GIVEN** the current version is 3 and the buyer approves two future updates
- **WHEN** the publisher appends versions 4, 5 and 6 within the window
- **THEN** the order delivers only versions 4 and 5 and charges at most twice the agreed price

#### Scenario: Exclusive deadline

- **WHEN** an update arrives exactly at an order's expiry
- **THEN** it causes no charge or delivery for that order

### Requirement: LFE-005 Replay and recovery

The local monitor SHALL persist the accepted decision and exact delivery before visibility and recover it without a second charge, substitution or redirection.

#### Scenario: A buyer loses the response

- **GIVEN** the sale was persisted before connection loss
- **WHEN** the process restarts and the buyer retries
- **THEN** the original item is available once in that buyer's inbox with the original balances
- **AND** another member cannot retrieve the bytes using the receipt number

#### Scenario: The transaction fails

- **WHEN** storage refuses the transaction after the pure monitor admits a purchase
- **THEN** no new delivery is visible and neither party's stored balance changes

### Requirement: LFE-006 Honest pilot boundary

The interface SHALL identify credits as local and nonredeemable and show the audience, cost, lifetime and delivery scope before a member commits.

#### Scenario: Signing up

- **WHEN** a member reviews an order
- **THEN** they see the unit cost, maximum total cost, number of future updates and time limit before approving

### Requirement: LFE-007 Limited publisher

The seller MAY authorize a local signing key for one live feed. The monitor SHALL accept only an authenticated append for that exact feed, grant generation and prior version, limited to the approved number of updates and strictly less than one hour after approval.

#### Scenario: A publisher connects a stream

- **GIVEN** the seller approves a source for two public updates on version 1
- **WHEN** the signed source submits observations for versions 2, 3 and 4
- **THEN** only the first two can commit and both use the ordinary delivery checks
- **AND** the source gains no access to purchases, inboxes, terms or account sessions

#### Scenario: Revocation races a new observation

- **WHEN** the seller disconnects or closes a feed before the append commits
- **THEN** that grant cannot authorize another observation, even if its public key is later approved again

#### Scenario: Another client sends a request

- **WHEN** the signature is invalid, the key or feed differs, the version is stale, the grant has expired or the request is replayed
- **THEN** the attempted append leaves the feed, approved count, orders and balances unchanged

### Requirement: LFE-008 Requests for public observations

A member MAY post a request for original public samples, visible to the market for up to 24 hours. Posting SHALL reserve its budget under LFE-012. A reply SHALL suggest only a live, readable file or feed owned by the respondent, in the requested topic and within the delivery price ceiling. Neither posting nor answering SHALL settle a charge, create an order or deliver a copy.

#### Scenario: A seller answers

- **GIVEN** a buyer asks for mobility updates up to 5 credits each
- **WHEN** a seller replies with their 4-credit mobility feed for that buyer
- **THEN** the buyer can review the feed's current version and choose whether to award the bounty
- **AND** unrelated members cannot see the reply or any directed feed it names

#### Scenario: A reply is out of scope

- **WHEN** a member suggests someone else's feed, a different audience, a closed feed, an unrelated topic, a stale version or a higher price
- **THEN** the reply fails without a change to the request or either account

#### Scenario: The parties move on

- **WHEN** a seller retracts a reply or closes the feed, or the requester withdraws the request or its deadline arrives
- **THEN** that suggestion is no longer shown
- **AND** earlier deliveries and independently approved orders still follow their original terms

### Requirement: LFE-009 Writ Drive file sale

An owner MAY offer the current confirmed revision of one original public sample file from their personal Writ Drive or an operator-linked Drive catalog. The exchange SHALL pin its workspace, storage connection, file, revision, artifact, size, complete current policy, audience and local credit price. Every sale SHALL revalidate the exact scope before the common capability commit and retain the original rules together with any new charge.

#### Scenario: A seller shares an exact revision

- **GIVEN** a seller reviewed a public Writ Drive file and set its local credit price
- **WHEN** a buyer confirms that exact offer and the current file still matches
- **THEN** the buyer receives the exact bytes and an itemized receipt, and the seller receives the price once
- **AND** a private Drive price draft is neither published nor converted to credits

#### Scenario: A restricted or stale file

- **WHEN** a connection is disabled, the catalog is pending, the file changes, inherited rules prohibit public export, or the sealed bytes differ
- **THEN** no new purchase, payment or delivery can commit
- **AND** a different member cannot use a feed update or standing order to bypass the file checks

#### Scenario: Withdrawal after purchase

- **WHEN** the seller withdraws a listing or edits the file after delivery
- **THEN** earlier buyers can recover only the copy they purchased

### Requirement: LFE-010 Personal file catalog

A member MAY add a public sample file to a local Drive for the pilot. The monitor SHALL use the Drive reserve and confirm checks and require exact storage readback before a file revision becomes visible. A personal file SHALL stay outside market discovery until the seller separately approves a listing.

#### Scenario: A local edit competes with a seller

- **WHEN** a new confirmed revision supersedes a local file before its old price can be published
- **THEN** the stale offer fails and the new revision needs its own reviewed listing

#### Scenario: Access to another member's catalog

- **WHEN** a member requests the private file picker
- **THEN** they see their own catalog only and cannot supply another owner's connection details

### Requirement: LFE-011 Linked Drive observations

The linked Drive adapter SHALL obtain the owner's catalog and storage identity from operator configuration, read only the requested version and recheck the catalog after fetching bytes. The journal SHALL preserve the observation used for each accepted action without storing S3 credentials.

#### Scenario: A file changes during a purchase

- **WHEN** a new revision becomes current during the download
- **THEN** the buyer receives no file and keeps their credits

#### Scenario: A committed file is recovered offline

- **WHEN** storage is unavailable after the transaction was committed
- **THEN** the buyer can recover the same verified local inbox item without reading a new version or being charged again

### Requirement: LFE-012 Funded bounties

A posted bounty SHALL reserve the buyer's full credit budget until the buyer selects one eligible response, cancels or reaches the 24-hour deadline. The buyer alone SHALL choose the response and confirm an exact live listing, version and price at or below the budget. An award SHALL apply the same file or observation checkout, return unused credits, close the bounty and commit one receipt atomically.

#### Scenario: Several sellers respond

- **GIVEN** a buyer reserves 20 credits and receives replies priced at 12 and 16
- **WHEN** the buyer confirms the 12-credit version
- **THEN** only that seller receives 12 and the other 8 become available again
- **AND** no other selection or retry can spend the bounty a second time

#### Scenario: A commitment fails

- **WHEN** the response was retracted, its reviewed revision changed before award or storage or final authorization fails
- **THEN** no award or debit commits and the unexpired reservation is still available for the buyer to cancel

#### Scenario: Cancellation or expiry

- **WHEN** the buyer cancels or the deadline is reached
- **THEN** the reserved amount becomes available once and no response can win later

### Requirement: LFE-013 Pilot report

The operator SHALL be able to replay a local workspace and report aggregate demand, supply, paid participation, recurring deliveries, credit volume and reserved credits without disclosing member names, listings or payloads. The report SHALL count distinct answered requests, including replies later retracted, and distinguish awards from active, canceled and expired requests. It SHALL be unavailable on inconsistent accounting or a regressed clock.

#### Scenario: A buyer receives a second paid delivery

- **WHEN** two paid receipts name the same buyer
- **THEN** the report counts one distinct paying buyer, one repeat buyer and both amounts in their respective payment totals

#### Scenario: A seller changes a response

- **WHEN** the same request receives several replies or a retraction
- **THEN** it contributes one answered request, and contributes no award unless an exact delivery committed

#### Scenario: Held funds and delivery

- **WHEN** a funded request remains open
- **THEN** total available and reserved credits add up to the original credit pool
- **AND** after an award the released difference contributes to available credits and the settled price to turnover

### Requirement: LFE-014 Portable local pilot

The Linux pilot SHALL support a self-contained local package built from the pinned runtime, the same Bend monitor and fictional samples. Packaged execution SHALL require no compiler, external service or network download. Default launch SHALL bind only to loopback. An extracted copy SHALL keep private workspaces outside the application tree and preserve the monitor identity across restarts.

#### Scenario: A fresh extracted pilot

- **WHEN** a local operator starts the extracted demo
- **THEN** one-use seat links can be used to purchase a sample Drive file, award a bounty and place a bounded order
- **AND** a restart with the same data restores the deliveries and rejects any old session

### Requirement: LFE-015 Independent payment choices

For example, Mara can keep a file available for 12 credits and additionally offer its exact version for 1.05 test units. Today the existing x402 preview issues a challenge only. The pilot SHALL require the seller to opt in per live priced version and choose x402, an operator-confirmed invoice, or both. The listed credit price SHALL remain independent of these terms and the seller's private Drive drafts. Standing orders and bounties SHALL remain credit-only.

#### Scenario: A seller chooses a second method

- **WHEN** the authenticated owner enables an additional price on the current paid listing
- **THEN** only its existing audience sees the new methods
- **AND** neither another member nor a later version can reuse these terms

#### Scenario: Buyer intent

- **WHEN** the buyer requests a checkout
- **THEN** it pins the listing, version, artifact, seller, buyer, asset, amount, payee and exclusive deadline with a unique invocation
- **AND** no value or content moves until the buyer's authorized payment or the operator's confirmation commits

### Requirement: LFE-016 x402 test payment

The private pilot SHALL implement HTTP 402 v2 exact EVM challenges on a synthetic local asset, authenticate the EIP-3009 typed transfer and bind the destination to the workspace and purchase. The check SHALL compare resource, signer, network, asset, amount, payee, nonce scope and timing at commitment. The local test transfer, unique settlement, release and receipt SHALL be one durable operation. No transaction may be sent to an external network.

#### Scenario: Authenticated test payment

- **WHEN** a buyer requests their current resource without payment
- **THEN** they receive a PAYMENT-REQUIRED header and no sample
- **WHEN** they submit the exact signed authorization in PAYMENT-SIGNATURE
- **THEN** the exchange returns the committed delivery with a PAYMENT-RESPONSE header and the credit balances are unchanged

#### Scenario: Changed proof or reused authorization

- **WHEN** any binding changes, the signature fails, time runs out, the provider reference has been consumed or the buyer retries after acknowledgement loss
- **THEN** the exchange performs no new transfer or delivery and the original buyer can recover any previous committed copy

### Requirement: LFE-017 Confirmed invoice

The buyer SHALL be able to request an itemized pilot invoice valid for up to 24 hours. The seller and buyer may review it. Only the trusted operator SHALL be able to record payment against the exact invoice using an independently confirmed amount and unique reference. Confirmation SHALL pass through the same storage, settlement, commit and receipt gates as a signed test payment. No banking action or external invoicing service is part of this local operation.

#### Scenario: Confirmed invoice

- **WHEN** the operator supplies matching confirmation for an issued, current invoice
- **THEN** the buyer receives the exact item, both parties see the settlement receipt and no internal balance is debited or credited

#### Scenario: Forged confirmation or a duplicate reference

- **WHEN** a member submits a paid flag, a reference is reused or a confirmation mismatches the invoice
- **THEN** no receipt or delivery can be made

### Requirement: LFE-018 Private device access

By default the pilot SHALL listen only on loopback. An explicitly configured private-device session SHALL use HTTPS with a trusted server certificate, a validated client certificate pinned to an operator-selected seat, a single-use invitation and the paired browser session. No client connection may supply another member's identity. The local publisher and operator interfaces SHALL be unavailable on the device listener.

#### Scenario: Second device

- **WHEN** a client presents a trusted certificate assigned to the invited buyer, completes the invitation and approves a purchase
- **THEN** the shared market records the sale once and the same buyer can read the receipt from that device

#### Scenario: Cross-seat attempt

- **WHEN** a client lacks a validated certificate, presents a different member's certificate or uses the wrong origin
- **THEN** it cannot establish or use that seat and no data or funds move

### Requirement: LFE-019 Buyer observation history

A buyer MAY open a live view of their own committed readings on one feed. The client SHALL check each size and digest against its receipt, render only verified content and allow export of the displayed readings with their receipt identities and original bytes. Watching SHALL have no effect on order terms or balances. A missing or inconsistent reading SHALL block export of that set.

#### Scenario: Watching a metered order

- **GIVEN** the buyer ordered two new updates
- **WHEN** the seller posts three updates while the history is visible
- **THEN** the first two delivered readings appear without a manual refresh and the third never appears
- **AND** a download contains only the buyer's verified copies in version order

#### Scenario: Invalid readback

- **WHEN** a response is missing or differs from the size or digest on the receipt
- **THEN** the client displays a failure in place of the sample and disables export of the selection

### Requirement: LFE-020 Operator capacity

The aggregate report SHALL show remaining event, receipt and listing capacity for planning a bounded pilot. The operator SHALL be able to check capacity and reconcile credits, test wallet totals and invoice amounts separately without opening a listener or including names or samples.

#### Scenario: Approaching capacity

- **WHEN** an operator reviews an exchange with published, closed and sold listings
- **THEN** closed listings still count against the listing limit and all committed receipts count against the delivery limit
- **AND** no test payment is included in credit turnover

### Requirement: LFE-021 Portable receipt evidence

The pilot SHALL let both parties export a signed statement of a committed sale. It SHALL bind the workspace issuer, parties, audience, source and version, receipt, terms, publication and delivery times, size and digest. No unsigned client field may become a signed fact. An offline match SHALL require a separately supplied issuer fingerprint, valid signature and exactly matching artifact. The statement grants no permission to access, resell or release data.

#### Scenario: Withdrawn file

- **GIVEN** a buyer has taken the station directory to another computer
- **WHEN** a seller closes a listing after a sale and the buyer exports the statement
- **THEN** the original file still verifies against that issuer and statement
- **AND** the statement alone never grants inbox access

#### Scenario: Substitution

- **WHEN** the issuer, signature, signed statement or supplied file changes
- **THEN** the offline check fails and does not contact a server

#### Scenario: Third party

- **WHEN** an unrelated member guesses a receipt number
- **THEN** the server returns no signed statement or item

### Requirement: LFE-022 Operator confirmation lookup

The operator SHALL be able to resolve a lost invoice confirmation response against a previously supplied opaque reference. A match SHALL identify only a committed invoice for that reference, without making a new transfer. The raw reference SHALL stay outside the journal and the lookup SHALL stay off member interfaces.

#### Scenario: Lost confirmation

- **WHEN** the operator restarts and searches for a reference from a confirmed invoice
- **THEN** the original confirmation and amount are identifiable and no balance, sequence or delivery changes
- **AND** a different reference yields no confirmation

### Requirement: LFE-023 Signed reading pages

Each exported observation SHALL carry its signed receipt. The offline checker SHALL require an independently supplied issuer, exact canonical metadata and bytes, one listing and pair of participants, increasing versions and nondecreasing publication and delivery times. It SHALL accept only 1 to 25 observations per page. A failed row SHALL invalidate the whole page.

#### Scenario: A buyer skipped a version

- **GIVEN** the buyer exported dock readings to an independent analysis tool
- **WHEN** the buyer checks two authentic, nonconsecutive purchases of the same feed in increasing version order
- **THEN** both can verify without any claim that the page is complete

#### Scenario: Substitution or a failed prefix

- **WHEN** a row changes, belongs to another buyer, names a Drive file, repeats an earlier version or fails signature verification
- **THEN** the offline check fails even if all later rows are correct

### Requirement: LFE-024 Private backup and recovery

The operator SHALL be able to capture one private read snapshot, replay it through the pinned monitor, check its issuer and event tip, and obtain a separate SHA-256 checksum. Recovery SHALL require a matching independent checksum, a fresh directory and successful replay. It SHALL start no network listener. A valid backup alone SHALL NOT be treated as proof of the latest state.

#### Scenario: A seller changes the market during backup

- **GIVEN** the running market has committed records in the write-ahead log
- **WHEN** another connection commits a withdrawal after the backup read transaction starts
- **THEN** the backup restores the complete earlier state and its original receipts, while the running market retains the withdrawal

#### Scenario: An altered or unsafe backup

- **WHEN** the checksum differs, a backup file is shared, its journal is inconsistent or the destination already exists
- **THEN** restore fails without replacing a working market or serving any restored member

#### Scenario: A full market restarts

- **WHEN** eight members reach 48 listings, 256 delivered copies and 1,024 accepted events
- **THEN** the next proposal is refused and replay still recovers each delivered copy only for its original buyer
