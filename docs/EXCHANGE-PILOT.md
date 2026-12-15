# Writ Exchange pilot

A neighborhood bike shop needs to know which public stations have covered
parking and where riders can find an empty dock this afternoon. Mara can
supply a station directory and fresh counts. A directory alone goes stale.
A live feed without a buyer gives Mara little reason to keep counting.

The [working exchange](../contrib/native-hosts/exchange/README.md) connects
the two. It can show whether people ask for data, use it, return for more
and pay the agreed test price. It cannot establish willingness to spend
real money. Start with original public observations from people who
choose to participate. Leave people, faces, vehicle identifiers, device
traces and private locations out of the data.

## Try both sides in ten minutes

Run `node contrib/native-hosts/exchange/run.mjs --demo` from a configured
checkout or `./writ-exchange --demo` in the Linux package. Use the four
links in separate tabs. They are single-use credentials. All the sample
stations and readings are fictional.

| Person | Try this | Check the result |
| --- | --- | --- |
| Theo, shop owner | Buy **Bike station inventory** from Mara for 12 credits. | Open the CSV in Inbox. The original stays available after withdrawal. |
| Inez, trip planner | Open **Bounties → Mine** and review Mara's reply to **Where can I park a bike?** | Approve the 12-credit file. Of the 20 reserved credits, 8 return to Inez. |
| Theo | Follow **Cedar Street bike docks** for two future readings at 4 credits each. Select that feed in Inbox. | Before publication the order costs nothing. Two readings cost 8 in total. |
| Mara, field contributor | In **Selling**, post three updates, one at a time. Try `Pier,5,5`, `Pier,6,4` and `Pier,4,6`. | Only the first two arrive automatically. Mara receives 32 credits across the two file deliveries and two updates. |
| Sol, second buyer | Choose **x402 or invoice** on the station file. Review 1.05 test USD and sign with the local wallet. | The wallet shows 98.95. The invoice alternative is a separate, operator-confirmed path. Both leave the credit balance alone. |

Theo can export his readings as signed NDJSON. The operator can check
the same four credit deliveries, one wallet delivery, one bounty award
and one repeat paying buyer with `--summary`. The fictional market also
starts with two other requests, including one with an 8-credit hold.
Keep the methods separate when comparing totals.

