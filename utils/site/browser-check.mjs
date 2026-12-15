// Browser smoke test for either an isolated Worker preview or the public guide.
// WRIT_PW may point to a Playwright installation outside the source tree.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
const engine = process.env.WRIT_ENGINE || "chromium";
const playwright = await import(process.env.WRIT_PW || "playwright");
const base = new URL(process.argv[2] || "http://127.0.0.1:4173/writ/");
const local = base.hostname === "127.0.0.1";
assert.ok(local || base.href === "https://spacegho.st/writ/");
const browser = await playwright[engine].launch({
  executablePath: engine === "chromium" ? process.env.WRIT_CHROME : undefined,
});
const pages = ["", "exchange/", "desktop/", "policy/", "help/", "evidence/", "folder-sync/"];
const widths = [320, 390, 768, 800, 1024, 1440];
const errors = [];
const requests = [];
const network = [];
const passed = [];
const scriptFree = new WeakSet();
const siteURL = (part) => new URL(part || "./", base).href;

async function tab(javaScriptEnabled = true) {
  const page = await browser.newPage({
    javaScriptEnabled,
    reducedMotion: "reduce",
    viewport: { width: 1440, height: 900 },
  });
  if (!javaScriptEnabled) scriptFree.add(page);
  page.setDefaultTimeout(35000);
  page.setDefaultNavigationTimeout(60000);
  page.on("pageerror", (error) => errors.push(error.message.slice(0, 140)));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === base.origin && url.pathname.startsWith(base.pathname)) {
      requests.push(url.pathname);
      if (request.method() !== "GET") errors.push("Unexpected method " + request.method());
    } else {
      network.push(url.pathname);
    }
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const error = message.text().slice(0, 180);
    errors.push(error);
  });
  return page;
}

async function open(page, part) {
  const response = await page.goto(siteURL(part), { waitUntil: "load" });
  // Firefox and WebKit expose a revalidated navigation as a 304.
  assert.ok([200, 304].includes(response.status()), part + " " + response.status());
  assert.equal(page.url(), siteURL(part));
  assert.match(response.headers()["content-security-policy"], /default-src 'none'; script-src 'self'/);
  assert.equal(await page.locator("h1").count(), 1);
  // A script-free Firefox realm cannot settle a document.fonts promise.
  if (scriptFree.has(page)) await page.waitForLoadState("networkidle");
  else await page.evaluate(() => document.fonts.ready);
}

async function fit(page, width) {
  await page.setViewportSize({ width, height: width > 500 ? 900 : 844 });
  if (!scriptFree.has(page)) await page.evaluate(() => document.fonts.ready);
  const problem = await page.evaluate(() => {
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth + 1) return "horizontal overflow";
    const small = [...document.images].find((image) => image.loading !== "lazy" && !image.naturalWidth);
    if (small) return small.getAttribute("src");
    const bad = [...document.querySelectorAll("button, a, pre, summary")].find((el) =>
      el.clientWidth && el.scrollWidth > el.clientWidth + 2);
    if (bad) return bad.outerHTML.slice(0, 150);
  });
  assert.ok(!problem, `${page.url()} ${width}px ${problem}`);
}
const txt = async (page, selector) => (await page.locator(selector).innerText()).trim();
async function available(page, selector) {
  await page.locator(selector).waitFor({ state: "visible" });
}

async function checkDownload(page, name, digest) {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.locator('a[download][href$="/' + name + '"]').first().click(),
  ]);
  assert.equal(file.suggestedFilename(), name);
  const hash = createHash("sha256");
  for await (const chunk of await file.createReadStream()) hash.update(chunk);
  assert.equal(hash.digest("hex"), digest);
  await file.delete();
}

