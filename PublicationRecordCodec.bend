import Base
import ./PublicationRecord.bend as R
import ./HostPrimitives.bend as P
import ./HostWire.bend as W
import ./Backplane.bend as B
import ./Negotiation.bend as N
import ./Ledger.bend as L
import ./Transfer.bend as T
import ./AuditEvent.bend as A
import ./Dlm.bend as D

# Version 1 of the complete private publication record. The native outbox
# treats these bytes as opaque and stores the artifact separately within the
# same file. This codec checks shape and bounds. Recovery must authenticate
# the record and witness before using either as an authority fact.
# The header is WPR1 followed by U32 version 1. All words are little-endian. Nat is low word followed by a 16-bit high
# word in a second U32. Tags are explicit; list tags are 0 end and 1 cons.
type Output is Data:
  TooLarge{}
  Written{words: +List<U32>, room: Nat}

type Parsed<-A: Data> is Data:
  Malformed{}
  Got{value: A, words: +List<U32>}

def word_limit() -> Nat:
  16384n

def list_limit() -> Nat:
  512n

def policy_depth() -> Nat:
  32n

def put(word: U32, output: Output) -> Output:
  match output:
    case Written{words, 1n+room}: Written{word <> words, room}
    case _: TooLarge{}

def then(-A: Data, -B: Data, input: Parsed<A>, next: A -> +List<U32> -> Parsed<B>) -> Parsed<B>:
  match input:
    case Got{value, words}: next(value, words)
    case Malformed{}: Malformed{}

def write_word(word: U32, output: Output) -> Output:
  put(word, output)

def read_word(words: +List<U32>) -> Parsed<U32>:
  match words:
    case word <> rest: Got{word, rest}
    case []: Malformed{}

def word_base() -> Nat:
  Nat.mul(2147483648n, 2n)

def write_nat(+value: Nat, output: Output) -> Output:
  +high = {Nat.div(value, word_base()) : Nat}
  split = Bool.pick(Unit -> Output, Nat.is_lt(high, 65536n),
    x => put(U32.from_nat(Nat.mod(value, word_base())), put(U32.from_nat(high), output)),
    x => TooLarge{})
  split(Unit{})

def nat_parts(lo: U32, +hi: U32, words: +List<U32>) -> Parsed<Nat>:
  accept = Bool.pick(Unit -> Parsed<Nat>, U32.is_lt(hi, 65536),
    x => Got{Nat.add(U32.to_nat(lo), Nat.mul(U32.to_nat(hi), word_base())), words},
    x => Malformed{})
  accept(Unit{})

def read_nat(words: +List<U32>) -> Parsed<Nat>:
  match words:
    case lo <> hi <> rest: nat_parts(lo, hi, rest)
    case _: Malformed{}

def write_principal(value: D.Principal, output: Output) -> Output:
  match value:
    case D.Bottom{}:
      put(0, output)
    case D.Top{}:
      put(1, output)
    case D.Named{id}:
      put(2, write_word(id, output))
    case D.Unsupported{}:
      put(3, output)

def write_policy_within(value: D.Policy, fuel: Nat, output: Output) -> Output:
  match value fuel output:
    case D.Rule{owner, delegate} 1n+_ _:
      put(0, write_principal(owner, write_principal(delegate, output)))
    case D.Join{left, right} 1n+(+rest) Written{_, _}:
      put(1, write_policy_within(left, rest, write_policy_within(right, rest, output)))
    case D.Meet{left, right} 1n+(+rest) Written{_, _}:
      put(2, write_policy_within(left, rest, write_policy_within(right, rest, output)))
    case _ _ _: TooLarge{}

def write_policy(value: D.Policy, output: Output) -> Output:
  write_policy_within(value, policy_depth(), output)

def read_principal(words: +List<U32>) -> Parsed<D.Principal>:
  match words:
    case 0 <> words:
      Got{D.Bottom{}, words}
    case 1 <> words:
      Got{D.Top{}, words}
    case 2 <> words:
      then(U32, D.Principal, read_word(words), id => words =>
        Got{D.Named{id}, words})
    case 3 <> words:
      Got{D.Unsupported{}, words}
    case _: Malformed{}

def read_policy_within(fuel: Nat, words: +List<U32>) -> Parsed<D.Policy>:
  match fuel words:
    case 1n+_ 0 <> rest:
      then(D.Principal, D.Policy, read_principal(rest), owner => words =>
        then(D.Principal, D.Policy, read_principal(words), delegate => words =>
          Got{D.Rule{owner, delegate}, words}))
    case 1n+(+fuel) 1 <> rest:
      then(D.Policy, D.Policy, read_policy_within(fuel, rest), left => words =>
        then(D.Policy, D.Policy, read_policy_within(fuel, words), right => words =>
          Got{D.Join{left, right}, words}))
    case 1n+(+fuel) 2 <> rest:
      then(D.Policy, D.Policy, read_policy_within(fuel, rest), left => words =>
        then(D.Policy, D.Policy, read_policy_within(fuel, words), right => words =>
          Got{D.Meet{left, right}, words}))
    case _ _: Malformed{}

def read_policy(words: +List<U32>) -> Parsed<D.Policy>:
  read_policy_within(policy_depth(), words)

