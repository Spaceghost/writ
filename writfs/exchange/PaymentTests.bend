import Base
import ../../Test.bend as Test
import ../../Ledger.bend as L
import ../../Backplane.bend as B
import ../../Transfer.bend as T
import ../drive/Model.bend as Drive
import ../drive/SettlementCatalog.bend as Records
import ./Catalog.bend as C
import ./Tender.bend as P
import ./Exchange.bend as X
import ./MarketTests.bend as M
import ./FileTests.bend as F
import ./ReportTests.bend as R

# Synthetic authority observations for the pure monitor. Actual HTTP
# signatures and local operator input are checked separately by the host.
def wallet() -> String:
  "0x1122334455667788990011223344556677889900"

def start(domain: String) -> C.State:
  X.workspace("Mara,Theo,Inez,Sol", domain)

def opened(domain: String, audience: String) -> C.State:
  M.step(start(domain), 1, 50, M.create("4", audience), "616263")

def terms() -> String:
  "1\tPRICE\t1\t1\tboth\t1.05"

def priced(domain: String) -> C.State:
  M.step(opened(domain, "0"), 1, 80, terms(), "")

def bill() -> String:
  "0\tBILL\t1\t1\tx402\t105\t" ++ wallet()

def invoice() -> String:
  "0\tBILL\t1\t1\tinvoice\t105\t-"

def quote(domain: String) -> C.State:
  M.step(priced(domain), 2, 100, bill(), "")

def due() -> C.State:
  M.step(priced(F.abc()), 2, 100, invoice(), "")

def destination(found: Maybe<&2, P.Ticket>) -> String:
  match found:
    case None{}: ""
    case Some{P.Ticket{_, _, _, code, _}}: code

def payee(state: C.State, id: U32) -> String:
  destination(P.get(C.desk(state), id))

def proof(+to: String, +amount: String, lower: String, upper: String, nonce: String, signer: String) -> String:
  String.join(["exact", "eip155:31337", "0x5752495400000000000000000000000000000001", to, amount,
    "60", "eip3009", "Writ Test USD", "1", wallet(), to, amount, lower, upper, nonce, signer], "\t")

def signed(state: C.State, id: U32) -> String:
  proof(payee(state, id), "1050000", "90", "150", F.abc(), wallet())

def confirmed(code: String, reference: String) -> String:
  String.join(["confirmed", "1", "105", code, reference], "\t")

def pay() -> String:
  "1\tPAY\t20003"

def confirm() -> String:
  "CONFIRM\t20003"

def submit(state: C.State, actor: U32, now: U32, header: String, observation: String) -> C.Change:
  X.payment_submit(state, actor, now, header, observation, Drive.empty(), 0, "", 0, "")

def denied(+state: C.State, +actor: U32, +now: U32, +header: String, +observation: String) -> Bool:
  +change = submit(state, actor, now, header, observation)
  String.eq(X.payment_plan(state, actor, now, header, observation), "") &&
    String.eq(X.status(change), "FILE_UNAVAILABLE") && U32.is_eq(X.current(X.next(change)), X.current(state))

def balance(desk: P.Desk, actor: U32) -> Nat:
  P.Desk{_, ledger, _, _, _} = desk
  L.balance(ledger, U32.to_nat(actor))

def tokens(state: C.State, actor: U32) -> Nat:
  balance(C.desk(state), actor)

def refused(+state: C.State, actor: U32, header: String) -> Bool:
  +change = X.submit(state, actor, 110, header, "")
  Bool.not(String.eq(X.status(change), "OK")) && U32.is_eq(X.current(state), X.current(X.next(change)))

def options() -> Bool:
  +open = opened(F.abc(), "0")
  +shop = priced(F.abc())
  +limited = M.step(opened(F.abc(), "2"), 1, 80, terms(), "")
  refused(open, 2, "0\tPRICE\t1\t1\tboth\t1.05") && refused(open, 1, "1\tPRICE\t1\t2\tboth\t1.05") &&
    refused(open, 1, "1\tPRICE\t1\t1\tcard\t1.05") && refused(open, 1, "1\tPRICE\t1\t1\tboth\t100.01") &&
    refused(open, 1, "1\tPRICE\t1\t1\tboth\t0.005") && refused(shop, 1, "2\tPRICE\t1\t1\tx402\t2.10") &&
    refused(M.opened("0", "0"), 1, terms()) &&
    String.contains(X.view(limited, 2, 90), "E\t1\t1\tboth\t105\n") &&
    Bool.not(String.contains(X.view(limited, 3, 90), "\nE\t")) && refused(limited, 3, bill())