async function goThrough(page) {
  await open(page, "");
  await page.locator(".record[data-checked]").first().waitFor();
  await page.locator(".sample-file img").scrollIntoViewIfNeeded();
  await page.locator(".sample-file img").evaluate((image) => image.decode());
  await page.evaluate(() => scrollTo(0, 0));
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), "auto");
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  assert.equal(await page.locator("#market figure:visible").count(), 1);
  const before = requests.length;
  for (const panel of ["provenance", "sale-receipt", "terms"]) {
    const target = "#" + panel;
    const link = page.locator('.sale-nav a[href="' + target + '"]');
    await link.focus();
    await page.keyboard.press("Enter");
    await available(page, target);
    assert.equal(new URL(page.url()).hash, target);
    assert.equal(await page.getAttribute(".sale-nav a[aria-current]", "href"), target);
    assert.equal(await page.locator(".sale-panel:visible").count(), 1);
    assert.ok(await link.evaluate((element) => element === document.activeElement));
    for (const width of widths) await fit(page, width);
  }
  passed.push("sale permissions, provenance and receipt by keyboard");
  for (const id of ["file-sale", "purchase", "bounty", "live-feed"]) {
    const target = "#" + id;
    const link = page.locator('.screen-nav a[href="' + target + '"]');
    await link.focus();
    await page.keyboard.press("Enter");
    await available(page, target);
    assert.equal(new URL(page.url()).hash, target);
    assert.equal(await page.getAttribute(".screen-nav a[aria-current]", "href"), target);
    assert.equal(await page.locator("#market figure:visible").count(), 1);
    for (const width of [320, 390, 800, 1024, 1440]) {
      await fit(page, width);
      const fits = await page.locator(target + " img").evaluate((image) => {
        const box = image.getBoundingClientRect();
        const outer = image.parentElement.getBoundingClientRect();
        return box.top >= outer.top - 1 && box.bottom <= outer.bottom + 1;
      });
      assert.ok(fits, id + " image fits at " + width);
    }
    const preview = page.locator(target + " .screen");
    await preview.focus();
    await page.keyboard.press("Enter");
    await available(page, "dialog[open] img");
    await fit(page, 320);
    await page.keyboard.press("Escape");
    await page.locator("dialog").waitFor({ state: "detached" });
    assert.ok(await preview.evaluate((element) => element === document.activeElement));
    passed.push(id + " screenshot, zoom and keyboard return");
  }
  await page.waitForFunction(() => document.querySelectorAll(".record[data-checked]").length === 3);
  const results = await page.locator(".verification").allTextContents();
  const expected = await page.evaluate(async () => {
    try {
      await crypto.subtle.importKey("raw", new Uint8Array(32), "Ed25519", false, ["verify"]);
      return "Signature verified";
    } catch {
      return "Hash matches";
    }
  });
  assert.deepEqual(results, [expected, expected, expected]);
  await available(page, ".sale-foot[data-checked]");
  const signed = expected === "Signature verified";
  assert.equal(await page.getAttribute(".sale-foot", "data-checked"), signed ? "signed" : "hash");
  const saleResult = await txt(page, ".sale-check");
  assert.equal(saleResult, signed ? "Sample signature verified" : "File hash matches");
  for (const outcome of ["allowed", "blocked"]) {
    const result = page.locator(".result." + outcome);
    await result.locator("..").locator("summary").click();
    assert.ok(await result.isVisible());
  }
  assert.equal(requests.length, before, "No extra requests when using the screenshot gallery");
  passed.push("four delivery records, sample copy, no extra requests");

  for (const [name, digest] of [
    ["download-sizes.csv", "c9defa145892c28040296b02661b381d611c93d4f7f7977588a0baf2b8936239"],
    ["download-sizes.writ", "aeec094f2e61e2981c61ff7ee3e9c8ccf3fec51657dc2bedc09583d4c727e724"],
    ["operator-summary.tsv", "86528d64292715e76466338d4157c70531e0c527ea9e27710e0b981516ab16be"],
    ["operator-summary.writ", "53084417eccc4e1d637de88dc0ae70f45ec94f8551a4243fadde11d76798ccab"],
    ["checksums.ndjson", "ce61d46cc1112f8eed34f34913b4f4010b8d88b3b238bdbc20a98123f1a4749b"],
  ]) {
    await checkDownload(page, name, digest);
  }
  passed.push("five homepage downloads with exact filenames and SHA-256 hashes");
  await page.locator("#menu").click();
  await available(page, "#primary");
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#primary").isVisible(), false);
  assert.ok(await page.locator("#menu").evaluate((element) => element === document.activeElement));
  await page.locator("#menu").click();
  await page.locator("#primary a").first().click();
  await available(page, ".manual-title");
  passed.push("mobile navigation");
  return [saleResult, ...results];
}

