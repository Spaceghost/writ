# Writ project website

On [spacegho.st/writ](https://spacegho.st/writ/), follow a public CSV from its original Drive version to a single buyer in Exchange. Inspect the offer, trace the renamed copy and verify the delivered file. The [permissions guide](https://spacegho.st/writ/policy/) also shows what happens when a file has restrictions. The public site serves static files. Buying, selling and payment tests run in the [downloadable pilot](https://spacegho.st/writ/exchange/).

The guide formats launch commands locally and can compare a selected archive with the published SHA-256 checksum. The permissions page can also compare a local CSV with the example’s published digest. Neither page sends the selected file or member aliases to a server. With scripting off, all three sale views, four gallery screens, copy outcomes, default commands, terminal checksum instructions and downloads remain available.

## Edit and preview

Use Node.js 22 or newer from the repository root. Build outside the checkout.

```sh
node --test utils/site/*.test.mjs
node utils/site/build.mjs ../writ-site-build
node utils/site/preview.mjs ../writ-site-build/site-worker.mjs
```

Open `http://127.0.0.1:4173/writ/`. The HTML files in `public/` are page bodies. Edit `layout.html` for the shared shell, `public/style.css` for layout, and the page list in `build.mjs` for titles, navigation and routes. The builder inserts the tagged release URLs into the page bodies. When updating the download version, check each package, the first-run button labels and the release guide.

The developer example illustrates `examples/Flow.bend`, `examples/Transfer.bend` and `examples/Commit.bend`. It uses synthetic permissions. The Exchange gallery uses [captures of the released application](ARTWORK.md). Its navigation, local hash comparison, command formatting and sample consistency checks live in `public/market.js`. Keep all Writ decisions and verification of user receipts in the released program.

## Sample deliveries

### One version for one buyer

The [CSV](examples/download-sizes.csv) lists the names and byte counts of the four Drive preview 4 packages. In a three-member pilot, Publisher listed a renamed copy from a linked Drive for Analyst. The third member could not see the listing. Analyst paid 12 local test credits for version 2 and recovered the same bytes after withdrawal, restart and disconnection of the Drive. The [signed receipt](examples/download-sizes.writ) identifies that delivery.

The [Drive version extract](examples/drive-versions.json) is unsigned. It includes only public test filenames, local version and storage numbers, restriction masks, sizes, hashes and source references. Versions 1 and 2 have the same CSV bytes. Versions 3–6 describe a separate harmless test file marked private. Its renamed copy retained the original source. Restoring version 4 after adding a region restriction at version 5 kept both rules at version 6. The public destination received no file contents.

### Free report and feed

The [report](examples/operator-summary.tsv) is the public operator summary from the [Pilot 1 release](https://github.com/Spaceghost/writ/releases/tag/exchange-v0.1.0-pilot.1). In a separate two-member workspace, one member requested this file for zero credits. The other member listed it for the requester. The recipient accepted the reply and saved both the file and its [signed receipt](examples/operator-summary.writ). This receipt covers delivery of the report. It does not certify the original test results.

The same workspace published the release source checksum and then delivered two subsequent checksums for the Linux archive and PDF guide. The subscriber’s tab was closed during delivery. After a restart, the subscriber exported the [two feed entries](examples/checksums.ndjson). These signatures cover the checksum lines, while the separate download checker hashes a local copy of the Linux archive. The prior demo included inside the kit has a different issuer.

The build preserves the six downloads and embeds the four signed deliveries for local Web Crypto checks. The two sample fingerprints are shipped with the page. The [offline instructions](https://spacegho.st/writ/exchange/#verify) distinguish the fixed examples from checking a personal delivery with an independently confirmed fingerprint. Replace the relevant issuer, signatures and pinned hashes together when updating the samples.

Every asset has a SHA-256 ETag. The builder writes `asset-manifest.json` and a deterministic JavaScript module with a 704 KiB budget. Keep application binaries and source archives on GitHub. The [local Inter font](public/fonts/Inter-OFL.txt) and AVIF images require no third-party services.

## Verify and publish

With Playwright 1.65.0 and its browsers installed outside the checkout, run the optional end-to-end check against the preview. Set `WRIT_PW` to the absolute path of Playwright’s `index.mjs`. Supply `https://spacegho.st/writ/` instead of the loopback URL for a public check. The probe checks clipboard behavior with an in-page test double. It does not write to the system clipboard.

```sh
for engine in chromium firefox webkit; do
  WRIT_ENGINE="$engine" node utils/site/browser-check.mjs http://127.0.0.1:4173/writ/
done
```

Check direct page loads, legacy homepage anchors, the four desktop package links and hashes, the screenshot gallery, workspace commands, download rejection, sample hashes, keyboard focus, clipboard success and denial, reduced motion and the script-free pages. Review narrow and wide layouts. The Worker tests cover routing, media types, validators and request methods.

The seven public HTML documents and six sample downloads request `Cache-Control: no-transform`. This preserves the exact bytes covered by their validators and avoids third-party scripts that the site’s CSP would block. Cloudflare documents the effects on [Web Analytics injection](https://developers.cloudflare.com/web-analytics/faq/) and [JavaScript Detections](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/javascript-detections/). This choice applies only to Writ’s documents and sample downloads. The Worker has no login or trading endpoints. Keep any future private service separate.

`deployment.json` identifies the existing `writ-site` Worker, its metadata and its two routes in the `spacegho.st` zone. Record the active deployment and version before uploading a candidate. Use the Workers versions API to upload the built `site-worker.mjs` as the named module with the compatibility date and empty bindings. Check the candidate and deploy that version on the existing routes. Leave the Worker’s observability settings and zone rules intact. Record the website source commit, returned deployment and version IDs and asset hashes. Verify the published canonical URLs, body bytes, release links and browser behavior. To roll back the static site, deploy the recorded previous version.

Cloudflare matches Worker routes against the full URL, including its query. The zone's `writ_canonical_home_query` redirect sends a link such as `/writ?ref=guide` to `/writ/?ref=guide`. Its exact host, path and methods are recorded in `deployment.json`. The Worker handles the other canonical redirects. [Cloudflare route matching](https://developers.cloudflare.com/workers/configuration/routing/routes/)

The downloadable Writ Drive preview and the separate Windows tray provider have different formats and limits. Link desktop claims to the release tag. Link source-only file sizes and journal results to the revision that generated the evidence. The Windows signed journal tests ran under Wine. Native Windows acceptance of that revision and live AWS S3/R2 account testing remain separate requirements.
