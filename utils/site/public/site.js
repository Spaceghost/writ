// With scripting disabled, all navigation links remain in the document flow.
const menu = document.getElementById("menu");
const primary = document.getElementById("primary");
function expandMenu(open) {
  menu.setAttribute("aria-expanded", String(open));
}
menu.hidden = false;
menu.addEventListener("click", () => expandMenu(menu.getAttribute("aria-expanded") !== "true"));
primary.addEventListener("click", () => expandMenu(false));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && menu.getAttribute("aria-expanded") === "true") {
    expandMenu(false);
    menu.focus();
  }
});

// Without scripting, the policy page shows all three outcomes and commands stay selectable.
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
  function choiceAtHash() {
    return buttons.find((button) => "#" + button.getAttribute("aria-controls") === location.hash);
  }
  for (const button of buttons) button.addEventListener("click", () => select(button));
  select(choiceAtHash() || buttons[0]);
  choices.hidden = false;
  window.addEventListener("hashchange", () => {
    const target = choiceAtHash();
    if (target) select(target);
  });
}

for (const block of document.querySelectorAll(".command")) {
  const copy = block.querySelector("button");
  if (!navigator.clipboard?.writeText || !copy) continue;
  copy.hidden = false;
  copy.addEventListener("click", async () => {
    const status = block.querySelector("[role=status]");
    try {
      await navigator.clipboard.writeText(block.querySelector("code").textContent);
      status.textContent = "Copied to clipboard.";
    } catch {
      status.textContent = "Select the command text and copy it manually.";
    }
  });
}
