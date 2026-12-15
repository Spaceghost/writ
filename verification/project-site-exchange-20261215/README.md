# Writ Exchange website and pilot · 15 December 2026 UTC

[Follow two dock readings](https://spacegho.st/writ/#live-feed) and try a third. The buyer pays 8 credits in all. [Change one digit in the station file](https://spacegho.st/writ/#receipt) to see its hash diverge from the signed receipt. These are browser demonstrations using fictional observations. The [Linux pilot](https://spacegho.st/writ/exchange/) runs on a trusted local computer with test balances. There is no public trading backend or cash settlement.

The [deployed website source](https://github.com/Spaceghost/writ/commit/6155af0390800bbe89a86c6b0859722a35238256) preserves the original Drive guides. The [prerelease](https://github.com/Spaceghost/writ/releases/tag/exchange-v0.1.0-pilot.1) has its own [matching source](https://github.com/Spaceghost/writ/tree/exchange-v0.1.0-pilot.1), [contract](https://github.com/Spaceghost/writ/blob/exchange-v0.1.0-pilot.1/openspec/specs/local-feed-exchange/spec.md) and [application verification](https://github.com/Spaceghost/writ/blob/exchange-v0.1.0-pilot.1/verification/local-feed-exchange/README.md).

## Publication checks

| Check | Observed result |
| --- | --- |
| Website | Node 22.23.4 and 26.10.0 produced identical 695,874-byte modules and passed all 14 site tests. The retrieved Worker matched the local SHA-256. [Deployment](deployment.json) |
| Public HTTP | Seven HTML pages and 13 supporting assets matched their [original byte hashes](asset-manifest.json). HEAD returned the same validators. Conditional GET returned 304 with an empty body for each. Ten canonical redirects retained the expected paths and query strings. |
| Browsers | The [site probe](../../utils/site/browser-check.mjs) passed on Chromium, Firefox and WebKit in an isolated preview and against production. All checked the signatures on the file and two readings. The one-digit change broke the file match. The public runs reported no page errors, console errors or requests outside the site. [Scenarios, versions and widths](checks.json) |
| Accessibility | Axe 4.14.1 reported no violations in 16 Chromium preview scenarios. Color contrast needed additional review for overlapping elements and non-text symbols. Separate rendering checks sampled visible text over the illustration and on command blocks at 320 and 1440 pixels. The smallest measured ratio was 3.18 to 1 for a 28.8-pixel Drive heading at 320 pixels. These checks are limited to the selected scenarios and do not certify accessibility. |
| Links | All 24 distinct GitHub pages responded successfully. The pilot section anchors resolved in the tagged Markdown. The four Drive installers and portable packages matched the published preview checksums. |
| Pilot | All eight prerelease assets downloaded without credentials and matched GitHub’s recorded digests. The source archive matched a Git export of the tag. The 7,451-entry source manifest and 38-entry kit inventory verified. [Release asset hashes](checks.json) |
| Extracted kit | The released Linux x64 kit passed the four-person and empty-market browser runs on Chromium 159.0.8154.6. Offline checks accepted the downloaded CSV and both readings and rejected a one-digit edit. The trials used loopback, fictional participants and test payments. No physical device, live network provider or cash transfer was tested. |

## Rollout observations

During initial propagation, the new Exchange page and market screenshot briefly returned 404. Both passed on the next sweep. The first deployment also received injected scripts at the edge that conflicted with the existing same-origin content policy. The follow-up requested unchanged HTML for the seven static pages. Final checks compared the actual public response bytes without removing or rewriting anything. The two routes, Worker settings and content security policy remained in place. See [site maintenance](../../utils/site/README.md) for the effects of the HTML delivery directive and how to repeat the tests.