def declined() -> Bool:
  +shop = priced(F.abc())
  +asked = quote(F.abc())
  refused(shop, 2, "0\tBILL\t1\t1\tinvoice\t104\t-") && refused(shop, 2, "0\tBILL\t1\t1\tx402\t105\t-") &&
    refused(shop, 2, "0\tBILL\t1\t1\tinvoice\t105\t" ++ wallet()) &&
    refused(shop, 1, "2\tBILL\t1\t1\tinvoice\t105\t-") &&
    refused(asked, 2, "1\tBILL\t1\t1\tinvoice\t105\t-") && refused(asked, 3, "0\tVOID\t20003") &&
    String.eq(X.challenge(asked, 3, 101, 20003), "") && String.eq(X.challenge(asked, 2, 400, 20003), "") &&
    String.eq(X.challenge(due(), 2, 101, 20003), "") && String.eq(X.invoices(asked, 101), "") &&
    String.eq(X.inbox(asked, 2, 20003), "") && Nat.is_eq(tokens(asked, 2), 10000n) &&
    String.contains(X.challenge(asked, 2, 101, 20003), "\t1050000\t60\tWrit Test USD\t1\teip3009\t")

def wrong_binding() -> Bool:
  +asked = quote(F.abc())
  +to = payee(asked, 20003)
  +authorization = signed(asked, 20003)
  +different = quote(F.changed())
  Bool.not(String.eq(to, payee(different, 20003))) && denied(different, 2, 102, pay(), authorization) &&
    denied(asked, 2, 102, pay(), proof(to, "105", "90", "150", F.abc(), wallet())) &&
    denied(asked, 2, 102, pay(), proof(to, "1050000", "90", "150", F.abc(), to)) &&
    denied(asked, 3, 102, pay(), authorization) && denied(asked, 2, 102, "0\tPAY\t20003", authorization) &&
    denied(asked, 2, 102, confirm(), authorization)

def time() -> Bool:
  +asked = quote(F.abc())
  +to = payee(asked, 20003)
  +authorization = signed(asked, 20003)
  denied(asked, 2, 99, pay(), authorization) && denied(asked, 2, 150, pay(), authorization) &&
    denied(asked, 2, 102, pay(), proof(to, "1050000", "102", "150", F.abc(), wallet())) &&
    denied(asked, 2, 102, pay(), proof(to, "1050000", "90", "163", F.abc(), wallet())) &&
    denied(asked, 2, 399, pay(), proof(to, "1050000", "380", "401", F.abc(), wallet())) &&
    denied(asked, 2, 400, pay(), proof(to, "1050000", "380", "400", F.abc(), wallet()))

def bought() -> C.State:
  +state = quote(F.abc())
  X.next(submit(state, 2, 102, pay(), signed(state, 20003)))

def accounting() -> Bool:
  +sold = bought()
  +text = X.report(sold, R.events([M.create("4", "0"), terms(), bill(), pay()]), 105)
  +tx = X.transaction_id(sold, 2, 20003)
  U32.is_eq(M.count(sold), 1) && Nat.is_eq(tokens(sold, 2), 9895n) && Nat.is_eq(tokens(sold, 1), 10105n) &&
    Nat.is_eq(M.fee(sold, 2), 1000n) && Nat.is_eq(M.fee(sold, 1), 1000n) &&
    String.eq(X.inbox(sold, 2, 20003), "616263") && String.eq(X.inbox(sold, 1, 20003), "") &&
    String.eq(X.transaction_id(sold, 3, 20003), "") && Nat.is_eq(String.length(tx), 64n) &&
    String.contains(X.view(sold, 1, 100000), "P\t20003\tx402\t" ++ tx ++ "\n") &&
    String.contains(text, "credits_traded\t0\n") &&
    String.contains(text, "x402_cents_traded\t105\ninvoice_cents_confirmed\t0\ntoken_cents_available\t40000\n")

