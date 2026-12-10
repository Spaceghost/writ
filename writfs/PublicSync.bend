import Base
import ../Core.bend as Core
import ../Transfer.bend as Transfer
import ../Backplane.bend as Backplane
import ../lib/Sha256.bend as Sha256
import ../lib/Sha256Stream.bend as Stream
import ../contrib/rclone/bend/Wire.bend as Wire
import ./Mount.bend as Mount

# Public fixture profile only. These records are not grants. Protected mounts
# continue to use MountAuthority and the existing capability-to-commit gate.
# The provider observes the store head under lock. It supplies frozen bytes or
# their measured length and digest through the private monitor channel.
type Entry is Data:
  Entry{object: Transfer.ObjectVersion, size: Core.Bits64, digest: String}

type Purpose is Data:
  Read{}
  Prepare{}
  Match{}

type Input is Data:
  NoInput{}
  Hashing{purpose: Purpose, version: U32, size: Core.Bits64, hash: Stream.State}

type State is Data:
  State{sequence: U32, phase: U32, base: Entry, pending: Entry, input: Input}

type Step is Data:
  Step{state: State, response: Mount.Reply}

def empty() -> Entry:
  Entry{Transfer.ObjectVersion{1n, 0n}, Core.Bits64.zero(), ""}

def initial() -> State:
  State{0, 0, empty(), empty(), NoInput{}}

def version(entry: Entry) -> U32:
  Entry{Transfer.ObjectVersion{_, version}, _, _} = entry
  U32.from_nat(version)

def next(step: Step) -> State:
  Step{state, _} = step
  state

def reply(step: Step) -> String:
  Step{State{sequence, _, _, _, _}, Mount.Reply{status, value, detail}} = step
  String.join(["WRITFS1", U32.show(sequence), status, U32.show(value), detail], "\t") ++ "\n"

def answer(state: State, status: String, value: U32, detail: String) -> Step:
  Step{state, Mount.Reply{status, value, detail}}

def deny(state: State, detail: String) -> Step:
  answer(state, "DENY", 0, detail)

def digest_valid(+digest: String) -> Bool:
  Nat.is_eq(String.length(digest), 64n) && Wire.hex_ok(digest)

def wide_entry(revision: U32, size: Core.Bits64, digest: String) -> Entry:
  Entry{Transfer.ObjectVersion{1n, U32.to_nat(revision)}, size, digest}

def entry(revision: U32, size: U32, digest: String) -> Entry:
  wide_entry(revision, Core.Bits64{size, 0}, digest)

def initialize(valid: Bool, +state: State, +revision: U32, size: Core.Bits64, digest: String) -> Step:
  match valid:
    case False{}: deny(state, "METADATA")
    case True{}:
      State{sequence, _, _, _, _} = state
      answer(State{sequence, 1, wide_entry(revision, size, digest), empty(), NoInput{}}, "OK", revision, "LOADED")

def body_entry(revision: U32, +body: String) -> Maybe<&2, Entry>:
  do Maybe<&2, Entry>:
    size : U32 <- Wire.hex_bytes(body, 65536)
    digest : Backplane.ArtifactId <- Sha256.digest_hex(body)
    return entry(revision, size, Sha256.artifact_hex(digest))

def equal(a: Entry, b: Entry) -> Bool:
  Entry{ao, az, ah} = a
  Entry{bo, bz, bh} = b
  Transfer.ObjectVersion.equal(ao, bo) && Core.Bits64.equal(az, bz) && String.eq(ah, bh)

# Listing returns only persisted metadata; it never requests payload I/O.
def listing(+state: State) -> Step:
  State{_, _, Entry{_, Core.Bits64{low, high}, digest}, _, _} = state
  Bool.pick(Step, U32.is_eq(high, 0), answer(state, "OK", low, digest), deny(state, "WIDE_SIZE"))

def read_result(observed: Maybe<&2, Entry>, +state: State) -> Step:
  match observed:
    case None{}: deny(state, "BYTES")
    case Some{observed}:
      State{_, _, +base, _, _} = state
      Entry{_, Core.Bits64{size, _}, _} = base
      Bool.pick(Step, equal(base, observed), answer(state, "OK", size, "READ"), deny(state, "VERSION"))

def prepared(candidate: Maybe<&2, Entry>, state: State) -> Step:
  match candidate:
    case None{}: deny(state, "BYTES")
    case Some{+candidate}:
      Entry{_, _, digest} = candidate
      State{sequence, _, base, _, _} = state
      answer(State{sequence, 2, base, candidate, NoInput{}}, "OK", version(candidate), digest)

# The checked head and immutable replacement share one native store lock.
# A failed CAS retains the original expected base; there is no automatic rebase.
def can_prepare(state: State, +expected: U32, observed: U32) -> Bool:
  State{_, phase, base, _, _} = state
  U32.is_eq(phase, 1) && U32.is_eq(expected, version(base)) &&
    U32.is_eq(expected, observed) && U32.is_lt(expected, 4294967295)

