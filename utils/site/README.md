# Writ project website

On [spacegho.st/writ](https://spacegho.st/writ/), inspect the Exchange screens, download the Linux kit and follow the [setup guide](https://spacegho.st/writ/exchange/) to share a file in an empty workspace. The public site serves static files. The market and its payment tests run in the separately downloaded pilot.

The guide formats launch commands locally and can compare a selected archive with the published SHA-256 checksum. It never sends the archive or the member aliases to a server. With scripting off, all three screenshots, copy outcomes, default commands, terminal checksum instructions and downloads remain available.

## Edit and preview

Use Node.js 22 or newer from the repository root. Build outside the checkout.

```sh
node --test utils/site/*.test.mjs
node utils/site/build.mjs ../writ-site-build
node utils/site/preview.mjs ../writ-site-build/site-worker.mjs
```

Open `http://127.0.0.1:4173/writ/`. The HTML files in `public/` are page bodies. Edit `layout.html` for the shared shell, `public/style.css` for layout, and the page list in `build.mjs` for titles, navigation and routes. The builder inserts the tagged release URLs into the page bodies. When updating the download version, check each package, the first-run button labels and the release guide.

The policy panels illustrate `examples/Flow.bend` and `examples/Commit.bend`. The Exchange gallery uses [captures of the released application](ARTWORK.md). Its navigation, local hash comparison, command formatting and sample consistency checks live in `public/market.js`. Keep all Writ decisions and verification of user receipts in the released program.

## Sample deliveries

The [report](examples/operator-summary.tsv) is the public operator summary from the [Pilot 1 release](https://github.com/Spaceghost/writ/releases/tag/exchange-v0.1.0-pilot.1). In a separate two-member workspace, one member requested this file for zero credits. The other member listed it for the requester. The recipient accepted the reply and saved both the file and its [signed receipt](examples/operator-summary.writ). This receipt covers delivery of the report. It does not certify the original test results.

The same workspace published the release source checksum and then delivered two subsequent checksums for the Linux archive and PDF guide. The subscriber’s tab was closed during delivery. After a restart, the subscriber exported the [two feed entries](examples/checksums.ndjson). These signatures cover the checksum lines, while the separate download checker hashes a local copy of the Linux archive. The prior demo included inside the kit has a different issuer.

The build preserves these bytes, embeds a second copy for local Web Crypto checks and serves all three files as downloads. The sample fingerprint is shipped with the page. The [offline instructions](https://spacegho.st/writ/exchange/#verify) distinguish the fixed example from checking a personal delivery with an independently confirmed fingerprint. Replace the issuer, signatures and pinned hashes together when updating the samples.

Every asset has a SHA-256 ETag. The builder writes `asset-manifest.json` and a deterministic JavaScript module with a 704 KiB budget. Keep application binaries and source archives on GitHub. The [local Inter font](public/fonts/Inter-OFL.txt) and AVIF images require no third-party services.

## Verify and publish

With Playwright 1.65.0 and its browsers installed outside the checkout, run the optional end-to-end check against the preview. Set `WRIT_PW` to the absolute path of Playwright’s `index.mjs`. Supply `https://spacegho.st/writ/` instead of the loopback URL for a public check. The probe checks clipboard behavior with an in-page test double. It does not write to the system clipboard.

```sh
for engine in chromium firefox webkit; do
  WRIT_ENGINE="$engine" node utils/site/browser-check.mjs http://127.0.0.1:4173/writ/
done
```

Check direct page loads, legacy homepage anchors, the four desktop package links and hashes, the screenshot gallery, workspace commands, download rejection, sample hashes, keyboard focus, clipboard success and denial, reduced motion and the script-free pages. Review narrow and wide layouts. The Worker tests cover routing, media types, validators and request methods.

The seven public HTML documents and three sample downloads request `Cache-Control: no-transform`. This preserves the exact bytes covered by their validators and avoids third-party scripts that the site’s CSP would block. Cloudflare documents the effects on [Web Analytics injection](https://developers.cloudflare.com/web-analytics/faq/) and [JavaScript Detections](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/javascript-detections/). This choice applies only to Writ’s documents and signed examples. The Worker has no login or trading endpoints. Keep any future private service separate.

`deployment.json` identifies the existing `writ-site` Worker, its metadata and its two routes in the `spacegho.st` zone. Record the active deployment and version before uploading a candidate. Use the Workers versions API to upload the built `site-worker.mjs` as the named module with the compatibility date and empty bindings. Check the candidate and deploy that version on the existing routes. Leave the Worker’s observability settings and zone rules intact. Record the website source commit, returned deployment and version IDs and asset hashes. Verify the published canonical URLs, body bytes, release links and browser behavior. To roll back the static site, deploy the recorded previous version.

Cloudflare matches Worker routes against the full URL, including its query. The zone's `writ_canonical_home_query` redirect sends a link such as `/writ?ref=guide` to `/writ/?ref=guide`. Its exact host, path and methods are recorded in `deployment.json`. The Worker handles the other canonical redirects. [Cloudflare route matching](https://developers.cloudflare.com/workers/configuration/routing/routes/)

The downloadable Writ Drive preview and the separate Windows tray provider have different formats and limits. Link desktop claims to the release tag. Link source-only file sizes and journal results to the revision that generated the evidence. The Windows signed journal tests ran under Wine. Native Windows acceptance of that revision and live AWS S3/R2 account testing remain separate requirements.