async function guideChecks(page) {
  await page.locator("#roles details summary").first().click();
  for (const shot of ["#roles", "#sell", "#feeds"]) {
    const link = page.locator(shot + " .expand-shot");
    await link.scrollIntoViewIfNeeded();
    await link.locator("img").evaluate((image) => image.decode());
    await link.click();
    await available(page, "dialog[open] img");
    await page.locator("dialog button").click();
    await page.locator("dialog").waitFor({ state: "detached" });
  }
  assert.match(await txt(page, "#sale-check code"), /--item download-sizes\.csv --issuer [a-f0-9]{64}$/);
  await available(page, "#workspace");
  const before = requests.length;
  const url = page.url();
  const members = page.locator("#members");
  const folder = page.locator("#folder");
  assert.equal(await txt(page, "#launch code"),
    `./writ-exchange-linux-x64/writ-exchange --data "$HOME/writ-pilot" --members 'Publisher,Analyst'`);
  for (const value of ["one", "One, One", "a,b,c,d,e,f,g,h,i", "First, ", "A,B'$(bad)", "a," + "b".repeat(25)]) {
    await members.fill(value);
    assert.equal(await page.getAttribute("#members", "aria-invalid"), "true");
    assert.ok(!(await page.locator("#launch").isVisible()));
    assert.equal(await page.textContent("#launch code"), "");
  }
  await members.fill("First Member, Second");
  for (const value of ["", "..", "../elsewhere", "$(example)", "x\";test", "space name"]) {
    await folder.fill(value);
    assert.ok(!(await page.locator("#launch").isVisible()));
    assert.equal(await page.textContent("#resume code"), "");
  }
  await folder.fill("data-group.2");
  const command = './writ-exchange-linux-x64/writ-exchange --data "$HOME/data-group.2"';
  assert.equal(await txt(page, "#launch code"), command + " --members 'First Member,Second'");
  assert.equal(await page.textContent("#resume code"), command);
  await members.fill("A,B,C,D,E,F,G,H");
  await available(page, "#launch");
  const picker = page.locator("#package-file");
  await picker.setInputFiles({ name: "writ-exchange-pilot-linux-x64.tar.gz",
    mimeType: "application/gzip", buffer: Buffer.from("wrong download") });
  await available(page, '#package-result[data-result="error"]');
  await picker.setInputFiles([]);
  assert.equal(await page.textContent("#package-result"), "");
  assert.equal(requests.length, before);
  assert.equal(page.url(), url);
  passed.push("custom launch and restart commands, invalid inputs, eight members, local archive rejection, no upload");
}

async function compareCSV(page, bytes) {
  const before = requests.length;
  const picker = page.locator("#csv-file");
  const changed = Buffer.from(bytes);
  const offset = changed.indexOf("49454768");
  assert.ok(offset >= 0);
  changed.write("5", offset);
  assert.notDeepEqual(changed, bytes);
  for (const [buffer, state] of [[bytes, "match"], [changed, "error"], [bytes, "match"],
    [bytes.subarray(1), "error"]]) {
    await picker.setInputFiles({ name: "renamed.csv", mimeType: "text/csv", buffer });
    await available(page, '#csv-result[data-result="' + state + '"]');
  }
  await picker.setInputFiles([]);
  assert.equal(await page.textContent("#csv-result"), "");
  assert.equal(requests.length, before);
  passed.push("local CSV comparison recognizes identical bytes, changed digit and different size without upload");
}