# Transfer, retained origin policy and decentralized labels.
def write_bits(value: T.Bits64, output: Output) -> Output:
  match value:
    case T.Bits64{lo, hi}:
      write_word(lo, write_word(hi, output))

def read_bits(words: +List<U32>) -> Parsed<T.Bits64>:
  then(U32, T.Bits64, read_word(words), lo => words =>
    then(U32, T.Bits64, read_word(words), hi => words =>
      Got{T.Bits64{lo, hi}, words}))

def write_stamp(value: T.Stamp, output: Output) -> Output:
  match value:
    case T.Stamp{graph, policy, authority}:
      write_nat(graph, write_nat(policy, write_nat(authority, output)))

def read_stamp(words: +List<U32>) -> Parsed<T.Stamp>:
  then(Nat, T.Stamp, read_nat(words), graph => words =>
    then(Nat, T.Stamp, read_nat(words), policy => words =>
      then(Nat, T.Stamp, read_nat(words), authority => words =>
        Got{T.Stamp{graph, policy, authority}, words})))

def write_object_version(value: T.ObjectVersion, output: Output) -> Output:
  match value:
    case T.ObjectVersion{object, version}:
      write_nat(object, write_nat(version, output))

def read_object_version(words: +List<U32>) -> Parsed<T.ObjectVersion>:
  then(Nat, T.ObjectVersion, read_nat(words), object => words =>
    then(Nat, T.ObjectVersion, read_nat(words), version => words =>
      Got{T.ObjectVersion{object, version}, words}))

def write_code_id(value: T.CodeId, output: Output) -> Output:
  match value:
    case T.CodeId{a, b, c, d, e, f, g, h}:
      write_word(a, write_word(b, write_word(c, write_word(d,
        write_word(e, write_word(f, write_word(g, write_word(h, output))))))))

def read_code_id(words: +List<U32>) -> Parsed<T.CodeId>:
  match words:
    case a <> b <> c <> d <> e <> f <> g <> h <> rest:
      Got{T.CodeId{a, b, c, d, e, f, g, h}, rest}
    case _: Malformed{}

def write_codes_within(value: T.Codes, fuel: Nat, output: Output) -> Output:
  match value fuel output:
    case T.CEnd{} _ _:
      put(0, output)
    case T.CCons{head, tail} 1n+rest Written{_, _}:
      put(1, write_code_id(head, write_codes_within(tail, rest, output)))
    case _ _ _: TooLarge{}

def write_codes(value: T.Codes, output: Output) -> Output:
  write_codes_within(value, list_limit(), output)

def write_payment(value: T.PaymentRule, output: Output) -> Output:
  match value:
    case T.Free{}:
      put(0, output)
    case T.Charge{quote, kinds}:
      put(1, write_nat(quote, write_word(kinds, output)))

def write_origin(value: T.OriginRule, output: Output) -> Output:
  match value:
    case T.OriginRule{origin, secrecy, untrusted, kinds, codes, payment}:
      write_object_version(origin, write_bits(secrecy, write_bits(untrusted,
        write_word(kinds, write_codes(codes, write_payment(payment, output))))))

def read_codes_within(fuel: Nat, words: +List<U32>) -> Parsed<T.Codes>:
  match fuel words:
    case _ 0 <> rest:
      Got{T.CEnd{}, rest}
    case 1n+fuel 1 <> rest:
      then(T.CodeId, T.Codes, read_code_id(rest), head => tail =>
        then(T.Codes, T.Codes, read_codes_within(fuel, tail), rest => words =>
          Got{T.CCons{head, rest}, words}))
    case _ _: Malformed{}

def read_codes(words: +List<U32>) -> Parsed<T.Codes>:
  read_codes_within(list_limit(), words)

def read_payment(words: +List<U32>) -> Parsed<T.PaymentRule>:
  match words:
    case 0 <> words:
      Got{T.Free{}, words}
    case 1 <> words:
      then(Nat, T.PaymentRule, read_nat(words), quote => words =>
        then(U32, T.PaymentRule, read_word(words), kinds => words =>
          Got{T.Charge{quote, kinds}, words}))
    case _: Malformed{}

def read_origin(words: +List<U32>) -> Parsed<T.OriginRule>:
  then(T.ObjectVersion, T.OriginRule, read_object_version(words), origin => words =>
    then(T.Bits64, T.OriginRule, read_bits(words), secrecy => words =>
      then(T.Bits64, T.OriginRule, read_bits(words), untrusted => words =>
        then(U32, T.OriginRule, read_word(words), kinds => words =>
          then(T.Codes, T.OriginRule, read_codes(words), codes => words =>
            then(T.PaymentRule, T.OriginRule, read_payment(words), payment => words =>
              Got{T.OriginRule{origin, secrecy, untrusted, kinds, codes, payment}, words}))))))

def write_objects_within(value: T.Objects, fuel: Nat, output: Output) -> Output:
  match value fuel output:
    case T.OEnd{} _ _:
      put(0, output)
    case T.OCons{head, tail} 1n+rest Written{_, _}:
      put(1, write_object_version(head, write_objects_within(tail, rest, output)))
    case _ _ _: TooLarge{}

