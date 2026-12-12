/*
 * Copyright (C) 2026 Zygons
 * SPDX-License-Identifier: MIT
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

function between(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `Missing start marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(end, -1, `Missing end marker: ${endMarker}`);
  return source.slice(start, end);
}

test("Run Add Combatant offers compact hide-on-add controls for Library and Quick Create", () => {
  const html = read("programs/app/index.html");
  assert.match(html, /id="libraryHiddenOnAdd"[^>]*type="checkbox"/);
  assert.match(html, /id="quickHiddenOnAdd"[^>]*type="checkbox"/);
  assert.ok((html.match(/Hide combatant when adding/g) || []).length >= 2);
});

test("Library combatants can be hidden at creation before the encounter is broadcast", () => {
  const combat = read("programs/app/js/modules/combat.js");
  const block = between(combat, "async addLibraryEntry", "async addCompendiumEntry");
  assert.match(block, /hidden\s*=\s*false/);
  assert.match(block, /hidden:\s*Boolean\(hidden\)/);
  assert.ok(block.indexOf("hidden: Boolean(hidden)") < block.indexOf("await this.save"));
});

test("Quick Create stores the requested hidden state before save", () => {
  const combat = read("programs/app/js/modules/combat.js");
  const block = between(combat, "async quickAdd", "getCurrentIndex()");
  assert.match(block, /quickHiddenOnAdd/);
  assert.match(block, /hidden:\s*Boolean\(/);
  assert.ok(block.indexOf("quickHiddenOnAdd") < block.indexOf('await this.save("quick combatant added")'));
});

test("Compendium preview offers Hide from Players and passes it into encounter creation", () => {
  const compendium = read("programs/app/js/modules/compendium.js");
  const preview = between(compendium, "renderPreview()", "async select(raw)");
  assert.match(preview, /compendiumHiddenOnAdd/);
  assert.match(preview, /Hide combatant when adding/);
  assert.match(preview, /this\.addToEncounter\(raw, \{ hidden: hideInput\.checked \}\)/);

  const add = between(compendium, "async addToEncounter", "bind() {");
  assert.match(add, /addLibraryEntry\(encounterEntry, initiative, hidden\)/);
  assert.match(add, /addCompendiumEntry\(entry, initiative, hidden\)/);
});

test("hide-on-add controls are disabled when Hidden Combatants module is unavailable", () => {
  const combat = read("programs/app/js/modules/combat.js");
  const compendium = read("programs/app/js/modules/compendium.js");
  assert.match(combat, /canHideNewCombatants\s*=\s*Boolean\(this\.modules\(\)\.hiddenCombatants\)/);
  assert.match(combat, /input\.disabled\s*=\s*!canHideNewCombatants/);
  assert.match(compendium, /hideInput\.disabled\s*=\s*!ENC\.combat\?\.modules\?\.\(\)\.hiddenCombatants/);
});

test("new hide-on-add controls have dedicated compact styling in every theme", () => {
  const css = read("programs/app/css/base.css");
  const fantasy = read("programs/app/css/theme-fantasy.css");
  const scifi = read("programs/app/css/theme-scifi.css");
  assert.match(css, /\.encounter-add-visibility-option\s*\{/);
  assert.match(css, /\.compendium-add-visibility-option\s*\{/);
  assert.match(css, /\.encounter-add-visibility-option input\s*\{[\s\S]*?width:\s*auto/);
  assert.match(css, /\.compendium-add-visibility-option input\s*\{[\s\S]*?width:\s*auto/);
  assert.match(fantasy, /body\.theme-fantasy \.encounter-add-visibility-option\s*\{[\s\S]*?border-color:\s*rgba\(215, 161, 63/);
  assert.match(fantasy, /body\.theme-fantasy \.encounter-add-visibility-option input[\s\S]*?appearance:\s*none/);
  assert.match(fantasy, /body\.theme-fantasy \.encounter-add-visibility-option input:checked[\s\S]*?background:\s*var\(--fantasy-cyan\)/);
  assert.match(fantasy, /body\.theme-fantasy \.compendium-add-visibility-option/);
  assert.match(scifi, /body\.theme-scifi \.encounter-add-visibility-option/);
  assert.match(scifi, /body\.theme-scifi \.compendium-add-visibility-option/);
});
