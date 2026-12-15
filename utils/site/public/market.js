// The panels are unmodified screenshots. Every caption and image link is
// usable without JavaScript. No click here creates an Exchange operation.
const gallery = document.getElementById("market");
if (gallery) {
  const nav = gallery.querySelector(".screen-nav");
  const links = [...nav.querySelectorAll("a")];
  function showScreen(hash) {
    const active = links.find((link) => link.hash === hash) || links[0];
    for (const link of links) {
      document.getElementById(link.hash.slice(1)).hidden = active !== link;
      if (active === link) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
  }
  showScreen(location.hash);
  nav.hidden = false;
  window.addEventListener("hashchange", () => showScreen(location.hash));
  for (const link of links) {
    link.addEventListener("click", (event) => {
      if (modified(event)) return;
      event.preventDefault();
      showScreen(link.hash);
      history.replaceState(null, "", link.hash);
    });
  }
}

function modified(event) {
  return event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;
}

for (const link of document.querySelectorAll(".screen, .expand-shot")) {
  if (!window.HTMLDialogElement) break;
  link.addEventListener("click", (event) => {
    if (modified(event)) return;
    event.preventDefault();
    const dialog = document.createElement("dialog");
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "Close";
    close.addEventListener("click", () => dialog.close());
    const image = link.querySelector("img").cloneNode();
    image.loading = "eager";
    dialog.setAttribute("aria-label", "Exchange screenshot");
    dialog.append(close, image);
    document.body.append(dialog);
    dialog.addEventListener("click", (click) => {
      if (click.target === dialog) dialog.close();
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
      link.focus({ preventScroll: true });
    });
    dialog.showModal();
  });
}

async function sha256(bytes) {
  const result = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(result)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Check only the three public, fixed records built into the page. Their
// fingerprint travels with the records. Use the released checker and a
// separately confirmed fingerprint for independent verification.
async function checkRecord(record, issuer) {
  const payload = Uint8Array.from(atob(record.dataset.bytes), (c) => c.charCodeAt(0));
  const raw = atob(record.dataset.receipt);
  const [, body, encoded, signature] = raw.match(/^([\s\S]*\n)Ed25519\t([a-f0-9]{64})\t([a-f0-9]{128})\n$/);
  const fromHex = (value) => Uint8Array.from(value.match(/../g), (byte) => parseInt(byte, 16));
  const bytes = fromHex(encoded);
  const hash = await sha256(payload);
  if (!body.endsWith(`\nArtifact\t${payload.length}\t${hash}\n`) ||
      (await sha256(bytes)) !== issuer || !body.includes("\nIssuer\t" + issuer + "\n")) {
    throw new Error("Unexpected content or key");
  }
  try {
    const key = await crypto.subtle.importKey("raw", bytes, "Ed25519", false, ["verify"]);
    if (!(await crypto.subtle.verify("Ed25519", key, fromHex(signature), new TextEncoder().encode(body)))) {
      throw new Error("Invalid sample signature");
    }
    return "signed";
  } catch (error) {
    if (error.name !== "NotSupportedError") throw error;
    return "hash";
  }
}
const box = document.querySelector(".records-box");
if (box && window.crypto?.subtle) {
  const states = { signed: "Signature verified", hash: "Hash matches", failed: "Check failed" };
  Promise.all([...box.querySelectorAll(".record")].map(async (record) => {
    const result = await checkRecord(record, box.dataset.issuer).catch(() => "failed");
    record.dataset.checked = result;
    record.querySelector(".verification").textContent = states[result];
    return result;
  })).then((checks) => {
    box.querySelector(".record-note").textContent = checks.includes("failed")
      ? "A check failed. Verify the original exports offline."
      : checks.includes("hash")
        ? "This browser checked the hashes only. Check the signatures offline."
        : "Your browser checked each delivery against the sample key included on this page.";
  });
}

// A bounded comparison against the published Linux archive. Nothing is
// uploaded. A previous asynchronous read cannot replace a newer verdict.
const packagePicker = document.getElementById("package-file");
if (packagePicker && window.crypto?.subtle) {
  const result = document.getElementById("package-result");
  const panel = document.getElementById("package-check");
  let revision = 0;
  panel.hidden = false;
  packagePicker.addEventListener("change", async () => {
    const current = ++revision;
    const file = packagePicker.files[0];
    function report(state, message) {
      if (revision !== current) return;
      result.dataset.result = state;
      result.textContent = message;
    }
    if (!file) return report("", "");
    const mismatch = "This file does not match the Linux kit. Check the version before extracting.";
    if (file.size !== Number(panel.dataset.size)) return report("error", mismatch);
    report("pending", "Checking SHA-256…");
    try {
      const digest = await sha256(await file.arrayBuffer());
      if (digest === panel.dataset.sha256) report("match", "SHA-256 matches the published Linux kit.");
      else report("error", mismatch);
    } catch {
      report("error", "Could not read this file. Use the terminal check below.");
    }
  });
}

// This formats shell text, never runs it. Keep user input out of executable
// syntax, markup, storage and URLs. The app validates the actual workspace.
const setup = document.getElementById("workspace");
if (setup) {
  const roster = document.getElementById("members");
  const folder = document.getElementById("folder");
  const error = document.getElementById("input-error");
  const launch = document.getElementById("launch");
  const resume = document.getElementById("resume");
  function formatCommands() {
    const names = roster.value.split(",").map((item) => item.trim());
    const name = folder.value.trim();
    const pathOK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(name);
    const aliasesOK = names.length >= 2 && names.length <= 8 &&
      names.every((item) => /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,23}$/.test(item)) &&
      new Set(names).size === names.length;
    const valid = pathOK && aliasesOK;
    folder.setAttribute("aria-invalid", String(!pathOK));
    roster.setAttribute("aria-invalid", String(!aliasesOK));
    error.textContent = !pathOK ? "Start the folder name with a letter or number. Use up to 48 letters, numbers, dots, hyphens or underscores."
      : !aliasesOK ? "Enter 2–8 different aliases, separated by commas. Start each with a letter or number and use up to 24 letters, numbers, spaces, dots, hyphens or underscores." : "";
    const base = './writ-exchange-linux-x64/writ-exchange --data "$HOME/' + name + '"';
    for (const block of [launch, resume]) {
      block.hidden = !valid;
      block.querySelector("[role=status]").textContent = "";
      block.querySelector("code").textContent = valid
        ? base + (block === launch ? " --members '" + names.join(",") + "'" : "") : "";
    }
  }
  setup.hidden = false;
  setup.addEventListener("input", formatCommands);
  formatCommands();
}
