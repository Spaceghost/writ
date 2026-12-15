# Writ website assets

The [Exchange homepage](https://spacegho.st/writ/) shows the shipped application. The screenshots came from the [Linux x64 pilot](https://github.com/Spaceghost/writ/releases/tag/exchange-v0.1.0-pilot.1) in Chromium on December 15, 2026. The workspace began empty with two aliases, Publisher and Reviewer. It held only the public test report and release checksums. There are no live sessions or credentials in these images.

| File | Capture |
| --- | --- |
| [file.avif](public/media/file.avif) | Add to personal Drive, with the public report selected |
| [request.avif](public/media/request.avif) | Post a bounty, with a zero-credit budget |
| [follow.avif](public/media/follow.avif) | Order two future updates |
| [inbox.avif](public/media/inbox.avif) | Feed history after restart with the two release checksums |

The first three images are dialog captures at 1.5× device scale. The last image is the app’s main region. Each PNG was encoded to AVIF with libaom, 4:4:4 chroma and CRF 18. The [1200 × 630 link preview](public/media/exchange.jpg) is a browser capture combining the Exchange wordmark, headline and file picker. The [mark](public/mark.svg) matches the [pilot application](https://github.com/Spaceghost/writ/blob/exchange-v0.1.0-pilot.1/contrib/native-hosts/exchange/ui/writ.svg).

The Drive sample keeps the earlier [storage illustration](public/media/origins.webp). The [copy dialog](public/media/copy-window.webp) is a crop of `logs/drive-browser/denied-copy.png` from the Linux verification archive for [Drive preview 4](https://github.com/Spaceghost/writ/releases/tag/desktop-v0.1.0-preview.4).

[Inter](public/fonts/inter-latin.woff2) is the unmodified Latin variable font from `@fontsource-variable/inter@5.3.2`. Keep the [SIL Open Font License](public/fonts/Inter-OFL.txt) with the font. The site makes no third-party font requests.