def write_objects(value: T.Objects, output: Output) -> Output:
  write_objects_within(value, list_limit(), output)

def write_op_kind(value: T.OpKind, output: Output) -> Output:
  match value:
    case T.Copy{}:
      put(0, output)
    case T.Transform{}:
      put(1, output)
    case T.Summarize{}:
      put(2, output)

def write_plan(value: T.Plan, output: Output) -> Output:
  match value:
    case T.Plan{stamp, invocation, sources, destination, code, kind, output_type}:
      write_stamp(stamp, write_nat(invocation, write_objects(sources,
        write_object_version(destination, write_code_id(code, write_op_kind(kind, write_word(output_type, output)))))))

def read_objects_within(fuel: Nat, words: +List<U32>) -> Parsed<T.Objects>:
  match fuel words:
    case _ 0 <> rest:
      Got{T.OEnd{}, rest}
    case 1n+fuel 1 <> rest:
      then(T.ObjectVersion, T.Objects, read_object_version(rest), head => tail =>
        then(T.Objects, T.Objects, read_objects_within(fuel, tail), rest => words =>
          Got{T.OCons{head, rest}, words}))
    case _ _: Malformed{}

def read_objects(words: +List<U32>) -> Parsed<T.Objects>:
  read_objects_within(list_limit(), words)

def read_op_kind(words: +List<U32>) -> Parsed<T.OpKind>:
  match words:
    case 0 <> words:
      Got{T.Copy{}, words}
    case 1 <> words:
      Got{T.Transform{}, words}
    case 2 <> words:
      Got{T.Summarize{}, words}
    case _: Malformed{}

def read_plan(words: +List<U32>) -> Parsed<T.Plan>:
  then(T.Stamp, T.Plan, read_stamp(words), stamp => words =>
    then(Nat, T.Plan, read_nat(words), invocation => words =>
      then(T.Objects, T.Plan, read_objects(words), sources => words =>
        then(T.ObjectVersion, T.Plan, read_object_version(words), destination => words =>
          then(T.CodeId, T.Plan, read_code_id(words), code => words =>
            then(T.OpKind, T.Plan, read_op_kind(words), kind => words =>
              then(U32, T.Plan, read_word(words), output => words =>
                Got{T.Plan{stamp, invocation, sources, destination, code, kind, output}, words})))))))

def write_origins_within(value: T.Origins, fuel: Nat, output: Output) -> Output:
  match value fuel output:
    case T.REnd{} _ _:
      put(0, output)
    case T.RCons{head, tail} 1n+rest Written{_, _}:
      put(1, write_origin(head, write_origins_within(tail, rest, output)))
    case _ _ _: TooLarge{}

def write_origins(value: T.Origins, output: Output) -> Output:
  write_origins_within(value, list_limit(), output)

def write_output(value: T.OutputPolicy, output: Output) -> Output:
  match value:
    case T.OutputPolicy{schema, secrecy, untrusted, kinds, origins}:
      write_word(schema, write_bits(secrecy,
        write_bits(untrusted, write_word(kinds, write_origins(origins, output)))))

def read_origins_within(fuel: Nat, words: +List<U32>) -> Parsed<T.Origins>:
  match fuel words:
    case _ 0 <> rest:
      Got{T.REnd{}, rest}
    case 1n+fuel 1 <> rest:
      then(T.OriginRule, T.Origins, read_origin(rest), head => tail =>
        then(T.Origins, T.Origins, read_origins_within(fuel, tail), rest => words =>
          Got{T.RCons{head, rest}, words}))
    case _ _: Malformed{}

def read_origins(words: +List<U32>) -> Parsed<T.Origins>:
  read_origins_within(list_limit(), words)

def read_output(words: +List<U32>) -> Parsed<T.OutputPolicy>:
  then(U32, T.OutputPolicy, read_word(words), schema => words =>
    then(T.Bits64, T.OutputPolicy, read_bits(words), secrecy => words =>
      then(T.Bits64, T.OutputPolicy, read_bits(words), untrusted => words =>
        then(U32, T.OutputPolicy, read_word(words), kinds => words =>
          then(T.Origins, T.OutputPolicy, read_origins(words), origins => words =>
            Got{T.OutputPolicy{schema, secrecy, untrusted, kinds, origins}, words})))))

def write_label(value: D.Label, output: Output) -> Output:
  match value:
    case D.Label{conf, integ}:
      write_policy(conf, write_policy(integ, output))

def read_label(words: +List<U32>) -> Parsed<D.Label>:
  then(D.Policy, D.Label, read_policy(words), conf => words =>
    then(D.Policy, D.Label, read_policy(words), integ => words =>
      Got{D.Label{conf, integ}, words}))

def write_artifact(value: B.ArtifactId, output: Output) -> Output:
  match value:
    case B.ArtifactId{digest}:
      write_code_id(digest, output)

def read_artifact(words: +List<U32>) -> Parsed<B.ArtifactId>:
  then(T.CodeId, B.ArtifactId, read_code_id(words), digest => words =>
    Got{B.ArtifactId{digest}, words})