def prepare(+state: State, expected: U32, observed: U32, body: String, allowed: Bool) -> Step:
  match allowed:
    case False{}: deny(state, "STALE_BASE")
    case True{}: prepared(body_entry((expected + 1 : U32), body), state)

def persisted(matches: Bool, +state: State) -> Step:
  match matches:
    case False{}: deny(state, "PERSISTENCE")
    case True{}:
      State{sequence, _, _, +pending, _} = state
      answer(State{sequence, 3, pending, pending, NoInput{}}, "OK", version(pending), "PERSISTED")

# Only an exact readback after persistence admits the native in-sync effect.
# The binding must additionally retain the file identity under an exclusive oplock.
def matched(observed: Maybe<&2, Entry>, +state: State) -> Step:
  match observed:
    case None{}: deny(state, "BYTES")
    case Some{observed}:
      State{sequence, _, +base, pending, _} = state
      Bool.pick(Step, equal(pending, observed),
        answer(State{sequence, 1, base, empty(), NoInput{}}, "OK", version(base), "MARK_IN_SYNC"),
        deny(state, "LOCAL_CHANGED"))

def with_input(state: State, input: Input) -> State:
  State{sequence, phase, base, pending, _} = state
  State{sequence, phase, base, pending, input}

def start_stream(ok: Bool, state: State, purpose: Purpose, revision: U32, size: Core.Bits64) -> Step:
  match ok:
    case True{}: answer(with_input(state, Hashing{purpose, revision, size, Stream.initial()}), "OK", 0, "HASH")
    case False{}: deny(state, "STREAM_SCOPE")

def append_stream(result: Maybe<&2, Stream.State>, +state: State, purpose: Purpose, revision: U32, +size: Core.Bits64) -> Step:
  match result:
    case Some{+hash}:
      Stream.State{+count, _, _} = hash
      Core.Bits64{low, _} = count
      Bool.pick(Step, Stream.within(count, size),
        answer(with_input(state, Hashing{purpose, revision, size, hash}), "OK", low, "CHUNK"),
        deny(state, "BYTES"))
    case None{}: deny(state, "BYTES")

def chunk(ok: Bool, state: State, purpose: Purpose, revision: U32, size: Core.Bits64,
    hash: Stream.State, bytes: String) -> Step:
  match ok:
    case True{}: append_stream(Stream.append(hash, bytes), state, purpose, revision, size)
    case False{}: deny(state, "OFFSET")

def read_digest(digest: Maybe<&2, Backplane.ArtifactId>, revision: U32, size: Core.Bits64) -> Maybe<&2, Entry>:
  match digest:
    case None{}: None{}
    case Some{value}: Some{wide_entry(revision, size, Sha256.artifact_hex(value))}

def stream_result(result: Maybe<&2, Entry>, state: State, purpose: Purpose) -> Step:
  match purpose:
    case Read{}: read_result(result, state)
    case Prepare{}: prepared(result, state)
    case Match{}: matched(result, state)

def finish_stream(ok: Bool, +state: State, purpose: Purpose, revision: U32, size: Core.Bits64,
    hash: Stream.State) -> Step:
  match ok:
    case True{}: stream_result(read_digest(Stream.finish(hash), revision, size), with_input(state, NoInput{}), purpose)
    case False{}: deny(state, "LENGTH")

def streaming(request: Mount.Request, +state: State, purpose: Purpose, revision: U32, +size: Core.Bits64,
    +hash: Stream.State) -> Step:
  match request hash:
    case Mount.Request{"CHUNK", low, high, 0, 0, +bytes} Stream.State{+count, tail, digest}:
      chunk(Core.Bits64.equal(Core.Bits64{low, high}, count) && Bool.not(String.is_empty(bytes)),
        state, purpose, revision, size, Stream.State{count, tail, digest}, bytes)
    case Mount.Request{"STREAM_END", 0, 0, 0, 0, "-"} Stream.State{+count, tail, digest}:
      finish_stream(Core.Bits64.equal(count, size), state, purpose, revision, size, Stream.State{count, tail, digest})
    case Mount.Request{"STREAM_ABORT", 0, 0, 0, 0, "-"} _:
      answer(with_input(state, NoInput{}), "OK", 0, "ABORTED")
    case _ _: deny(state, "STREAM_ACTIVE")

