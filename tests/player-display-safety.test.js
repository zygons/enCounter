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

test("encounter load secures Player Display before replacing saved material", () => {
  const source = read("programs/app/js/modules/encounters.js");
  const block = between(source, "async loadEncounterById", "resetQuickLoadMenu()");
  const secureAt = block.indexOf("preparePlayerDisplayForEncounterTransition");
  const loadAt = block.indexOf("ENC.db.loadSavedEncounter(id)");
  assert.ok(secureAt >= 0 && loadAt > secureAt);
  assert.match(block, /if \(!displaySecured\) return false/);
});

test("Quick/New Encounter secures Player Display before replacing the active encounter", () => {
  const source = read("programs/app/js/modules/combat.js");
  const block = between(source, "async resetActiveEncounter", "async newEncounter");
  const secureAt = block.indexOf("preparePlayerDisplayForEncounterTransition");
  const replaceAt = block.indexOf("this.encounter = fresh");
  assert.ok(secureAt >= 0 && replaceAt > secureAt);
  assert.match(block, /fresh\.playerDisplayMode\s*=\s*"standby"/);
});

test("snapshot restore secures Player Display before replacing encounter data", () => {
  const source = read("programs/app/js/main.js");
  const block = between(source, 'restore.addEventListener("click"', "row.append(text, restore)");
  const secureAt = block.indexOf("preparePlayerDisplayForEncounterTransition");
  const replaceAt = block.indexOf("ENC.combat.encounter = ENC.normalizeEncounter");
  assert.ok(secureAt >= 0 && replaceAt > secureAt);
  assert.match(block, /Player Display returned to Stand By/);
});

test("backup import and restore secure Player Display before replacing browser data", () => {
  const source = read("programs/app/js/main.js");
  const importBlock = between(source, 'getElementById("importBackupBtn")', 'getElementById("restoreLatestBackupBtn")');
  const restoreBlock = between(source, 'getElementById("restoreLatestBackupBtn")', 'getElementById("requestPersistenceBtn")');
  assert.ok(
    importBlock.indexOf("preparePlayerDisplayForEncounterTransition") <
      importBlock.indexOf("ENC.backup.importFile"),
  );
  assert.ok(
    restoreBlock.indexOf("preparePlayerDisplayForEncounterTransition") <
      restoreBlock.indexOf("ENC.backup.restoreLatestExternal"),
  );
});

test("replacement-data reload remains in Standby until the DM explicitly presents it", () => {
  const source = read("programs/app/js/main.js");
  const block = between(source, "async reloadData()", "async start()");
  assert.match(block, /this\.playerDisplayMode\s*=\s*"standby"/);
  assert.match(block, /this\.playerDisplayPaused\s*=\s*true/);
  assert.match(block, /ENC\.combat\.encounter\.playerDisplayMode\s*=\s*"standby"/);
  assert.match(block, /this\.broadcastDisplayState\(\)/);
});

test("connected Player Display is reacquired without navigating or reloading the fullscreen page", () => {
  const source = read("programs/app/js/main.js");
  const block = between(source, "openPlayerDisplayWindow()", "async waitForPlayerDisplayMode");
  const connectedAt = block.indexOf("if (this.playerDisplayConnected)");
  const reacquireAt = block.indexOf('window.open("", "enCounterPlayerDisplay")');
  const navigateAt = block.indexOf('"/programs/app/display.html"');
  assert.ok(connectedAt >= 0 && reacquireAt > connectedAt);
  assert.ok(navigateAt > reacquireAt);
  assert.doesNotMatch(block, /location\.reload|location\.href\s*=|\.close\(/);
});

test("Player Display applies Standby before accepting a replacement encounter payload", () => {
  const source = read("programs/app/js/display.js");
  const block = between(source, 'if (message.type === "player-display-mode")', "// =====================================\n      // HIDE / SHOW PLAYER DISPLAY");
  const standbyAt = block.indexOf('this.setDisplayMode("standby")');
  const encounterAt = block.indexOf("this.encounter = ENC.normalizeEncounter(message.encounter)");
  assert.ok(standbyAt >= 0 && encounterAt > standbyAt);
});

test("safe encounter transition waits for a fresh Standby acknowledgement", () => {
  const source = read("programs/app/js/main.js");
  const block = between(source, "async preparePlayerDisplayForEncounterTransition", "presentPlayerDisplay(mode)");
  assert.match(block, /this\.playerDisplayAcknowledgedMode\s*=\s*null/);
  assert.match(block, /this\.broadcastDisplayState\(\)/);
  assert.match(block, /await this\.waitForPlayerDisplayMode\("standby"\)/);
  assert.match(block, /Encounter change cancelled to prevent an accidental reveal/);
});
