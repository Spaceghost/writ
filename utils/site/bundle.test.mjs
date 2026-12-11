import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const origin = "https://spacegho.st";
const pages = new Map();
let directory, manifest, worker;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), "writ-site-test-"));
  execFileSync(process.execPath, [fileURLToPath(new URL("./build.mjs", import.meta.url)), directory]);
  manifest = JSON.parse(await readFile(join(directory, "asset-manifest.json"), "utf8"));
  worker = (await import(pathToFileURL(join(directory, "site-worker.mjs")))).default;
  for (const name of Object.keys(manifest).filter((key) => key.endsWith("index.html"))) {
    const path = "/writ/" + name.slice(0, name.lastIndexOf("/") + 1);
    pages.set(path, await worker.fetch(new Request(origin + path)).text());
  }
});
after(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

test("the packaged Worker serves the advertised bytes for every page, font and image", async () => {
  for (const [name, entry] of Object.entries(manifest)) {
    const path = "/writ/" + name.replace(/index\.html$/, "");
    const response = worker.fetch(new Request(origin + path));
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("content-type"), entry.type);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.length, entry.bytes, path);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), entry.sha256, path);
    assert.equal(response.headers.get("etag"), `"${entry.sha256}"`);
  }
});

test("site navigation resolves with no script, including local fragments", () => {
  for (const [path, html] of pages) {
    assert.doesNotMatch(html, /\{\{\w+\}\}/, path);
    for (const [, href] of html.matchAll(/<a\s[^>]*?href="([^"]+)"/g)) {
      const link = new URL(href, origin + path);
      if (link.origin !== origin) continue;
      const target = pages.get(link.pathname);
      assert.ok(target, href);
      if (link.hash) assert.ok(target.includes(`id="${link.hash.slice(1)}"`), href);
    }
  }
});

test("both homepage setup links lead to the matching platform's installer and portable download", () => {
  const desktop = pages.get("/writ/desktop/");
  const home = pages.get("/writ/");
  const tag = desktop.match(
    /https:\/\/github\.com\/Spaceghost\/writ\/releases\/tag\/(desktop-v[^"]+)"/,
  )[1];
  const base = "https://github.com/Spaceghost/writ/releases/download/" + tag + "/";
  const prefix = base + "Writ-" + tag.slice("desktop-v".length) + "-";
  for (const [platform, installer, portable] of [
    ["windows", "windows-x64-setup.exe", "windows-x64-portable.zip"],
    ["linux", "linux-x64-setup.run", "linux-x64-portable.tar.gz"],
  ]) {
    assert.ok(home.includes(`href="/writ/desktop/#${platform}"`));
    const card = desktop.match(new RegExp(`<article id="${platform}">([\\s\\S]*?)</article>`))[1];
    assert.ok(card.includes(prefix + installer), installer);
    assert.ok(card.includes(prefix + portable), portable);
  }
  assert.ok(desktop.includes(base + "SHA256SUMS"));
});

test("the sample copy offers both answers without uploading a file or running a script", () => {
  const home = pages.get("/writ/");
  const choices = [...home.matchAll(/<details name="sample-copy"[^>]*>([\s\S]*?)<\/details>/g)];
  assert.equal(choices.length, 2);
  for (const [choice, label, answer] of [
    [choices[0], "Copy to the team folder", "Copy allowed."],
    [choices[1], "Copy to the public folder", "Copy blocked."],
  ]) {
    const summary = choice[1].match(/<summary>([\s\S]+?)<\/summary>/)[1];
    assert.ok(summary.includes(label));
    assert.ok(choice[1].includes(`<strong>${answer}</strong>`));
  }
  assert.doesNotMatch(home, /<form\b|<input\b/);
});