async function clipboard(page, deny) {
  await page.evaluate((reject) => {
    Object.defineProperty(navigator, "clipboard", {
      value: { async writeText(value) {
        if (reject) throw new Error("Denied for test");
        window.copied = value;
      } },
      configurable: true,
    });
  }, deny);
  const first = page.locator(".command").first();
  await first.locator("button").click();
  const message = await first.locator("[role=status]").textContent();
  assert.match(message, deny ? /manually/ : /Copied/);
  if (!deny) assert.equal(await page.evaluate(() => window.copied), await first.locator("code").textContent());
}

try {
  const page = await tab();
  const verification = await goThrough(page);
  let csv;
  for (const path of pages) {
    await open(page, path);
    if (!path) csv = Buffer.from(await page.getAttribute(".sale-foot", "data-bytes"), "base64");
    for (const width of widths) await fit(page, width);
    if (path === "exchange/") await guideChecks(page);
    if (path === "policy/") await page.locator("details:has(.command) summary").click();
    if (path === "exchange/" || path === "policy/") {
      await clipboard(page, false);
      await clipboard(page, true);
    }
    if (path === "policy/") {
      await compareCSV(page, csv);
      await checkDownload(page, "drive-versions.json", "9d079df2623be2ef9c612bff192fa8fd9fbed277d338ab77b27d11da82298d7b");
      passed.push("Drive catalog extract with exact filename and hash");
      for (const panel of ["public", "revoked", "internal"]) {
        await page.locator(`button[aria-controls="${panel}"]`).click();
        await available(page, "#" + panel);
        assert.equal(await page.locator(".scenario:visible").count(), 1);
      }
    }
  }
  passed.push("seven pages at six sizes", "command copy and denial", "three Drive policy outcomes");
  for (const hash of ["#terms", "#provenance", "#sale-receipt"]) {
    // Load a fresh document for each direct link. Same-page fragment jumps
    // keep the existing document and have no HTTP response to inspect.
    await page.goto("about:blank");
    await open(page, hash);
    await available(page, hash);
    assert.equal(await page.getAttribute(".sale-nav a[aria-current]", "href"), hash);
    assert.equal(await page.locator(".sale-panel:visible").count(), 1);
  }
  await page.locator('#sale-receipt a[href$="#verify"]').click();
  await available(page, "#sale-check");
  assert.equal(page.url(), siteURL("exchange/#verify"));
  passed.push("direct sale links and offline receipt instructions");
  await open(page, "#live-feed");
  await available(page, "#live-feed");
  assert.equal(await page.getAttribute(".screen-nav a[aria-current]", "href"), "#live-feed");
  assert.equal(await page.locator("#market figure:visible").count(), 1);
  passed.push("feed deep link");
  await page.close();

  const plain = await tab(false);
  await open(plain, "");
  assert.equal(await plain.locator("#market figure:visible").count(), 4);
  assert.equal(await plain.locator(".sale-panel:visible").count(), 3);
  assert.equal(await plain.locator(".exports a:visible").count(), 5);
  for (const outcome of ["allowed", "blocked"]) {
    const result = plain.locator(".result." + outcome);
    await result.locator("..").locator("summary").click();
    assert.ok(await result.isVisible());
  }
  for (const path of pages) {
    await open(plain, path);
    await fit(plain, 320);
    await available(plain, "#primary");
    if (path === "exchange/") {
      await available(plain, "#launch code");
      await available(plain, ".terminal-check code");
      assert.equal(await plain.locator("input:visible").count(), 0);
    }
    assert.equal(await plain.locator("button:visible").count(), 0);
  }
  await open(plain, "policy/#public");
  assert.equal(await plain.locator(".scenario:visible").count(), 3);
  assert.equal(await plain.locator("#csv-file").isVisible(), false);
  await available(plain, "#compare a[href$='#verify']");
  await plain.close();
  passed.push("script-free content, menus, choices and narrow layouts");

  assert.deepEqual(errors, []);
  assert.deepEqual(network, []);
  console.log(JSON.stringify({
    site: base.href, engine, version: browser.version(), widths, pages, passed, verification,
    errors, otherRequestPaths: [...new Set(network)],
  }, null, 2));
} finally {
  await browser.close();
}
