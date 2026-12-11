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
    title: "Writ Drive · Keep private files out of public folders",
    description:
      "Try copying sample notes to a team folder or a public one, then set up Writ Drive on Windows or Linux with your own cloud storage.",
  },
  {
    slug: "policy",
    menu: "main",
    label: "How it works",
    title: "How file rules work · Writ Drive",
    description:
      "See what happens when a file is private, a folder is public, or permission is taken away.",
  },
  {
    slug: "help",
    menu: "main",
    label: "Help",
    title: "Help with Writ Drive",
    description:
      "Find answers about devices, storage setup, blocked copies and restoring an earlier draft.",
  },
  {
    slug: "desktop",
    menu: "main",
    label: "Downloads",
    title: "Downloads and first-time setup · Writ Drive",
    description:
      "Download Writ Drive for Windows or Linux, connect your cloud storage and try your first copy with sample notes.",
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
    description: "See what was tested in the desktop download and what is still in development.",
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
  function linksFor(menu) {
    return pages
      .filter((item) => item.menu === menu)
      .map(({ slug, label }) => {
        const current = slug === page.slug ? ' aria-current="page"' : "";
        return `<a href="/writ/${slug}/"${current}>${label}</a>`;
      })
      .join("\n");
  }
  const content = await readFile(resolve(source, "public", (page.slug || "index") + ".html"), "utf8");
  const fields = {
    ...releaseFields,
    ...page,
    path: "/writ/" + folder,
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
  "mark.svg": "image/svg+xml",
  "media/origins.webp": "image/webp",
  "media/copy-window.webp": "image/webp",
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