def write_backend(value: B.Backend, output: Output) -> Output:
  match value:
    case B.Storage{}:
      put(0, output)
    case B.Network{}:
      put(1, output)
    case B.Display{}:
      put(2, output)
    case B.Device{}:
      put(3, output)

def write_intent(value: B.WriteIntent, output: Output) -> Output:
  match value:
    case B.WriteIntent{plan, policy, label, backend, artifact}:
      write_plan(plan, write_output(policy,
        write_label(label, write_backend(backend, write_artifact(artifact, output)))))

def read_backend(words: +List<U32>) -> Parsed<B.Backend>:
  match words:
    case 0 <> words:
      Got{B.Storage{}, words}
    case 1 <> words:
      Got{B.Network{}, words}
    case 2 <> words:
      Got{B.Display{}, words}
    case 3 <> words:
      Got{B.Device{}, words}
    case _: Malformed{}

def read_intent(words: +List<U32>) -> Parsed<B.WriteIntent>:
  then(T.Plan, B.WriteIntent, read_plan(words), plan => words =>
    then(T.OutputPolicy, B.WriteIntent, read_output(words), output => words =>
      then(D.Label, B.WriteIntent, read_label(words), label => words =>
        then(B.Backend, B.WriteIntent, read_backend(words), backend => words =>
          then(B.ArtifactId, B.WriteIntent, read_artifact(words), artifact => words =>
            Got{B.WriteIntent{plan, output, label, backend, artifact}, words})))))

def write_request(value: N.Request, output: Output) -> Output:
  match value:
    case N.Request{plan, reader, quote, units, deadline}:
      write_plan(plan, write_nat(reader, write_nat(quote, write_nat(units, write_nat(deadline, output)))))

def read_request(words: +List<U32>) -> Parsed<N.Request>:
  then(T.Plan, N.Request, read_plan(words), plan => words =>
    then(Nat, N.Request, read_nat(words), reader => words =>
      then(Nat, N.Request, read_nat(words), quote => words =>
        then(Nat, N.Request, read_nat(words), units => words =>
          then(Nat, N.Request, read_nat(words), deadline => words =>
            Got{N.Request{plan, reader, quote, units, deadline}, words})))))

# Negotiation and accounting state.
def write_stage(value: N.Stage, output: Output) -> Output:
  match value:
    case N.Proposed{}:
      put(0, output)
    case N.CandidateFixed{}:
      put(1, output)
    case N.Challenged{}:
      put(2, output)
    case N.Sampled{}:
      put(3, output)
    case N.OwnersApproved{}:
      put(4, output)
    case N.Reserved{}:
      put(5, output)
    case N.Running{}:
      put(6, output)
    case N.Committed{}:
      put(7, output)

def write_session(value: N.Session, output: Output) -> Output:
  match value:
    case N.Session{revision, request, stage, pinned, challenge, receipt}:
      write_nat(revision, write_request(request, write_stage(stage,
        write_nat(pinned, write_nat(challenge, write_nat(receipt, output))))))

def read_stage(words: +List<U32>) -> Parsed<N.Stage>:
  match words:
    case 0 <> words:
      Got{N.Proposed{}, words}
    case 1 <> words:
      Got{N.CandidateFixed{}, words}
    case 2 <> words:
      Got{N.Challenged{}, words}
    case 3 <> words:
      Got{N.Sampled{}, words}
    case 4 <> words:
      Got{N.OwnersApproved{}, words}
    case 5 <> words:
      Got{N.Reserved{}, words}
    case 6 <> words:
      Got{N.Running{}, words}
    case 7 <> words:
      Got{N.Committed{}, words}
    case _: Malformed{}

def read_session(words: +List<U32>) -> Parsed<N.Session>:
  then(Nat, N.Session, read_nat(words), revision => words =>
    then(N.Request, N.Session, read_request(words), request => words =>
      then(N.Stage, N.Session, read_stage(words), stage => words =>
        then(Nat, N.Session, read_nat(words), pinned => words =>
          then(Nat, N.Session, read_nat(words), challenge => words =>
            then(Nat, N.Session, read_nat(words), receipt => words =>
              Got{N.Session{revision, request, stage, pinned, challenge, receipt}, words}))))))

def write_account(value: L.Account, output: Output) -> Output:
  match value:
    case L.Account{principal, available}:
      write_nat(principal, write_nat(available, output))

def read_account(words: +List<U32>) -> Parsed<L.Account>:
  then(Nat, L.Account, read_nat(words), principal => words =>
    then(Nat, L.Account, read_nat(words), available => words =>
      Got{L.Account{principal, available}, words}))

def write_hold(value: L.Hold, output: Output) -> Output:
  match value:
    case L.Hold{receipt, invocation, payer, units, expiry}:
      write_nat(receipt, write_nat(invocation, write_nat(payer, write_nat(units, write_nat(expiry, output)))))

def read_hold(words: +List<U32>) -> Parsed<L.Hold>:
  then(Nat, L.Hold, read_nat(words), receipt => words =>
    then(Nat, L.Hold, read_nat(words), invocation => words =>
      then(Nat, L.Hold, read_nat(words), payer => words =>
        then(Nat, L.Hold, read_nat(words), units => words =>
          then(Nat, L.Hold, read_nat(words), expiry => words =>
            Got{L.Hold{receipt, invocation, payer, units, expiry}, words})))))