def replay() -> Bool:
  +sold = bought()
  +next = M.step(sold, 3, 110, bill(), "")
  +to = payee(next, 20005)
  +fresh = proof(to, "1050000", "90", "150", F.changed(), wallet())
  denied(sold, 2, 110, pay(), signed(quote(F.abc()), 20003)) &&
    refused(sold, 2, "2\tBUY\t1\t1\t4") &&
    denied(next, 3, 111, "1\tPAY\t20005", signed(next, 20005)) &&
    String.eq(X.status(submit(next, 3, 111, "1\tPAY\t20005", fresh)), "OK")

def revoked() -> Bool:
  +open = quote(F.abc())
  +auth = signed(open, 20003)
  +new = M.step(open, 1, 101, "2\tPOST\t1\t1\tPUBLIC", "62")
  +prior = M.step(open, 2, 101, "1\tBUY\t1\t1\t4", "")
  denied(M.step(open, 2, 101, "1\tVOID\t20003", ""), 2, 103, "2\tPAY\t20003", auth) &&
    denied(M.step(open, 1, 101, "2\tCLOSE\t1\t1", ""), 2, 103, pay(), auth) &&
    denied(new, 2, 103, pay(), auth) && Bool.not(String.contains(X.view(new, 2, 103), "\nE\t")) &&
    denied(prior, 2, 103, "2\tPAY\t20003", auth) && Nat.is_eq(tokens(prior, 2), 10000n) &&
    String.eq(X.inbox(prior, 2, 1), "616263")

def authority() -> Bool:
  +pending = due()
  +code = payee(pending, 20003)
  +obs = confirmed(code, F.abc())
  +request = {"1\tCONFIRM\t20003" : String}
  refused(pending, 2, request) && refused(pending, 1, "2\tCONFIRM\t20003") &&
    String.eq(X.file_plan(pending, 2, 110, request), "") &&
    String.eq(X.file_plan(pending, 2, 110, pay()), "") &&
    denied(pending, 2, 110, pay(), obs) && denied(pending, 3, 110, confirm(), obs) &&
    denied(pending, 2, 110, confirm(), "confirmed\t3\t105\t" ++ code ++ "\t" ++ F.abc()) &&
    denied(pending, 2, 110, confirm(), "confirmed\t1\t5\t" ++ code ++ "\t" ++ F.abc()) &&
    denied(pending, 2, 110, confirm(), confirmed(wallet(), F.abc())) &&
    denied(pending, 2, 86500, confirm(), obs) && String.eq(X.invoices(pending, 86500), "") &&
    String.contains(X.view(pending, 1, 110), code) && Bool.not(String.contains(X.view(pending, 3, 110), code))

def invoices() -> Bool:
  +pending = due()
  +first = confirmed(payee(pending, 20003), F.abc())
  +sold = X.next(submit(pending, 2, 120, confirm(), first))
  +next = M.step(sold, 3, 130, invoice(), "")
  +code = payee(next, 20005)
  text = X.report(sold, R.events([M.create("4", "0"), terms(), invoice(), confirm()]), 200000)
  String.eq(X.invoices(sold, 120), "") && String.eq(X.inbox(sold, 2, 20003), "616263") &&
    String.contains(text, "x402_cents_traded\t0\ninvoice_cents_confirmed\t105\ntoken_cents_available\t40000\n") &&
    Nat.is_eq(tokens(sold, 2), 10000n) && Nat.is_eq(tokens(sold, 1), 10000n) &&
    Nat.is_eq(M.fee(sold, 2), 1000n) && Nat.is_eq(M.fee(sold, 1), 1000n) &&
    denied(sold, 2, 120, confirm(), first) &&
    denied(next, 3, 130, "CONFIRM\t20005", confirmed(code, F.abc())) &&
    String.eq(X.status(submit(next, 3, 130, "CONFIRM\t20005", confirmed(code, F.changed()))), "OK")

