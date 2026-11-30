# x402 paid file and folder checkout

## ADDED Requirements

### Requirement: XCK-001 Exact seller scope

An authenticated seller SHALL publish a price for a specific file revision or
an immutable folder manifest. Explorer, the app and the web SHALL use the same
settings and show the same selected scope before publication.

#### Scenario: Folder membership changes

- **GIVEN** a quote covers a folder snapshot
- **WHEN** the seller publishes a different snapshot
- **THEN** the earlier quote cannot authorize a download of the new snapshot

#### Scenario: Draft opened from a Writ Drive row action

- **WHEN** the owner chooses **Set price** from the actions on a file or folder row
- **THEN** the private draft opens for that file revision or that folder's reviewed manifest
- **AND** saving the draft requires the reviewed scope to remain current

### Requirement: XCK-002 Scoped settlement and release

The HTTP adapter SHALL authenticate settlement for the exact live offer,
buyer, invocation, asset, amount and payee. The monitor SHALL check
consumption before issuing a payment witness. The existing admission and
commit gate SHALL decide whether to deliver the authorized output.

#### Scenario: Settlement response is lost

- **WHEN** the service cannot tell whether a charge settled
- **THEN** it reconciles the previously recorded consumption key before
  attempting another charge and withholds bytes until release is admitted

### Requirement: XCK-003 Negotiated and awarded prices

The seller SHALL be able to elect fixed price, negotiation or a timed auction.
An accepted proposal or award SHALL create a buyer-specific quote for the
reviewed snapshot.

#### Scenario: Auction closes

- **WHEN** a timed auction reaches its deadline
- **THEN** the same trusted deadline, reserve and tie rule determine at
  most one award, and an unsuccessful bidder is not charged