def write_accounts_within(value: L.Accounts, fuel: Nat, output: Output) -> Output:
  match value fuel output:
    case L.NoAccounts{} _ _:
      put(0, output)
    case L.Accounts{head, tail} 1n+rest Written{_, _}:
      put(1, write_account(head, write_accounts_within(tail, rest, output)))
    case _ _ _: TooLarge{}

def write_accounts(value: L.Accounts, output: Output) -> Output:
  write_accounts_within(value, list_limit(), output)

def write_holds_within(value: L.Holds, fuel: Nat, output: Output) -> Output:
  match value fuel output:
    case L.NoHolds{} _ _:
      put(0, output)
    case L.Holds{head, tail} 1n+rest Written{_, _}:
      put(1, write_hold(head, write_holds_within(tail, rest, output)))
    case _ _ _: TooLarge{}

def write_holds(value: L.Holds, output: Output) -> Output:
  write_holds_within(value, list_limit(), output)

def write_ids_within(value: L.Ids, fuel: Nat, output: Output) -> Output:
  match value fuel output:
    case L.NoIds{} _ _:
      put(0, output)
    case L.Id{head, tail} 1n+rest Written{_, _}:
      put(1, write_nat(head, write_ids_within(tail, rest, output)))
    case _ _ _: TooLarge{}

def write_ids(value: L.Ids, output: Output) -> Output:
  write_ids_within(value, list_limit(), output)

def write_ledger(value: L.State, output: Output) -> Output:
  match value:
    case L.State{revision, accounts, holds, seen, committed}:
      write_nat(revision, write_accounts(accounts,
        write_holds(holds, write_ids(seen, write_ids(committed, output)))))

def read_accounts_within(fuel: Nat, words: +List<U32>) -> Parsed<L.Accounts>:
  match fuel words:
    case _ 0 <> rest:
      Got{L.NoAccounts{}, rest}
    case 1n+fuel 1 <> rest:
      then(L.Account, L.Accounts, read_account(rest), head => tail =>
        then(L.Accounts, L.Accounts, read_accounts_within(fuel, tail), rest => words =>
          Got{L.Accounts{head, rest}, words}))
    case _ _: Malformed{}

def read_accounts(words: +List<U32>) -> Parsed<L.Accounts>:
  read_accounts_within(list_limit(), words)

def read_holds_within(fuel: Nat, words: +List<U32>) -> Parsed<L.Holds>:
  match fuel words:
    case _ 0 <> rest:
      Got{L.NoHolds{}, rest}
    case 1n+fuel 1 <> rest:
      then(L.Hold, L.Holds, read_hold(rest), head => tail =>
        then(L.Holds, L.Holds, read_holds_within(fuel, tail), rest => words =>
          Got{L.Holds{head, rest}, words}))
    case _ _: Malformed{}

def read_holds(words: +List<U32>) -> Parsed<L.Holds>:
  read_holds_within(list_limit(), words)

def read_ids_within(fuel: Nat, words: +List<U32>) -> Parsed<L.Ids>:
  match fuel words:
    case _ 0 <> rest:
      Got{L.NoIds{}, rest}
    case 1n+fuel 1 <> rest:
      then(Nat, L.Ids, read_nat(rest), head => tail =>
        then(L.Ids, L.Ids, read_ids_within(fuel, tail), rest => words =>
          Got{L.Id{head, rest}, words}))
    case _ _: Malformed{}

def read_ids(words: +List<U32>) -> Parsed<L.Ids>:
  read_ids_within(list_limit(), words)

def read_ledger(words: +List<U32>) -> Parsed<L.State>:
  then(Nat, L.State, read_nat(words), revision => words =>
    then(L.Accounts, L.State, read_accounts(words), accounts => words =>
      then(L.Holds, L.State, read_holds(words), holds => words =>
        then(L.Ids, L.State, read_ids(words), seen => words =>
          then(L.Ids, L.State, read_ids(words), committed => words =>
            Got{L.State{revision, accounts, holds, seen, committed}, words})))))

def write_event_kind(value: A.EventKind, output: Output) -> Output:
  match value:
    case A.AdmissionAdmitted{}:
      put(0, output)
    case A.AdmissionDenied{}:
      put(1, output)
    case A.CommitAccepted{}:
      put(2, output)
    case A.CommitRejected{}:
      put(3, output)

# Full audit event and each owner influence.
def write_phase(value: A.Phase, output: Output) -> Output:
  match value:
    case A.Admission{}:
      put(0, output)
    case A.Commit{}:
      put(1, output)

def write_scope(value: A.Scope, output: Output) -> Output:
  match value:
    case A.ScopeNotRead{}:
      put(0, output)
    case A.ScopeRead{invocation, sources, destination, stamp, code, kind}:
      put(1, write_nat(invocation, write_objects(sources, write_object_version(destination,
        write_stamp(stamp, write_code_id(code, write_op_kind(kind, output)))))))

def write_optional_artifact(value: Maybe<&2, B.ArtifactId>, output: Output) -> Output:
  match value:
    case None{}:
      put(0, output)
    case Some{artifact}:
      put(1, write_artifact(artifact, output))

