# Writ project website

The public guide at [spacegho.st/writ](https://spacegho.st/writ/) covers the desktop release, Windows folder-sync development, the Bend policy examples and their execution records. Each page has a stable URL and works with JavaScript disabled.

## Edit and preview

Use Node.js 22 or newer from the repository root. Build outside the checkout.

```sh
node --test utils/site/*.test.mjs
node utils/site/build.mjs ../writ-site-build
node utils/site/preview.mjs ../writ-site-build/site-worker.mjs
```

Open `http://127.0.0.1:4173/writ/`. The five HTML files in `public/` are page bodies. Edit `layout.html` for shared navigation and metadata, `public/style.css` for layout, and the page list in `build.mjs` for titles, descriptions and routes. The builder inserts the tagged release URLs into the page bodies. Change the pinned desktop version only after verifying the published installers, portable packages, release guide and checksums.

The policy panels illustrate `examples/Flow.bend` and `examples/Commit.bend`. JavaScript selects an existing panel and can copy the documented commands. The Worker bundles the HTML, styles, script, image and fonts into one deterministic module. Every served asset has a SHA-256 ETag covering its original bytes. The build also writes `asset-manifest.json` and checks the existing 256 KiB bundle budget.

The homepage uses an original generated illustration. The Latin Instrument Serif fonts are served locally under the [SIL Open Font License](public/fonts/OFL.txt).

## Verify and publish

Check direct page loads, legacy homepage anchors, the four desktop package links and hashes, the three example outcomes, keyboard focus, clipboard success and denial, reduced motion and the script-free pages. Review narrow and wide layouts. The Worker tests cover routing, media types, validators and request methods.

`deployment.json` identifies the existing `writ-site` Worker, its upload metadata and its two routes in the `spacegho.st` zone. Upload the built `site-worker.mjs` as the named module and the `metadata` object as the multipart `metadata` part using the Workers scripts API. Record the website source commit, returned deployment/version IDs and asset hashes. Verify the published canonical URLs, body bytes, release links and browser behavior.

Cloudflare matches Worker routes against the full URL, including its query. The zone's `writ_canonical_home_query` redirect sends a link such as `/writ?ref=guide` to `/writ/?ref=guide`. Its exact host, path and methods are recorded in `deployment.json`. The Worker handles the other canonical redirects. [Cloudflare route matching](https://developers.cloudflare.com/workers/configuration/routing/routes/)

The downloadable Writ Drive preview and the separate Windows tray provider have different formats and limits. Link desktop claims to the release tag. Link source-only file sizes and journal results to the revision that generated the evidence. The Windows signed journal tests ran under Wine. Native Windows acceptance of that revision and live AWS S3/R2 account testing remain separate requirements.
