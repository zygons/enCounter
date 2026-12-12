/* enCounter — graphical DM theme regression checks. SPDX-License-Identifier: MIT */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const css = read('programs/app/css/theme-artwork.css');

test('graphical artwork is scoped to the DM console, not the Player Display', () => {
  const dm = read('programs/app/index.html');
  const player = read('programs/app/display.html');
  assert.match(dm, /theme-artwork\.css\?v=alpha3-graphical-2/);
  assert.match(dm, /id="runEncounterBanner"/);
  assert.doesNotMatch(player, /theme-artwork\.css|runEncounterBanner/);
  assert.doesNotMatch(css, /body\.player-body/);
  assert.doesNotMatch(css, /https?:\/\//);
});

test('all four graphical themes ship local protected banner and corner assets', () => {
  for (const theme of ['original','scifi','fantasy','emerald']) {
    assert.ok(css.includes(`body.dm-body.theme-${theme}`));
    for (const file of [`${theme}-banner.webp`, ...['tl','tr','bl','br'].map(c=>`${theme}-corner-${c}.png`)]) {
      assert.ok(css.includes(`/assets/branding/theme-art/${file}`));
      const bytes=fs.readFileSync(path.join(root,'assets/branding/theme-art',file));
      assert.ok(bytes.length>100);
      if(file.endsWith('.webp')) assert.equal(bytes.subarray(8,12).toString(),'WEBP');
      else assert.deepEqual([...bytes.subarray(0,8)],[137,80,78,71,13,10,26,10]);
    }
  }
  assert.match(css, /var\(--art-encounter-banner, none\), var\(--art-banner\)/);
  assert.match(read('programs/launcher.py'), /relative\.startswith\("branding\/"\)/);
});

test('DM banner switches between local combat and scene art, falls back and clears stale art', () => {
  const props = new Map();
  let backgrounds = true;
  const document = { getElementById: id => id === 'runEncounterBanner' ? {style:{setProperty:(k,v)=>props.set(k,v),removeProperty:k=>props.delete(k)}} : null };
  const window = {location:{origin:'http://127.0.0.1:5500'}};
  const context=vm.createContext({window,document,URL,console});
  vm.runInContext(read('programs/app/js/core/config.js'),context);
  context.window.ENC.combat={modules:()=>({backgrounds})};
  vm.runInContext(read('programs/app/js/modules/encounters.js'),context);
  const render = context.window.ENC.encounterUI.renderEncounterBanner;
  const key='--art-encounter-banner';
  const encounter={phase:'combat',display:{sceneImage:'/assets/backgrounds/scene.png',combatImage:'/assets/backgrounds/battle.webp'}};
  render(encounter);assert.equal(props.get(key),'url("/assets/backgrounds/battle.webp")');
  encounter.phase='scene';render(encounter);assert.equal(props.get(key),'url("/assets/backgrounds/scene.png")');
  encounter.display.sceneImage='https://example.org/untrusted.png';render(encounter);assert.equal(props.get(key),'url("/assets/backgrounds/battle.webp")');
  backgrounds=false;render(encounter);assert.equal(props.has(key),false);
  backgrounds=true;render({phase:'prepared',display:{}});assert.equal(props.has(key),false);
});

 test('ornaments are foreground frames with no hit testing or layout footprint', () => {
  assert.match(css, /\.main-shell :is\(\.panel,\.event-sound-card,\.current-turn-action-group,\.current-turn-stat\)::after\s*\{[^}]*position: absolute;[^}]*pointer-events: none;[^}]*background-image: var\(--art-tl\), var\(--art-tr\), var\(--art-bl\), var\(--art-br\)/s);
  assert.match(css, /--art-frame-size: 44px/);
  assert.match(css, /--art-frame-size: 17px/);
  assert.match(css, /@media \(max-width: 1000px\)/);
});


test('foreground corner art fades at panel edges without obscuring interior labels', () => {
  const frame = css.match(/\.main-shell :is\(\.panel,\.event-sound-card,\.current-turn-action-group,\.current-turn-stat\)::after\s*\{([^}]*)\}/s);
  assert.ok(frame, 'shared four-theme frame rule exists');
  const rule = frame[1];
  for (const direction of ['right', 'left', 'bottom', 'top']) {
    assert.ok(rule.includes(`linear-gradient(to ${direction}, #000 2px, transparent var(--art-frame-safe-edge))`));
  }
  assert.match(rule, /mask-image:/);
  assert.match(rule, /mask-composite: add/);
  assert.match(rule, /pointer-events: none/);
  assert.match(css, /--art-frame-safe-edge: 8px/);
  assert.match(css, /--art-frame-size: 17px;\s*--art-frame-safe-edge: 5px/);
  assert.match(css, /--art-frame-size: 32px;\s*--art-frame-safe-edge: 6px/);
});