def write_denial(value: T.Denial, output: Output) -> Output:
  match value:
    case T.InvalidPolicy{}:
      put(0, output)
    case T.Stale{}:
      put(1, output)
    case T.Source{}:
      put(2, output)
    case T.Read{}:
      put(3, output)
    case T.Write{}:
      put(4, output)
    case T.Schema{}:
      put(5, output)
    case T.Operation{}:
      put(6, output)
    case T.Origin{}:
      put(7, output)
    case T.Payment{}:
      put(8, output)
    case T.Destination{}:
      put(9, output)

def write_outcome(value: A.Outcome, output: Output) -> Output:
  match value:
    case A.Admitted{}:
      put(0, output)
    case A.DeniedFor{reason}:
      put(1, write_denial(reason, output))
    case A.Committed{}:
      put(2, output)
    case A.NotCommitted{}:
      put(3, output)

def write_event(value: A.EventRecord, output: Output) -> Output:
  match value:
    case A.EventRecord{version, kind, id, subject, phase, scope, artifact, outcome}:
      write_nat(version, write_event_kind(kind, write_nat(id, write_nat(subject,
        write_phase(phase, write_scope(scope, write_optional_artifact(artifact, write_outcome(outcome, output))))))))

def read_event_kind(words: +List<U32>) -> Parsed<A.EventKind>:
  match words:
    case 0 <> words:
      Got{A.AdmissionAdmitted{}, words}
    case 1 <> words:
      Got{A.AdmissionDenied{}, words}
    case 2 <> words:
      Got{A.CommitAccepted{}, words}
    case 3 <> words:
      Got{A.CommitRejected{}, words}
    case _: Malformed{}

def read_phase(words: +List<U32>) -> Parsed<A.Phase>:
  match words:
    case 0 <> words:
      Got{A.Admission{}, words}
    case 1 <> words:
      Got{A.Commit{}, words}
    case _: Malformed{}

def read_scope(words: +List<U32>) -> Parsed<A.Scope>:
  match words:
    case 0 <> words:
      Got{A.ScopeNotRead{}, words}
    case 1 <> words:
      then(Nat, A.Scope, read_nat(words), invocation => words =>
        then(T.Objects, A.Scope, read_objects(words), sources => words =>
          then(T.ObjectVersion, A.Scope, read_object_version(words), destination => words =>
            then(T.Stamp, A.Scope, read_stamp(words), stamp => words =>
              then(T.CodeId, A.Scope, read_code_id(words), code => words =>
                then(T.OpKind, A.Scope, read_op_kind(words), kind => words =>
                  Got{A.ScopeRead{invocation, sources, destination, stamp, code, kind}, words}))))))
    case _: Malformed{}

def read_optional_artifact(words: +List<U32>) -> Parsed<Maybe<&2, B.ArtifactId>>:
  match words:
    case 0 <> words:
      Got{None{}, words}
    case 1 <> words:
      then(B.ArtifactId, Maybe<&2, B.ArtifactId>, read_artifact(words), artifact => words =>
        Got{Some{artifact}, words})
    case _: Malformed{}

def read_denial(words: +List<U32>) -> Parsed<T.Denial>:
  match words:
    case 0 <> words:
      Got{T.InvalidPolicy{}, words}
    case 1 <> words:
      Got{T.Stale{}, words}
    case 2 <> words:
      Got{T.Source{}, words}
    case 3 <> words:
      Got{T.Read{}, words}
    case 4 <> words:
      Got{T.Write{}, words}
    case 5 <> words:
      Got{T.Schema{}, words}
    case 6 <> words:
      Got{T.Operation{}, words}
    case 7 <> words:
      Got{T.Origin{}, words}
    case 8 <> words:
      Got{T.Payment{}, words}
    case 9 <> words:
      Got{T.Destination{}, words}
    case _: Malformed{}

def read_outcome(words: +List<U32>) -> Parsed<A.Outcome>:
  match words:
    case 0 <> words:
      Got{A.Admitted{}, words}
    case 1 <> words:
      then(T.Denial, A.Outcome, read_denial(words), reason => words =>
        Got{A.DeniedFor{reason}, words})
    case 2 <> words:
      Got{A.Committed{}, words}
    case 3 <> words:
      Got{A.NotCommitted{}, words}
    case _: Malformed{}

def read_event(words: +List<U32>) -> Parsed<A.EventRecord>:
  then(Nat, A.EventRecord, read_nat(words), version => words =>
    then(A.EventKind, A.EventRecord, read_event_kind(words), kind => words =>
      then(Nat, A.EventRecord, read_nat(words), id => words =>
        then(Nat, A.EventRecord, read_nat(words), subject => words =>
          then(A.Phase, A.EventRecord, read_phase(words), phase => words =>
            then(A.Scope, A.EventRecord, read_scope(words), scope => words =>
              then(Maybe<&2, B.ArtifactId>, A.EventRecord, read_optional_artifact(words), artifact => words =>
                then(A.Outcome, A.EventRecord, read_outcome(words), outcome => words =>
                  Got{A.EventRecord{version, kind, id, subject, phase, scope, artifact, outcome}, words}))))))))

