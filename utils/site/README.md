# Writ project website

On [spacegho.st/writ](https://spacegho.st/writ/), follow two bike counts and see why a third one costs nothing. Change one digit of the station file to see its hash diverge from the signed receipt. The [field guide](https://spacegho.st/writ/exchange/) walks through the actual Linux pilot. The site has no market service, balances, file picker or payment endpoint. It serves the public examples and guides only.

The sample copy, Drive downloads, storage help, file rules, folder-sync development and test results retain their original URLs. With scripts disabled, all three market stories appear in full, file rules remain readable and both sample-copy outcomes work. The site links to the offline checker for readers without browser cryptography.

## Edit and preview

Use Node.js 22 or newer from the repository root. Build outside the checkout.

```sh
node --test utils/site/*.test.mjs
node utils/site/build.mjs ../writ-site-build
node utils/site/preview.mjs ../writ-site-build/site-worker.mjs
```

Open `http://127.0.0.1:4173/writ/`. The HTML files in `public/` are page bodies. Edit `layout.html` for the shared shell, `public/style.css` for layout, and the page list in `build.mjs` for titles, navigation and routes. The builder inserts the tagged release URLs into the page bodies. When updating the download version, check each package, the first-run button labels and the release guide.

The policy panels illustrate `examples/Flow.bend` and `examples/Commit.bend`. The Exchange panels replay the [pilot walkthrough](https://github.com/Spaceghost/writ/blob/exchange-v0.1.0-pilot.1/docs/EXCHANGE-PILOT.md) in `public/index.html`. The script in `public/market.js` switches between those frames. Edit `public/exchange.css` for the market, guide and responsive navigation.

The three files in `examples/` are byte copies of the [Pilot 1 release assets](https://github.com/Spaceghost/writ/releases/tag/exchange-v0.1.0-pilot.1). Preserve their line endings. The build embeds the signed samples so the browser can compare the displayed bytes and check Ed25519 signatures with Web Crypto without a network request. The public key and fingerprint ship together, which only demonstrates internal consistency. No script issues receipts, accepts user records or grants access. Check your own deliveries with the pilot’s verifier and an independently confirmed issuer.

Every served asset has a SHA-256 ETag covering its original bytes. The builder writes `asset-manifest.json` and a deterministic module. The reviewed module budget is 704 KiB, up from 256 KiB to include the harbor illustration, a real pilot screenshot, a share image and the interactive examples. The share image is only for link previews. The market screenshot loads on the guide. Application binaries and source archives stay on GitHub. Review the individual assets and the compressed module before increasing the limit.

The [illustration and screenshots](ARTWORK.md) are served locally. The setup guide shows a lossless crop of `logs/drive-browser/denied-copy.png` from the published [Linux verification archive](https://github.com/Spaceghost/writ/releases/tag/desktop-v0.1.0-preview.4). The Latin Instrument Serif fonts are served locally under the [SIL Open Font License](public/fonts/OFL.txt).

## Verify and publish

With Playwright 1.65.0 and its browsers installed outside the checkout, run the optional end-to-end check against the preview. Set `WRIT_PW` to the absolute path of Playwright’s `index.mjs`. Supply `https://spacegho.st/writ/` instead of the loopback URL for a public check. The probe checks clipboard behavior with an in-page test double. It does not write to the system clipboard.

```sh
for engine in chromium firefox webkit; do
  WRIT_ENGINE="$engine" node utils/site/browser-check.mjs http://127.0.0.1:4173/writ/
done
```

Check direct page loads, legacy homepage anchors, the four desktop package links and hashes, the three example outcomes, keyboard focus, clipboard success and denial, reduced motion and the script-free pages. Review narrow and wide layouts. The Worker tests cover routing, media types, validators and request methods.

The seven public HTML documents request `Cache-Control: no-transform`. This preserves the exact bytes covered by their validators and avoids third-party scripts that the site’s CSP would block. Cloudflare documents the effects on [Web Analytics injection](https://developers.cloudflare.com/web-analytics/faq/) and [JavaScript Detections](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/javascript-detections/). This choice applies only to Writ’s static pages. The Worker has no login or trading endpoints. Keep any future private service separate.

`deployment.json` identifies the existing `writ-site` Worker, its metadata and its two routes in the `spacegho.st` zone. Record the active deployment and version before uploading a candidate. Use the Workers versions API to upload the built `site-worker.mjs` as the named module with the compatibility date and empty bindings. Check the candidate and deploy that version on the existing routes. Leave the Worker’s observability settings and zone rules intact. Record the website source commit, returned deployment and version IDs and asset hashes. Verify the published canonical URLs, body bytes, release links and browser behavior. To roll back the static site, deploy the recorded previous version.

Cloudflare matches Worker routes against the full URL, including its query. The zone's `writ_canonical_home_query` redirect sends a link such as `/writ?ref=guide` to `/writ/?ref=guide`. Its exact host, path and methods are recorded in `deployment.json`. The Worker handles the other canonical redirects. [Cloudflare route matching](https://developers.cloudflare.com/workers/configuration/routing/routes/)

The downloadable Writ Drive preview and the separate Windows tray provider have different formats and limits. Link desktop claims to the release tag. Link source-only file sizes and journal results to the revision that generated the evidence. The Windows signed journal tests ran under Wine. Native Windows acceptance of that revision and live AWS S3/R2 account testing remain separate requirements.
