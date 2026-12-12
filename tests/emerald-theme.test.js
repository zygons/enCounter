const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("Emerald Grove is a selectable persisted UI theme", () => {
  const html = read("programs/app/index.html");
  const config = read("programs/app/js/core/config.js");
  const bootstrap = read("programs/app/js/theme-bootstrap.js");
  assert.match(html, /value="emerald"/);
  assert.match(html, />Emerald Grove</);
  assert.match(html, /css\/theme-emerald\.css/);
  assert.match(config, /"original", "scifi", "fantasy", "emerald"/);
  assert.match(config, /"theme-emerald"/);
  assert.match(bootstrap, /"original", "scifi", "fantasy", "emerald"/);
});

test("Emerald Grove uses the chosen forest, moss, parchment, and gold palette", () => {
  const css = read("programs/app/css/theme-emerald.css");
  assert.match(css, /body\.theme-emerald\s*\{/);
  assert.match(css, /--bg:\s*#091e0c/);
  assert.match(css, /--panel:\s*#0d2812/);
  assert.match(css, /--panel2:\s*#123318/);
  assert.match(css, /--line:\s*#8c6e2c/);
  assert.match(css, /--text:\s*#deded7/);
  assert.match(css, /--accent:\s*#a5d45e/);
  assert.match(css, /--emerald-amber:\s*#cda25a/);
});

test("Emerald Grove covers Run, Prepare, Soundscape, and Player Display surfaces", () => {
  const css = read("programs/app/css/theme-emerald.css");
  const required = [
    ".run-command-strip",
    ".encounter-roster-panel",
    ".current-turn-focus-panel",
    ".dm-workspace-shell",
    "#soundscapeSection .soundscape-status",
    ".combat-event-sound-card",
    ".player-display-privacy-overlay",
    ".initiative-card.current",
    '.player-body[data-display-mode="scene"] .scene-theme-frame',
    '.player-body[data-display-mode="combat"] .player-shell',
  ];
  for (const selector of required) {
    assert.ok(css.includes(`body.theme-emerald ${selector}`) || css.includes(`body.theme-emerald${selector}`), `missing Emerald selector: ${selector}`);
  }
});

test("theme picker presents four responsive theme cards including Emerald Grove", () => {
  const css = read("programs/app/css/theme-system.css");
  assert.match(css, /repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(css, /ui-theme-card-emerald/);
  assert.match(css, /body\.theme-emerald \.theme-sidebar-brand/);
  assert.match(css, /@media \(max-width: 1400px\)/);
});



test("Emerald Grove mockup polish keeps tactical surfaces dark with gold frames and moss highlights", () => {
  const css = read("programs/app/css/theme-emerald.css");
  assert.match(css, /--emerald-mockup-deep:\s*#091e0c/);
  assert.match(css, /--emerald-mockup-lime:\s*#a5d45e/);
  assert.match(css, /--emerald-mockup-gold:\s*#cda25a/);
  assert.match(css, /\.current-turn-focus-body[\s\S]*background:[\s\S]*rgba\(15, 57, 24/);
  assert.match(css, /\.sci-fi-sidebar-brand::before[\s\S]*content:\s*"enCounter"/);
  assert.match(css, /\.combatant-card\.combatant-row\.current[\s\S]*var\(--emerald-mockup-lime\)/);
});

test("Player Display loads the Emerald Grove layer before runtime theme changes", () => {
  const html = read("programs/app/display.html");
  assert.match(html, /css\/theme-emerald\.css\?v=alpha3-3-3-emerald3/);
});


test("Emerald Player Display cancels the DM sidebar grid and keeps full viewport geometry", () => {
  const css = read("programs/app/css/theme-emerald.css");
  assert.match(css, /body\.theme-emerald\.player-body\s*\{[\s\S]*?display:\s*block;/);
  assert.match(css, /body\.theme-emerald\.player-body\s*\{[\s\S]*?grid-template-columns:\s*none;/);
  assert.match(css, /body\.theme-emerald\.player-body\s*\{[\s\S]*?width:\s*100%;/);
  assert.match(css, /body\.theme-emerald\.player-body\s*\{[\s\S]*?height:\s*100vh;/);
  assert.match(css, /body\.theme-emerald\.player-body \.player-shell\s*\{[\s\S]*?width:\s*100%;/);
});
