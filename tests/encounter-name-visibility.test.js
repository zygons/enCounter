/* SPDX-License-Identifier: MIT */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
function harness() {
  const elements = new Map();
  const el = id => {
    if (!elements.has(id)) {
      const classes = new Set();
      elements.set(id, { textContent: '', hidden: false, checked: true,
        classList: { add: (...names) => names.forEach(n => classes.add(n)), remove: (...names) => names.forEach(n => classes.delete(n)), toggle(n, v) { if (v) classes.add(n); else classes.delete(n); }, contains: n => classes.has(n) },
        addEventListener(type, fn) { this[type] = fn; }
      });
    }
    return elements.get(id);
  };
  const context = vm.createContext({ ENC: {}, console, document: { getElementById: el, addEventListener() {}, querySelectorAll: () => [], body: el('body') } });
  context.document.body.dataset = {};
  for (const file of ['display.js', 'modules/combat.js', 'modules/encounter-setup.js']) vm.runInContext(read('programs/app/js/' + file), context);
  return { ENC: context.ENC, el };
}
test('player title renderer clears hidden names and restores titles without replacing the element', () => {
  const { ENC, el } = harness();
  const display = ENC.display;
  const title = el('displayEncounterName');
  display.encounter = { name: 'Secret Ambush', showEncounterName: false };
  display.renderEncounterName(title, 'Encounter');
  assert.equal(title.textContent, '');
  assert.equal(title.hidden, true);
  assert.equal(title.classList.contains('hidden'), true);
  display.encounter.showEncounterName = true;
  display.renderEncounterName(title, 'Encounter');
  assert.equal(title.textContent, 'Secret Ambush');
  assert.equal(title.hidden, false);
  assert.equal(title.classList.contains('hidden'), false);
  display.encounter.showEncounterName = false;
  display.renderEncounterName(title, 'Awaiting Encounter', true);
  assert.equal(title.textContent, 'Awaiting Encounter');
  assert.equal(title.hidden, false);
});
test('scene mode honors name visibility with or without a background', () => {
  const { ENC, el } = harness();
  const display = ENC.display;
  display.encounter = { name: 'Secret Ambush', showEncounterName: false, display: { sceneImage: '' } };
  display.applyEncounterBackground = () => {};
  display.updateIdleLogo = () => {};
  for (const sceneImage of ['', '/assets/backgrounds/forest.png']) {
    display.encounter.display.sceneImage = sceneImage;
    display.renderScene();
    for (const id of ['displayEncounterName', 'scenePresentationTitle']) {
      assert.equal(el(id).textContent, '');
      assert.equal(el(id).hidden, true);
    }
  }
  display.encounter.showEncounterName = true;
  display.renderScene();
  assert.equal(el('scenePresentationTitle').textContent, 'Secret Ambush');
  assert.equal(el('scenePresentationTitle').hidden, false);
});
test('Run checkbox and Prepare checkbox are bound to the persisted visibility flag', () => {
  const html = read('programs/app/index.html');
  const combat = read('programs/app/js/modules/combat.js');
  const setup = read('programs/app/js/modules/encounter-setup.js');
  for (const id of ['runShowEncounterName', 'encounterSetupShowEncounterName']) assert.match(html, new RegExp(`id="${id}" type="checkbox" checked`));
  assert.match(combat, /this\.encounter\.showEncounterName = event\.target\.checked;\s*await this\.save\(\);/);
  assert.match(combat, /nameVisibility\.checked = this\.encounter\.showEncounterName !== false/);
  assert.match(setup, /updated\.showEncounterName = this\.el\("encounterSetupShowEncounterName"\)\?\.checked/);
  assert.match(setup, /verified\.showEncounterName !== updated\.showEncounterName/);
  assert.match(setup, /active\.showEncounterName = savedTemplate\.showEncounterName !== false/);
});
test('combat render and ordinary update path use the name renderer without window operations', () => {
  const source = read('programs/app/js/display.js');
  assert.match(source, /this\.renderEncounterName\(document\.getElementById\("displayEncounterName"\), "New Encounter"\)/);
  const start = source.indexOf('if (message.type === "encounter-updated")');
  const end = source.indexOf('window.addEventListener("storage"', start);
  assert.ok(start >= 0 && end > start);
  const block = source.slice(start, end);
  assert.match(block, /this\.encounter = ENC\.normalizeEncounter/);
  assert.match(block, /this\.render\(\)/);
  assert.doesNotMatch(block, /requestFullscreen|exitFullscreen|window\.open|location\.|\.focus\(/);
});

test('shared visibility checkboxes have no text-field padding and a centered custom tick', () => {
  const css = read('programs/app/css/base.css');
  const checkbox = css.match(/body\.dm-body :is\(\.encounter-add-visibility-option, \.compendium-add-visibility-option\) > input\[type="checkbox"\] \{([^}]+)\}/)?.[1];
  assert.ok(checkbox);
  for (const declaration of ['box-sizing: border-box', 'position: relative', 'width: 14px', 'height: 14px', 'flex: 0 0 14px', 'margin: 0', 'padding: 0']) assert.ok(checkbox.includes(declaration), declaration);
  const tick = css.match(/body\.dm-body:is\(\.theme-fantasy, \.theme-emerald\) :is\(\.encounter-add-visibility-option, \.compendium-add-visibility-option\) > input\[type="checkbox"\]:checked::after \{([^}]+)\}/)?.[1];
  assert.ok(tick);
  for (const declaration of ['position: absolute', 'top: 50%', 'left: 50%', 'rotate(-45deg)', 'text-shadow: none']) assert.ok(tick.includes(declaration), declaration);
});
