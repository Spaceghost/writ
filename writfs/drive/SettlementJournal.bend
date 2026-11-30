import Base
import ../../Backplane.bend as Backplane
import ../../Transfer.bend as Transfer
import ../../contrib/rclone/bend/Wire.bend as Wire
import ./Checkout.bend as Checkout

# Monitor-owned identities. The authorization key binds the network, asset,
# payer and nonce independently of the choice of facilitator.
type Request is Data:
  Request{authorization: Backplane.ArtifactId, facilitator: Backplane.ArtifactId, quote: Checkout.Quote}
type Observation is Data:
  Observation{request: Request, receipt: Backplane.ArtifactId}
type Record is Data:
  Prepared{request: Request}
  Unresolved{request: Request}
  Observed{request: Request, receipt: Backplane.ArtifactId}

def nonzero(id: Backplane.ArtifactId) -> Bool:
  Bool.not(Backplane.ArtifactId.equal(id, Backplane.ArtifactId{Transfer.CodeId{0, 0, 0, 0, 0, 0, 0, 0}}))

def same_quote(a: Checkout.Quote, b: Checkout.Quote) -> Bool:
  Checkout.Quote{aq, ab, ai, at, ae} = a
  Checkout.Quote{bq, bb, bi, bt, be} = b
  Nat.is_eq(aq, bq) && Nat.is_eq(ab, bb) && Nat.is_eq(ai, bi) && Nat.is_eq(ae, be) && Checkout.same_offer(at, bt)

def same_request(a: Request, b: Request) -> Bool:
  Request{ak, ap, aq} = a
  Request{bk, bp, bq} = b
  Backplane.ArtifactId.equal(ak, bk) && Backplane.ArtifactId.equal(ap, bp) && same_quote(aq, bq)

def request_current(request: Request, live: Checkout.Offer, buyer: Nat, invocation: Nat, now: Nat) -> Bool:
  Request{_, _, quote} = request
  Checkout.current_quote(live, quote, buyer, invocation, now)

# The monitor authenticates the payer and canonical authorization, then
# reserves this record under unique authorization and invocation keys.
def prepare(+request: Request, live: Checkout.Offer, buyer: Nat, invocation: Nat, now: Nat) -> Maybe<&2, Record>:
  Request{authorization, facilitator, _} = request
  do Maybe<&2, Record>:
    _ : Unit <- Wire.require(nonzero(authorization) && nonzero(facilitator) && request_current(request, live, buyer, invocation, now))
    return Prepared{request}

# Commit this exact transition before dispatching once. An existing unresolved
# record is never a dispatch permit, including after a crash before dispatch.
def begin_dispatch(record: Record, expected: Request, live: Checkout.Offer, buyer: Nat, invocation: Nat, now: Nat) -> Maybe<&2, Record>:
  match record:
    case Prepared{+request}:
      do Maybe<&2, Record>:
        _ : Unit <- Wire.require(same_request(expected, request) && request_current(request, live, buyer, invocation, now))
        return Unresolved{request}
    case _: None{}

def reconcile(record: Record) -> Maybe<&2, Request>:
  match record:
    case Unresolved{request}: Some{request}
    case _: None{}

# Capture a trusted settlement observation even if the quote has since changed
# or expired. This records what happened and confers no release authority.
def observe(record: Record, trusted: Observation) -> Maybe<&2, Record>:
  match record:
    case Unresolved{+request}:
      Observation{reported, +receipt} = trusted
      do Maybe<&2, Record>:
        _ : Unit <- Wire.require(nonzero(receipt) && same_request(reported, request))
        return Observed{request, receipt}
    case _: None{}