The [Bend example](../examples/README.md#7-a-file-sale-and-two-paid-readings)
gives a smaller version with a deliberately failed readback. The
[operator guide](../contrib/native-hosts/exchange/README.md#three-payment-methods)
walks through a confirmed invoice and recovery after a lost response.

## Start from an empty market

Nora wants two days of rain totals for a community garden. There is
no listing yet. This [second walkthrough](../contrib/native-hosts/exchange/FieldSmoke.mjs)
starts with buyer demand and exercises delivery with the buyer offline.
Use the extracted Linux application in a private terminal.

```sh
market="$HOME/writ-garden"
./writ-exchange --data "$market" --members Luca,Nora,Pia
```

Open Luca's and Nora's links in different tabs. For a separate browser
device, stop the server, follow the [enrollment steps](../contrib/native-hosts/exchange/README.md#use-another-device)
for Nora and use the new links. Keep Pia's tab for checking visibility.

1. As Nora, post an **Environment** bounty for rainfall in millimeters
   on May 1 and 2. Reserve 15 credits. As Luca, choose **Reply to bounty
   → List a file → Add a file to Drive**. Save the following fictional
   sample as `rain.csv`.

   ```csv
   day,total_mm
   1,4
   2,5
   ```

2. Keep the suggested audience **Only Nora**. Choose 9 credits, describe
   the units and days, list the file and send the reply. Nora awards it
   and gets 6 back. Pia can see the public request while it is open. She
   cannot see the directed listing.
3. As Luca, publish **Garden rain gauge** at 2 credits per update with
   `2,5` as the first reading. As Nora, follow for two future readings
   and close the tab. As Luca, use **Selling → Connect source**, run the
   displayed [terminal command](../contrib/native-hosts/exchange/README.md#publish-a-stream)
   and approve its public key for two posts. Supply `3,8` and `4,1` on
   separate lines. Each new line can charge any active follower.
4. Restart with `./writ-exchange --data "$market"` for fresh local links
   or re-enroll the private browser with new credentials. Nora should
   find the file and both readings in Inbox, with 987 credits remaining.
   Running `./writ-exchange --data "$market" --summary` should show 13
   credits traded, two automatic deliveries and zero active orders.

## A first field trial

Use a fresh workspace. Recruit one operator, two contributors and three
independent buyers who already make a daily decision about bike parking.
Ask each buyer which decision changes with better data, which fields
matter, and how late a reading can arrive before it loses value. Count
the answer before showing them the demo. This is a proposed experiment.

1. **Sell one revision.** Each contributor starts with a small free sample
   that shows the format. List a separate, checked CSV with the columns
   `station,capacity,repair_stand,covered`. Give each public station a
   stable name. Include units, observation date and reuse terms in the
   description. Test the same snapshot at 12 credits or 1.05 test USD.
2. **Let buyers set demand.** Ask each buyer to post a separate bounty
   describing one missing field or place, format, latest useful time and
   maximum budget. Try 20 credits. A seller can answer with a matching
   file or feed. The buyer reviews the offered metadata before choosing.
   No sample taken from another party should be promised without permission.
3. **Meter freshness.** Offer a feed at 4 credits per update. A useful row
   might be `2026-12-15T17:30:00Z,Pier,6,4` in the order
   `observed_utc,station,bikes,empty_docks`. Use the time of observation
   in the data. Writ's receipt records publication and delivery. Those
   times alone say nothing about when Mara looked at the station.
4. **Repeat without prompting.** Invite buyers back on another day with
   fresh links. Have them decide whether to place another order. A
   two-day trial with three buyers, ten automatic updates each per day,
   three initial purchases and three awards would use 66 of 256 delivery
   slots if every sale completes. Leave room for corrections and free
   copies. A seller can contribute one update to several orders.
5. **Reconcile and review.** Record an aggregate report before and after
   each session. Ask which decisions actually changed, what arrived late,
   which errors mattered, and how long collection and verification took.
   Check a sample of signed deliveries against a second independent count.

## Decide whether to continue

These are proposed starting criteria, with no customer results implied.

| Question | Measurement | Reason to investigate |
| --- | --- | --- |
| Is there useful demand? | Compare `bounties_ever_answered` and `bounties_awarded` to `bounties_posted`. Review expired and canceled requests separately. | Sellers answered but the buyer declined. Ask about scope, price, freshness and trust. |
| Did buyers choose to return? | Check `paying_buyers` and `repeat_paying_buyers`. Also ask whether at least two of the three placed a second order on a later day. | Multiple automatic deliveries count as repeat receipts. They cannot demonstrate a second purchase decision. |
| Did sellers benefit? | Check `earning_sellers`, `automatic_deliveries`, actual collection time and costs. Compare seller effort with the value buyers say the decision created. | A buyer likes the directory but repeated collection is too costly for the contributor. |
| Can people rely on it? | Record invalid rows, missed windows, disputes and any receipt or balance mismatch. Stop a run on a scope or accounting error. | A signature authenticates the exact copy. It cannot certify a truthful observation. |
| Can the market operate tomorrow? | Check `events_remaining`, `listings_remaining` and `deliveries_remaining` and restore a verified backup in isolation. | Running short of slots requires planning a new pilot. An older backup can lose accepted decisions. |

Test prices express hypotheses. Compare credit volume, wallet cents and
confirmed invoice cents in separate columns. The exchange credits the
full price to the seller for internal transfers and records no commission.
For a commercial experiment, ask the buyer separately about a fixed
monthly service fee for organizing the market. Compare that proposed fee
with storage, verification, support and payment costs. Keep the
contributor's quoted price and any proposed service fee visible separately.

## Trust, corrections and launch gates

A trusted operator preselects the roster, storage, network and issuers.
Have each contributor document where the sample came from, what reuse
they permit and how to report an error. Use aliases in the pilot.
All recipients can keep their copies. A directed listing limits the
audience inside Writ, and the operator can still see the underlying data.

If a reading is wrong, stop the source and the listing, tell the affected
buyers through an agreed channel, and publish a clearly identified
correction under fresh terms. Cancel remaining orders and review any
pending invoices before resuming. Keep the original receipts. The pilot
has no automatic refund, dispute resolution or recall of delivered copies.
Disable a compromised device by stopping the private listener and
reissuing credentials for the remaining participants.

Before admitting independent organizations or taking money, address the
[open launch gates](../openspec/FEATURE-ACCEPTANCE.md#exchange-launch-gates).
They include authenticating sellers and their rights, a genuine settlement
provider, seller payouts and failure reconciliation, disputes and refunds,
review of operating obligations, durable recovery, abuse handling and
capacity. A cash business, public deployment and protected-data service
remain outside the [verified local profile](../verification/local-feed-exchange/README.md).
