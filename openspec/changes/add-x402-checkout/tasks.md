## 1. Paid file and folder offers

- [ ] 1.1 Persist authenticated seller settings and immutable offer scopes.
- [ ] 1.2 Expose the same seller controls in Explorer, the app and the web.
- [ ] 1.3 Implement acceptance and counteroffers, with timed auction awards.

## 2. HTTP checkout

- [ ] 2.1 Render exact x402 v2 requirements and authenticate signed requests.
- [ ] 2.2 Verify settlement and bind the receipt to existing release admission.
- [ ] 2.3 Reconcile retries and failures with a durable consumption record.
- [ ] 2.4 Exercise file, folder and refusal paths on a supported test network.

`CheckoutTests.bend` verifies changed files, folder membership, seller terms,
buyer, invocation, and expiry against synthetic exact quotes. Public HTTP,
authenticated pricing writes, settlement and marketplace controls remain open.
All 14 checks ran with Bend 2.0.39 and with generated JavaScript on
OPTIPLEX3000. The combined drive suite matched the generated native CPU
output. The core suite and existing proof driver also passed.

`CheckoutPreviewTests.mjs` passed five real loopback HTTP checks on Linux
and OPTIPLEX3000. It verifies the two Bend-backed 402 responses, refused
payment, expiry, and an unknown route. The preview does not authenticate
or settle payments.
