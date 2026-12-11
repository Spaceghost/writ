// Each panel is a documented Bend example. Leave all outcomes readable without scripting.
const choices = document.querySelector("[data-policy-choices]");
if (choices) {
  const buttons = Array.from(choices.querySelectorAll("button[aria-controls]"));
  function select(active) {
    for (const button of buttons) {
      const selected = button === active;
      button.setAttribute("aria-pressed", String(selected));
      document.getElementById(button.getAttribute("aria-controls")).hidden = !selected;
    }
  }
  for (const button of buttons) button.addEventListener("click", () => select(button));
  select(buttons[0]);
  choices.hidden = false;
}

for (const block of document.querySelectorAll(".command")) {
  const copy = block.querySelector("button");
  if (!navigator.clipboard?.writeText || !copy) continue;
  copy.hidden = false;
  copy.addEventListener("click", async () => {
    const status = block.querySelector("[role=status]");
    try {
      await navigator.clipboard.writeText(block.querySelector("code").textContent);
      status.textContent = "Commands copied.";
    } catch {
      status.textContent = "Select the commands to copy them manually.";
    }
  });
}
