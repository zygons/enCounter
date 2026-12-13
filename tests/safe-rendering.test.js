/*
 * Copyright (C) 2026 Zygons
 * SPDX-License-Identifier: MIT
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, 'programs/app/js', file), 'utf8');

// This small DOM double deliberately refuses HTML parsing. The tested renderers
// should construct elements and assign text, not interpolate HTML strings.
class Element {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this._text = '';
    this.value = '';
    this.className = '';
    this.classList = {toggle() {}, add() {}, remove() {}};
  }
  set textContent(value) { this._text = String(value ?? ''); this.children = []; }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
  set innerHTML(value) {
    assert.equal(value, '', 'renderer must not parse HTML');
    this.replaceChildren();
  }
  appendChild(child) { this.children.push(child); return child; }
  append(...children) {
    for (const child of children) {
      if (typeof child === 'string') {
        const text = new Element('#text'); text.textContent = child;
        this.appendChild(text);
      } else this.appendChild(child);
    }
  }
  replaceChildren(...children) { this._text = ''; this.children = []; this.append(...children); }
  get options() { return this.children.flatMap(child => child.tagName === 'OPTGROUP' ? child.children : [child]); }
  addEventListener() {}
}
function harness() {
  const nodes = { storageStatus: new Element('div'), encounterLibrarySelect: new Element('select'), addLibraryCombatantBtn: new Element('button') };
  const document = {
    createElement: tag => new Element(tag),
    createTextNode: value => { const el = new Element('#text'); el.textContent = value; return el; },
    getElementById: id => nodes[id] || null,
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const window = {ENC: {}, location: {origin: 'http://127.0.0.1:5500'}};
  const context = vm.createContext({window, document, URL, console, setTimeout, clearTimeout, crypto: require('node:crypto').webcrypto});
  for (const file of ['core/config.js', 'modules/combat.js', 'modules/encounters.js', 'main.js']) {
    vm.runInContext(read(file), context, {filename: file});
  }
  const ENC = window.ENC;
  ENC.combat.modules = () => ({});
  return {ENC, nodes};
}
const markup = '<img src="invalid" alt="test"> & "quoted" < 5';
function summary(ENC, data) {
  const entry = ENC.normalizeCombatant({id: 'test', name: 'Test', ...data});
  const detail = ENC.combat.renderAdvancedDetails(entry);
  return detail.children[0].children.find(child => child.className === 'combatant-detail-summary');
}

test('custom system name, label and value are rendered literally in expanded combatant details', () => {
  const {ENC} = harness();
  const system = `System ${markup}`;
  const label = `Defense ${markup}`;
  const value = `Value ${markup}`;
  const result = summary(ENC, {systemId:'custom', customProfile:{name:system, labels:[label]}, stats:{custom1:value}});
  assert.deepEqual(result.children.map(child => child.tagName), ['SPAN','STRONG','SMALL']);
  assert.deepEqual(result.children.map(child => child.textContent), ['System', system, `${label} ${value}`]);
});
test('ordinary built-in stats retain their formatted summary and empty fallback', () => {
  const {ENC} = harness();
  const normal = summary(ENC, {systemId:'dnd5e', stats:{armorClass:15}});
  assert.equal(normal.children[1].textContent, ENC.getSystemLabel('dnd5e'));
  assert.equal(normal.children[2].textContent, 'AC 15');
  assert.equal(summary(ENC, {systemId:'generic'}).children[2].textContent, 'No system stats');
});
test('saved encounter options preserve literal placeholder, names and selected ID', () => {
  const {ENC} = harness();
  const select = new Element('select');
  const name = `Encounter ${markup}`;
  const system = `System ${markup}`;
  ENC.encounterUI.fillSavedSelect(select, [{id:'one',name,systemId:'custom',customProfile:{name:system}}], markup, 'one');
  assert.equal(select.children.length, 2);
  assert.equal(select.children[0].tagName, 'OPTION');
  assert.equal(select.children[0].value, '');
  assert.equal(select.children[0].textContent, markup);
  assert.equal(select.children[1].textContent, `${name} — ${system}`);
  assert.equal(select.value, 'one');
});
test('saved encounter dropdown replaces old entries and resets to placeholder', () => {
  const {ENC} = harness();
  const select = new Element('select');
  ENC.encounterUI.fillSavedSelect(select, [{id:'one',name:'First',systemId:'generic'}], 'Choose template…', 'one');
  ENC.encounterUI.fillSavedSelect(select, [], 'Choose template…', 'one');
  assert.equal(select.children.length, 1);
  assert.equal(select.children[0].textContent, 'Choose template…');
  assert.equal(select.value, '');
});
test('Library picker keeps user-entered names and system labels as text, with selection preserved', () => {
  const {ENC,nodes} = harness();
  const select = nodes.encounterLibrarySelect;
  const name = `Player ${markup}`;
  const system = `System ${markup}`;
  ENC.combat.encounter = {systemId:'custom',customProfile:{name:system}};
  ENC.libraryUI = {entries:[{id:'one',name,type:'player',systemId:'custom',customProfile:{name:system}}]};
  select.value = 'one';
  ENC.combat.renderLibrarySelect();
  assert.equal(select.options[0].textContent, 'Choose saved player…');
  assert.equal(select.children[1].label, `${system} — Current Encounter`);
  assert.equal(select.options[1].textContent, `${name} — player · ${system}`);
  assert.equal(select.value,'one');
  assert.equal(nodes.addLibraryCombatantBtn.disabled,false);
});
test('empty Library picker retains its disabled controls and empty-state label', () => {
  const {ENC,nodes} = harness();
  ENC.combat.encounter = {systemId:'generic'};
  ENC.libraryUI = {entries:[]};
  ENC.combat.renderLibrarySelect();
  assert.equal(nodes.encounterLibrarySelect.options[0].textContent,'No saved players');
  assert.equal(nodes.encounterLibrarySelect.disabled,true);
  assert.equal(nodes.addLibraryCombatantBtn.disabled,true);
});
test('storage status uses text nodes and preserves its labels and MB formatting', async () => {
  const {ENC,nodes} = harness();
  ENC.backup = {storageStatus:async()=>({persisted:true,usage:1048576,quota:10485760})};
  await ENC.app.refreshStorageStatus();
  assert.deepEqual(nodes.storageStatus.children.map(child=>child.tagName), ['P','P','P']);
  assert.deepEqual(nodes.storageStatus.children.map(child=>child.textContent), ['Persistent storage: Enabled','Browser storage used: 1.0 MB','Estimated quota: 10.0 MB']);
  ENC.backup.storageStatus = async()=>({persisted:false,usage:null,quota:null});
  await ENC.app.refreshStorageStatus();
  assert.deepEqual(nodes.storageStatus.children.map(child=>child.textContent), ['Persistent storage: Not yet granted','Browser storage used: Unknown','Estimated quota: Unknown']);
});
