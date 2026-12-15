import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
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
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
    assert.equal(new Set(ids).size, ids.length, path);
    assert.equal((html.match(/<h1\b/g) ?? []).length, 1, path);
    assert.ok(html.includes(`<link rel="canonical" href="${origin}${path}"`));
    for (const [, name] of html.matchAll(/(?:src|href)="\/writ\/([^"#]+\.[a-z0-9]+)"/g)) {
      assert.ok(Object.hasOwn(manifest, name), name);
    }
    for (const [, href] of html.matchAll(/<a\s[^>]*?href="([^"]+)"/g)) {
      const link = new URL(href, origin + path);
      if (link.origin !== origin) continue;
      const target = pages.get(link.pathname);
      assert.ok(target, href);
      if (link.hash) assert.ok(target.includes(`id="${link.hash.slice(1)}"`), href);
    }
  }
});

test("the pilot and Drive routes stay distinct and link to the pinned public downloads", () => {
  const files = new Set();
  const base = "https://github.com/Spaceghost/writ/releases/download/exchange-v0.1.0-pilot.1/";
  for (const [path, html] of pages) {
    for (const [, target] of html.matchAll(/href="([^"]+)"/g)) {
      if (target.startsWith(base)) files.add(target.slice(base.length));
    }
    if (path === "/writ/desktop/" || path === "/writ/exchange/") {
      assert.ok(html.includes(base + "writ-exchange-pilot-linux-x64.tar.gz"));
      assert.ok(html.includes(base + "SHA256SUMS"));
      assert.match(html, /[Tt]est payments only/);
    }
  }
  assert.deepEqual(files, new Set([
    "SHA256SUMS", "Writ-Exchange-Field-Guide.pdf", "writ-source.tar.gz",
    "writ-exchange-pilot-linux-x64.tar.gz", "bike-stations.csv",
    "bike-stations.writ", "readings.ndjson", "operator-summary.tsv",
  ]));
  const guide = pages.get("/writ/exchange/");
  assert.match(guide, /cd writ-exchange-pilot\n\.\/writ-exchange-linux-x64\/writ-exchange --demo/);
  assert.match(guide, /x402 test wallet/);
  assert.match(guide, /Test invoice/);
  assert.match(guide, /Local credits/);
  const response = worker.fetch(new Request(origin + "/writ/exchange?from=site"));
  assert.equal(response.status, 308);
  assert.equal(response.headers.get("location"), "/writ/exchange/?from=site");
});

test("all three cases have readable outcomes and matching frames with no network input", async () => {
  const html = pages.get("/writ/");
  for (const [id, count, outcome] of [
    ["file-sale", 3, "Mara earns 12 credits"],
    ["bounty", 3, "8 unspent credits return"],
    ["live-feed", 5, "No third delivery or charge"],
  ]) {
    const body = html.split(`<article class="trade" id="${id}"`)[1].split("</article>")[0];
    assert.ok(body.includes(outcome));
    assert.equal((body.match(/<li data-action=/g) || []).length, count - 1);
    for (const [, content] of body.matchAll(/<div class="(?:slip|account)">([\s\S]*?)\n        <\/div>/g)) {
      assert.equal((content.match(/<p data-scene/g) || []).length, count);
    }
    assert.equal(html.split(`href="#${id}"`).length >= 3, true);
  }
  assert.doesNotMatch(html, /<form\b|<input\b|<script(?! src=)/);
  assert.doesNotMatch(await worker.fetch(new Request(origin + "/writ/market.js")).text(), /\b(fetch|WebSocket|sendBeacon|localStorage|XMLHttpRequest)\b/);
});

test("published key, signatures and hashes match the exact bytes shown to the reader", async () => {
  const home = pages.get("/writ/");
  const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const original = async (name, digest) => {
    const file = await readFile(new URL("./examples/" + name, import.meta.url));
    assert.equal(sha(file), digest);
    return file.toString();
  };
  const csv = await original("bike-stations.csv", "da04383583bee8be100a162957ff78364ec3a416fe738eebfb7ca510f648bc49");
  const receipt = await original("bike-stations.writ", "5aa3032ccdddd3d824e2cdeb5b062789e4bdb9595ede0ca16ef9ff10abd5d61c");
  const history = await original("readings.ndjson", "72c3f4dc09058a91442dc950c2c91ed74e4f4e027c271c7eee9e5562ebb74434");
  const samples = history.trimEnd().split("\n").map((line) => {
    const { base64, attestation } = JSON.parse(line);
    const data = Buffer.from(base64, "base64").toString();
    assert.ok(home.includes(`<code>${data}</code>`));
    return [data, attestation];
  });
  assert.equal(samples.length, 2);
  const shown = home.match(/id="sample-bytes">([\s\S]*?)<\/code>/)[1].replace(/<\/?mark[^>]*>/g, "");
  assert.equal(shown, csv);
  assert.notEqual(sha(csv), sha(csv.replace("Pier,10", "Pier,11")));
  const issuer = "95ae1090754b2f88c4ec16902fe0d6bbec43aa3199094b08ae87f85bf7744e9d";
  for (const [sample, attestation] of [[csv, receipt], ...samples]) {
    assert.ok(home.includes(`data-receipt="${Buffer.from(attestation).toString("base64")}"`));
    const [, body, raw, signature] = attestation.match(/^([\s\S]*\n)Ed25519\t([a-f0-9]{64})\t([a-f0-9]{128})\n$/);
    const bytes = Buffer.from(raw, "hex");
    assert.equal(sha(bytes), issuer);
    assert.ok(body.includes(`\nIssuer\t${issuer}\n`));
    const key = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: bytes.toString("base64url") },
      format: "jwk",
    });
    assert.ok(verify(null, Buffer.from(body), key, Buffer.from(signature, "hex")));
    assert.ok(body.endsWith(`\nArtifact\t${Buffer.byteLength(sample)}\t${sha(sample)}\n`));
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