def command(request: Mount.Request, +state: State) -> Step:
  match request:
    case Mount.Request{"INIT", +revision, +low, +high, 0, +digest}:
      State{_, phase, _, _, _} = state
      initialize(U32.is_eq(phase, 0) && U32.is_ne(revision, 0) && digest_valid(digest) && Stream.valid_count(Core.Bits64{low, high}),
        state, revision, Core.Bits64{low, high}, digest)
    # The public host hashes a retained file while reading it. These private
    # observations use low/high length words and never carry the file body.
    case Mount.Request{"STAT", revision, low, high, 0, "hello.txt"}:
      State{_, phase, +base, _, _} = state
      Entry{_, size, digest} = base
      Bool.pick(Step, U32.is_ge(phase, 1) && U32.is_eq(revision, version(base)) &&
        Core.Bits64.equal(size, Core.Bits64{low, high}), answer(state, "OK", revision, digest), deny(state, "VERSION"))
    case Mount.Request{"READ_FILE", revision, low, high, 0, digest}:
      State{_, phase, base, _, _} = state
      Bool.pick(Step, U32.is_ge(phase, 1) && equal(base, wide_entry(revision, Core.Bits64{low, high}, digest)),
        answer(state, "OK", revision, "READ"), deny(state, "VERSION"))
    case Mount.Request{"PREPARE_FILE", +expected, observed, +low, +high, +digest}:
      Bool.pick(Step, can_prepare(state, expected, observed) && digest_valid(digest) && Stream.valid_count(Core.Bits64{low, high}),
        prepared(Some{wide_entry((expected + 1 : U32), Core.Bits64{low, high}, digest)}, state),
        deny(state, "STALE_BASE"))
    case Mount.Request{"MATCH_FILE", revision, low, high, 0, digest}:
      State{_, phase, _, _, _} = state
      Bool.pick(Step, U32.is_eq(phase, 3), matched(Some{wide_entry(revision, Core.Bits64{low, high}, digest)}, state),
        deny(state, "NOT_PERSISTED"))
    case Mount.Request{"LIST", 0, 0, 0, 0, "hello.txt"}:
      State{_, phase, _, _, _} = state
      Bool.pick(Step, U32.is_ge(phase, 1), listing(state), deny(state, "UNINITIALIZED"))
    case Mount.Request{"READ", revision, 0, 0, 0, body}:
      read_result(body_entry(revision, body), state)
    case Mount.Request{"READ_BEGIN", +revision, +low, +high, 0, "-"}:
      State{_, phase, +base, _, _} = state
      Entry{_, length, _} = base
      start_stream(U32.is_ge(phase, 1) && U32.is_eq(revision, version(base)) && Core.Bits64.equal(Core.Bits64{low, high}, length),
        state, Read{}, revision, Core.Bits64{low, high})
    case Mount.Request{"PREPARE_BEGIN", +expected, observed, +low, +high, "-"}:
      start_stream(can_prepare(state, expected, observed) && Stream.valid_count(Core.Bits64{low, high}), state, Prepare{}, (expected + 1 : U32), Core.Bits64{low, high})
    case Mount.Request{"MATCH_BEGIN", +revision, +low, +high, 0, "-"}:
      State{_, phase, _, +pending, _} = state
      Entry{_, length, _} = pending
      start_stream(U32.is_eq(phase, 3) && U32.is_eq(revision, version(pending)) && Core.Bits64.equal(Core.Bits64{low, high}, length),
        state, Match{}, revision, Core.Bits64{low, high})
    case Mount.Request{"PREPARE", +expected, +observed, 0, 0, body}:
      prepare(state, expected, observed, body, can_prepare(state, expected, observed))
    case Mount.Request{"PERSISTED", revision, low, high, 0, digest}:
      State{_, phase, _, pending, _} = state
      actual = wide_entry(revision, Core.Bits64{low, high}, digest)
      persisted(U32.is_eq(phase, 2) && equal(pending, actual), state)
    case Mount.Request{"MATCH", revision, 0, 0, 0, body}:
      State{_, phase, _, _, _} = state
      Bool.pick(Step, U32.is_eq(phase, 3), matched(body_entry(revision, body), state), deny(state, "NOT_PERSISTED"))
    case Mount.Request{"FAILED", 0, 0, 0, 0, "-"}:
      State{sequence, phase, base, _, _} = state
      Bool.pick(Step, U32.is_ge(phase, 1),
        answer(State{sequence, 1, base, empty(), NoInput{}}, "OK", 0, "RECOVERABLE"), deny(state, "UNINITIALIZED"))
    case _:
      deny(state, "REQUEST")

def routed(request: Mount.Request, state: State, input: Input) -> Step:
  match input:
    case NoInput{}: command(request, state)
    case Hashing{purpose, revision, size, hash}: streaming(request, state, purpose, revision, size, hash)

def route(request: Mount.Request, +state: State) -> Step:
  match state:
    case State{_, _, _, _, input}: routed(request, state, input)

def parsed(state: State, request: Maybe<&2, Mount.Request>) -> Step:
  match request:
    case None{}: deny(state, "FRAME")
    case Some{request}: route(request, state)

def dispatch_checked(available: Bool, state: State, line: String) -> Step:
  match available:
    case False{}: deny(state, "EXHAUSTED")
    case True{}:
      State{sequence, phase, base, pending, input} = state
      parsed(State{(sequence + 1 : U32), phase, base, pending, input}, Mount.parse(line))

def dispatch(+state: State, line: String) -> Step:
  State{sequence, _, _, _, _} = state
  dispatch_checked(U32.is_lt(sequence, 4294967295), state, line)
