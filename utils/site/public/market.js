// A reader for three prewritten stories. Each step, outcome and price lives in
// the HTML so all three stories can also be read without JavaScript.
const stories = [...document.querySelectorAll(".trade")];
const links = [...document.querySelectorAll(".switch a")];
const pins = [...document.querySelectorAll("[data-pin]")];
const market = document.getElementById("market");
let pausePlayback = () => {};

function choose(id) {
  pausePlayback();
  if (!stories.some((story) => story.id === id)) return;
  for (const story of stories) story.hidden = story.id !== id;
  for (const link of [...links, ...pins]) {
    if (link.hash === "#" + id) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
}

for (const story of stories) {
  const steps = [...story.querySelectorAll(".narrative li")];
  const cue = story.querySelector(".cue");
  const button = cue.querySelector("button");
  const next = cue.querySelector("a");
  const scenes = [...story.querySelectorAll(".artifact > div")]
    .map((section) => [...section.querySelectorAll("[data-scene]")])
    .filter((frames) => frames.length);
  const status = document.createElement("span");
  status.className = "sr-only";
  status.setAttribute("role", "status");
  status.setAttribute("aria-atomic", "true");
  cue.append(status);

  function show(index) {
    story.dataset.step = index;
    for (const series of [steps, ...scenes]) {
      series.forEach((step, number) => (step.hidden = number !== index));
    }
    button.textContent = steps[index].dataset.action || "Start over";
    next.hidden = index !== steps.length - 1;
    if (!cue.hidden) status.textContent = steps[index].textContent;
  }

  const play = cue.querySelector(".play");
  if (play) {
    let timer;
    const stop = () => {
      clearTimeout(timer);
      timer = undefined;
      play.removeAttribute("data-running");
      play.textContent = "Play feed";
    };
    function advance() {
      const frame = (Number(story.dataset.step) + 1) % steps.length;
      show(frame);
      if (frame === steps.length - 1) stop();
      else timer = setTimeout(advance, 3900);
    }
    play.hidden = false;
    play.addEventListener("click", () => {
      if (timer) return stop();
      if (Number(story.dataset.step) === steps.length - 1) show(0);
      play.textContent = "Pause";
      play.setAttribute("data-running", "");
      advance();
    });
    button.addEventListener("click", stop);
    document.addEventListener("visibilitychange", stop);
    pausePlayback = stop;
  }
  show(0);
  cue.hidden = false;
  button.addEventListener("click", () => show((Number(story.dataset.step) + 1) % steps.length));
}

// Reveal fragment targets before native scrolling. Leave modified clicks and
// new tabs alone. Switching cases in place keeps the switch under the pointer.
choose(stories.find((story) => story.id === location.hash.slice(1))?.id ?? stories[0].id);
window.addEventListener("hashchange", () => choose(location.hash.slice(1)));
for (const link of [...pins, ...links, ...market.querySelectorAll(".cue a")]) {
  link.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.button) return;
    choose(link.hash.slice(1));
    if (links.includes(link)) {
      event.preventDefault();
      history.replaceState(null, "", link.hash);
    }
  });
}

// Cryptographic illustration for the three fixed public samples bundled with this
// page. There is no input for other evidence and this check grants no rights.
const text = new TextEncoder();
async function hash(bytes) {
  const result = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(result)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function sampleSignature(element) {
  const raw = atob(element.dataset.receipt);
  const body = raw.slice(0, raw.lastIndexOf("Ed25519\t"));
  const [, encoded, signature] = raw.slice(body.length).trim().split("\t");
  const expected = body.match(/^Artifact\t\d+\t([0-9a-f]{64})$/m)[1];
  const issuer = "95ae1090754b2f88c4ec16902fe0d6bbec43aa3199094b08ae87f85bf7744e9d";
  const hexBytes = (value) => Uint8Array.from(value.match(/../g), (byte) => parseInt(byte, 16));
  const bytes = hexBytes(encoded);
  if ((await hash(bytes)) !== issuer || !body.includes("\nIssuer\t" + issuer + "\n")) {
    throw new Error("Unexpected sample key");
  }
  try {
    const key = await crypto.subtle.importKey("raw", bytes, "Ed25519", false, ["verify"]);
    if (!(await crypto.subtle.verify("Ed25519", key, hexBytes(signature), text.encode(body)))) {
      throw new Error("Invalid sample signature");
    }
    return { expected, signed: true };
  } catch (error) {
    if (error.name !== "NotSupportedError") throw error;
    return { expected, signed: false };
  }
}

async function receiptExample() {
  const ticket = document.querySelector(".ticket");
  const verdict = ticket.querySelector(".verdict");
  const note = document.getElementById("signature");
  const { expected, signed } = await sampleSignature(ticket);
  note.textContent = signed
    ? "The Ed25519 signature matches the sample key. The key’s fingerprint matches the one in the published kit."
    : "This browser can compare file hashes only. Use the pilot kit to verify the signature.";
  const digit = document.getElementById("capacity");
  const button = document.getElementById("change-byte");
  const payload = document.getElementById("sample-bytes");
  document.getElementById("file-hash").textContent = expected;
  async function compare() {
    const actual = await hash(text.encode(payload.textContent));
    const match = actual === expected;
    document.getElementById("shown-hash").textContent = actual;
    ticket.classList.toggle("changed", !match);
    verdict.textContent = match
      ? signed ? "File matches · Signature verified" : "File matches · Signature unchecked"
      : signed ? "File changed · Receipt signature valid" : "File changed · Signature unchecked";
  }
  await compare();
  document.getElementById("hashes").hidden = false;
  document.getElementById("experiment").hidden = false;
  button.hidden = false;
  button.addEventListener("click", async () => {
    const original = digit.textContent === "10";
    digit.textContent = original ? "11" : "10";
    button.textContent = original ? "Restore original" : "Change one digit";
    try {
      await compare();
    } catch {
      verdict.textContent = "Check unavailable. Use the offline instructions.";
    }
  });
}
receiptExample().catch(() => {
  document.querySelector(".verdict").textContent = "Could not verify the sample. Use the offline instructions.";
});
for (const line of document.querySelectorAll(".history li")) {
  const result = line.querySelector("span");
  sampleSignature(line).then(async ({ expected, signed }) => {
    const actual = await hash(text.encode(line.querySelector("code").textContent));
    if (expected !== actual) throw new Error("Changed sample");
    result.textContent = signed ? "Data matches · Signature verified" : "Data matches · Signature unchecked";
  }).catch(() => {
    result.textContent = "Could not verify this reading. Check it offline.";
  });
}
