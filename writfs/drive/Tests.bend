import Base
import ./AuthorityTests.bend as Authority
import ./ModelTests.bend as Model
import ./OneDriveMigrationTests.bend as Migration
import ./CheckoutTests.bend as Checkout
import ./AuctionTests.bend as Auction
import ./PriceNegotiationTests.bend as Negotiation
import ./SettlementJournalTests.bend as Settlement
import ./SettlementCatalogTests.bend as SettlementCatalog
import ../DirectorySyncTests.bend as Directory
import ../../lib/Sha256StreamTests.bend as Stream

def main() -> IO(Unit):
  do IO<Unit>:
    Authority.main()
    Model.main()
    Migration.main()
    Checkout.main()
    Auction.main()
    Negotiation.main()
    Settlement.main()
    SettlementCatalog.main()
    Directory.main()
    Stream.main()
    IO.print("ALL DRIVE AND STORAGE TESTS PASSED")
