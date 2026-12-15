# Writ website verification · 15 December 2026 UTC

[Start a private Exchange workspace](https://spacegho.st/writ/exchange/) with two aliases. The first member lists a public file for the second, who saves the file and a signed receipt. The [homepage](https://spacegho.st/writ/) shows the pilot screens and a set of downloadable examples. The site itself accepts no market activity. The pilot is limited to test payments.

The [website revision](https://github.com/Spaceghost/writ/commit/d2fc42e4a68a40c2131bc6941939981d081e7d3d) was built independently of the [Exchange pilot tag](https://github.com/Spaceghost/writ/releases/tag/exchange-v0.1.0-pilot.1). See the [deployment](deployment.json), [asset manifest](asset-manifest.json) and [test summary](checks.json). They supersede the earlier website checks for these URLs. The [pilot release record](../project-site-exchange-20261215/README.md) still describes the unchanged kit.

| Check | Result |
| --- | --- |
| Build | Node 22.23.4 and 26.10.0 each passed 15 tests and produced identical 599,095-byte modules. The deployed module matched the build hash. OpenSpec 1.16.0 passed the website branch’s 50 checks. |
| Public site | Seven pages and 17 other assets returned their exact SHA-256 hashes and validators. HEAD and conditional requests passed for all 24. Ten canonical redirects passed, including query preservation. |
| Browser | Chromium, Firefox and WebKit loaded all seven pages across six viewport widths locally and in production. Checks included keyboard navigation, image zoom, the three signatures, exact download bytes, invalid command input, clipboard denial and script-free instructions. |
| Accessibility | Axe 4.14.1 reported no automated violations across 16 preview views. Manual inspection included the menu, large and small layouts, screenshots and captions. Some contrast decisions required visual review. These checks provide no conformance certification. |
| Links | The 40 distinct GitHub links covered 24 pages, ten downloads and six section links. The Exchange files and four Drive packages matched their release checksums. |
| First run | The public guide and newly downloaded Linux kit passed the browser and terminal checksum checks. Two one-use links opened an empty workspace. The recipient collected the exact file, saved a receipt and verified it offline with the host fingerprint. Restart retained the delivery. A second launch with customized aliases also succeeded. The packaged Node runtime printed its SQLite experimental warning. |

## Website examples

A separate empty workspace accepted a request for the public four-member pilot report. It delivered the report for free and then two release checksums to a subscriber whose tab was closed. After restart, the subscriber exported both updates. The [three sample files](../../utils/site/examples/) passed the kit’s offline checks, independently of the in-page checks. The report describes the earlier run. Its receipt attests to delivery in the new workspace.

The [sample issuer](../../utils/site/README.md#sample-deliveries) differs from the demo issuer inside the kit. The website provides the sample key alongside the files. For an independent check of personal deliveries, confirm the issuer separately. The signed bytes do not establish data accuracy, permission to redistribute or completeness of a feed. No production payment, host isolation, proof or GPU qualification is claimed by these website checks.
