import Base
import ./DeliveryTests.bend as Delivery
import ./FileTests.bend as Files
import ./BountyTests.bend as Bounties
import ./MarketTests.bend as Market
import ./StreamTests.bend as Stream
import ./ReportTests.bend as Report
import ./PaymentTests.bend as Payment
import ./ReceiptTests.bend as Receipt

def main() -> IO(Unit):
  do IO<Unit>:
    Delivery.main()
    Files.main()
    Bounties.main()
    Market.main()
    Stream.main()
    Report.main()
    Payment.main()
    Receipt.main()
    IO.print("ALL EXCHANGE TESTS PASSED")
