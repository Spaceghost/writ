import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const source = dirname(fileURLToPath(import.meta.url));
const root = await realpath(resolve(source, "../.."));
if (process.argv.length !== 3)
  throw new Error("Usage: node utils/site/build.mjs OUTPUT_DIRECTORY_OUTSIDE_CHECKOUT");
const output = resolve(process.argv[2]);
await mkdir(output, { recursive: true });
const relation = relative(root, await realpath(output));
if (relation === "" || (!relation.startsWith(`..${sep}`) && !isAbsolute(relation))) {
  throw new Error("Generated website output must be outside the checkout");
}

const pages = [
  {
    slug: "",
    label: "Home",
    title: "Writ · A market for live data",
    description:
      "Sell files, post bounties and follow live updates in Writ Exchange. Try a trade and check a signed sample in your browser, then run the local pilot.",
  },
  {
    slug: "exchange",
    menu: "main",
    label: "Exchange",
    title: "Run your own data market · Writ Exchange",
    description:
      "Get the Linux x64 pilot, walk through four roles and start a private data market with credits, an x402 test wallet or test invoices.",
  },
  {
    slug: "policy",
    menu: "main",
    label: "File rules",
    title: "How file rules work · Writ Drive",
    description:
      "See what happens when a file is private, a folder is public, or permission is taken away.",
  },
  {
    slug: "help",
    menu: "main",
    label: "Help",
    title: "Help with Writ Exchange and Writ Drive",
    description:
      "Get help with the local market, test payments, storage setup, blocked copies and restoring an earlier draft.",
  },
  {
    slug: "desktop",
    menu: "main",
    label: "Downloads",
    title: "Downloads · Writ Exchange and Writ Drive",
    description:
      "Get the Writ Exchange pilot for Linux or Writ Drive for Windows and Linux. Try a first copy with sample notes.",
  },
  {
    slug: "folder-sync",
    menu: "project",
    label: "Folder sync in development",
    title: "Folder sync in development · Writ",
    description:
      "How two people can save different files in the same folder and what has been tested with larger files.",
  },
  {
    slug: "evidence",
    menu: "project",
    label: "Test results",
    title: "What’s been tested · Writ",
    description: "See the pilot results, signed samples and limits of the Exchange and Drive downloads.",
  },
];
// The shared desktop app ships from its release tag. Folder-sync research links
// point to the source revision that produced the measurements.
const version = "0.1.0-preview.4";
const repository = "https://github.com/Spaceghost/writ";
const tag = "desktop-v" + version;
const downloads = repository + "/releases/download/" + tag;
const packagePrefix = downloads + "/Writ-" + version + "-";
const pilotTag = "exchange-v0.1.0-pilot.1";
const pilotAssets = repository + "/releases/download/" + pilotTag;
const pilotTree = repository + "/blob/" + pilotTag;
// Preserve every byte of the public sample, including the final newline.
const sample = await readFile(resolve(source, "examples/bike-stations.csv"), "utf8");
const receipt = await readFile(resolve(source, "examples/bike-stations.writ"));
const readings = await readFile(resolve(source, "examples/readings.ndjson"), "utf8");
const signedReadings = readings.trimEnd().split("\n").map((line) => {
  const row = JSON.parse(line);
  const data = Buffer.from(row.base64, "base64").toString();
  if (!/^Pier,\d,\d$/.test(data) || !Number.isSafeInteger(row.receipt))
    throw new Error("Unexpected pilot reading");
  const signed = Buffer.from(row.attestation).toString("base64");
  return `<li data-receipt="${signed}"><code>${data}</code> · Receipt ${row.receipt}<span></span></li>`;
}).join("\n");
if (!/^[A-Za-z0-9,_\n]+$/.test(sample) || !sample.includes("\nPier,10,"))
  throw new Error("Review the receipt demonstration before replacing the sample");