def unrecorded(state: C.State) -> C.State:
  C.State{rev, last, members, feeds, orders, C.Book{count, ledger, receipts,
    P.Desk{domain, funds, _, prices, pending}}, needs} = state
  C.State{rev, last, members, feeds, orders, C.Book{count, ledger, receipts,
    P.Desk{domain, funds, Records.empty(), prices, pending}}, needs}

def wrong_size(state: C.State) -> Bool:
  match state:
    case C.State{_, _, _, _, _, C.Book{_, credits, [C.Receipt{invoice, stamp, method,
        C.Update{version, time, _, digest, body, asset}, session, ledger, intent}], desk}, _}:
      String.eq(X.recover(C.Receipt{invoice, stamp, method, C.Update{version, time, 4, digest, body, asset},
        session, ledger, intent}, 2, desk, credits), "")
    case _: False{}

def file_quote() -> C.State:
  +data = X.next(F.file(start(F.abc()), 1, F.add(), 3, F.abc()))
  listed = X.next(F.file(data, 1, F.offer(data, "1", "0"), 0, ""))
  priced = M.step(listed, 1, 100, "2\tPRICE\t1\t1\tx402\t1.05", "")
  M.step(priced, 2, 100, bill(), "")

def file_charge(state: C.State, auth: String, size: U32, digest: String) -> C.Change:
  X.payment_submit(state, 2, 103, "1\tPAY\t20004", auth, Drive.empty(), 3, F.abc(), size, digest)

def origins(state: C.State) -> Bool:
  match state:
    case C.State{_, _, _, _, _, C.Book{1, _, [C.Receipt{_, _, C.External{_}, _, _, _,
      B.WriteIntent{_, T.OutputPolicy{_, _, _, 1, T.RCons{
        T.OriginRule{_, _, _, _, _, T.Charge{key, 1}},
        T.RCons{T.OriginRule{_, _, _, _, _, T.Free{}}, T.REnd{}}}},
        _, B.Network{}, _}}], _}, _}: Nat.is_eq(key, 20004n)
    case _: False{}

def file() -> Bool:
  +pending = file_quote()
  +obs = signed(pending, 20004)
  +wrong = X.next(file_charge(pending, obs, 3, F.changed()))
  +short = X.next(file_charge(pending, obs, 2, F.abc()))
  +sold = X.next(file_charge(wrong, obs, 3, F.abc()))
  U32.is_eq(X.current(wrong), 4) && U32.is_eq(X.current(short), 4) &&
    Nat.is_eq(tokens(wrong, 2), 10000n) && String.eq(X.inbox(short, 2, 20004), "") &&
    Nat.is_eq(tokens(sold, 2), 9895n) && String.eq(X.inbox(sold, 2, 20004), "FILE\t3\t" ++ F.abc()) &&
    String.eq(X.inbox(unrecorded(sold), 2, 20004), "") && wrong_size(sold) && origins(sold)

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(options(), "only the owner can price one current paid version for its audience")
    Test.check(declined(), "ticket identity, amount, method, ownership, expiry and signer are pinned")
    Test.check(wrong_binding(), "another workspace, signer, amount, sequence or buyer cannot settle the quote")
    Test.check(time(), "typed authorization uses strict time boundaries within the live ticket and timeout")
    Test.check(accounting(), "synthetic wallet and seller reconcile with the observed receipt and no credit movement")
    Test.check(replay(), "one wallet nonce cannot be reused even by a second buyer with a distinct ticket")
    Test.check(revoked(), "cancellation, closure, a newer version or prior sale prevent settlement")
    Test.check(authority(), "no public command confirms an invoice and the operator must match all terms")
    Test.check(invoices(), "one reference confirms exactly one invoice and neither balance moves")
    Test.check(file(), "payment and readback commit together with both origins and a recoverable observation")
    Test.check(wrong_size(bought()) && String.eq(X.inbox(unrecorded(bought()), 2, 20003), ""),
      "changed size or missing payment history prevents inbox recovery")
    IO.print("ALL EXCHANGE PAYMENT TESTS PASSED")
