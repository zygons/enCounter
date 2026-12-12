/*
 * Copyright (C) 2026 Zygons
 * SPDX-License-Identifier: MIT
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

function loadHarness() {
  let uuid = 0;
  const played = [];
  const toasts = [];
  const context = {
    console,
    Date,
    Math,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    structuredClone: (value) => JSON.parse(JSON.stringify(value)),
    crypto: {
      randomUUID() {
        uuid += 1;
        return `00000000-0000-4000-8000-${String(uuid).padStart(12, "0")}`;
      },
    },
    prompt: () => "1",
    document: {},
  };
  context.window = context;
  context.window.location = { origin: "http://127.0.0.1:5500" };
  context.ENC = {};
  vm.createContext(context);
  vm.runInContext(read("programs/app/js/core/config.js"), context);
  vm.runInContext(read("programs/app/js/modules/combat.js"), context);

  context.ENC.app = {
    toast(message) {
      toasts.push(message);
    },
  };
  context.ENC.audio = {
    async playCue(cue) {
      played.push(JSON.parse(JSON.stringify(cue)));
    },
  };
  context.ENC.settingsUI = {
    settings: context.ENC.normalizeSettings({ combatEventSoundsEnabled: true }),
  };
  context.ENC.combat.save = async () => {};
  context.ENC.combat.render = () => {};
  context.ENC.combat.followCurrentTurn = () => {};

  return { context, ENC: context.ENC, played, toasts };
}

function encounterWithTriggers(ENC, combatant) {
  return ENC.normalizeEncounter({
    name: "Trigger Test",
    systemId: combatant.systemId || "dnd5e",
    combatants: [combatant],
    soundscape: {
      eventTriggers: {
        damage: {
          name: "On Damage",
          asset: "/assets/sounds/sfx/hit.mp3",
          volume: 0.7,
          loop: false,
        },
        defeated: {
          name: "On Defeated",
          asset: "/assets/sounds/sfx/defeated.mp3",
          volume: 0.9,
          loop: false,
        },
      },
    },
  });
}

function encounterWithAssignments(ENC, combatants, assignments) {
  return ENC.normalizeEncounter({
    name: "Custom Event Trigger Test",
    systemId: combatants[0]?.systemId || "dnd5e",
    combatants,
    soundscape: {
      eventTriggers: ENC.combatEventSoundTriggersFromAssignments(assignments),
    },
  });
}


test("combat event sound automation is opt-in and defaults off", () => {
  const { ENC } = loadHarness();
  assert.equal(ENC.DEFAULT_SETTINGS.combatEventSoundsEnabled, false);
  assert.equal(ENC.normalizeSettings({}).combatEventSoundsEnabled, false);
  assert.equal(
    ENC.normalizeSettings({ combatEventSoundsEnabled: true }).combatEventSoundsEnabled,
    true,
  );
});

test("Settings exposes and persists the combat event sound automation toggle", () => {
  const html = read("programs/app/index.html");
  const settings = read("programs/app/js/modules/settings.js");

  assert.match(html, /id=["']combatEventSoundsEnabled["']/);
  assert.match(html, /Enable automatic combat event sounds/);
  assert.match(settings, /combatEventSoundsEnabled\.checked = Boolean\(this\.settings\.combatEventSoundsEnabled\)/);
  assert.match(settings, /this\.settings\.combatEventSoundsEnabled = event\.target\.checked/);
});

test("configured combat event sounds remain silent while the global setting is disabled", async () => {
  const { ENC, played } = loadHarness();
  ENC.settingsUI.settings.combatEventSoundsEnabled = false;
  const combatant = ENC.normalizeCombatant({
    id: "orc",
    name: "Orc",
    type: "enemy",
    systemId: "dnd5e",
    maxHp: 15,
    hp: 15,
    combatState: "active",
  });
  ENC.combat.encounter = encounterWithTriggers(ENC, combatant);
  const current = ENC.combat.encounter.combatants[0];

  await ENC.combat.changeHp(current, -5);
  await ENC.combat.markCombatantDefeated(current);

  assert.equal(played.length, 0);
});

test("soundscape normalization preserves one-shot combat event triggers", () => {
  const { ENC } = loadHarness();
  const soundscape = ENC.normalizeSoundscape({
    eventTriggers: {
      damage: {
        asset: "/assets/sounds/sfx/hit.mp3",
        volume: 0.55,
        loop: true,
      },
      defeated: {
        asset: "/assets/sounds/custom/down.ogg",
        volume: 0.65,
      },
    },
  });

  assert.equal(soundscape.eventTriggers.damage.asset, "/assets/sounds/sfx/hit.mp3");
  assert.equal(soundscape.eventTriggers.damage.volume, 0.55);
  assert.equal(soundscape.eventTriggers.damage.loop, false);
  assert.equal(soundscape.eventTriggers.defeated.asset, "/assets/sounds/custom/down.ogg");
  assert.equal(soundscape.eventTriggers.defeated.loop, false);
});

test("Combat Event Sounds use responsive sound-first cards in live Audio and reusable Encounter Setup", () => {
  const html = read("programs/app/index.html");
  const soundscape = read("programs/app/js/modules/soundscape.js");
  const setup = read("programs/app/js/modules/encounter-setup.js");
  const css = read("programs/app/css/base.css");

  for (const id of [
    "combatEventSoundCards",
    "addCombatEventSoundBtn",
    "encounterSetupEventSoundCards",
    "encounterSetupAddEventSoundBtn",
  ]) {
    assert.match(html, new RegExp(`id=["']${id}["']`));
  }

  assert.match(soundscape, /createEventSoundCard\(/);
  assert.match(soundscape, /collectEventSoundTriggers\("combatEventSoundCards"\)/);
  assert.match(soundscape, /enforceUniqueEventAssignment/);
  assert.match(setup, /collectEventSoundTriggers\?\.\(\s*"encounterSetupEventSoundCards"/);
  // The card grid now adapts to available space, collapses empty tracks,
  // and caps populated rows at three columns instead of using viewport breakpoints.
  for (const id of ["combatEventSoundCards", "encounterSetupEventSoundCards"]) {
    assert.match(html, new RegExp(`<[^>]*id=["']${id}["'][^>]*class=["']event-sound-card-grid["'][^>]*>`));
  }
  assert.match(css, /\.event-sound-card-grid\s*\{[^}]*display:\s*grid\s*;/);
  assert.match(css, /\.event-sound-card-grid\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*max\(330px,\s*calc\(\(100%\s*-\s*24px\)\s*\/\s*3\)\)\),\s*1fr\)\)\s*;/);
  assert.match(css, /\.event-sound-card-grid\s*\{[^}]*gap:\s*12px\s*;/);
  assert.match(css, /\.event-sound-check-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)\s*;/);
});

test("combat event sound catalog includes HP, recovery, visibility, turn, and D&D death-save events", () => {
  const { ENC } = loadHarness();
  const ids = new Set(ENC.COMBAT_EVENT_SOUND_EVENTS.map((event) => event.id));
  for (const id of [
    "damage",
    "healing",
    "downed",
    "stabilized",
    "returned",
    "dead",
    "defeated",
    "turnStart",
    "revealed",
    "hidden",
    "deathSaveSuccess",
    "deathSaveFailure",
  ]) {
    assert.equal(ids.has(id), true, `${id} should be configurable`);
  }
});

test("legacy Damage and Defeated trigger data groups into sound-first assignments", () => {
  const { ENC } = loadHarness();
  const assignments = ENC.groupCombatEventSoundAssignments({
    damage: { asset: "/assets/sounds/sfx/hit.mp3", volume: 0.7 },
    defeated: { asset: "/assets/sounds/sfx/hit.mp3", volume: 0.7 },
  });

  assert.equal(assignments.length, 1);
  assert.equal(assignments[0].asset, "/assets/sounds/sfx/hit.mp3");
  assert.deepEqual([...assignments[0].events].sort(), ["damage", "defeated"]);
});

test("sound-first assignments map each checked event to one saved automatic trigger", () => {
  const { ENC } = loadHarness();
  const triggers = ENC.combatEventSoundTriggersFromAssignments([
    {
      asset: "/assets/sounds/sfx/recovery.mp3",
      volume: 0.6,
      events: ["healing", "stabilized", "returned"],
    },
  ]);

  for (const id of ["healing", "stabilized", "returned"]) {
    assert.equal(triggers[id].asset, "/assets/sounds/sfx/recovery.mp3");
    assert.equal(triggers[id].volume, 0.6);
    assert.equal(triggers[id].loop, false);
  }
  assert.equal(triggers.damage.asset, "");
});

test("HP decreases play On Damage once while healing does not", async () => {
  const { ENC, played } = loadHarness();
  const combatant = ENC.normalizeCombatant({
    id: "goblin",
    name: "Goblin",
    type: "creature",
    systemId: "dnd5e",
    maxHp: 20,
    hp: 20,
  });
  ENC.combat.encounter = encounterWithTriggers(ENC, combatant);
  const current = ENC.combat.encounter.combatants[0];

  await ENC.combat.setHp(current, 10);
  assert.equal(played.length, 1);
  assert.equal(played[0].name, "On Damage");
  assert.equal(played[0].asset, "/assets/sounds/sfx/hit.mp3");

  await ENC.combat.setHp(current, 15);
  assert.equal(played.length, 1, "healing must not play the damage trigger");
});

test("quick damage at 0 HP still plays On Damage before recording a death-save failure", async () => {
  const { ENC, played } = loadHarness();
  const combatant = ENC.normalizeCombatant({
    id: "cleric",
    name: "Cleric",
    type: "player",
    systemId: "dnd5e",
    maxHp: 20,
    hp: 0,
    combatState: "active",
    recoveryState: "downed",
    dnd5eConditions: ["Unconscious"],
  });
  ENC.combat.encounter = encounterWithTriggers(ENC, combatant);
  const current = ENC.combat.encounter.combatants[0];

  await ENC.combat.changeHp(current, -10);

  assert.equal(played.length, 1);
  assert.equal(played[0].name, "On Damage");
  assert.equal(current.dnd5eDeathSaves.failures, 1);
});

test("marking a combatant Defeated plays On Defeated only on the state transition", async () => {
  const { ENC, played } = loadHarness();
  const combatant = ENC.normalizeCombatant({
    id: "skeleton",
    name: "Skeleton",
    type: "creature",
    systemId: "dnd5e",
    maxHp: 13,
    hp: 13,
    combatState: "active",
  });
  ENC.combat.encounter = encounterWithTriggers(ENC, combatant);
  const current = ENC.combat.encounter.combatants[0];

  await ENC.combat.markCombatantDefeated(current);
  assert.equal(played.length, 1);
  assert.equal(played[0].name, "On Defeated");
  assert.equal(played[0].asset, "/assets/sounds/sfx/defeated.mp3");

  await ENC.combat.markCombatantDefeated(current);
  assert.equal(played.length, 1, "reapplying Defeated must not replay the trigger");
});

test("unconfigured combat events remain silent", async () => {
  const { ENC, played } = loadHarness();
  ENC.combat.encounter = ENC.normalizeEncounter({
    name: "Silent",
    combatants: [
      {
        id: "enemy",
        name: "Enemy",
        type: "enemy",
        systemId: "dnd5e",
        maxHp: 10,
        hp: 10,
      },
    ],
  });
  const current = ENC.combat.encounter.combatants[0];

  await ENC.combat.changeHp(current, -1);
  await ENC.combat.markCombatantDefeated(current);

  assert.equal(played.length, 0);
});


test("one card checked for Damage and Downed plays once when a D&D player drops to 0 HP", async () => {
  const { ENC, played } = loadHarness();
  const combatant = ENC.normalizeCombatant({
    id: "fighter",
    name: "Fighter",
    type: "player",
    systemId: "dnd5e",
    maxHp: 12,
    hp: 12,
  });
  ENC.combat.encounter = encounterWithAssignments(ENC, [combatant], [
    {
      asset: "/assets/sounds/sfx/hurt.mp3",
      volume: 0.8,
      events: ["damage", "downed"],
    },
  ]);

  await ENC.combat.setHp(ENC.combat.encounter.combatants[0], 0);

  assert.equal(played.length, 1);
  assert.equal(played[0].asset, "/assets/sounds/sfx/hurt.mp3");
  assert.equal(ENC.combat.encounter.combatants[0].recoveryState, "downed");
});

test("Healing can have its own automatic event sound", async () => {
  const { ENC, played } = loadHarness();
  const combatant = ENC.normalizeCombatant({
    id: "paladin",
    name: "Paladin",
    type: "player",
    systemId: "dnd5e",
    maxHp: 20,
    hp: 5,
  });
  ENC.combat.encounter = encounterWithAssignments(ENC, [combatant], [
    {
      asset: "/assets/sounds/sfx/heal.mp3",
      volume: 0.65,
      events: ["healing"],
    },
  ]);

  await ENC.combat.setHp(ENC.combat.encounter.combatants[0], 10);
  assert.equal(played.length, 1);
  assert.equal(played[0].name, "On Healing");
});

test("visibility events distinguish Hidden from Revealed", async () => {
  const { ENC, played } = loadHarness();
  const combatant = ENC.normalizeCombatant({
    id: "rogue",
    name: "Rogue",
    type: "player",
    systemId: "dnd5e",
    maxHp: 10,
    hp: 10,
  });
  ENC.combat.encounter = encounterWithAssignments(ENC, [combatant], [
    { asset: "/assets/sounds/sfx/hide.mp3", volume: 0.7, events: ["hidden"] },
    { asset: "/assets/sounds/sfx/reveal.mp3", volume: 0.7, events: ["revealed"] },
  ]);
  const current = ENC.combat.encounter.combatants[0];

  await ENC.combat.setCombatantHidden(current, true);
  await ENC.combat.setCombatantHidden(current, false);

  assert.deepEqual(played.map((track) => track.name), ["On Hidden from Players", "On Revealed to Players"]);
});

test("recovery and death-save event sounds use their selected event mappings", async () => {
  const { ENC, played } = loadHarness();
  const combatant = ENC.normalizeCombatant({
    id: "wizard",
    name: "Wizard",
    type: "player",
    systemId: "dnd5e",
    maxHp: 10,
    hp: 0,
    recoveryState: "downed",
    dnd5eConditions: ["Unconscious"],
  });
  ENC.combat.encounter = encounterWithAssignments(ENC, [combatant], [
    { asset: "/assets/sounds/sfx/save.mp3", volume: 0.8, events: ["deathSaveSuccess"] },
    { asset: "/assets/sounds/sfx/stable.mp3", volume: 0.8, events: ["stabilized"] },
  ]);
  const current = ENC.combat.encounter.combatants[0];

  await ENC.combat.recordDnd5eDeathSave(current, { successes: 1 });
  await ENC.combat.setRecoveryState(current, "stable");

  assert.deepEqual(played.map((track) => track.name), ["On Death Save Success", "On Stabilized"]);
});

test("turn navigation can trigger a Turn Starts event sound", async () => {
  const { ENC, played } = loadHarness();
  const first = ENC.normalizeCombatant({ id: "a", name: "A", type: "player", systemId: "dnd5e", initiative: 20, maxHp: 10, hp: 10 });
  const second = ENC.normalizeCombatant({ id: "b", name: "B", type: "enemy", systemId: "dnd5e", initiative: 10, maxHp: 10, hp: 10 });
  ENC.combat.encounter = encounterWithAssignments(ENC, [first, second], [
    { asset: "/assets/sounds/sfx/turn.mp3", volume: 0.5, events: ["turnStart"] },
  ]);
  ENC.combat.encounter.currentId = "a";

  await ENC.combat.moveTurn(1);

  assert.equal(played.length, 1);
  assert.equal(played[0].name, "On Turn Starts");
  assert.equal(ENC.combat.encounter.currentId, "b");
});

test("starting Combat emits Turn Starts only when entering Combat with a current combatant", () => {
  const encounters = read("programs/app/js/modules/encounters.js");
  assert.match(encounters, /previousPhase !== "combat" && encounter\.currentId/);
  assert.match(encounters, /triggerCombatEventSounds\?\.\("turnStart"\)/);
});

test("Combat Event Sound cards use compact container-responsive event groups", () => {
  const css = read("programs/app/css/base.css");
  assert.match(css, /\.event-sound-card\s*\{[^}]*container-type:\s*inline-size\s*;/);
  assert.match(css, /\.event-sound-events\s*\{[^}]*grid-template-columns:\s*1fr\s*;/);
  assert.match(css, /@container\s*\(min-width:\s*720px\)\s*\{\s*\.event-sound-events\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)\s*;/);
  assert.match(css, /@container\s*\(min-width:\s*900px\)\s*\{\s*\.event-sound-events\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)\s*;/);
  assert.match(css, /@container\s*\(max-width:\s*299px\)\s*\{\s*\.event-sound-controls,\s*#encounterSetupEventSoundCards \.event-sound-controls,\s*\.event-sound-check-grid\s*\{[^}]*grid-template-columns:\s*1fr\s*;/);
  assert.match(css, /#soundscapeSection \.event-sound-checkbox[\s\S]*?flex-direction:\s*row/);
  assert.match(css, /#soundscapeSection \.event-sound-checkbox > input\[type="checkbox"\][\s\S]*?width:\s*14px\s*!important/);
});

test("Fantasy Soundscape audio status uses Fantasy palette instead of base cyan", () => {
  const css = read("programs/app/css/theme-fantasy.css");
  assert.match(css, /body\.theme-fantasy #soundscapeSection \.soundscape-status/);
  assert.match(css, /border-color:\s*rgba\(215, 161, 63,/);
  assert.match(css, /color:\s*#f2d89b/);
});
