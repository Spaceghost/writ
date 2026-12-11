# Writ website publication · 2026-12-11 UTC

The five-page guide is live at [spacegho.st/writ](https://spacegho.st/writ/). The site presents the downloadable desktop preview, the Windows folder-sync work on master, executable policy examples and their verification records. The production Worker was built from [7899a364](https://github.com/Spaceghost/writ/commit/7899a364e48a6c599ae27ec50786c5b040222499).

| Check | Observed result |
| --- | --- |
| Package | Two independent output directories produced the same 182,016-byte Worker and asset manifest. All nine tests passed on Node 24.22.1 and 26.8.2. |
| Public URLs | All 12 assets returned 200 for GET and HEAD and 304 for a conditional GET with their packaged SHA-256. All ten canonical redirects preserved their query. The missing route returned 404 and an unsupported method returned 405. |
| Browser | The local bundle and public site each passed all 20 page and viewport combinations in Chromium, including widths of 320, 390, 768 and 1440 pixels. Additional checks covered keyboard navigation, clipboard handling and operation with JavaScript disabled. |
| Downloads and links | All 28 external links resolved. The four downloaded installer and portable package digests matched both the published SHA256SUMS and GitHub’s release metadata for preview.4. |
| Published examples | Bend 2.0.39 ran the commands from the policy guide. Flow passed four checks. Commit passed sixteen. Strict OpenSpec 1.16.0 validation passed all 50 items. |

The seven non-HTML assets matched the packaged bytes directly. On the five HTML pages, the edge added Cloudflare JavaScript detection and Web Analytics. Removing those two identified insertions reproduced the packaged bytes exactly. A zone redirect for the bare homepage with a query preserves links such as `/writ?ref=guide`. The existing Worker routes serve the homepage and guides. [Deployment](deployment.json) · [Published response checks](live-check.json)

The build hashes, browser observations and checked release assets are retained with this record. [Asset manifest](asset-manifest.json) · [Browser checks](browser-check.json) · [Links and download hashes](links.json)
