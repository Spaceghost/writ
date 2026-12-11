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
    title: "Writ — Keep the rules with the file",
    description:
      "Explore Writ Drive for Windows and Linux, the Bend policy library, and independent S3 folder commits in development.",
  },
  {
    slug: "desktop",
    label: "Desktop",
    title: "Desktop downloads and setup · Writ",
    description:
      "Install Writ Drive on Windows or Linux and try a managed copy, a refusal and a version restore with public sample files.",
  },
  {
    slug: "folder-sync",
    label: "Folder sync",
    title: "Independent S3 folder commits · Writ",
    description:
      "How the Windows folder-sync source handles large files, independent revisions, whole-folder checkpoints and a disk-backed index.",
  },
  {
    slug: "policy",
    label: "Policy",
    title: "How Writ decides a write · Writ",
    description:
      "Follow a restricted report to an internal or public destination, see what revocation changes, and run the Bend examples.",
  },
  {
    slug: "evidence",
    label: "Evidence",
    title: "Tests and platform evidence · Writ",
    description:
      "Read the release, storage, Bend and native-host records and see which environments each result covers.",
  },
];
// The shared desktop app ships from its release tag. Folder-sync research links
// point to the source revision that produced the measurements.
const version = "0.1.0-preview.4";
const repository = "https://github.com/Spaceghost/writ";
const tag = "desktop-v" + version;
const downloads = repository + "/releases/download/" + tag;
const packagePrefix = downloads + "/Writ-" + version + "-";
const releaseFields = {
  preview: version.split("-")[1],
  version,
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
  const nav = pages
    .slice(1)
    .map(
      ({ slug, label }) =>
        `<a href="/writ/${slug}/"${slug === page.slug ? ' aria-current="page"' : ""}>${label}</a>`,
    )
    .join("\n");
  const content = await readFile(
    resolve(source, "public", (page.slug || "index") + ".html"),
    "utf8",
  );
  const fields = {
    ...releaseFields,
    ...page,
    path: "/writ/" + folder,
    homeCurrent: page.slug ? "false" : "page",
    nav,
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
  "mark.svg": "image/svg+xml",
  "media/origins.webp": "image/webp",
  "fonts/instrument-serif-normal.woff2": "font/woff2",
  "fonts/instrument-serif-italic.woff2": "font/woff2",
  "fonts/OFL.txt": "text/plain; charset=utf-8",
};
for (const [name, type] of Object.entries(files)) {
  const bytes = await readFile(resolve(source, "public", name));
  addAsset(name, type, bytes, type === "image/webp" || type === "font/woff2");
}
const worker = await readFile(resolve(source, "worker.mjs"), "utf8");
const bundle = `${worker}\nconst assets = ${JSON.stringify(assets)};\nexport default createWorker(assets);\n`;
if (Buffer.byteLength(bundle) > 256 * 1024)
  throw new Error("Review packaging before exceeding the 256 KiB site budget");
await writeFile(resolve(output, "site-worker.mjs"), bundle);
await writeFile(resolve(output, "asset-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`Built ${Object.keys(assets).length} assets, ${Buffer.byteLength(bundle)} bytes`);
