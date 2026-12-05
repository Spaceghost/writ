import Base
import ./PublicationRecord.bend as R
import ./PublicationRecordCodec.bend as C
import ./PublicationWitness.bend as PW
import ./HostWire.bend as W
import ./Negotiation.bend as N
import ./Transfer.bend as T
import ./Backplane.bend as B
import ./lib/Sha256.bend as Sha

# The witness accepts publication records only from its trusted commit
# transport. That caller serializes the authority decision and persists its
# outbox before asking for an advance. This module orders heads for one
# configured store. Only a durable native compare-and-replace installs a
# proposed head. For observation, call with the state just read from storage.
type State is Data:
  State{store: T.CodeId, head: R.Head}

type Advance is Data:
  Install{bytes: +List<U32>}
  AlreadyCurrent{}
  Refused{}

type Signing is Data:
  Signing{body: +List<U32>, payload: +List<U32>}
  InvalidQuery{}

def encode_state(state: State) -> Maybe<&2, +List<U32>>:
  match state:
    case State{store, head}:
      C.bytes_of(C.write_code_id(store, C.write_head(head, C.Written{[], 20n})))

def packed_head(packed: W.Packed) -> C.Parsed<R.Head>:
  match packed:
    case W.Words{words}: C.read_head(words)
    case _: C.Malformed{}

def parse_head(+bytes: +List<U32>) -> C.Parsed<R.Head>:
  decode = Bool.pick(Unit -> C.Parsed<R.Head>, C.byte_budget(bytes, 48n),
    x => packed_head(W.pack(bytes)), x => C.Malformed{})
  decode(Unit{})

def code_parsed(parsed: C.Parsed<T.CodeId>) -> Maybe<&2, T.CodeId>:
  match parsed:
    case C.Got{code, []}: Some{code}
    case _: None{}

def packed_code(packed: W.Packed) -> Maybe<&2, T.CodeId>:
  match packed:
    case W.Words{words}: code_parsed(C.read_code_id(words))
    case _: None{}

def parse_code(+bytes: +List<U32>) -> Maybe<&2, T.CodeId>:
  decode = Bool.pick(Unit -> Maybe<&2, T.CodeId>, C.byte_budget(bytes, 32n),
    x => packed_code(W.pack(bytes)), x => None{})
  decode(Unit{})

def opened_head(parsed: C.Parsed<R.Head>, store: T.CodeId) -> Maybe<&2, State>:
  match parsed:
    case C.Got{R.Head{+epoch, revision, digest}, []}:
      Bool.pick(Maybe<&2, State>, Nat.is_lt(0n, epoch), Some{State{store, R.Head{epoch, revision, digest}}}, None{})
    case _: None{}

def stored_code(parsed: C.Parsed<T.CodeId>, expected: T.CodeId) -> Maybe<&2, State>:
  match parsed:
    case C.Got{+actual, words}:
      check = Bool.pick(Unit -> Maybe<&2, State>, T.CodeId.equal(actual, expected),
        x => opened_head(C.read_head(words), actual), x => None{})
      check(Unit{})
    case _: None{}

def stored_packed(packed: W.Packed, store: T.CodeId) -> Maybe<&2, State>:
  match packed:
    case W.Words{words}: stored_code(C.read_code_id(words), store)
    case _: None{}

# Load the private store's exact identity and head. Missing or invalid state
# is a native service failure. Only explicit initialization can create one.
def load(store: T.CodeId, +bytes: +List<U32>) -> Maybe<&2, State>:
  decode = Bool.pick(Unit -> Maybe<&2, State>, C.byte_budget(bytes, 80n),
    x => stored_packed(W.pack(bytes), store), x => None{})
  decode(Unit{})

def initial_bytes(state: Maybe<&2, State>) -> Maybe<&2, +List<U32>>:
  match state:
    case Some{value}: encode_state(value)
    case None{}: None{}

# Administrative bootstrap. Its caller must install only against absence.
def initialize(store: T.CodeId, head: +List<U32>) -> Maybe<&2, +List<U32>>:
  initial_bytes(opened_head(parse_head(head), store))

def proposed(bytes: Maybe<&2, +List<U32>>) -> Advance:
  match bytes:
    case Some{next}: Install{next}
    case None{}: Refused{}

def advance_parent(+parent: R.Head, +digest: T.CodeId, current: State) -> Advance:
  match current:
    case State{store, R.Head{+epoch, +revision, +actual}}:
      +now = {R.Head{epoch, revision, actual} : R.Head}
      choose = Bool.pick(Unit -> Advance, R.Head.equal(parent, now) && N.revision_has_successor(revision),
        x => proposed(encode_state(State{store, R.Head{epoch, N.bounded_successor(revision), digest}})),
        x => Bool.pick(Advance, R.Head.successor(parent, now) && T.CodeId.equal(actual, digest),
          AlreadyCurrent{}, Refused{}))
      choose(Unit{})

def hashed(digest: Maybe<&2, B.ArtifactId>, parent: R.Head, state: State) -> Advance:
  match digest:
    case Some{B.ArtifactId{code}}: advance_parent(parent, code, state)
    case None{}: Refused{}

def decoded(record: Maybe<&2, R.Record>, state: State, bytes: +List<U32>) -> Advance:
  match record:
    case Some{value}: hashed(Sha.digest_bytes(bytes), R.Record.parent(value), state)
    case None{}: Refused{}

# Derive the candidate head from the entire canonical record. Installing is
# conditional on the very storage version used to load state. An exact
# retry against the current head is a read-only success.
def advance(state: State, +bytes: +List<U32>) -> Advance:
  decoded(C.decode(bytes), state, bytes)

def signing(body: Maybe<&2, +List<U32>>, payload: Maybe<&2, +List<U32>>) -> Signing:
  match body payload:
    case Some{head} Some{signed}: Signing{head, signed}
    case _ _: InvalidQuery{}

def observing(state: State, nonce: Maybe<&2, T.CodeId>) -> Signing:
  match state nonce:
    case State{store, +head} Some{challenge}:
      signing(C.bytes_of(C.write_head(head, C.Written{[], 12n})), PW.signing_payload(store, challenge, head))
    case _ _: InvalidQuery{}

def observe(state: State, challenge: +List<U32>) -> Signing:
  observing(state, parse_code(challenge))
