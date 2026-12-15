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
      const name = link.pathname.slice("/writ/".length);
      if (Object.hasOwn(manifest, name) && !name.endsWith(".html")) {
        assert.equal(link.hash, "");
        continue;
      }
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
    "writ-exchange-pilot-linux-x64.tar.gz", "operator-summary.tsv",
  ]));
  const guide = pages.get("/writ/exchange/");
  assert.match(guide, /tar -xzf writ-exchange-pilot-linux-x64.tar.gz\ncd writ-exchange-pilot/);
  assert.match(guide, /--data "\$HOME\/writ-pilot" --members 'Publisher,Reviewer'/);
  assert.match(guide, /--check-receipt operator-summary\.writ/);
  assert.match(guide, /--check-history checksums\.ndjson/);
  assert.match(guide, /x402 test wallet/);
  assert.match(guide, /Test invoice/);
  assert.match(guide, /Local credits/);
  const response = worker.fetch(new Request(origin + "/writ/exchange?from=site"));
  assert.equal(response.status, 308);
  assert.equal(response.headers.get("location"), "/writ/exchange/?from=site");
});

test("the homepage presents the pilot, three screens and actual files without a service", async () => {
  const home = pages.get("/writ/");
  assert.match(home, /No real charges or payouts/);
  for (const [id, name] of [["file-sale", "file"], ["bounty", "request"], ["live-feed", "follow"]]) {
    const body = home.split(`<figure id="${id}">`)[1].split("</figure>")[0];
    assert.ok(home.includes('href="#' + id + '"'));
    assert.ok(body.includes('src="/writ/media/' + name + '.avif"'));
    assert.match(body, /<figcaption>.+<\/figcaption>/);
  }
  const guide = pages.get("/writ/exchange/");
  assert.equal(guide.match(/<input /g).length, 3);
  assert.match(guide, /id="package-file" type="file"/);
  assert.match(guide, /id="workspace" hidden/);
  for (const html of pages.values()) {
    assert.doesNotMatch(html, /<form\b|<script(?! src=)|<iframe\b/);
    for (const [, src] of html.matchAll(/\bsrc="([^"]+)"/g)) assert.ok(src.startsWith("/writ/"));
  }
  for (const script of ["market.js", "site.js"]) {
    const source = await worker.fetch(new Request(origin + "/writ/" + script)).text();
    assert.doesNotMatch(source, /\b(fetch|WebSocket|sendBeacon|localStorage|sessionStorage|XMLHttpRequest|innerHTML|eval)\b/);
  }
});

test("the three downloads serve unchanged bytes, filenames and validators", async () => {
  for (const [name, digest] of [
    ["operator-summary.tsv", "86528d64292715e76466338d4157c70531e0c527ea9e27710e0b981516ab16be"],
    ["operator-summary.writ", "53084417eccc4e1d637de88dc0ae70f45ec94f8551a4243fadde11d76798ccab"],
    ["checksums.ndjson", "ce61d46cc1112f8eed34f34913b4f4010b8d88b3b238bdbc20a98123f1a4749b"],
  ]) {
    const url = origin + "/writ/samples/" + name;
    const file = await readFile(new URL("./examples/" + name, import.meta.url));
    assert.equal(createHash("sha256").update(file).digest("hex"), digest);
    for (const [options, status] of [[{}, 200], [{method: "HEAD"}, 200],
      [{ headers: { "if-none-match": '"' + digest + '"' } }, 304]]) {
      const response = worker.fetch(new Request(url, options));
      assert.equal(response.status, status);
      assert.equal(response.headers.get("content-disposition"), 'attachment; filename="' + name + '"');
      assert.match(response.headers.get("cache-control"), /no-transform/);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (status === 200 && !options.method) assert.deepEqual(bytes, file);
      else assert.equal(bytes.length, 0);
    }
    for (const path of ["/writ/", "/writ/exchange/"]) {
      assert.ok(pages.get(path).includes('href="/writ/samples/' + name + '" download'));
    }
  }
});

test("each file, feed entry and signature matches the sample key and release checksums", async () => {
  const home = pages.get("/writ/");
  const guide = pages.get("/writ/exchange/");
  const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const read = (path) => readFile(new URL("./examples/" + path, import.meta.url), "utf8");
  const report = await read("operator-summary.tsv");
  const receipt = await read("operator-summary.writ");
  const history = await read("checksums.ndjson");
  const samples = history.trimEnd().split("\n").map((line) => {
    const { base64, attestation, sha256, size } = JSON.parse(line);
    const data = Buffer.from(base64, "base64").toString();
    assert.equal(sha(data), sha256);
    assert.equal(Buffer.byteLength(data), size);
    return [data, attestation];
  });
  assert.equal(samples.length, 2);
  const kit = "428a97d3d69666a8ad96abef7154436b688b0e0f618d2104a48292af99bf0253";
  assert.equal(samples[0][0], kit + "  writ-exchange-pilot-linux-x64.tar.gz");
  assert.equal(samples[1][0], "94185be5bdfcd6c4af7ebaa23236a8aaf6409571d8cac6535795ea5e68c611e7  Writ-Exchange-Field-Guide.pdf");
  assert.equal(guide.split(kit).length, 3);
  const issuer = "766a7da5cb3de3c0c485a32f6922abcae885c5f98137e1000d23f58e37054b49";
  assert.ok(home.includes('data-issuer="' + issuer + '"'));
  assert.ok(guide.includes("issuer=" + issuer));
  for (const [payload, attestation] of [[report, receipt], ...samples]) {
    const encode = (value) => Buffer.from(value).toString("base64");
    assert.ok(home.includes(`data-bytes="${encode(payload)}" data-receipt="${encode(attestation)}"`));
    const [, body, raw, signature] = attestation.match(/^([\s\S]*\n)Ed25519\t([a-f0-9]{64})\t([a-f0-9]{128})\n$/);
    const bytes = Buffer.from(raw, "hex");
    assert.equal(sha(bytes), issuer);
    assert.ok(body.includes(`\nIssuer\t${issuer}\n`));
    const key = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: bytes.toString("base64url") },
      format: "jwk",
    });
    const valid = (value) => verify(null, Buffer.from(value), key, Buffer.from(signature, "hex"));
    assert.ok(valid(body));
    assert.ok(body.endsWith(`\nArtifact\t${Buffer.byteLength(payload)}\t${sha(payload)}\n`));
    assert.equal(valid(body.replace(sha(payload), sha(payload + " "))), false);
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
