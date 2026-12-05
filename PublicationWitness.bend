import Base
import ./PublicationRecord.bend as R
import ./PublicationRecordCodec.bend as C
import ./DurablePublication.bend as DP
import ./HostWire.bend as W
import ./Backplane.bend as B
import ./Transfer.bend as T
import ./lib/Ed25519.bend as Ed
import ./lib/Sha256.bend as Sha

# Version 1 witness response is 48 bytes of canonical Head followed by a
# 64-byte Ed25519 signature. The signing payload includes WRITWIT1, the
# configured store identity, the one-use challenge and those Head bytes.
# The witness lives outside the outbox rollback domain. It must sign the
# current head at the protocol's serialization point and protect its key.
# The monitor pins the key and store, generates an unpredictable challenge
# for each query and retains the returned request state even on failure.
type Anchor is Data:
  Anchor{key: +List<U32>, store: T.CodeId}

type Request is Data:
  Idle{}
  Awaiting{anchor: Anchor, challenge: T.CodeId}

type Receipt is Data:
  Receipt{next: Request, witness: DP.Witness}

def prefix_bytes(encoded: Maybe<&2, +List<U32>>) -> Maybe<&2, +List<U32>>:
  match encoded:
    case Some{bytes}: Some{87 <> 82 <> 73 <> 84 <> 87 <> 73 <> 84 <> 49 <> bytes}
    case None{}: None{}

def signing_prefix(store: T.CodeId, challenge: T.CodeId) -> Maybe<&2, +List<U32>>:
  prefix_bytes(C.bytes_of(C.write_code_id(store, C.write_code_id(challenge, C.Written{[], 16n}))))

def add_payload(head: Maybe<&2, +List<U32>>, prefix: Maybe<&2, +List<U32>>) -> Maybe<&2, +List<U32>>:
  match head prefix:
    case Some{bytes} Some{before}: Some{List.append(&2, U32, before, bytes)}
    case _ _: None{}

# Shared signing format. The responder signs only its own current head.
def signing_payload(store: T.CodeId, challenge: T.CodeId, head: R.Head) -> Maybe<&2, +List<U32>>:
  add_payload(C.bytes_of(C.write_head(head, C.Written{[], 12n})), signing_prefix(store, challenge))

def head_from_words(packed: W.Packed) -> C.Parsed<R.Head>:
  match packed:
    case W.Words{words}: C.read_head(words)
    case _: C.Malformed{}

def verified(head: C.Parsed<R.Head>, key: +List<U32>, message: Maybe<&2, +List<U32>>,
    signature: +List<U32>) -> DP.Witness:
  match head message:
    case C.Got{value, []} Some{payload}:
      Bool.pick(DP.Witness, Ed.verify(key, payload, signature), DP.Observed{value}, DP.Unavailable{})
    case _ _: DP.Unavailable{}

def verify_parts(parts: +List<U32> & +List<U32>, anchor: Anchor, challenge: T.CodeId) -> DP.Witness:
  match parts anchor:
    case (+body, signature) Anchor{key, store}:
      verified(head_from_words(W.pack(body)), key,
        add_payload(Some{body}, signing_prefix(store, challenge)), signature)

def checked(+bytes: +List<U32>, anchor: Anchor, challenge: T.CodeId) -> DP.Witness:
  verify = Bool.pick(Unit -> DP.Witness, C.byte_budget(bytes, 112n),
    x => verify_parts(Ed.split_at(48n, bytes), anchor, challenge),
    x => DP.Unavailable{})
  verify(Unit{})

# Consume the challenge even on malformed or unauthenticated responses.
def receive(request: Request, bytes: +List<U32>) -> Receipt:
  match request:
    case Awaiting{anchor, challenge}: Receipt{Idle{}, checked(bytes, anchor, challenge)}
    case Idle{}: Receipt{Idle{}, DP.Unavailable{}}

def store_record(decoded: Maybe<&2, R.Record>, +head: R.Head) -> DP.StoreFact:
  match decoded:
    case Some{+record}:
      accept = Bool.pick(Unit -> DP.StoreFact, R.Head.successor(R.Record.parent(record), head),
        x => DP.Stored{record, head}, x => DP.Unknown{})
      accept(Unit{})
    case None{}: DP.Unknown{}

def store_digest(digest: Maybe<&2, B.ArtifactId>, +head: R.Head, bytes: +List<U32>) -> DP.StoreFact:
  match digest head:
    case Some{B.ArtifactId{actual}} R.Head{_, _, expected}:
      verify = Bool.pick(Unit -> DP.StoreFact, T.CodeId.equal(actual, expected),
        x => store_record(C.decode(bytes), head), x => DP.Unknown{})
      verify(Unit{})
    case _ _: DP.Unknown{}

# Use the one authenticated observation from receive. Hash the very bytes
# passed to the decoder. The record includes the artifact digest, so before
# use the native host must rebuild the sealed file against that digest.
# A mismatching store or lost witness is Unknown, never evidence of absence.
def authenticate_store(witness: DP.Witness, +bytes: +List<U32>) -> DP.StoreFact:
  match witness:
    case DP.Observed{head}: store_digest(Sha.digest_bytes(bytes), head, bytes)
    case DP.Unavailable{}: DP.Unknown{}

type StoreReceipt is Data:
  StoreReceipt{next: Request, witness: DP.Witness, fact: DP.StoreFact}

def authenticated_bytes(receipt: Receipt, bytes: +List<U32>) -> StoreReceipt:
  match receipt:
    case Receipt{next, +witness}:
      StoreReceipt{next, witness, authenticate_store(witness, bytes)}

# Give resolve or restore these paired observations from the same serialized
# exchange, and retain the returned request state. No publication effect.
def receive_store(request: Request, response: +List<U32>, record: +List<U32>) -> StoreReceipt:
  authenticated_bytes(receive(request, response), record)
