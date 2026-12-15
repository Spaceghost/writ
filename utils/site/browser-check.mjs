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
const widths = [320, 390, 768, 1024, 1440];
const errors = [];
const requests = [];
const network = [];
const passed = [];
const security = [];
const scriptFree = new WeakSet();
const siteURL = (part) => new URL(part || "./", base).href;

async function tab(javaScriptEnabled = true) {
  const page = await browser.newPage({
    javaScriptEnabled,
    reducedMotion: "reduce",
    viewport: { width: 1440, height: 900 },
  });
  if (!javaScriptEnabled) scriptFree.add(page);
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(30000);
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
    if (!local && /inline script|inline JavaScript|refused to execute.*inline/i.test(error)) {
      security.push("Inline script blocked");
    } else errors.push(error);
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
      el.clientWidth && el.scrollWidth > el.clientWidth + 2 && !el.classList.contains("pin"));
    if (bad) return bad.outerHTML.slice(0, 150);
  });
  assert.ok(!problem, `${page.url()} ${width}px ${problem}`);
}
const txt = async (page, selector) => (await page.locator(selector).innerText()).trim();
async function available(page, selector) {
  await page.locator(selector).waitFor({ state: "visible" });
}

async function goThrough(page) {
  await open(page, "");
  await available(page, "#change-byte");
  await page.locator(".sample-file img").scrollIntoViewIfNeeded();
  await page.locator(".sample-file img").evaluate((image) => image.decode());
  await page.evaluate(() => scrollTo(0, 0));
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), "auto");
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  assert.equal(await page.locator(".trade:visible").count(), 1);
  const before = requests.length;
  await page.locator(".overture .button").click();
  assert.equal(new URL(page.url()).hash, "#market");
  const scenarios = [
    ["file-sale", ["List for 12 credits", "Buy for 12 credits"], "Download CSV"],
    ["bounty", ["Reserve 20 credits", "Award 12 credits"], "8 credits"],
    ["live-feed", ["Follow for 2 updates", "Post reading 1", "Post reading 2", "Try a third reading"], "Still 8 credits"],
  ];
  for (const [id, actions, result] of scenarios) {
    const article = "#" + id;
    await available(page, article);
    assert.equal(await page.getAttribute(".switch a[aria-current]", "href"), article);
    const button = page.locator(article + " .cue .button");
    for (const [index, label] of actions.entries()) {
      assert.equal(await button.innerText(), label);
      await button.focus();
      await page.keyboard.press("Enter");
      assert.equal(await page.getAttribute(article, "data-step"), String(index + 1));
      assert.equal(await page.locator(article + " .narrative li:visible").count(), 1);
    }
    assert.ok((await txt(page, article + " .slip")).includes(result));
    await fit(page, 390);
    await fit(page, 1440);
    await page.locator(article + " .cue a").click();
    passed.push(id);
  }
  await available(page, "#change-byte");
  const verified = await txt(page, ".verdict");
  assert.match(verified, /^File matches · Signature (verified|unchecked)$/);
  const sha = (data) => createHash("sha256").update(data).digest("hex");
  const expected = "da04383583bee8be100a162957ff78364ec3a416fe738eebfb7ca510f648bc49";
  assert.equal(sha(await page.textContent("#sample-bytes")), expected);
  const change = page.locator("#change-byte");
  await change.click();
  await available(page, ".ticket.changed");
  assert.match(await txt(page, ".verdict"), /^File changed/);
  assert.equal(await txt(page, "#capacity"), "11");
  await page.locator(".ticket summary").click();
  assert.equal(await txt(page, "#file-hash"), expected);
  assert.equal(await txt(page, "#shown-hash"), sha(await page.textContent("#sample-bytes")));
  await fit(page, 320);
  await change.click();
  await available(page, ".ticket:not(.changed)");
  assert.equal(await txt(page, ".verdict"), verified);
  assert.equal(await txt(page, "#shown-hash"), expected);
  passed.push("signed file, edit and reset");

  await page.locator(".pin.pier").focus();
  await page.keyboard.press("Enter");
  await available(page, "#live-feed");
  await page.locator(".history summary").click();
  const readings = await page.locator(".history li span").allTextContents();
  assert.equal(readings.length, 2);
  for (const reading of readings) assert.ok(reading.startsWith("Data matches"));
  const play = page.locator("#live-feed .play");
  await play.click();
  assert.equal(await play.innerText(), "Pause");
  await play.click();
  assert.equal(await play.innerText(), "Play feed");
  await page.locator(".switch a").first().click();
  await available(page, "#file-sale");
  await page.locator("#file-sale .cue .button").click();
  assert.equal(await page.getAttribute("#file-sale", "data-step"), "0");
  await page.locator(".pin.request").click();
  await available(page, "#bounty");
  await page.locator(".pin.station").click();
  await available(page, "#file-sale");
  for (const outcome of ["allowed", "blocked"]) {
    const result = page.locator(".result." + outcome);
    await result.locator("..").locator("summary").click();
    assert.ok(await result.isVisible());
  }
  assert.equal(requests.length, before, "No additional site requests during examples");
  passed.push("pins, playback, readings, sample copy, no extra requests");
  await page.locator("#menu").click();
  await available(page, "#primary");
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#primary").isVisible(), false);
  assert.ok(await page.locator("#menu").evaluate((element) => element === document.activeElement));
  await page.locator("#menu").click();
  await page.locator("#primary a").first().click();
  await available(page, ".pilot-intro");
  passed.push("mobile navigation");
  return { verified, readings };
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
  for (const path of pages) {
    await open(page, path);
    for (const width of widths) await fit(page, width);
    if (path === "policy/") await page.locator("details:has(.command) summary").click();
    if (path === "exchange/" || path === "policy/") {
      await clipboard(page, false);
      await clipboard(page, true);
    }
    if (path === "policy/") {
      for (const panel of ["public", "revoked", "internal"]) {
        await page.locator(`button[aria-controls="${panel}"]`).click();
        await available(page, "#" + panel);
        assert.equal(await page.locator(".scenario:visible").count(), 1);
      }
    }
  }
  passed.push("seven pages at five sizes", "command copy and denial", "three Drive policy outcomes");
  await open(page, "#live-feed");
  await available(page, "#live-feed");
  await page.locator(".play").click();
  await page.locator('#live-feed[data-step="4"]').waitFor({timeout: 22000});
  assert.equal(await page.locator(".play").innerText(), "Play feed");
  assert.match(await txt(page, "#live-feed .slip"), /Still 8 credits/);
  passed.push("deep link and completed playback");
  await page.close();

  const plain = await tab(false);
  await open(plain, "");
  assert.equal(await plain.locator(".trade:visible").count(), 3);
  assert.equal(await plain.locator(".narrative li:visible").count(), 11);
  for (const outcome of ["allowed", "blocked"]) {
    const result = plain.locator(".result." + outcome);
    await result.locator("..").locator("summary").click();
    assert.ok(await result.isVisible());
  }
  for (const path of pages) {
    await open(plain, path);
    await fit(plain, 320);
    await available(plain, "#primary");
    assert.equal(await plain.locator("button:visible").count(), 0);
  }
  await open(plain, "policy/#public");
  assert.equal(await plain.locator(".scenario:visible").count(), 3);
  await plain.close();
  passed.push("script-free content, menus, choices and narrow layouts");

  assert.deepEqual(errors, []);
  if (local) assert.deepEqual(network, []);
  console.log(JSON.stringify({
    site: base.href, engine, version: browser.version(), widths, pages, passed, verification,
    errors, otherRequestPaths: [...new Set(network)], blockedInline: security.length,
  }, null, 2));
} finally {
  await browser.close();
}