const releaseFields = {
  pilotRelease: repository + "/releases/tag/" + pilotTag,
  pilotKit: pilotAssets + "/writ-exchange-pilot-linux-x64.tar.gz",
  pilotPDF: pilotAssets + "/Writ-Exchange-Field-Guide.pdf",
  pilotSource: pilotAssets + "/writ-source.tar.gz",
  pilotSums: pilotAssets + "/SHA256SUMS",
  pilotOperator: pilotTree + "/contrib/native-hosts/exchange/README.md",
  pilotRun: pilotTree + "/docs/EXCHANGE-PILOT.md",
  pilotRecords: pilotTree + "/verification/local-feed-exchange/README.md",
  pilotTree,
  pilotAssets,
  signedReadings,
  signedFile: receipt.toString("base64"),
  csv: sample.replace("Pier,10,", 'Pier,<mark id="capacity">10</mark>,'),
  version,
  syncSource: repository + "/blob/3fdd3021309845178e6154c7b7005470fffb741d",
  release: repository + "/releases/tag/" + tag,
  guide: repository + "/blob/" + tag + "/contrib/native-hosts/drive/README.md",
  windowsSetup: packagePrefix + "windows-x64-setup.exe",
  windowsPortable: packagePrefix + "windows-x64-portable.zip",
  linuxSetup: packagePrefix + "linux-x64-setup.run",
  linuxPortable: packagePrefix + "linux-x64-portable.tar.gz",
  sums: downloads + "/SHA256SUMS",
};
const assets = {};
const manifest = {};
function addAsset(name, type, bytes, binary = false) {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  assets[name] = { type, etag: `"${sha256}"`, body: bytes.toString(binary ? "base64" : "utf8") };
  if (binary) assets[name].base64 = true;
  manifest[name] = { sha256, bytes: bytes.length, type };
}

const layout = await readFile(resolve(source, "layout.html"), "utf8");
for (const page of pages) {
  const folder = page.slug ? page.slug + "/" : "";
  const marketPreview = !page.slug || page.slug === "exchange";
  function linksFor(menu) {
    const links = pages.filter((item) => item.menu === menu);
    if (menu === "main") links.splice(1, 0, { href: "/writ/#drive", label: "Writ Drive" });
    return links
      .map(({ slug, href, label }) => {
        const current = slug === page.slug ? ' aria-current="page"' : "";
        return `<a href="${href || "/writ/" + slug + "/"}"${current}>${label}</a>`;
      })
      .join("\n");
  }
  const content = await readFile(resolve(source, "public", (page.slug || "index") + ".html"), "utf8");
  const fields = {
    ...releaseFields,
    ...page,
    path: "/writ/" + folder,
    previewImage: marketPreview ? "market-card.jpg" : "origins.webp",
    previewAlt: marketPreview
      ? "Writ Exchange · A market for live data. A stone gargoyle watches a ferry cross a sunlit harbor."
      : "Layers of glass and paper connected by one red thread",
    extraHead: page.slug ? "" : '<script src="/writ/market.js" defer></script>',
    homeCurrent: page.slug ? "false" : "page",
    mainNav: linksFor("main"),
    projectNav: linksFor("project"),
  };
  const html = layout
    .replace("{{content}}", () => content)
    .replace(/\{\{(\w+)\}\}/g, (_, name) => {
      if (!Object.hasOwn(fields, name)) throw new Error("Unknown layout field: " + name);
      return fields[name];
    });
  addAsset(folder + "index.html", "text/html; charset=utf-8", Buffer.from(html));
}

const files = {
  "style.css": "text/css; charset=utf-8",
  "site.js": "text/javascript; charset=utf-8",
  "market.js": "text/javascript; charset=utf-8",
  "exchange.css": "text/css; charset=utf-8",
  "mark.svg": "image/svg+xml",
  "media/harbor.avif": "image/avif",
  "media/market.avif": "image/avif",
  "media/market-card.jpg": "image/jpeg",
  "media/origins.webp": "image/webp",
  "media/copy-window.webp": "image/webp",
  "fonts/instrument-serif-normal.woff2": "font/woff2",
  "fonts/instrument-serif-italic.woff2": "font/woff2",
  "fonts/OFL.txt": "text/plain; charset=utf-8",
};
for (const [name, type] of Object.entries(files)) {
  const bytes = await readFile(resolve(source, "public", name));
  addAsset(name, type, bytes, ["image/webp", "image/avif", "image/jpeg", "font/woff2"].includes(type));
}
const worker = await readFile(resolve(source, "worker.mjs"), "utf8");
const bundle = `${worker}\nconst assets = ${JSON.stringify(assets)};\nexport default createWorker(assets);\n`;
if (Buffer.byteLength(bundle) > 704 * 1024)
  throw new Error("Review packaging before exceeding the 704 KiB site budget");
await writeFile(resolve(output, "site-worker.mjs"), bundle);
await writeFile(resolve(output, "asset-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`Built ${Object.keys(assets).length} assets, ${Buffer.byteLength(bundle)} bytes`);