def write_edge(value: A.Edge, output: Output) -> Output:
  match value:
    case A.DataEdge{}:
      put(0, output)
    case A.ControlEdge{}:
      put(1, output)

def write_influence(value: A.Influence, output: Output) -> Output:
  match value:
    case A.Influence{owner, label, edge}:
      write_principal(owner, write_label(label, write_edge(edge, output)))

def read_edge(words: +List<U32>) -> Parsed<A.Edge>:
  match words:
    case 0 <> words:
      Got{A.DataEdge{}, words}
    case 1 <> words:
      Got{A.ControlEdge{}, words}
    case _: Malformed{}

def read_influence(words: +List<U32>) -> Parsed<A.Influence>:
  then(D.Principal, A.Influence, read_principal(words), owner => words =>
    then(D.Label, A.Influence, read_label(words), label => words =>
      then(A.Edge, A.Influence, read_edge(words), edge => words =>
        Got{A.Influence{owner, label, edge}, words})))

def write_influences_within(value: A.Influences, fuel: Nat, output: Output) -> Output:
  match value fuel output:
    case A.NoInfluences{} _ _:
      put(0, output)
    case A.Influenced{head, tail} 1n+rest Written{_, _}:
      put(1, write_influence(head, write_influences_within(tail, rest, output)))
    case _ _ _: TooLarge{}

def write_influences(value: A.Influences, output: Output) -> Output:
  write_influences_within(value, list_limit(), output)

def write_event_policy(value: A.EventPolicy, output: Output) -> Output:
  match value:
    case A.EventPolicy{influences, secrecy, untrusted}:
      write_influences(influences, write_bits(secrecy, write_bits(untrusted, output)))

def read_influences_within(fuel: Nat, words: +List<U32>) -> Parsed<A.Influences>:
  match fuel words:
    case _ 0 <> rest:
      Got{A.NoInfluences{}, rest}
    case 1n+fuel 1 <> rest:
      then(A.Influence, A.Influences, read_influence(rest), head => tail =>
        then(A.Influences, A.Influences, read_influences_within(fuel, tail), rest => words =>
          Got{A.Influenced{head, rest}, words}))
    case _ _: Malformed{}

def read_influences(words: +List<U32>) -> Parsed<A.Influences>:
  read_influences_within(list_limit(), words)

def read_event_policy(words: +List<U32>) -> Parsed<A.EventPolicy>:
  then(A.Influences, A.EventPolicy, read_influences(words), influences => words =>
    then(T.Bits64, A.EventPolicy, read_bits(words), secrecy => words =>
      then(T.Bits64, A.EventPolicy, read_bits(words), untrusted => words =>
        Got{A.EventPolicy{influences, secrecy, untrusted}, words})))

def write_audit(value: A.Recorded, output: Output) -> Output:
  match value:
    case A.Recorded{event, policy}:
      write_event(event, write_event_policy(policy, output))

def read_audit(words: +List<U32>) -> Parsed<A.Recorded>:
  then(A.EventRecord, A.Recorded, read_event(words), event => words =>
    then(A.EventPolicy, A.Recorded, read_event_policy(words), policy => words =>
      Got{A.Recorded{event, policy}, words}))

def write_sealed(value: P.Sealed, output: Output) -> Output:
  match value:
    case P.Sealed{worker, object, version, digest}:
      write_nat(worker, write_nat(object, write_nat(version, write_code_id(digest, output))))

def read_sealed(words: +List<U32>) -> Parsed<P.Sealed>:
  then(Nat, P.Sealed, read_nat(words), worker => words =>
    then(Nat, P.Sealed, read_nat(words), object => words =>
      then(Nat, P.Sealed, read_nat(words), version => words =>
        then(T.CodeId, P.Sealed, read_code_id(words), digest => words =>
          Got{P.Sealed{worker, object, version, digest}, words}))))

def write_publication(value: P.Publication, output: Output) -> Output:
  match value:
    case P.Publication{invocation, digest, destination}:
      write_nat(invocation, write_code_id(digest, write_object_version(destination, output)))

def read_publication(words: +List<U32>) -> Parsed<P.Publication>:
  then(Nat, P.Publication, read_nat(words), invocation => words =>
    then(T.CodeId, P.Publication, read_code_id(words), digest => words =>
      then(T.ObjectVersion, P.Publication, read_object_version(words), destination => words =>
        Got{P.Publication{invocation, digest, destination}, words})))

# Durable record identity, receiver and recovery state.
def write_head(value: R.Head, output: Output) -> Output:
  match value:
    case R.Head{epoch, revision, digest}:
      write_nat(epoch, write_nat(revision, write_code_id(digest, output)))

def read_head(words: +List<U32>) -> Parsed<R.Head>:
  then(Nat, R.Head, read_nat(words), epoch => words =>
    then(Nat, R.Head, read_nat(words), revision => words =>
      then(T.CodeId, R.Head, read_code_id(words), digest => words =>
        Got{R.Head{epoch, revision, digest}, words})))

def write_contract(value: R.Contract, output: Output) -> Output:
  match value:
    case R.ExactRecord{}:
      put(0, output)
    case R.Unsupported{}:
      put(1, output)

