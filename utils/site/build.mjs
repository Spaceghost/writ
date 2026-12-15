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
    title: "Writ · Buy and sell data with fine-grained permissions",
    description:
      "Sell one file version to one buyer, cap the cost of updates and verify every delivery. Writ Drive preserves source history and restrictions on copies. Test payments only.",
  },
  {
    slug: "exchange",
    menu: "main",
    label: "Exchange guide",
    title: "Sell files, buy data and follow feeds · Writ Exchange",
    description:
      "Start a private exchange on Linux, sell a file to a specific member, request data on a budget and verify the signed receipt. Test payments only.",
  },
  {
    slug: "policy",
    menu: "main",
    label: "Permissions",
    title: "Permissions and provenance · Writ",
    description:
      "Choose who can buy a specific version. See how Writ tracks a file’s origin, keeps restrictions on restored copies and checks a destination before sending data.",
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
    label: "Folder sync",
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
// These are exports of the released program. The two signed feed items are
// checksums for the kit and guide. The binaries themselves stay on GitHub.
const sample = await readFile(resolve(source, "examples/operator-summary.tsv"));
const receipt = await readFile(resolve(source, "examples/operator-summary.writ"));
const readings = await readFile(resolve(source, "examples/checksums.ndjson"));
const issuer = "766a7da5cb3de3c0c485a32f6922abcae885c5f98137e1000d23f58e37054b49";
const kitHash = "428a97d3d69666a8ad96abef7154436b688b0e0f618d2104a48292af99bf0253";
const guideHash = "94185be5bdfcd6c4af7ebaa23236a8aaf6409571d8cac6535795ea5e68c611e7";
const updates = readings.toString().trimEnd().split("\n").map((line) => JSON.parse(line));
const records = [
  [sample, receipt],
  ...updates.map(({ base64, attestation }) => [Buffer.from(base64, "base64"), Buffer.from(attestation)]),
];
if (records.length !== 3 || records[1][0].toString() !== kitHash + "  writ-exchange-pilot-linux-x64.tar.gz" ||
    records[2][0].toString() !== guideHash + "  Writ-Exchange-Field-Guide.pdf")
  throw new Error("Review the download checksums and signed release feed together");
const evidence = records.map(([payload, attestation]) =>
  'data-bytes="' + payload.toString("base64") + '" data-receipt="' + attestation.toString("base64") + '"'
);
// A separate, completed test sale from Drive has a different signing key.
// Its signed receipt describes the delivered version. Earlier versions are
// recorded independently in the seller's Drive catalog.
const sale = await readFile(resolve(source, "examples/download-sizes.csv"));
const saleReceipt = await readFile(resolve(source, "examples/download-sizes.writ"));
const versions = await readFile(resolve(source, "examples/drive-versions.json"));
const saleIssuer = "f734db15c5198fcf87f9a3a011e62aa5d79bdc23ca2b6c1c98c726c5e6e3324b";
const saleDigest = createHash("sha256").update(sale).digest("hex");
const [sourceFile, offeredCopy] = JSON.parse(versions.toString());
if (sourceFile.sha256 !== saleDigest || offeredCopy.sha256 !== saleDigest ||
    !saleReceipt.toString().includes(`\nArtifact\t${sale.length}\t${saleDigest}\n`))
  throw new Error("The signed example and its Drive versions must match the published CSV");
const releaseFields = {
  saleIssuer, saleDigest, saleSize: sale.length,
  saleRecord: 'data-issuer="' + saleIssuer + '" data-bytes="' + sale.toString("base64") +
    '" data-receipt="' + saleReceipt.toString("base64") + '"',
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
  issuer, kitHash, guideHash,
  reportRecord: evidence[0],
  kitRecord: evidence[1],
  guideRecord: evidence[2],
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

for (const [name, type, bytes] of [
  ["download-sizes.csv", "text/csv; charset=utf-8", sale],
  ["download-sizes.writ", "application/octet-stream", saleReceipt],
  ["drive-versions.json", "application/json; charset=utf-8", versions],
  ["operator-summary.tsv", "text/tab-separated-values; charset=utf-8", sample],
  ["operator-summary.writ", "application/octet-stream", receipt],
  ["checksums.ndjson", "application/x-ndjson", readings],
]) addAsset("samples/" + name, type, bytes, true);

const layout = await readFile(resolve(source, "layout.html"), "utf8");
for (const page of pages) {
  const folder = page.slug ? page.slug + "/" : "";
  const marketPreview = !page.slug || ["exchange", "policy"].includes(page.slug);
  function linksFor(menu) {
    const links = pages.filter((item) => item.menu === menu);
    if (menu === "main") {
      links.splice(2, 0, { href: "/writ/#drive", label: "Writ Drive" });
      links.splice(-1, 0, { href: repository, label: 'GitHub <span aria-hidden="true">↗</span>' });
    }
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
    previewImage: marketPreview ? "exchange.jpg" : "origins.webp",
    previewAlt: marketPreview
      ? "Writ · Buy and sell data with fine-grained permissions. A test sale of one CSV to one recipient."
      : "Layers of glass and paper connected by one red thread",
    extraHead: marketPreview ? '<script src="/writ/market.js" defer></script>' : "",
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
  "media/picker.avif": "image/avif",
  "media/checkout.avif": "image/avif",
  "media/offer.avif": "image/avif",
  "media/file.avif": "image/avif",
  "media/request.avif": "image/avif",
  "media/follow.avif": "image/avif",
  "media/inbox.avif": "image/avif",
  "media/exchange.jpg": "image/jpeg",
  "media/origins.webp": "image/webp",
  "media/copy-window.webp": "image/webp",
  "fonts/inter-latin.woff2": "font/woff2",
  "fonts/Inter-OFL.txt": "text/plain; charset=utf-8",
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
