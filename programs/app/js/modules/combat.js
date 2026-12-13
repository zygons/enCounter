/*
 * Copyright (C) 2026 Zygons
 * SPDX-License-Identifier: MIT
 * This file is part of enCounter. See LICENSE for the full license terms.
 */

ENC.combat = {
  encounter: null,
  saveTimer: null,
  pendingSaveCount: 0,
  saveBatchFailed: false,
  expandedCombatantIds: new Set(),
  conditionEditorIds: new Set(),
  currentTurnConditionEditorOpen: false,
  currentTurnRecoveryOpen: false,
  libraryPickerType: "player",
  addCombatantSource: "library",

  settings() {
    return ENC.settingsUI?.settings || ENC.DEFAULT_SETTINGS;
  },

  modules() {
    return this.settings().modules || ENC.MODE_PRESETS.standard;
  },

  async load() {
    this.encounter = await ENC.db.getActiveEncounter();
    await this.syncLinkedIdentities({ persist: true, broadcast: false });
    ENC.sortCombatants(this.encounter.combatants);
    return this.encounter;
  },

  async getLibraryEntriesForSync() {
    const loaded = ENC.libraryUI?.entries;
    if (Array.isArray(loaded) && loaded.length) return loaded;
    return ENC.db.getAll("library");
  },

  compendiumIdentity(entry) {
    const source = entry?.compendiumSource;
    if (!source?.provider) return "";
    const key = source.key || source.documentKey;
    if (!key) return "";
    return `${String(source.provider)}::${String(key)}`;
  },

  async syncLinkedIdentities({
    persist = true,
    broadcast = false,
    full = false,
  } = {}) {
    if (!this.encounter?.combatants?.length) return 0;

    const libraryEntries = await this.getLibraryEntriesForSync();
    const normalizedLibraryEntries = libraryEntries.map((entry) =>
      ENC.normalizeLibraryEntry(entry),
    );
    const libraryById = new Map(
      normalizedLibraryEntries.map((entry) => [String(entry.id), entry]),
    );
    const libraryByCompendium = new Map(
      normalizedLibraryEntries
        .map((entry) => [this.compendiumIdentity(entry), entry])
        .filter(([identity]) => Boolean(identity)),
    );

    let changed = 0;
    for (let index = 0; index < this.encounter.combatants.length; index += 1) {
      const combatant = this.encounter.combatants[index];
      const libraryEntry = combatant.sourceLibraryId
        ? libraryById.get(String(combatant.sourceLibraryId))
        : libraryByCompendium.get(this.compendiumIdentity(combatant));
      if (!libraryEntry) continue;

      const before = full
        ? JSON.stringify(combatant)
        : JSON.stringify({
            name: combatant.name,
            type: combatant.type,
            portrait: combatant.portrait,
            sourceLibraryId: combatant.sourceLibraryId || null,
          });
      const synced = full
        ? ENC.syncCombatantDetailsFromLibrary(combatant, libraryEntry)
        : ENC.syncCombatantIdentityFromLibrary(combatant, libraryEntry);
      const after = full
        ? JSON.stringify(synced)
        : JSON.stringify({
            name: synced.name,
            type: synced.type,
            portrait: synced.portrait,
            sourceLibraryId: synced.sourceLibraryId || null,
          });

      if (before !== after) {
        this.encounter.combatants[index] = synced;
        changed += 1;
      }
    }

    if (changed && persist) {
      await this.trackSave(() => ENC.db.saveActiveEncounter(this.encounter));
      if (broadcast) {
        ENC.sync.broadcast("encounter-updated", { encounter: this.encounter });
      }
    }

    return changed;
  },

  async syncLinkedLibraryEntry(entry, { full = false } = {}) {
    if (!this.encounter?.combatants?.length || !entry?.id) return 0;
    const libraryEntry = ENC.normalizeLibraryEntry(entry);
    let changed = 0;

    const libraryCompendiumIdentity = this.compendiumIdentity(libraryEntry);

    this.encounter.combatants = this.encounter.combatants.map((combatant) => {
      const linkedByLibraryId =
        String(combatant.sourceLibraryId || "") === String(libraryEntry.id);
      const linkedByCompendium =
        !combatant.sourceLibraryId &&
        Boolean(libraryCompendiumIdentity) &&
        this.compendiumIdentity(combatant) === libraryCompendiumIdentity;

      if (!linkedByLibraryId && !linkedByCompendium) {
        return combatant;
      }

      const synced = full
        ? ENC.syncCombatantDetailsFromLibrary(combatant, libraryEntry)
        : ENC.syncCombatantIdentityFromLibrary(combatant, libraryEntry);
      if (JSON.stringify(combatant) !== JSON.stringify(synced)) changed += 1;
      return synced;
    });

    if (changed) {
      await this.save(full ? "combatant synced from library" : null);
      this.render();
    }

    return changed;
  },

  async syncCombatantFromLibrary(combatant) {
    if (!combatant?.sourceLibraryId) {
      return ENC.app.toast("This combatant is not linked to a Library entry.");
    }

    const libraryEntry = await ENC.db.get("library", combatant.sourceLibraryId);
    if (!libraryEntry) {
      return ENC.app.toast("The linked Library entry could not be found.");
    }

    const synced = ENC.syncCombatantDetailsFromLibrary(combatant, libraryEntry);
    Object.assign(combatant, synced);
    await this.save("combatant synced from library");
    this.render();
    ENC.app.toast(
      `${combatant.name} synced from Library. Current HP and live combat state were preserved.`,
    );
  },

  // Track a batch of overlapping saves. Do not show SAVED until every
  // outstanding save has completed, or hide a failed save with another success.
  async trackSave(operation) {
    if (this.pendingSaveCount === 0) this.saveBatchFailed = false;
    this.pendingSaveCount += 1;
    ENC.app?.setSaveIndicator?.("saving");
    try {
      return await operation();
    } catch (error) {
      this.saveBatchFailed = true;
      console.error("Encounter save failed", error);
      ENC.app?.toast?.(error?.snapshotSaveFailed
        ? "Encounter saved, but recovery snapshot or cleanup failed."
        : "Encounter save failed. Changes may not be saved; keep enCounter open and check storage.");
      throw error;
    } finally {
      this.pendingSaveCount -= 1;
      ENC.app?.setSaveIndicator?.(this.pendingSaveCount > 0
        ? "saving" : this.saveBatchFailed ? "failed" : "saved");
    }
  },

  async save(reason = null) {
    return this.trackSave(async () => {
      const normalizedEncounter = ENC.normalizeEncounter(this.encounter);
      await ENC.db.saveActiveEncounter(normalizedEncounter);
      let snapshotError = null;
      if (reason) {
        try {
          await ENC.db.addSnapshot(
            normalizedEncounter,
            reason,
            this.settings().snapshotLimit || 20,
          );
        } catch (error) {
          // The active encounter has committed; do not imply it was rolled back.
          snapshotError = new Error("Recovery snapshot or cleanup failed.", { cause: error });
          snapshotError.snapshotSaveFailed = true;
        }
      }
      // These are post-commit side effects, not part of the database save.
      try {
        ENC.sync.broadcast("encounter-updated", { encounter: normalizedEncounter });
      } catch (error) {
        console.warn("Could not broadcast saved encounter", error);
      }
      try {
        ENC.backup.scheduleExternalBackup();
      } catch (error) {
        console.warn("Could not schedule external backup", error);
      }
      if (reason) {
        Promise.resolve().then(() => ENC.app?.renderSnapshots?.()).catch((error) =>
          console.warn("Could not refresh recovery snapshots", error));
      }
      if (snapshotError) throw snapshotError;
    });
  },

  async addLibraryEntry(entry, initiative = 10, hidden = false) {
    const combatant = ENC.normalizeCombatant(
      {
        ...ENC.deepClone(entry),
        id: ENC.makeId("cmb"),
        sourceLibraryId: entry.id,
        initiative,
        hp: entry.maxHp ?? "",
        conditionTrack: "Normal",
        dnd5eConditions: [],
        dnd5eExhaustion: 0,
        visibleStatus: "",
        combatState: "active",
        hidden: Boolean(hidden),
        delayed: false,
        ready: false,
        createdOrder: Date.now() + Math.random(),
      },
      entry.systemId,
      entry.customProfile,
    );
    this.encounter.combatants.push(combatant);
    ENC.sortCombatants(this.encounter.combatants);
    if (!this.encounter.currentId)
      this.encounter.currentId =
        this.encounter.combatants.find((c) => c.combatState === "active")?.id ||
        combatant.id;
    await this.save("combatant added");

    // Phase 3.1.10: verify that the combatant was actually persisted to the
    // active encounter before reporting success to the Compendium workflow.
    const persistedEncounter = await ENC.db.getActiveEncounter();
    const persistedCombatant = persistedEncounter?.combatants?.find(
      (item) => item.id === combatant.id,
    );
    if (!persistedCombatant) {
      throw new Error(
        `${combatant.name || "Combatant"} was not found after saving the encounter.`,
      );
    }

    this.encounter = persistedEncounter;
    ENC.sortCombatants(this.encounter.combatants);
    this.render();
    return persistedCombatant;
  },

  async addCompendiumEntry(entry, initiative = 10, hidden = false) {
    const normalizedEntry = ENC.normalizeLibraryEntry({
      ...ENC.deepClone(entry),
      id: entry.id || ENC.makeId("cmp"),
    });
    const combatant = ENC.normalizeCombatant(
      {
        ...normalizedEntry,
        id: ENC.makeId("cmb"),
        sourceLibraryId: null,
        initiative,
        hp: normalizedEntry.maxHp ?? "",
        conditionTrack: "Normal",
        dnd5eConditions: [],
        dnd5eExhaustion: 0,
        visibleStatus: "",
        combatState: "active",
        hidden: Boolean(hidden),
        delayed: false,
        ready: false,
        createdOrder: Date.now() + Math.random(),
      },
      normalizedEntry.systemId,
      normalizedEntry.customProfile,
    );
    this.encounter.combatants.push(combatant);
    ENC.sortCombatants(this.encounter.combatants);
    if (!this.encounter.currentId) {
      this.encounter.currentId =
        this.encounter.combatants.find((c) => c.combatState === "active")?.id ||
        combatant.id;
    }
    await this.save("compendium combatant added");

    // Phase 3.1.10: read the encounter back from IndexedDB so Add to Encounter
    // only reports success after persistence has been confirmed.
    const persistedEncounter = await ENC.db.getActiveEncounter();
    const persistedCombatant = persistedEncounter?.combatants?.find(
      (item) => item.id === combatant.id,
    );
    if (!persistedCombatant) {
      throw new Error(
        `${combatant.name || "Combatant"} was not found after saving the encounter.`,
      );
    }

    this.encounter = persistedEncounter;
    ENC.sortCombatants(this.encounter.combatants);
    this.render();
    return persistedCombatant;
  },

  async quickAdd() {
    const name = document.getElementById("quickName").value.trim();
    if (!name) return ENC.app.toast("Enter a combatant name.");
    const combatant = ENC.normalizeCombatant(
      {
        id: ENC.makeId("cmb"),
        name,
        type: document.getElementById("quickType").value,
        systemId: this.encounter.systemId,
        customProfile: ENC.deepClone(this.encounter.customProfile),
        initiative: Number(
          document.getElementById("quickInitiative").value || 10,
        ),
        maxHp: document.getElementById("quickMaxHp")?.value ?? "",
        hp: document.getElementById("quickMaxHp")?.value ?? "",
        hidden: Boolean(document.getElementById("quickHiddenOnAdd")?.checked),
        createdOrder: Date.now() + Math.random(),
      },
      this.encounter.systemId,
      this.encounter.customProfile,
    );
    this.encounter.combatants.push(combatant);
    ENC.sortCombatants(this.encounter.combatants);
    if (!this.encounter.currentId) this.encounter.currentId = combatant.id;
    document.getElementById("quickName").value = "";
    const quickMaxHp = document.getElementById("quickMaxHp");
    if (quickMaxHp) quickMaxHp.value = "";
    await this.save("quick combatant added");
    this.render();
    ENC.app.toast(
      `${combatant.name} added${combatant.hidden ? " hidden from players" : ""}.`,
    );
  },

  getCurrentIndex() {
    return this.encounter.combatants.findIndex(
      (c) => c.id === this.encounter.currentId,
    );
  },

  getCurrentCombatant() {
    if (!this.encounter?.currentId) return null;

    return (
      this.encounter.combatants.find(
        (combatant) => combatant.id === this.encounter.currentId,
      ) || null
    );
  },

  getDnd5eDeathSaves(combatant) {
    const source = combatant?.dnd5eDeathSaves || {};
    return {
      successes: Math.max(
        0,
        Math.min(3, Math.trunc(ENC.finiteNumber(source.successes, 0))),
      ),
      failures: Math.max(
        0,
        Math.min(3, Math.trunc(ENC.finiteNumber(source.failures, 0))),
      ),
    };
  },

  resetDnd5eDeathSaves(combatant) {
    if (!combatant) return;
    combatant.dnd5eDeathSaves = { successes: 0, failures: 0 };
  },

  addDnd5eUnconscious(combatant) {
    if (!combatant || combatant.systemId !== "dnd5e") return;
    if (!Array.isArray(combatant.dnd5eConditions)) {
      combatant.dnd5eConditions = [];
    }
    if (!combatant.dnd5eConditions.includes("Unconscious")) {
      combatant.dnd5eConditions.push("Unconscious");
    }
  },

  removeDnd5eUnconscious(combatant) {
    if (!combatant || !Array.isArray(combatant.dnd5eConditions)) return;
    combatant.dnd5eConditions = combatant.dnd5eConditions.filter(
      (condition) => condition !== "Unconscious",
    );
  },

  recoveryLabel(combatant) {
    const state = combatant?.recoveryState || "normal";
    const labels = {
      normal: "Normal",
      downed: "Downed",
      stable: "Stable",
      dead: "Dead",
    };
    return labels[state] || "Normal";
  },

  async setRecoveryState(combatant, state) {
    if (!combatant || !ENC.RECOVERY_STATES.has(state)) return false;

    const previousState = combatant.recoveryState || "normal";
    combatant.recoveryState = state;

    if (state === "downed") {
      combatant.combatState = "active";
      combatant.delayed = false;
      combatant.ready = false;
      combatant.hp = 0;

      if (previousState !== "downed") {
        this.resetDnd5eDeathSaves(combatant);
      }

      if (combatant.systemId === "dnd5e") {
        this.addDnd5eUnconscious(combatant);
      }

      if (combatant.systemId === "swse") {
        combatant.conditionTrack = "Helpless";
      }
    } else if (state === "stable") {
      combatant.combatState = "active";
      combatant.delayed = false;
      combatant.ready = false;
      combatant.hp = 0;

      if (combatant.systemId === "dnd5e") {
        this.resetDnd5eDeathSaves(combatant);
        this.addDnd5eUnconscious(combatant);
      }
    } else if (state === "dead") {
      combatant.combatState = "inactive";
      combatant.delayed = false;
      combatant.ready = false;

      if (combatant.systemId === "dnd5e") {
        this.removeDnd5eUnconscious(combatant);
      }

      if (this.encounter.currentId === combatant.id) {
        this.encounter.currentId = null;
        this.currentTurnConditionEditorOpen = false;
        this.currentTurnRecoveryOpen = false;
      }
    } else if (state === "normal") {
      this.resetDnd5eDeathSaves(combatant);
      this.removeDnd5eUnconscious(combatant);
    }

    if (state !== previousState) {
      const recoveryEvent = {
        downed: "downed",
        stable: "stabilized",
        dead: "dead",
      }[state];
      if (recoveryEvent) this.triggerCombatEventSounds(recoveryEvent);
    }

    await this.save(`recovery: ${state}`);
    this.render();
    return true;
  },

  triggerCombatEventSounds(...eventNames) {
    if (!this.settings().combatEventSoundsEnabled || !ENC.audio?.playCue) return false;

    const soundscape = ENC.normalizeSoundscape(this.encounter?.soundscape);
    const requested = [...new Set(eventNames.flat().filter((eventName) =>
      ENC.COMBAT_EVENT_SOUND_EVENT_IDS.has(eventName),
    ))];
    const played = new Set();
    let started = false;

    for (const eventName of requested) {
      const trigger = soundscape.eventTriggers?.[eventName];
      if (!trigger?.asset) continue;

      // A single Event Sound card can be checked for multiple events. If one
      // DM action emits more than one of those events, play that card once.
      const signature = `${trigger.asset}\u0000${Number(trigger.volume ?? 0.8)}`;
      if (played.has(signature)) continue;
      played.add(signature);
      started = true;

      Promise.resolve(ENC.audio.playCue(trigger)).catch((error) => {
        ENC.app?.toast?.(error?.message || "Combat event sound could not start.");
      });
    }

    return started;
  },

  triggerCombatEventSound(eventName) {
    return this.triggerCombatEventSounds(eventName);
  },

  async setCombatantHidden(combatant, hidden) {
    if (!combatant) return false;
    const nextHidden = Boolean(hidden);
    if (Boolean(combatant.hidden) === nextHidden) return true;
    combatant.hidden = nextHidden;
    this.triggerCombatEventSounds(nextHidden ? "hidden" : "revealed");
    await this.save(nextHidden ? "combatant hidden" : "combatant revealed");
    this.render();
    return true;
  },

  async toggleCombatantHidden(combatant) {
    return this.setCombatantHidden(combatant, !combatant?.hidden);
  },

  async markCombatantDefeated(combatant) {
    if (!combatant) return false;

    const wasDefeated = combatant.combatState === "defeated";
    combatant.combatState = "defeated";
    combatant.delayed = false;
    combatant.ready = false;
    combatant.recoveryState = "normal";
    this.resetDnd5eDeathSaves(combatant);
    this.removeDnd5eUnconscious(combatant);

    if (this.encounter.currentId === combatant.id) {
      this.encounter.currentId = null;
      this.currentTurnConditionEditorOpen = false;
      this.currentTurnRecoveryOpen = false;
    }

    if (!wasDefeated) this.triggerCombatEventSound("defeated");
    await this.save("state: defeated");
    this.render();
    return true;
  },

  async returnCombatantToCombat(combatant, takeTurn = false) {
    if (!combatant) return false;

    let currentHp = ENC.finiteNumber(combatant.hp, 0);
    if (currentHp <= 0) {
      const requested = prompt("HP to restore when returning to combat:", "1");
      if (requested === null) return false;

      const parsed = Number(requested);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        ENC.app.toast("Enter an HP value greater than 0.");
        return false;
      }

      const max =
        combatant.maxHp === "" ? null : ENC.finiteNumber(combatant.maxHp, null);
      currentHp =
        max !== null && Number.isFinite(max) ? Math.min(max, parsed) : parsed;
      combatant.hp = currentHp;
    }

    combatant.recoveryState = "normal";
    combatant.combatState = "active";
    combatant.delayed = false;
    combatant.ready = false;
    this.resetDnd5eDeathSaves(combatant);
    this.removeDnd5eUnconscious(combatant);

    if (
      combatant.systemId === "swse" &&
      combatant.conditionTrack === "Helpless"
    ) {
      combatant.conditionTrack = "-10";
    }

    if (takeTurn) {
      this.encounter.currentId = combatant.id;
    }

    this.currentTurnConditionEditorOpen = false;
    this.currentTurnRecoveryOpen = false;

    this.triggerCombatEventSounds(
      "returned",
      ...(takeTurn ? ["turnStart"] : []),
    );

    await this.save("combatant returned to combat");
    this.render();
    if (takeTurn) this.followCurrentTurn();
    return true;
  },

  async recordDnd5eDeathSave(
    combatant,
    { successes = 0, failures = 0, message = "", eventSoundExtras = [] } = {},
  ) {
    if (
      !combatant ||
      combatant.systemId !== "dnd5e" ||
      combatant.recoveryState !== "downed"
    ) {
      return false;
    }

    const saves = this.getDnd5eDeathSaves(combatant);
    saves.successes = Math.min(3, saves.successes + successes);
    saves.failures = Math.min(3, saves.failures + failures);
    combatant.dnd5eDeathSaves = saves;

    if (saves.failures >= 3) {
      combatant.recoveryState = "dead";
      combatant.combatState = "inactive";
      combatant.delayed = false;
      combatant.ready = false;
      this.removeDnd5eUnconscious(combatant);

      if (this.encounter.currentId === combatant.id) {
        this.encounter.currentId = null;
        this.currentTurnConditionEditorOpen = false;
        this.currentTurnRecoveryOpen = false;
      }

      this.triggerCombatEventSounds(
        "deathSaveFailure",
        "dead",
        ...eventSoundExtras,
      );
      await this.save("D&D 5E death saves failed");
      this.render();
      ENC.app.toast(
        message
          ? `${message} ${combatant.name} has died.`
          : `${combatant.name} has died.`,
      );
      return true;
    }

    if (saves.successes >= 3) {
      combatant.recoveryState = "stable";
      this.resetDnd5eDeathSaves(combatant);
      this.addDnd5eUnconscious(combatant);

      this.triggerCombatEventSounds(
        "deathSaveSuccess",
        "stabilized",
        ...eventSoundExtras,
      );
      await this.save("D&D 5E combatant stabilized");
      this.render();
      ENC.app.toast(
        message
          ? `${message} ${combatant.name} is stable.`
          : `${combatant.name} is stable.`,
      );
      return true;
    }

    const deathSaveEvents = [...eventSoundExtras];
    if (successes > 0) deathSaveEvents.push("deathSaveSuccess");
    if (failures > 0) deathSaveEvents.push("deathSaveFailure");
    this.triggerCombatEventSounds(deathSaveEvents);
    await this.save("D&D 5E death save");
    this.render();
    if (message) ENC.app.toast(message);
    return true;
  },

  async rollDnd5eDeathSave(combatant) {
    if (
      !combatant ||
      combatant.systemId !== "dnd5e" ||
      combatant.recoveryState !== "downed"
    ) {
      ENC.app.toast(
        "Death saves are only available for a downed D&D 5E combatant.",
      );
      return false;
    }

    const roll = Math.floor(Math.random() * 20) + 1;

    if (roll === 20) {
      combatant.hp = 1;
      combatant.recoveryState = "normal";
      combatant.combatState = "active";
      combatant.delayed = false;
      combatant.ready = false;
      this.resetDnd5eDeathSaves(combatant);
      this.removeDnd5eUnconscious(combatant);
      this.currentTurnRecoveryOpen = false;

      this.triggerCombatEventSounds("deathSaveSuccess");
      await this.save("D&D 5E natural 20 death save");
      this.render();
      ENC.app.toast(`${combatant.name} rolled a natural 20 and regains 1 HP.`);
      return true;
    }

    if (roll === 1) {
      return this.recordDnd5eDeathSave(combatant, {
        failures: 2,
        message: `${combatant.name} rolled a natural 1 — two death-save failures.`,
      });
    }

    if (roll >= 10) {
      return this.recordDnd5eDeathSave(combatant, {
        successes: 1,
        message: `${combatant.name} rolled ${roll} — death-save success.`,
      });
    }

    return this.recordDnd5eDeathSave(combatant, {
      failures: 1,
      message: `${combatant.name} rolled ${roll} — death-save failure.`,
    });
  },

  followCurrentTurn() {
    requestAnimationFrame(() => {
      const currentCard = document.querySelector(
        "#combatantList .combatant-card.current",
      );

      if (!currentCard) return;

      currentCard.scrollIntoView({
        behavior: "smooth",
        block: "center",
        inline: "nearest",
      });
    });
  },

  async moveTurn(direction) {
    const all = this.encounter.combatants;
    if (!all.length) return;

    ENC.sortCombatants(all);
    const transition = ENC.calculateTurnMove(
      all,
      this.encounter.currentId,
      this.encounter.round,
      direction,
    );

    if (!transition.moved) {
      return ENC.app.toast(
        "No active combatants are available in normal initiative.",
      );
    }

    const hadCurrent = this.getCurrentIndex() >= 0;
    this.encounter.currentId = transition.currentId;
    this.encounter.round = transition.round;
    this.currentTurnConditionEditorOpen = false;
    this.currentTurnRecoveryOpen = false;
    this.triggerCombatEventSounds("turnStart");

    await this.save(
      hadCurrent ? (direction > 0 ? "next turn" : "previous turn") : "turn set",
    );

    this.render();
    this.followCurrentTurn();
  },

  async setHp(combatant, value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return false;

    const previousHp = ENC.finiteNumber(combatant.hp, 0);
    const max =
      combatant.maxHp === "" ? null : ENC.finiteNumber(combatant.maxHp, null);
    let next = Math.max(0, parsed);
    if (max !== null && Number.isFinite(max)) next = Math.min(max, next);

    if (combatant.hp === next) return true;
    combatant.hp = next;
    const combatEvents = [];
    if (next < previousHp) combatEvents.push("damage");
    if (next > previousHp) combatEvents.push("healing");

    // D&D player characters automatically enter recovery at 0 HP. Other
    // combatants stay DM-controlled so enemies/NPCs are not forced to roll
    // death saves unless the DM explicitly marks them Downed.
    if (
      combatant.systemId === "dnd5e" &&
      combatant.type === "player" &&
      previousHp > 0 &&
      next === 0 &&
      combatant.recoveryState !== "dead" &&
      combatant.combatState !== "defeated"
    ) {
      combatant.recoveryState = "downed";
      combatant.combatState = "active";
      combatant.delayed = false;
      combatant.ready = false;
      this.resetDnd5eDeathSaves(combatant);
      this.addDnd5eUnconscious(combatant);
      combatEvents.push("downed");
      if (this.encounter.currentId === combatant.id) {
        this.currentTurnRecoveryOpen = true;
      }
    }

    // Healing a Downed or Stable combatant above 0 HP returns them to normal
    // participation. A combatant marked Dead still requires Return to Combat.
    if (next > 0 && ["downed", "stable"].includes(combatant.recoveryState)) {
      combatant.recoveryState = "normal";
      combatant.combatState = "active";
      combatant.delayed = false;
      combatant.ready = false;
      this.resetDnd5eDeathSaves(combatant);
      this.removeDnd5eUnconscious(combatant);
      if (this.encounter.currentId === combatant.id) {
        this.currentTurnRecoveryOpen = false;
      }

      if (
        combatant.systemId === "swse" &&
        combatant.conditionTrack === "Helpless"
      ) {
        combatant.conditionTrack = "-10";
      }
    }

    this.triggerCombatEventSounds(combatEvents);
    await this.save();
    this.render();
    return true;
  },

  async changeHp(combatant, amount) {
    const current = ENC.finiteNumber(combatant.hp, 0);
    const delta = ENC.finiteNumber(amount, 0);

    if (
      combatant.systemId === "dnd5e" &&
      current <= 0 &&
      delta < 0 &&
      ["downed", "stable"].includes(combatant.recoveryState)
    ) {
      if (combatant.recoveryState === "stable") {
        combatant.recoveryState = "downed";
        this.addDnd5eUnconscious(combatant);
      }
      return this.recordDnd5eDeathSave(combatant, {
        failures: 1,
        eventSoundExtras: ["damage"],
        message:
          `${combatant.name} took damage at 0 HP — one death-save failure. ` +
          "If the damage was a critical hit, add one additional failure manually.",
      });
    }

    return this.setHp(combatant, current + delta);
  },

  async customHp(combatant, heal = false) {
    const amount = Number(
      prompt(heal ? "Healing amount:" : "Damage amount:", "1"),
    );
    if (!Number.isFinite(amount) || amount < 0) return;
    await this.changeHp(combatant, heal ? amount : -amount);
  },

  async setState(combatant, state) {
    if (state === "defeated") {
      return this.markCombatantDefeated(combatant);
    }

    combatant.combatState = state;
    combatant.delayed = state === "delayed";
    combatant.ready = state === "ready";
    if (
      ["inactive", "delayed", "ready"].includes(state) &&
      this.encounter.currentId === combatant.id
    ) {
      this.encounter.currentId = null;
      this.currentTurnConditionEditorOpen = false;
      this.currentTurnRecoveryOpen = false;
    }

    await this.save(`state: ${state}`);
    this.render();
    return true;
  },

  async resumeCombatant(combatant, takeTurn = false) {
    const requiresReturn =
      combatant.recoveryState === "dead" ||
      ["defeated", "inactive"].includes(combatant.combatState);

    if (requiresReturn || (!takeTurn && combatant.recoveryState !== "normal")) {
      return this.returnCombatantToCombat(combatant, takeTurn);
    }

    combatant.combatState = "active";
    combatant.delayed = false;
    combatant.ready = false;

    if (takeTurn) {
      this.encounter.currentId = combatant.id;
      this.currentTurnConditionEditorOpen = false;
      this.currentTurnRecoveryOpen = false;
      this.triggerCombatEventSounds("turnStart");
    }

    await this.save(
      takeTurn ? "delayed/readied action triggered" : "combatant restored",
    );

    this.render();

    if (takeTurn) this.followCurrentTurn();
    return true;
  },

  statSummary(combatant) {
    const profile = ENC.getSystemProfile(
      combatant.systemId,
      combatant.customProfile,
    );
    return profile.stats
      .map((stat) => {
        const value = combatant.stats?.[stat.key];
        return value !== "" && value !== undefined
          ? `${stat.label} ${value}`
          : null;
      })
      .filter(Boolean)
      .join(" | ");
  },

  primaryDefenseSummary(combatant) {
    const stats = combatant.stats || {};

    if (combatant.systemId === "dnd5e") {
      return [{ label: "AC", value: stats.armorClass }];
    }

    if (combatant.systemId === "swse") {
      return [
        { label: "REF", value: stats.refDefense },
        { label: "FORT", value: stats.fortDefense },
        { label: "WILL", value: stats.willDefense },
      ];
    }

    if (combatant.systemId === "generic") {
      return [{ label: "DEF", value: stats.defense }];
    }

    const profile = ENC.getSystemProfile(
      combatant.systemId,
      combatant.customProfile,
    );

    return (profile.stats || []).slice(0, 3).map((stat) => ({
      label: stat.label,
      value: stats[stat.key],
    }));
  },

  hpMetrics(combatant) {
    const hasCurrent = combatant.hp !== "" && combatant.hp !== null;
    const hasMax = combatant.maxHp !== "" && combatant.maxHp !== null;
    const current = hasCurrent ? ENC.finiteNumber(combatant.hp, 0) : null;
    const max = hasMax ? ENC.finiteNumber(combatant.maxHp, 0) : null;

    if (current === null || max === null || max <= 0) {
      return {
        current,
        max,
        percent: null,
        state: "unknown",
      };
    }

    const percent = Math.max(0, Math.min(100, (current / max) * 100));
    let state = "healthy";
    if (current <= 0) state = "defeated";
    else if (percent <= 25) state = "critical";
    else if (percent <= 50) state = "wounded";

    return { current, max, percent, state };
  },

  portraitElement(combatant) {
    const box = document.createElement("div");
    box.className = "combatant-portrait";
    if (combatant.portrait) {
      const img = document.createElement("img");
      img.src = combatant.portrait;
      img.alt = "";
      box.appendChild(img);
    } else {
      box.textContent = combatant.name.charAt(0).toUpperCase();
    }
    return box;
  },

  createField(labelText, value, onChange, type = "text", options = {}) {
    const label = document.createElement("label");
    label.className = "compact-control";
    const span = document.createElement("span");
    span.textContent = labelText;
    const input = document.createElement("input");
    input.type = type;
    input.value = value ?? "";
    if (typeof options.onInput === "function") {
      input.addEventListener("input", () => options.onInput(input.value));
    }
    input.addEventListener("change", async () => onChange(input.value));
    label.append(span, input);
    return label;
  },

  createActionButton(text, onClick, options = {}) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    if (options.className) button.className = options.className;
    if (options.title) button.title = options.title;
    if (options.disabled) button.disabled = true;
    button.addEventListener("click", onClick);
    return button;
  },

  createStatusBadge(text, variant = "status") {
    const badge = document.createElement("span");
    badge.className = `combatant-status-badge ${variant}`;
    badge.textContent = text;
    return badge;
  },

  renderAbilities(container, combatant) {
    if (!this.modules().abilities || !combatant.abilities?.length) return;
    const box = document.createElement("div");
    box.className = "module-box";
    box.innerHTML = "<strong>Abilities</strong>";
    for (const ability of combatant.abilities) {
      const row = document.createElement("div");
      row.className = "ability-row";
      const name = document.createElement("span");
      name.textContent = ability.name;
      const uses = document.createElement("span");
      uses.textContent =
        ability.usesMax === ""
          ? ""
          : `${ability.usesRemaining}/${ability.usesMax}`;
      const use = document.createElement("button");
      use.textContent = "Use";
      use.disabled =
        ability.usesMax !== "" && Number(ability.usesRemaining) <= 0;
      use.addEventListener("click", async () => {
        if (ability.usesMax !== "")
          ability.usesRemaining = Math.max(
            0,
            Number(ability.usesRemaining) - 1,
          );
        await this.save();
        this.render();
      });
      row.append(name, uses, use);
      if (ability.description) {
        const description = document.createElement("div");
        description.className = "ability-description";
        description.textContent = ability.description;
        row.appendChild(description);
      }
      box.appendChild(row);
    }
    container.appendChild(box);
  },

  renderResources(container, combatant) {
    if (!this.modules().resources || !combatant.resources?.length) return;
    const box = document.createElement("div");
    box.className = "module-box";
    box.innerHTML = "<strong>Resources</strong>";
    for (const resource of combatant.resources) {
      const row = document.createElement("div");
      row.className = "resource-row";
      const name = document.createElement("span");
      name.textContent = `${resource.name}: ${resource.current}/${resource.max}`;
      const minus = document.createElement("button");
      minus.textContent = "−";
      minus.addEventListener("click", async () => {
        resource.current = Math.max(0, Number(resource.current) - 1);
        await this.save();
        this.render();
      });
      const plus = document.createElement("button");
      plus.textContent = "+";
      plus.addEventListener("click", async () => {
        resource.current = Math.min(
          Number(resource.max),
          Number(resource.current) + 1,
        );
        await this.save();
        this.render();
      });
      row.append(name, minus, plus);
      box.appendChild(row);
    }
    container.appendChild(box);
  },

  renderHpCell(combatant) {
    const metrics = this.hpMetrics(combatant);
    const cell = document.createElement("div");
    cell.className = "combatant-hp-cell";

    const value = document.createElement("div");
    value.className = "combatant-hp-value combatant-hp-editor";

    const input = document.createElement("input");
    input.className = "combatant-hp-input";
    input.type = "number";
    input.min = "0";
    input.step = "1";
    input.inputMode = "numeric";
    input.value = metrics.current === null ? "" : String(metrics.current);
    input.placeholder = "—";
    input.setAttribute("aria-label", `Current HP for ${combatant.name}`);
    input.title = "Enter exact current HP and press Enter or click away";
    if (metrics.max !== null && Number.isFinite(metrics.max)) {
      input.max = String(metrics.max);
    }

    const originalValue = input.value;
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        input.blur();
      } else if (event.key === "Escape") {
        input.value = originalValue;
        input.blur();
      }
    });
    input.addEventListener("change", async () => {
      if (input.value.trim() === "") {
        input.value = originalValue;
        return;
      }
      const accepted = await this.setHp(combatant, input.value);
      if (!accepted) input.value = originalValue;
    });

    value.appendChild(input);
    if (metrics.max !== null && metrics.max > 0) {
      const max = document.createElement("span");
      max.className = "combatant-hp-max";
      max.textContent = `/ ${metrics.max}`;
      value.appendChild(max);
    }
    cell.appendChild(value);

    const track = document.createElement("div");
    track.className = `combatant-hp-track ${metrics.state}`;
    const fill = document.createElement("div");
    fill.className = "combatant-hp-fill";
    fill.style.width = `${metrics.percent ?? 0}%`;
    track.appendChild(fill);
    if (metrics.percent === null) track.classList.add("no-meter");
    cell.appendChild(track);

    return cell;
  },

  renderDefenseCell(combatant) {
    const cell = document.createElement("div");
    cell.className = "combatant-defense-cell";

    const defenses = this.primaryDefenseSummary(combatant).filter(
      (item) =>
        item.value !== "" && item.value !== undefined && item.value !== null,
    );

    if (!defenses.length) {
      cell.textContent = "—";
      return cell;
    }

    for (const item of defenses) {
      const pill = document.createElement("span");
      pill.className = "defense-stat-pill";
      const label = document.createElement("small");
      label.textContent = item.label;
      const value = document.createElement("strong");
      value.textContent = item.value;
      pill.append(label, value);
      cell.appendChild(pill);
    }

    return cell;
  },

  renderStatusCell(combatant) {
    const cell = document.createElement("div");
    cell.className = "combatant-status-cell";
    let count = 0;

    const add = (text, variant) => {
      if (!text) return;
      cell.appendChild(this.createStatusBadge(text, variant));
      count += 1;
    };

    if (combatant.systemId === "dnd5e") {
      for (const condition of combatant.dnd5eConditions || []) {
        add(condition, "condition");
      }
      if (Number(combatant.dnd5eExhaustion) > 0) {
        add(`Exhaustion ${combatant.dnd5eExhaustion}`, "exhaustion");
      }
    }

    const profile = ENC.getSystemProfile(
      combatant.systemId,
      combatant.customProfile,
    );
    if (profile.usesConditionTrack && combatant.conditionTrack !== "Normal") {
      add(`CT ${combatant.conditionTrack}`, "warning");
    }

    add(combatant.visibleStatus, "status");

    if (combatant.recoveryState && combatant.recoveryState !== "normal") {
      add(this.recoveryLabel(combatant), `recovery-${combatant.recoveryState}`);
    }

    if (combatant.combatState && combatant.combatState !== "active") {
      add(combatant.combatState, "state");
    }
    if (combatant.hidden) add("Hidden", "muted");

    if (!count) {
      const empty = document.createElement("span");
      empty.className = "combatant-status-empty";
      empty.textContent = "—";
      cell.appendChild(empty);
    }

    return cell;
  },

  renderConditionEditor(combatant, options = {}) {
    const modules = this.modules();
    const panel = document.createElement("div");
    panel.className = "combatant-inline-editor combatant-condition-editor";

    const heading = document.createElement("div");
    heading.className = "combatant-inline-editor-heading";
    const title = document.createElement("strong");
    title.textContent = "Conditions & Status";
    const close = this.createActionButton(
      "Close",
      () => {
        if (typeof options.onClose === "function") {
          options.onClose();
        } else {
          this.conditionEditorIds.delete(combatant.id);
        }

        this.render();
      },
      { className: "text-button" },
    );
    heading.append(title, close);
    panel.appendChild(heading);

    const controls = document.createElement("div");
    controls.className = "combatant-inline-control-grid";

    if (modules.conditions && combatant.systemId === "dnd5e") {
      const conditionLabel = document.createElement("label");
      conditionLabel.className = "compact-control";
      const conditionLabelText = document.createElement("span");
      conditionLabelText.textContent = "Add 5E Condition";
      const conditionSelect = document.createElement("select");
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = "Choose condition…";
      conditionSelect.appendChild(placeholder);

      const activeConditions = Array.isArray(combatant.dnd5eConditions)
        ? combatant.dnd5eConditions
        : [];
      for (const condition of ENC.DND5E_CONDITIONS) {
        if (activeConditions.includes(condition)) continue;
        const option = document.createElement("option");
        option.value = condition;
        option.textContent = condition;
        conditionSelect.appendChild(option);
      }
      conditionSelect.addEventListener("change", async () => {
        const condition = conditionSelect.value;
        if (!condition) return;
        if (!Array.isArray(combatant.dnd5eConditions)) {
          combatant.dnd5eConditions = [];
        }
        if (!combatant.dnd5eConditions.includes(condition)) {
          combatant.dnd5eConditions.push(condition);
        }
        await this.save();
        this.render();
      });
      conditionLabel.append(conditionLabelText, conditionSelect);
      controls.appendChild(conditionLabel);

      const exhaustionLabel = document.createElement("label");
      exhaustionLabel.className = "compact-control";
      const exhaustionText = document.createElement("span");
      exhaustionText.textContent = "Exhaustion";
      const exhaustionSelect = document.createElement("select");
      for (
        let level = ENC.DND5E_EXHAUSTION_MIN;
        level <= ENC.DND5E_EXHAUSTION_MAX;
        level += 1
      ) {
        const option = document.createElement("option");
        option.value = String(level);
        option.textContent = level === 0 ? "None" : `Level ${level}`;
        exhaustionSelect.appendChild(option);
      }
      exhaustionSelect.value = String(combatant.dnd5eExhaustion ?? 0);
      exhaustionSelect.addEventListener("change", async () => {
        combatant.dnd5eExhaustion =
          Number.parseInt(exhaustionSelect.value, 10) || 0;
        await this.save();
        this.render();
      });
      exhaustionLabel.append(exhaustionText, exhaustionSelect);
      controls.appendChild(exhaustionLabel);
    }

    const profile = ENC.getSystemProfile(
      combatant.systemId,
      combatant.customProfile,
    );
    if (modules.conditions && profile.usesConditionTrack) {
      const conditionTrackLabel = document.createElement("label");
      conditionTrackLabel.className = "compact-control";
      const label = document.createElement("span");
      label.textContent = "Condition Track";
      const select = document.createElement("select");
      for (const value of ["Normal", "-1", "-2", "-5", "-10", "Helpless"]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = value;
        select.appendChild(option);
      }
      select.value = combatant.conditionTrack;
      select.addEventListener("change", async () => {
        combatant.conditionTrack = select.value;
        await this.save();
        this.render();
      });
      conditionTrackLabel.append(label, select);
      controls.appendChild(conditionTrackLabel);
    }

    if (modules.status) {
      controls.appendChild(
        this.createField(
          "Visible Status",
          combatant.visibleStatus,
          async (value) => {
            combatant.visibleStatus = value.trim();
            await this.save();
            this.render();
          },
          "text",
          {
            // Keep the in-memory encounter current on every keystroke. If the
            // DM exits while the field still has focus, the final shutdown
            // backup/save path will still see the latest player-facing status.
            onInput: (value) => {
              combatant.visibleStatus = value;
            },
          },
        ),
      );
    }

    panel.appendChild(controls);

    if (combatant.systemId === "dnd5e" && combatant.dnd5eConditions?.length) {
      const tags = document.createElement("div");
      tags.className = "dnd5e-condition-tags compact-condition-tags";
      for (const condition of combatant.dnd5eConditions) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "dnd5e-condition-chip";
        chip.textContent = `${condition} ×`;
        chip.title = `Remove ${condition}`;
        chip.addEventListener("click", async () => {
          combatant.dnd5eConditions = combatant.dnd5eConditions.filter(
            (activeCondition) => activeCondition !== condition,
          );
          await this.save();
          this.render();
        });
        tags.appendChild(chip);
      }
      panel.appendChild(tags);
    }

    return panel;
  },

  renderAdvancedDetails(combatant) {
    const modules = this.modules();
    const detail = document.createElement("div");
    detail.className = "combatant-expanded-detail";

    const editGrid = document.createElement("div");
    editGrid.className = "combatant-detail-grid";
    editGrid.appendChild(
      this.createField(
        "Initiative",
        combatant.initiative,
        async (value) => {
          combatant.initiative = Number(value || 0);
          ENC.sortCombatants(this.encounter.combatants);
          await this.save();
          this.render();
        },
        "number",
      ),
    );

    if (modules.hp) {
      editGrid.appendChild(
        this.createField(
          "Current HP",
          combatant.hp,
          async (value) => {
            await this.setHp(combatant, value);
          },
          "number",
        ),
      );
    }

    const stats = document.createElement("div");
    stats.className = "combatant-detail-summary";
    // Custom system labels and stats are user-entered or imported text.
    // Never interpret them as HTML.
    const systemCaption = document.createElement("span");
    systemCaption.textContent = "System";
    const systemName = document.createElement("strong");
    systemName.textContent = ENC.getSystemLabel(
      combatant.systemId,
      combatant.customProfile,
    );
    const statText = document.createElement("small");
    statText.textContent = this.statSummary(combatant) || "No system stats";
    stats.append(systemCaption, systemName, statText);
    editGrid.appendChild(stats);
    detail.appendChild(editGrid);

    const actionGroups = document.createElement("div");
    actionGroups.className = "combatant-secondary-actions";

    if (modules.combatControls && modules.hp) {
      actionGroups.append(
        this.createActionButton("Damage…", () =>
          this.customHp(combatant, false),
        ),
        this.createActionButton("Heal…", () => this.customHp(combatant, true)),
      );
    }

    if (modules.combatControls) {
      actionGroups.append(
        this.createActionButton("Delay", () =>
          this.setState(combatant, "delayed"),
        ),
        this.createActionButton("Ready", () =>
          this.setState(combatant, "ready"),
        ),
        this.createActionButton("Mark Downed", () =>
          this.setRecoveryState(combatant, "downed"),
        ),
        this.createActionButton("Mark Dead", () =>
          this.setRecoveryState(combatant, "dead"),
        ),
        this.createActionButton("Defeated", () =>
          this.markCombatantDefeated(combatant),
        ),
        this.createActionButton("Inactive", () =>
          this.setState(combatant, "inactive"),
        ),
        this.createActionButton(
          combatant.recoveryState !== "normal" ||
            ["defeated", "inactive"].includes(combatant.combatState)
            ? "Return to Combat"
            : combatant.delayed || combatant.ready
              ? "Trigger / Resume"
              : "Restore Active",
          () =>
            this.resumeCombatant(
              combatant,
              combatant.delayed || combatant.ready,
            ),
        ),
      );
    }

    if (modules.hiddenCombatants) {
      actionGroups.appendChild(
        this.createActionButton(
          combatant.hidden ? "Reveal to Players" : "Hide from Players",
          () => this.toggleCombatantHidden(combatant),
        ),
      );
    }

    if (combatant.sourceLibraryId) {
      actionGroups.appendChild(
        this.createActionButton(
          "Sync from Library",
          () => this.syncCombatantFromLibrary(combatant),
          {
            className: "library-sync-action",
            title:
              "Refresh Max HP, stats, abilities, notes, portrait, and identity from the Library while preserving Current HP and live combat state.",
          },
        ),
      );
    }

    const remove = this.createActionButton(
      "Remove from Encounter",
      async () => {
        if (
          !confirm(
            `Remove ${combatant.name} from this encounter? The permanent library entry is not affected.`,
          )
        )
          return;
        this.encounter.combatants = this.encounter.combatants.filter(
          (c) => c.id !== combatant.id,
        );
        this.expandedCombatantIds.delete(combatant.id);
        this.conditionEditorIds.delete(combatant.id);
        if (this.encounter.currentId === combatant.id)
          this.encounter.currentId = null;
        await this.save("combatant removed");
        this.render();
      },
      { className: "danger-outline" },
    );
    actionGroups.appendChild(remove);
    detail.appendChild(actionGroups);

    if (modules.notes && combatant.notes) {
      const notes = document.createElement("div");
      notes.className = "combatant-detail-notes";
      const strong = document.createElement("strong");
      strong.textContent = "DM Notes";
      const text = document.createElement("div");
      text.textContent = combatant.notes;
      notes.append(strong, text);
      detail.appendChild(notes);
    }

    this.renderAbilities(detail, combatant);
    this.renderResources(detail, combatant);
    return detail;
  },

  renderCombatant(combatant) {
    const modules = this.modules();
    const card = document.createElement("article");
    card.className = `combatant-card combatant-row ${combatant.combatState || "active"}`;
    if (combatant.id === this.encounter.currentId)
      card.classList.add("current");
    if (this.expandedCombatantIds.has(combatant.id))
      card.classList.add("expanded");

    const summary = document.createElement("div");
    summary.className = "combatant-summary-grid";

    const identity = document.createElement("div");
    identity.className = "combatant-identity-cell";
    identity.appendChild(this.portraitElement(combatant));
    const identityText = document.createElement("div");
    identityText.className = "combatant-identity-text";
    const name = document.createElement("strong");
    name.className = "combatant-display-name";
    name.textContent = combatant.name;
    const meta = document.createElement("span");
    meta.className = "combatant-meta-line";
    const metaText = document.createElement("span");
    metaText.textContent = `${ENC.getSystemLabel(
      combatant.systemId,
      combatant.customProfile,
    )} · ${combatant.type}`;
    meta.appendChild(metaText);
    if (combatant.sourceLibraryId) {
      const linked = document.createElement("span");
      linked.className = "combatant-library-link-badge";
      linked.textContent = "Library linked";
      linked.title =
        "Portrait and basic identity follow this combatant's Library entry.";
      meta.appendChild(linked);
    }
    identityText.append(name, meta);
    identity.appendChild(identityText);
    summary.appendChild(identity);

    const initiative = document.createElement("div");
    initiative.className = "combatant-initiative-cell";
    const initValue = document.createElement("strong");
    initValue.textContent = combatant.initiative;
    initiative.appendChild(initValue);
    if (combatant.id === this.encounter.currentId) {
      const current = document.createElement("span");
      current.textContent = "TURN";
      initiative.appendChild(current);
    }
    summary.appendChild(initiative);

    summary.appendChild(
      modules.hp ? this.renderHpCell(combatant) : document.createElement("div"),
    );
    summary.appendChild(this.renderDefenseCell(combatant));
    summary.appendChild(this.renderStatusCell(combatant));

    const detailToggle = this.createActionButton(
      this.expandedCombatantIds.has(combatant.id) ? "▴" : "⋯",
      () => {
        if (this.expandedCombatantIds.has(combatant.id)) {
          this.expandedCombatantIds.delete(combatant.id);
        } else {
          this.expandedCombatantIds.add(combatant.id);
        }
        this.render();
      },
      {
        className: "combatant-more-button",
        title: this.expandedCombatantIds.has(combatant.id)
          ? "Collapse details"
          : "More combatant controls",
      },
    );
    summary.appendChild(detailToggle);
    card.appendChild(summary);

    const quickActions = document.createElement("div");
    quickActions.className =
      "combatant-quick-actions combatant-quick-actions-simplified";

    const requiresReturn =
      combatant.recoveryState === "dead" ||
      ["defeated", "inactive"].includes(combatant.combatState);
    const setTurn = this.createActionButton(
      combatant.id === this.encounter.currentId
        ? "Current Turn"
        : requiresReturn
          ? "Return First"
          : "Set Turn",
      () => this.resumeCombatant(combatant, true),
      {
        className:
          combatant.id === this.encounter.currentId
            ? "combatant-action-current"
            : "combatant-action-primary",
        disabled: combatant.id === this.encounter.currentId || requiresReturn,
        title: requiresReturn
          ? "Use Return to Combat before assigning this combatant a turn."
          : "",
      },
    );
    quickActions.appendChild(setTurn);

    if (modules.conditions || modules.status) {
      let conditionLabel = "Status";
      if (combatant.systemId === "dnd5e" && modules.conditions) {
        conditionLabel = "Conditions";
      } else if (
        ENC.getSystemProfile(combatant.systemId, combatant.customProfile)
          .usesConditionTrack
      ) {
        conditionLabel = "Condition";
      }

      quickActions.appendChild(
        this.createActionButton(
          conditionLabel,
          () => {
            if (this.conditionEditorIds.has(combatant.id)) {
              this.conditionEditorIds.delete(combatant.id);
            } else {
              this.conditionEditorIds.add(combatant.id);
            }
            this.render();
          },
          {
            className: this.conditionEditorIds.has(combatant.id)
              ? "combatant-action-toggle active"
              : "combatant-action-toggle",
          },
        ),
      );
    }

    if (
      combatant.recoveryState !== "normal" ||
      ["defeated", "inactive"].includes(combatant.combatState)
    ) {
      quickActions.appendChild(
        this.createActionButton(
          "Return to Combat",
          () => this.returnCombatantToCombat(combatant, false),
          { className: "combatant-action-primary" },
        ),
      );
    }

    card.appendChild(quickActions);

    if (this.conditionEditorIds.has(combatant.id)) {
      card.appendChild(this.renderConditionEditor(combatant));
    }

    if (this.expandedCombatantIds.has(combatant.id)) {
      card.appendChild(this.renderAdvancedDetails(combatant));
    }

    return card;
  },

  renderCurrentTurnFocus() {
    if (!this.encounter) return;

    const title = document.getElementById("runEncounterTitle");
    if (title) title.textContent = this.encounter.name || "Active Encounter";

    const nameVisibility = document.getElementById("runShowEncounterName");
    if (nameVisibility) nameVisibility.checked = this.encounter.showEncounterName !== false;

    const subtitle = document.getElementById("runEncounterSubtitle");
    if (subtitle) {
      const phase = String(this.encounter.phase || "prepared").toUpperCase();
      subtitle.textContent = `Round ${this.encounter.round || 1} // ${phase}`;
    }

    const label = document.getElementById("currentTurnFocusLabel");
    const body = document.getElementById("currentTurnFocusBody");
    const portraitHost = document.getElementById("currentTurnPortraitHost");
    const name = document.getElementById("currentTurnName");
    const meta = document.getElementById("currentTurnMeta");
    const hp = document.getElementById("currentTurnHp");
    const hpFill = document.getElementById("currentTurnHpFill");
    const defenseLabel = document.getElementById("currentTurnDefenseLabel");
    const defense = document.getElementById("currentTurnDefense");
    const initiative = document.getElementById("currentTurnInitiative");
    const statuses = document.getElementById("currentTurnStatuses");
    const actions = document.getElementById("currentTurnActions");
    const hpActions = document.getElementById("currentTurnHpActionGroup");
    const conditionButton = document.getElementById("currentTurnConditionBtn");
    const exhaustionButton = document.getElementById(
      "currentTurnExhaustionBtn",
    );
    const recoveryButton = document.getElementById("currentTurnRecoveryBtn");
    const visibilityButton = document.getElementById(
      "currentTurnVisibilityBtn",
    );
    const recoveryPanel = document.getElementById("currentTurnRecoveryPanel");
    const recoveryState = document.getElementById("currentTurnRecoveryState");
    const recoveryHint = document.getElementById("currentTurnRecoveryHint");
    const deathSavePanel = document.getElementById("currentTurnDeathSavePanel");
    const deathSaveSummary = document.getElementById(
      "currentTurnDeathSaveSummary",
    );
    const deathSuccesses = document.getElementById("currentTurnDeathSuccesses");
    const deathFailures = document.getElementById("currentTurnDeathFailures");
    const markDownedButton = document.getElementById(
      "currentTurnMarkDownedBtn",
    );
    const stabilizeButton = document.getElementById("currentTurnStabilizeBtn");
    const markDefeatedButton = document.getElementById(
      "currentTurnMarkDefeatedBtn",
    );
    const markDeadButton = document.getElementById("currentTurnMarkDeadBtn");
    const returnCombatButton = document.getElementById(
      "currentTurnReturnCombatBtn",
    );
    const conditionEditor = document.getElementById(
      "currentTurnConditionEditor",
    );

    const current = this.encounter.combatants.find(
      (combatant) => combatant.id === this.encounter.currentId,
    );

    if (!current) {
      if (label) label.textContent = "Awaiting combatant";
      if (body) {
        body.classList.add("is-empty");
        body.dataset.hpState = "unknown";
        body.dataset.recoveryState = "normal";
      }
      if (portraitHost) {
        portraitHost.innerHTML = "";
        portraitHost.textContent = "?";
      }
      if (name) name.textContent = "No current turn";
      if (meta) meta.textContent = "Start combat or set a combatant's turn.";
      if (hp) hp.textContent = "—";
      if (hpFill) {
        hpFill.style.width = "0%";
        hpFill.dataset.state = "unknown";
      }
      if (defenseLabel) defenseLabel.textContent = "DEF";
      if (defense) defense.textContent = "—";
      if (initiative) initiative.textContent = "—";
      if (statuses)
        statuses.innerHTML =
          '<span class="combatant-status-empty">No active status</span>';
      if (actions) actions.classList.add("hidden");

      if (conditionEditor) {
        conditionEditor.innerHTML = "";
        conditionEditor.classList.add("hidden");
      }
      if (recoveryPanel) recoveryPanel.classList.add("hidden");

      this.currentTurnConditionEditorOpen = false;
      this.currentTurnRecoveryOpen = false;
      return;
    }

    if (label) label.textContent = "Active Turn";
    if (body) body.classList.remove("is-empty");
    if (actions) actions.classList.remove("hidden");

    if (portraitHost) {
      portraitHost.innerHTML = "";
      const portrait = this.portraitElement(current);
      portrait.classList.add("current-turn-portrait-art");
      portraitHost.appendChild(portrait);
    }

    if (name) name.textContent = current.name || "Unnamed combatant";
    if (meta) {
      meta.textContent = `${ENC.getSystemLabel(
        current.systemId,
        current.customProfile,
      )} · ${current.type || "combatant"}`;
    }

    const metrics = this.hpMetrics(current);
    if (body) {
      body.dataset.hpState = metrics.state;
      body.dataset.recoveryState = current.recoveryState || "normal";
    }
    if (hp) {
      if (metrics.current === null) hp.textContent = "—";
      else if (metrics.max !== null && metrics.max > 0)
        hp.textContent = `${metrics.current} / ${metrics.max}`;
      else hp.textContent = String(metrics.current);
    }
    if (hpFill) {
      hpFill.style.width =
        metrics.percent === null ? "0%" : `${metrics.percent}%`;
      hpFill.dataset.state = metrics.state;
    }

    const defenses = this.primaryDefenseSummary(current).filter(
      (item) =>
        item.value !== "" && item.value !== undefined && item.value !== null,
    );
    if (defenseLabel) defenseLabel.textContent = defenses[0]?.label || "DEF";
    if (defense) defense.textContent = defenses[0]?.value ?? "—";
    if (initiative) initiative.textContent = current.initiative ?? "—";

    if (statuses) {
      statuses.innerHTML = "";
      const source = this.renderStatusCell(current);
      while (source.firstChild) statuses.appendChild(source.firstChild);
    }

    const modules = this.modules();

    /* HP controls */

    if (hpActions) {
      hpActions.classList.toggle(
        "hidden",
        !(modules.combatControls && modules.hp),
      );
    }

    /* Conditions / Status */

    if (conditionButton) {
      const profile = ENC.getSystemProfile(
        current.systemId,
        current.customProfile,
      );
      let conditionLabel = "Status";
      let hasConditionValue = Boolean(current.visibleStatus);

      if (current.systemId === "dnd5e" && modules.conditions) {
        const conditionCount = Array.isArray(current.dnd5eConditions)
          ? current.dnd5eConditions.length
          : 0;

        // Conditions are already displayed as badges beneath the
        // current combatant, so keep the action button label simple.
        conditionLabel = "Conditions";

        hasConditionValue ||= conditionCount > 0;
      } else if (profile.usesConditionTrack) {
        const track = current.conditionTrack || "Normal";

        conditionLabel =
          track !== "Normal" ? `Condition ${track}` : "Condition";

        hasConditionValue ||= track !== "Normal";
      }

      conditionButton.textContent = conditionLabel;

      conditionButton.classList.toggle(
        "hidden",
        !(modules.conditions || modules.status),
      );

      conditionButton.classList.toggle(
        "active",
        this.currentTurnConditionEditorOpen,
      );
      conditionButton.classList.toggle("has-value", hasConditionValue);
      conditionButton.setAttribute(
        "aria-expanded",
        String(this.currentTurnConditionEditorOpen),
      );
    }

    /* D&D 5E Exhaustion */

    if (exhaustionButton) {
      const showExhaustion = modules.conditions && current.systemId === "dnd5e";

      exhaustionButton.classList.toggle("hidden", !showExhaustion);

      const exhaustion = Number(current.dnd5eExhaustion) || 0;

      exhaustionButton.textContent =
        exhaustion > 0 ? `Exhaustion ${exhaustion}` : "Exhaustion";
      exhaustionButton.classList.toggle("has-value", exhaustion > 0);
      exhaustionButton.setAttribute(
        "aria-expanded",
        String(this.currentTurnConditionEditorOpen),
      );
    }

    /* Recovery */

    if (recoveryButton) {
      recoveryButton.classList.toggle("hidden", !modules.combatControls);
      recoveryButton.classList.toggle("active", this.currentTurnRecoveryOpen);

      const state = current.recoveryState || "normal";
      recoveryButton.textContent =
        state === "normal" ? "Recovery" : this.recoveryLabel(current);
      recoveryButton.dataset.state = state;
      recoveryButton.classList.toggle("has-value", state !== "normal");
      recoveryButton.setAttribute(
        "aria-expanded",
        String(this.currentTurnRecoveryOpen),
      );
    }

    if (recoveryPanel) {
      const state = current.recoveryState || "normal";
      const isDnd5e = current.systemId === "dnd5e";
      const isSwse = current.systemId === "swse";
      const downed = state === "downed";
      const stable = state === "stable";
      const dead = state === "dead";
      const defeated = current.combatState === "defeated";
      const inactive = current.combatState === "inactive";

      recoveryPanel.classList.toggle(
        "hidden",
        !this.currentTurnRecoveryOpen || !modules.combatControls,
      );

      if (recoveryState)
        recoveryState.textContent = this.recoveryLabel(current);

      if (deathSavePanel) {
        deathSavePanel.classList.toggle("hidden", !(isDnd5e && downed));
      }

      if (isDnd5e && downed) {
        const saves = this.getDnd5eDeathSaves(current);
        const dots = (count) =>
          [0, 1, 2].map((index) => (index < count ? "●" : "○")).join(" ");

        if (deathSaveSummary) {
          deathSaveSummary.textContent = `${saves.successes} successes / ${saves.failures} failures`;
        }
        if (deathSuccesses) deathSuccesses.textContent = dots(saves.successes);
        if (deathFailures) deathFailures.textContent = dots(saves.failures);
      }

      if (recoveryHint) {
        if (isDnd5e && downed) {
          recoveryHint.textContent =
            "D&D 5E: resolve death saves here or use the manual success/failure controls when rolling physical dice.";
        } else if (isDnd5e && stable) {
          recoveryHint.textContent =
            "Stable at 0 HP. Healing above 0 HP or Return to Combat restores normal participation.";
        } else if (isSwse && downed) {
          recoveryHint.textContent =
            "SWSE recovery is tracked manually in this phase. Downed sets the Condition Track to Helpless; Return to Combat restores HP and moves the track off Helpless.";
        } else if (dead) {
          recoveryHint.textContent =
            "Marked dead. Return to Combat can be used if the combatant is later revived or restored.";
        } else if (defeated || inactive) {
          recoveryHint.textContent =
            "Out of normal initiative. Use Return to Combat to restore active participation.";
        } else {
          recoveryHint.textContent =
            "Use Downed for a recoverable 0 HP state, Defeated to remove a combatant from the encounter without declaring death, or Mark Dead for a lethal result.";
        }
      }

      if (markDownedButton) {
        markDownedButton.classList.toggle("hidden", downed || dead);
      }
      if (stabilizeButton) {
        stabilizeButton.classList.toggle("hidden", !downed || isSwse);
      }
      if (markDefeatedButton) {
        markDefeatedButton.classList.toggle("hidden", defeated);
      }
      if (markDeadButton) {
        markDeadButton.classList.toggle("hidden", dead);
      }
      if (returnCombatButton) {
        returnCombatButton.classList.toggle(
          "hidden",
          state === "normal" && current.combatState === "active",
        );
      }
    }

    /* Hide / Reveal */

    if (visibilityButton) {
      visibilityButton.classList.toggle("hidden", !modules.hiddenCombatants);

      visibilityButton.textContent = current.hidden
        ? "Reveal to Players"
        : "Hide from Players";
      visibilityButton.classList.toggle("has-value", Boolean(current.hidden));
    }

    /* Current Turn condition editor */

    if (conditionEditor) {
      conditionEditor.innerHTML = "";

      const canEditStatus = modules.conditions || modules.status;

      if (this.currentTurnConditionEditorOpen && canEditStatus) {
        conditionEditor.classList.remove("hidden");

        conditionEditor.appendChild(
          this.renderConditionEditor(current, {
            onClose: () => {
              this.currentTurnConditionEditorOpen = false;
            },
          }),
        );
      } else {
        conditionEditor.classList.add("hidden");
      }
    }
  },

  render() {
    if (!this.encounter) return;
    document.getElementById("encounterName").value = this.encounter.name;
    document.getElementById("encounterSystem").value = this.encounter.systemId;
    document.getElementById("roundNumber").textContent = this.encounter.round;
    document
      .getElementById("backgroundControls")
      .classList.toggle("hidden", !this.modules().backgrounds);

    const list = document.getElementById("combatantList");
    list.innerHTML = "";
    ENC.sortCombatants(this.encounter.combatants);
    for (const combatant of this.encounter.combatants)
      list.appendChild(this.renderCombatant(combatant));

    const combatantCount = this.encounter.combatants.length;
    const countBadge = document.getElementById("encounterRosterCount");
    if (countBadge) countBadge.textContent = String(combatantCount);
    document
      .getElementById("combatantTableHeader")
      ?.classList.toggle("hidden", combatantCount === 0);
    document
      .getElementById("emptyEncounter")
      .classList.toggle("hidden", combatantCount > 0);
    this.renderLibrarySelect();

    const canHideNewCombatants = Boolean(this.modules().hiddenCombatants);
    ["libraryHiddenOnAdd", "quickHiddenOnAdd"].forEach((id) => {
      const input = document.getElementById(id);
      if (!input) return;
      input.disabled = !canHideNewCombatants;
      input.closest(".encounter-add-visibility-option")?.classList.toggle(
        "disabled",
        !canHideNewCombatants,
      );
    });

    this.renderPresetControls();
    ENC.encounterUI?.renderPhase?.();
    this.renderCurrentTurnFocus();
  },

  libraryEntryMatchesPicker(entry, pickerType = this.libraryPickerType) {
    if (pickerType === "monster") {
      return ["enemy", "creature", "monster"].includes(entry.type);
    }
    return entry.type === pickerType;
  },

  updateLibraryPickerTabs() {
    const entries = ENC.libraryUI?.entries || [];
    const counts = {
      player: entries.filter((entry) => entry.type === "player").length,
      npc: entries.filter((entry) => entry.type === "npc").length,
      monster: entries.filter((entry) =>
        ["enemy", "creature", "monster"].includes(entry.type),
      ).length,
    };

    const countIds = {
      player: "libraryPlayerCount",
      npc: "libraryNpcCount",
      monster: "libraryMonsterCount",
    };

    for (const [type, id] of Object.entries(countIds)) {
      const count = document.getElementById(id);
      if (count) count.textContent = String(counts[type]);
    }

    document.querySelectorAll("[data-library-picker-tab]").forEach((button) => {
      const active = button.dataset.libraryPickerTab === this.libraryPickerType;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
    });
  },

  renderLibrarySelect() {
    const select = document.getElementById("encounterLibrarySelect");
    const addButton = document.getElementById("addLibraryCombatantBtn");
    if (!select) return;

    const current = select.value;
    const pickerLabels = {
      player: "player",
      npc: "NPC",
      monster: "monster or enemy",
    };
    const pickerLabel = pickerLabels[this.libraryPickerType] || "combatant";
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = `Choose saved ${pickerLabel}…`;
    select.replaceChildren(placeholder);

    const entries = [...(ENC.libraryUI?.entries || [])]
      .filter((entry) => this.libraryEntryMatchesPicker(entry))
      .sort((a, b) => {
        const aSameSystem = a.systemId === this.encounter.systemId ? 0 : 1;
        const bSameSystem = b.systemId === this.encounter.systemId ? 0 : 1;
        if (aSameSystem !== bSameSystem) return aSameSystem - bSameSystem;

        return String(a.name || "").localeCompare(String(b.name || ""));
      });

    const currentSystemGroup = document.createElement("optgroup");
    currentSystemGroup.label = `${ENC.getSystemLabel(
      this.encounter.systemId,
      this.encounter.customProfile,
    )} — Current Encounter`;

    const otherSystemsGroup = document.createElement("optgroup");
    otherSystemsGroup.label = "Other Systems";

    for (const entry of entries) {
      const option = document.createElement("option");
      option.value = entry.id;
      const typeLabel =
        ENC.libraryUI?.typeLabel?.(entry.type) || entry.type || "Character";
      const systemLabel = ENC.getSystemLabel(
        entry.systemId,
        entry.customProfile,
      );
      option.textContent = `${entry.name} — ${typeLabel} · ${systemLabel}`;

      if (entry.systemId === this.encounter.systemId) {
        currentSystemGroup.appendChild(option);
      } else {
        otherSystemsGroup.appendChild(option);
      }
    }

    if (currentSystemGroup.children.length)
      select.appendChild(currentSystemGroup);
    if (otherSystemsGroup.children.length)
      select.appendChild(otherSystemsGroup);

    const hasEntries = entries.length > 0;
    select.disabled = !hasEntries;
    if (addButton) addButton.disabled = !hasEntries;

    if (!hasEntries) {
      select.options[0].textContent = `No saved ${pickerLabel}s`;
    } else if ([...select.options].some((option) => option.value === current)) {
      select.value = current;
    }

    this.updateLibraryPickerTabs();
  },

  async renderPresetControls() {
    const select = document.getElementById("presetSelect");
    const modules = this.modules();
    document
      .getElementById("savePresetBtn")
      .classList.toggle("hidden", !modules.encounterPresets);
    select.classList.toggle("hidden", !modules.encounterPresets);
    document
      .getElementById("loadPresetBtn")
      .classList.toggle("hidden", !modules.encounterPresets);
    if (!modules.encounterPresets) return;
    const presets = await ENC.db.getPresets();
    select.innerHTML = '<option value="">Load preset…</option>';
    for (const preset of presets) {
      const option = document.createElement("option");
      option.value = preset.id;
      option.textContent = `${preset.name} — ${ENC.getSystemLabel(preset.systemId, preset.customProfile)}`;
      select.appendChild(option);
    }
  },

  async savePreset() {
    const name = prompt("Preset name:", this.encounter.name);
    if (!name?.trim()) return;
    if (ENC.app?.getPreparedTimerConfig) {
      this.encounter.timer = ENC.app.getPreparedTimerConfig();
    }
    await ENC.db.savePreset(this.encounter, name.trim());
    ENC.backup.scheduleExternalBackup();
    await this.renderPresetControls();
    ENC.app.toast("Encounter preset saved.");
  },

  async loadPreset() {
    const id = document.getElementById("presetSelect").value;
    if (!id) return;
    const preset = await ENC.db.get("encounters", id);
    if (!preset) return;
    if (
      !confirm(
        `Load preset “${preset.name}”? Current encounter will be replaced.`,
      )
    )
      return;
    await ENC.app?.clearRuntimeTimerCheckpoint?.();
    this.encounter = ENC.deepClone(preset);
    this.encounter.id = "active";
    this.encounter.kind = "active";
    this.encounter.round = 1;
    this.encounter.currentId = null;
    this.encounter.combatants = (preset.combatants || []).map((c) =>
      ENC.normalizeCombatant(
        ENC.resetCombatantTransientState({
          ...c,
          id: ENC.makeId("cmb"),
          initiative: 10,
          hidden: false,
          createdOrder: Date.now() + Math.random(),
        }),
        preset.systemId,
        preset.customProfile,
      ),
    );
    ENC.app?.applyPreparedTimerConfig?.(this.encounter.timer, {
      broadcast: false,
    });
    await this.save("preset loaded");
    ENC.app?.broadcastTimerState?.();
    this.render();
    ENC.app?.refreshEncounterMediaControls?.();
    ENC.soundscapeUI?.render?.();
  },

  async resetActiveEncounter({
    name = "Quick Encounter",
    confirmReset = true,
    snapshotReason = "before new encounter",
    toastMessage = "Quick encounter ready.",
  } = {}) {
    if (
      confirmReset &&
      !confirm(
        "Start a clean encounter? The current Run encounter will be cleared. Permanent Library data and saved encounters will not be deleted.",
      )
    ) {
      return false;
    }

    const displaySecured =
      (await ENC.app?.preparePlayerDisplayForEncounterTransition?.()) !== false;
    if (!displaySecured) return false;

    const previousEncounter = this.encounter
      ? ENC.deepClone(this.encounter)
      : null;

    if (ENC.isMeaningfulEncounter(previousEncounter)) {
      await ENC.db.addSnapshot(
        previousEncounter,
        snapshotReason,
        this.settings().snapshotLimit || 20,
      );
    }

    const systemId =
      document.getElementById("encounterSystem")?.value ||
      this.encounter?.systemId ||
      this.settings().systemId ||
      "generic";
    const customProfile = ENC.deepClone(
      this.encounter?.customProfile ||
        this.settings().customProfile ||
        ENC.DEFAULT_SETTINGS.customProfile,
    );

    ENC.audio?.stopAll(250);
    await ENC.app?.clearRuntimeTimerCheckpoint?.();

    const fresh = ENC.createDefaultEncounter();
    fresh.name = String(name || "Quick Encounter").trim() || "Quick Encounter";
    fresh.systemId = systemId;
    fresh.customProfile = customProfile;
    fresh.sourceEncounterId = null;
    fresh.phase = "prepared";
    fresh.playerDisplayMode = "standby";
    fresh.round = 1;
    fresh.currentId = null;
    fresh.combatants = [];
    fresh.background = "";
    fresh.display = {
      sceneImage: "",
      combatImage: "",
    };
    fresh.soundscape = ENC.createDefaultSoundscape();
    fresh.presentation = {
      schemaVersion: 1,
      sceneBackground: "",
      combatBackground: "",
      soundscape: ENC.createDefaultSoundscape(),
    };
    fresh.timer = ENC.createDefaultTimerConfig();

    this.encounter = fresh;
    ENC.app.playerDisplayMode = "standby";
    ENC.app.playerDisplayPaused = true;
    ENC.app?.applyPreparedTimerConfig?.(fresh.timer, {
      broadcast: false,
    });

    await this.trackSave(() => ENC.db.saveActiveEncounter(fresh));
    ENC.sync.broadcast("encounter-updated", { encounter: fresh });
    ENC.backup.scheduleExternalBackup();

    const templateSelect = document.getElementById("quickTemplateSelect");
    const stateSelect = document.getElementById("quickStateSelect");
    if (templateSelect) templateSelect.value = "";
    if (stateSelect) stateSelect.value = "";

    this.render();
    ENC.encounterUI?.renderPhase?.();
    ENC.app?.renderSnapshots?.();
    ENC.app?.refreshEncounterMediaControls?.();
    ENC.soundscapeUI?.render?.();
    ENC.app?.broadcastDisplayState?.();
    ENC.app?.broadcastTimerState?.();
    if (toastMessage) ENC.app?.toast(toastMessage);
    return true;
  },

  async newEncounter() {
    return this.resetActiveEncounter({
      name: "New Encounter",
      confirmReset: true,
      snapshotReason: "before new encounter",
      toastMessage: "New encounter ready.",
    });
  },

  showAddCombatantSource(source = "library") {
    const allowed = new Set(["library", "compendium", "quick"]);
    const target = allowed.has(source) ? source : "library";
    this.addCombatantSource = target;

    document.querySelectorAll("[data-add-source-tab]").forEach((button) => {
      const active = button.dataset.addSourceTab === target;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
    });

    document.querySelectorAll("[data-add-source-panel]").forEach((panel) => {
      panel.classList.toggle("active", panel.dataset.addSourcePanel === target);
    });
  },

  bind() {
    const withCurrentCombatant = (callback) => {
      const combatant = this.getCurrentCombatant();

      if (!combatant) {
        ENC.app.toast("No current combatant.");
        return;
      }

      return callback(combatant);
    };
    document
      .getElementById("nextTurnBtn")
      .addEventListener("click", () => this.moveTurn(1));
    document
      .getElementById("previousTurnBtn")
      .addEventListener("click", () => this.moveTurn(-1));

    [
      ["currentTurnHpMinus10", -10],
      ["currentTurnHpMinus1", -1],
      ["currentTurnHpPlus1", 1],
      ["currentTurnHpPlus10", 10],
    ].forEach(([id, delta]) => {
      document.getElementById(id)?.addEventListener("click", () => {
        withCurrentCombatant((combatant) => this.changeHp(combatant, delta));
      });
    });

    document
      .getElementById("currentTurnConditionBtn")
      ?.addEventListener("click", () => {
        withCurrentCombatant(() => {
          this.currentTurnConditionEditorOpen =
            !this.currentTurnConditionEditorOpen;
          if (this.currentTurnConditionEditorOpen) {
            this.currentTurnRecoveryOpen = false;
          }

          this.render();
        });
      });

    document
      .getElementById("currentTurnExhaustionBtn")
      ?.addEventListener("click", () => {
        withCurrentCombatant(() => {
          this.currentTurnConditionEditorOpen = true;
          this.currentTurnRecoveryOpen = false;
          this.render();
        });
      });

    document
      .getElementById("currentTurnRecoveryBtn")
      ?.addEventListener("click", () => {
        withCurrentCombatant(() => {
          this.currentTurnRecoveryOpen = !this.currentTurnRecoveryOpen;
          if (this.currentTurnRecoveryOpen) {
            this.currentTurnConditionEditorOpen = false;
          }
          this.render();
        });
      });

    document
      .getElementById("currentTurnMarkDownedBtn")
      ?.addEventListener("click", () => {
        withCurrentCombatant((combatant) =>
          this.setRecoveryState(combatant, "downed"),
        );
      });

    document
      .getElementById("currentTurnStabilizeBtn")
      ?.addEventListener("click", () => {
        withCurrentCombatant((combatant) =>
          this.setRecoveryState(combatant, "stable"),
        );
      });

    document
      .getElementById("currentTurnMarkDefeatedBtn")
      ?.addEventListener("click", () => {
        withCurrentCombatant((combatant) =>
          this.markCombatantDefeated(combatant),
        );
      });

    document
      .getElementById("currentTurnMarkDeadBtn")
      ?.addEventListener("click", () => {
        withCurrentCombatant((combatant) =>
          this.setRecoveryState(combatant, "dead"),
        );
      });

    document
      .getElementById("currentTurnReturnCombatBtn")
      ?.addEventListener("click", () => {
        withCurrentCombatant((combatant) =>
          this.returnCombatantToCombat(combatant, false),
        );
      });

    document
      .getElementById("currentTurnRollDeathSaveBtn")
      ?.addEventListener("click", () => {
        withCurrentCombatant((combatant) => this.rollDnd5eDeathSave(combatant));
      });

    document
      .getElementById("currentTurnAddDeathSuccessBtn")
      ?.addEventListener("click", () => {
        withCurrentCombatant((combatant) =>
          this.recordDnd5eDeathSave(combatant, { successes: 1 }),
        );
      });

    document
      .getElementById("currentTurnAddDeathFailureBtn")
      ?.addEventListener("click", () => {
        withCurrentCombatant((combatant) =>
          this.recordDnd5eDeathSave(combatant, { failures: 1 }),
        );
      });

    document
      .getElementById("currentTurnVisibilityBtn")
      ?.addEventListener("click", () => {
        withCurrentCombatant((combatant) =>
          this.toggleCombatantHidden(combatant),
        );
      });

    document.getElementById("runShowEncounterName")?.addEventListener("change", async (event) => {
      this.encounter.showEncounterName = event.target.checked;
      await this.save();
    });

    document
      .getElementById("encounterName")
      .addEventListener("change", async (event) => {
        this.encounter.name = event.target.value.trim() || "Encounter";
        await this.save();
        this.render();
      });
    document
      .getElementById("encounterSystem")
      .addEventListener("change", async (event) => {
        this.encounter.systemId = event.target.value;
        this.encounter.customProfile = ENC.deepClone(
          ENC.settingsUI.settings.customProfile,
        );
        await this.save("system changed");
        this.render();
      });
    document.querySelectorAll("[data-library-picker-tab]").forEach((button) => {
      button.addEventListener("click", () => {
        this.libraryPickerType = button.dataset.libraryPickerTab || "player";
        this.renderLibrarySelect();
      });
    });

    document.querySelectorAll("[data-add-source-tab]").forEach((button) => {
      button.addEventListener("click", () => {
        this.showAddCombatantSource(button.dataset.addSourceTab || "library");
      });
    });

    document
      .getElementById("addLibraryCombatantBtn")
      .addEventListener("click", async () => {
        const id = document.getElementById("encounterLibrarySelect").value;
        const entry = ENC.libraryUI.entries.find((item) => item.id === id);
        if (!entry) return ENC.app.toast("Choose a saved library entry first.");
        const initiative = Number(
          document.getElementById("libraryInitiative").value || 10,
        );
        const hidden = Boolean(
          document.getElementById("libraryHiddenOnAdd")?.checked,
        );
        const added = await this.addLibraryEntry(entry, initiative, hidden);
        if (added?.id) {
          ENC.app.toast(
            `${added.name} added${hidden ? " hidden from players" : ""}.`,
          );
        }
      });
    document
      .getElementById("quickAddBtn")
      .addEventListener("click", () => this.quickAdd());
    document
      .getElementById("toggleAddCombatantBtn")
      ?.addEventListener("click", async (event) => {
        const panel = document.getElementById("encounterAddPanel");
        if (!panel) return;
        const isHidden = panel.classList.toggle("hidden");
        event.currentTarget.setAttribute("aria-expanded", String(!isHidden));
        event.currentTarget.textContent = isHidden
          ? "+ Add Combatant"
          : "Close Add Combatant";

        if (!isHidden) {
          this.showAddCombatantSource(this.addCombatantSource || "library");
          await ENC.libraryUI?.load?.();
          this.renderLibrarySelect();
        }
      });
    document
      .getElementById("startAdHocEncounterBtn")
      ?.addEventListener("click", async () => {
        const requested = prompt("Quick encounter name:", "Quick Encounter");
        if (requested === null) return;
        await this.resetActiveEncounter({
          name: requested.trim() || "Quick Encounter",
          confirmReset: true,
          snapshotReason: "before quick encounter",
          toastMessage: "Quick encounter ready.",
        });
      });
    document
      .getElementById("savePresetBtn")
      .addEventListener("click", () => this.savePreset());
    document
      .getElementById("loadPresetBtn")
      .addEventListener("click", () => this.loadPreset());
    document
      .getElementById("backgroundSelect")
      .addEventListener("change", async (event) => {
        this.encounter.background = event.target.value;
        this.encounter.display = this.encounter.display || {};
        this.encounter.display.combatImage = event.target.value;
        await this.save();
        this.render();
      });
    document
      .getElementById("sceneImageSelect")
      ?.addEventListener("change", async (event) => {
        this.encounter.display = this.encounter.display || {};
        this.encounter.display.sceneImage = event.target.value;
        await this.save();
        this.render();
      });
  },
};