def write_sink(value: R.Sink, output: Output) -> Output:
  match value:
    case R.Sink{identity, generation, destination, backend, contract}:
      write_nat(identity, write_nat(generation,
        write_object_version(destination, write_backend(backend, write_contract(contract, output)))))

def read_contract(words: +List<U32>) -> Parsed<R.Contract>:
  match words:
    case 0 <> words:
      Got{R.ExactRecord{}, words}
    case 1 <> words:
      Got{R.Unsupported{}, words}
    case _: Malformed{}

def read_sink(words: +List<U32>) -> Parsed<R.Sink>:
  then(Nat, R.Sink, read_nat(words), identity => words =>
    then(Nat, R.Sink, read_nat(words), generation => words =>
      then(T.ObjectVersion, R.Sink, read_object_version(words), destination => words =>
        then(B.Backend, R.Sink, read_backend(words), backend => words =>
          then(R.Contract, R.Sink, read_contract(words), contract => words =>
            Got{R.Sink{identity, generation, destination, backend, contract}, words})))))

def write_publications_within(value: P.Publications, fuel: Nat, output: Output) -> Output:
  match value fuel output:
    case P.NoPublications{} _ _:
      put(0, output)
    case P.Publications{head, tail} 1n+rest Written{_, _}:
      put(1, write_publication(head, write_publications_within(tail, rest, output)))
    case _ _ _: TooLarge{}

def write_publications(value: P.Publications, output: Output) -> Output:
  write_publications_within(value, list_limit(), output)

def write_recovery(value: R.Recovery, output: Output) -> Output:
  match value:
    case R.Recovery{host, incarnation, publications, sealed}:
      write_nat(host, write_nat(incarnation, write_publications(publications, write_sealed(sealed, output))))

def read_publications_within(fuel: Nat, words: +List<U32>) -> Parsed<P.Publications>:
  match fuel words:
    case _ 0 <> rest:
      Got{P.NoPublications{}, rest}
    case 1n+fuel 1 <> rest:
      then(P.Publication, P.Publications, read_publication(rest), head => tail =>
        then(P.Publications, P.Publications, read_publications_within(fuel, tail), rest => words =>
          Got{P.Publications{head, rest}, words}))
    case _ _: Malformed{}

def read_publications(words: +List<U32>) -> Parsed<P.Publications>:
  read_publications_within(list_limit(), words)

def read_recovery(words: +List<U32>) -> Parsed<R.Recovery>:
  then(Nat, R.Recovery, read_nat(words), host => words =>
    then(Nat, R.Recovery, read_nat(words), incarnation => words =>
      then(P.Publications, R.Recovery, read_publications(words), publications => words =>
        then(P.Sealed, R.Recovery, read_sealed(words), sealed => words =>
          Got{R.Recovery{host, incarnation, publications, sealed}, words}))))

def write_record(value: R.Record, output: Output) -> Output:
  match value:
    case R.Record{parent, sink, intent, session, ledger, audit, recovery}:
      write_head(parent, write_sink(sink, write_intent(intent,
        write_session(session, write_ledger(ledger, write_audit(audit, write_recovery(recovery, output)))))))

def read_record(words: +List<U32>) -> Parsed<R.Record>:
  then(R.Head, R.Record, read_head(words), parent => words =>
    then(R.Sink, R.Record, read_sink(words), sink => words =>
      then(B.WriteIntent, R.Record, read_intent(words), intent => words =>
        then(N.Session, R.Record, read_session(words), session => words =>
          then(L.State, R.Record, read_ledger(words), ledger => words =>
            then(A.Recorded, R.Record, read_audit(words), audit => words =>
              then(R.Recovery, R.Record, read_recovery(words), recovery => words =>
                Got{R.Record{parent, sink, intent, session, ledger, audit, recovery}, words})))))))

def bytes_of(output: Output) -> Maybe<&2, +List<U32>>:
  match output:
    case Written{words, _}: Some{W.words_to_bytes(words)}
    case TooLarge{}: None{}

# Encode only monitor-owned records.
def encode(record: R.Record) -> Maybe<&2, +List<U32>>:
  bytes_of(put(827478103, put(1, write_record(record, Written{[], word_limit()}))))

def finished(decoded: Parsed<R.Record>) -> Maybe<&2, R.Record>:
  match decoded:
    case Got{record, []}: Some{record}
    case _: None{}

def words_of(words: W.Packed) -> Maybe<&2, R.Record>:
  match words:
    case W.Words{827478103 <> 1 <> rest}: finished(read_record(rest))
    case _: None{}

def byte_budget(bytes: +List<U32>, fuel: Nat) -> Bool:
  match bytes fuel:
    case [] _: True{}
    case byte <> rest 1n+fuel: U32.is_lt(byte, 256) && byte_budget(rest, fuel)
    case _ _: False{}

# Decode one complete bounded byte record, including its version.
def decode(+bytes: +List<U32>) -> Maybe<&2, R.Record>:
  parse = Bool.pick(Unit -> Maybe<&2, R.Record>, byte_budget(bytes, Nat.mul(4n, word_limit())),
    x => words_of(W.pack(bytes)), x => None{})
  parse(Unit{})
