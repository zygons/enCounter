/*
 * Copyright (C) 2026 Zygons
 * SPDX-License-Identifier: MIT
 * This file is part of enCounter. See LICENSE for the full license terms.
 */

ENC.db = {
  connection: null,

  async open() {
    if (this.connection) return this.connection;

    this.connection = await new Promise((resolve, reject) => {
      const request = indexedDB.open(ENC.DB_NAME, ENC.DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;

        if (!db.objectStoreNames.contains("library")) {
          const store = db.createObjectStore("library", { keyPath: "id" });
          store.createIndex("type", "type", { unique: false });
          store.createIndex("systemId", "systemId", { unique: false });
          store.createIndex("updatedAt", "updatedAt", { unique: false });
        }

        if (!db.objectStoreNames.contains("encounters")) {
          const store = db.createObjectStore("encounters", { keyPath: "id" });
          store.createIndex("kind", "kind", { unique: false });
          store.createIndex("updatedAt", "updatedAt", { unique: false });
        }

        if (!db.objectStoreNames.contains("settings")) {
          db.createObjectStore("settings", { keyPath: "key" });
        }

        if (!db.objectStoreNames.contains("snapshots")) {
          const store = db.createObjectStore("snapshots", {
            keyPath: "id",
            autoIncrement: true,
          });
          store.createIndex("createdAt", "createdAt", { unique: false });
        }

        if (!db.objectStoreNames.contains("meta")) {
          db.createObjectStore("meta", { keyPath: "key" });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          if (this.connection === db) this.connection = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error || new Error("Unable to open enCounter storage."));
      request.onblocked = () => reject(new Error("enCounter storage upgrade is blocked by another open window."));
    });

    return this.connection;
  },

  // A successful request is not a committed transaction. Wait for complete,
  // and reject on abort even when the request already returned a key.
  async writeRequest(storeName, schedule, label) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      let result;
      let failure;
      tx.oncomplete = () => failure ? reject(failure) : resolve(result);
      tx.onerror = (event) => {
        failure ||= event?.target?.error || tx.error || new Error(`${label} failed.`);
      };
      tx.onabort = () => reject(failure || tx.error || new Error(`${label} was aborted.`));
      try {
        const request = schedule(tx.objectStore(storeName));
        request.onsuccess = () => { result = request.result; };
        request.onerror = () => {
          failure ||= request.error || new Error(`${label} failed.`);
          // Allow IndexedDB's default request-error handling to abort the transaction.
        };
      } catch (error) {
        failure = error;
        try { tx.abort(); } catch (_) { reject(error); }
      }
    });
  },

  async put(storeName, value) {
    return this.writeRequest(storeName, (store) => store.put(value), `Save ${storeName}`);
  },

  async get(storeName, key) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const request = tx.objectStore(storeName).get(key);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error(`Unable to read ${storeName}.`));
    });
  },

  async getAll(storeName) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const request = tx.objectStore(storeName).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error || new Error(`Unable to read ${storeName}.`));
    });
  },

  async delete(storeName, key) {
    await this.writeRequest(storeName, (store) => store.delete(key), `Delete from ${storeName}`);
  },

  async clear(storeName) {
    await this.writeRequest(storeName, (store) => store.clear(), `Clear ${storeName}`);
  },

  async getSettings() {
    const stored = await this.get("settings", "app-settings");
    return ENC.normalizeSettings(stored || ENC.DEFAULT_SETTINGS);
  },

  async saveSettings(settings) {
    return this.put("settings", ENC.normalizeSettings(settings));
  },

  async getMetaRecord(key) {
    if (!key) return null;
    return this.get("meta", String(key));
  },

  async saveMetaRecord(key, value = {}) {
    if (!key) throw new Error("Meta record key is required.");

    const source =
      value && typeof value === "object" && !Array.isArray(value) ? value : {};

    const existing = await this.get("meta", String(key));
    const record = {
      ...(existing || {}),
      ...ENC.deepClone(source),
      key: String(key),
      createdAt: existing?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await this.put("meta", record);
    return record;
  },

  async getActiveEncounter() {
    const encounter = await this.get("encounters", "active");
    if (!encounter) return ENC.createDefaultEncounter();
    const normalized = ENC.normalizeEncounter(encounter);
    normalized.id = "active";
    normalized.kind = "active";
    return normalized;
  },

  async saveActiveEncounter(encounter) {
    const normalized = ENC.normalizeEncounter(encounter);
    normalized.id = "active";
    normalized.kind = "active";
    normalized.updatedAt = new Date().toISOString();
    return this.put("encounters", ENC.deepClone(normalized));
  },

  async saveEncounterTemplate(encounter, name = null, existingId = null) {
    const source = ENC.normalizeEncounter(ENC.deepClone(encounter));
    const templateId = existingId || ENC.makeId("enc");
    const template = ENC.normalizeEncounter({
      ...source,
      id: templateId,
      kind: "saved",
      saveMode: "template",
      sourceEncounterId: null,
      name: String(name || source.name || "Saved Encounter").trim() || "Saved Encounter",
      phase: "prepared",
      playerDisplayMode: "standby",
      currentId: null,
      round: 1,
      combatants: (source.combatants || []).map((combatant) =>
        ENC.resetCombatantTransientState(combatant),
      ),
      updatedAt: new Date().toISOString(),
    });
    template.id = templateId;
    template.kind = "saved";
    template.saveMode = "template";
    template.sourceEncounterId = null;
    await this.put("encounters", template);
    return template;
  },

  async saveEncounterState(
    encounter,
    name = null,
    existingId = null,
    options = {},
  ) {
    const source = ENC.normalizeEncounter(ENC.deepClone(encounter));
    const stateId = existingId || ENC.makeId("enc");
    const timerCheckpoint = ENC.normalizeTimerCheckpoint(
      options.timerState,
      source.timer,
    );

    const savedState = ENC.normalizeEncounter({
      ...source,
      id: stateId,
      kind: "saved",
      saveMode: "state",
      sourceEncounterId: null,
      name:
        String(name || source.name || "Saved Encounter State").trim() ||
        "Saved Encounter State",
      timerCheckpoint,
      updatedAt: new Date().toISOString(),
    });

    savedState.id = stateId;
    savedState.kind = "saved";
    savedState.saveMode = "state";
    savedState.sourceEncounterId = null;
    savedState.timerCheckpoint = timerCheckpoint;

    await this.put("encounters", savedState);
    return savedState;
  },

  async getSavedEncounters() {
    const all = await this.getAll("encounters");
    return all
      .filter((item) => item?.kind === "saved")
      .map((item) => ENC.normalizeEncounter(item))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  },

  async loadSavedEncounter(id) {
    const stored = await this.get("encounters", id);
    if (!stored || stored.kind !== "saved") return null;

    const saved = ENC.normalizeEncounter(stored);

    if (saved.saveMode === "state") {
      const working = ENC.normalizeEncounter({
        ...ENC.deepClone(saved),
        id: "active",
        kind: "active",
        sourceEncounterId: saved.id,
        // Loading never exposes the Player Display automatically.
        playerDisplayMode: "standby",
      });
      working.id = "active";
      working.kind = "active";
      working.sourceEncounterId = saved.id;
      await this.saveActiveEncounter(working);
      return working;
    }

    const working = ENC.normalizeEncounter({
      ...ENC.deepClone(saved),
      id: "active",
      kind: "active",
      sourceEncounterId: saved.id,
      phase: "prepared",
      playerDisplayMode: "standby",
      currentId: null,
      round: 1,
      combatants: (saved.combatants || []).map((combatant) =>
        ENC.resetCombatantTransientState({
          ...combatant,
          id: ENC.makeId("cmb"),
          hidden: Boolean(combatant.hidden),
          createdOrder: Date.now() + Math.random(),
        }),
      ),
    });
    working.id = "active";
    working.kind = "active";
    working.sourceEncounterId = saved.id;
    await this.saveActiveEncounter(working);
    return working;
  },

  async duplicateSavedEncounter(id) {
    const saved = await this.get("encounters", id);
    if (!saved || saved.kind !== "saved") return null;

    const normalized = ENC.normalizeEncounter(saved);
    if (normalized.saveMode === "state") {
      return this.saveEncounterState(
        normalized,
        `${normalized.name} Copy`,
        null,
        { timerState: normalized.timerCheckpoint },
      );
    }

    return this.saveEncounterTemplate(
      normalized,
      `${normalized.name} Copy`,
      null,
    );
  },

  async savePreset(encounter, name) {
    const preset = ENC.normalizeEncounter({
      ...ENC.deepClone(encounter),
      id: ENC.makeId("preset"),
      kind: "preset",
      name,
      currentId: null,
      round: 1,
      updatedAt: new Date().toISOString(),
      combatants: (encounter.combatants || []).map((combatant) =>
        ENC.resetCombatantTransientState({
          ...combatant,
          id: ENC.makeId("cmb"),
          initiative: 10,
          hidden: false,
          createdOrder: Date.now() + Math.random(),
        }),
      ),
    });
    await this.put("encounters", preset);
    return preset;
  },

  async getPresets() {
    const all = await this.getAll("encounters");
    return all
      .filter((item) => item?.kind === "preset")
      .map((item) => ENC.normalizeEncounter(item))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  },

  async addSnapshot(encounter, reason = "autosave", limit = 20) {
    const normalizedEncounter = ENC.normalizeEncounter(encounter);
    const safeLimit = Math.min(100, Math.max(1, Math.trunc(ENC.finiteNumber(limit, 20))));

    await this.writeRequest("snapshots", (store) => store.add({
      createdAt: new Date().toISOString(),
      reason: String(reason || "autosave"),
      encounter: ENC.deepClone(normalizedEncounter),
    }), "Save recovery snapshot");

    const snapshots = await this.getAll("snapshots");
    snapshots.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    while (snapshots.length > safeLimit) {
      const oldest = snapshots.shift();
      await this.delete("snapshots", oldest.id);
    }
  },

  async exportDatabase(includeSnapshots = false) {
    // Read all included stores in one transaction. Separate transactions can
    // observe different revisions if a save or import runs during the export.
    const db = await this.open();
    const stores = ["library", "encounters", "settings", "meta"];
    if (includeSnapshots) stores.push("snapshots");

    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, "readonly");
      const payload = {
        app: ENC.APP_NAME,
        appVersion: ENC.APP_VERSION,
        schemaVersion: ENC.DB_VERSION,
        exportType: "full",
        exportedAt: new Date().toISOString(),
      };
      let failure;
      tx.oncomplete = () => failure ? reject(failure) : resolve(payload);
      tx.onerror = (event) => {
        failure ||= event?.target?.error || tx.error || new Error("Backup export failed.");
      };
      tx.onabort = () => reject(failure || tx.error || new Error("Backup export was aborted."));
      try {
        // Queue every read synchronously while the transaction is active.
        for (const name of stores) {
          const request = tx.objectStore(name).getAll();
          request.onsuccess = () => { payload[name] = request.result; };
          request.onerror = () => {
            failure ||= request.error || new Error(`Unable to export ${name}.`);
          };
        }
      } catch (error) {
        failure = error;
        try { tx.abort(); } catch (_) { reject(error); }
      }
    });
  },

  // Imported data must be validated before normalization can supply defaults or
  // a replacement transaction can clear any existing records.
  isBackupRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  },

  validateBackupHeader(payload, expectedType) {
    if (!this.isBackupRecord(payload)) {
      throw new Error("This is not a valid enCounter backup.");
    }
    if (payload.app !== ENC.APP_NAME) {
      throw new Error("This backup was not created by enCounter.");
    }
    const version = payload.schemaVersion;
    if (!Number.isInteger(version) || version < 1 || version > ENC.DB_VERSION) {
      throw new Error(`Unsupported or invalid backup schema. This build supports schemas 1–${ENC.DB_VERSION}.`);
    }
    // Older full exports may lack an exportType; an explicit type must match.
    if (payload.exportType !== expectedType &&
        !(expectedType === "full" && payload.exportType === undefined)) {
      throw new Error(`This is not a valid ${expectedType} backup.`);
    }
  },

  validateBackupRecords(entries, label, key, validateRecord) {
    if (!Array.isArray(entries)) throw new Error(`Backup field “${label}” must be an array.`);
    const seen = new Set();
    for (const [index, record] of entries.entries()) {
      const location = `${label}[${index}]`;
      if (!this.isBackupRecord(record)) throw new Error(`Invalid backup record: ${location}.`);
      if (key) {
        const id = record[key];
        if (typeof id !== "string" || !id.trim()) throw new Error(`Missing or invalid ${key}: ${location}.`);
        if (seen.has(id)) throw new Error(`Duplicate ${key} in ${label}: ${id}.`);
        seen.add(id);
      }
      validateRecord?.(record, location);
    }
  },

  // Missing legacy fields and blank optional numbers are supported; do not
  // silently convert arrays, booleans or arbitrary strings into numeric data.
  validateBackupNumbers(record, fields, location) {
    for (const field of fields) {
      const value = record[field];
      if (value === undefined || value === null || value === "") continue;
      const valid = typeof value === "number" && Number.isFinite(value) ||
        typeof value === "string" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim()) && Number.isFinite(Number(value));
      if (!valid) throw new Error(`Invalid numeric field: ${location}.${field}.`);
    }
  },

  validateBackupObject(record, field, location, validator) {
    if (record[field] === undefined) return;
    const value = record[field];
    if (!this.isBackupRecord(value)) throw new Error(`Invalid object: ${location}.${field}.`);
    validator?.(value, `${location}.${field}`);
  },

  validateLibraryRecord(record, location) {
    if (typeof record.name !== "string" || !record.name.trim()) {
      throw new Error(`Missing or invalid name: ${location}.`);
    }
    if (record.type !== undefined && !ENC.LIBRARY_TYPES.has(record.type)) {
      throw new Error(`Invalid character type: ${location}.`);
    }
    for (const [field, numbers] of [["abilities", ["usesMax", "usesRemaining"]], ["resources", ["current", "max"]]]) {
      if (record[field] === undefined) continue;
      const seen = new Set();
      this.validateBackupRecords(record[field], `${location}.${field}`, null, (item, where) => {
        if (item.id !== undefined) {
          if (typeof item.id !== "string" || !item.id.trim() || seen.has(item.id)) throw new Error(`Invalid or duplicate id: ${where}.`);
          seen.add(item.id);
        }
        if (item.name !== undefined && (typeof item.name !== "string" || !item.name.trim())) throw new Error(`Invalid name: ${where}.`);
        if (item.description !== undefined && typeof item.description !== "string") throw new Error(`Invalid description: ${where}.`);
        this.validateBackupNumbers(item, numbers, where);
      });
    }
    if (record.tags !== undefined && (!Array.isArray(record.tags) || !record.tags.every(tag => typeof tag === "string"))) {
      throw new Error(`Invalid tags: ${location}.`);
    }
    this.validateBackupObject(record, "stats", location, (stats, where) => {
      for (const value of Object.values(stats)) {
        if (value !== null && typeof value !== "string" && !(typeof value === "number" && Number.isFinite(value))) throw new Error(`Invalid statistic: ${where}.`);
      }
    });
    this.validateBackupNumbers(record, ["maxHp", "hp", "initiative", "createdOrder", "dnd5eExhaustion"], location);
    if (record.dnd5eConditions !== undefined && (!Array.isArray(record.dnd5eConditions) || !record.dnd5eConditions.every(item => typeof item === "string"))) throw new Error(`Invalid conditions: ${location}.`);
    this.validateBackupObject(record, "dnd5eDeathSaves", location, (value, where) => this.validateBackupNumbers(value, ["successes", "failures"], where));
  },

  validateBackupSoundscape(record, location) {
    this.validateBackupNumbers(record, ["masterVolume", "fadeMs"], location);
    const track = (value, where) => {
      this.validateBackupNumbers(value, ["volume", "combatVolume"], where);
      for (const field of ["asset", "name"]) {
        if (value[field] !== undefined && value[field] !== null && typeof value[field] !== "string") throw new Error(`Invalid audio ${field}: ${where}.`);
      }
    };
    for (const field of ["scene", "combat"]) {
      this.validateBackupObject(record, field, location, (value, where) => {
        this.validateBackupObject(value, "music", where, track);
        if (value.ambience !== undefined) this.validateBackupRecords(value.ambience, `${where}.ambience`, null, track);
      });
    }
    if (record.cues !== undefined) this.validateBackupRecords(record.cues, `${location}.cues`, null, track);
    this.validateBackupObject(record, "eventTriggers", location, (events, where) => {
      for (const [key, value] of Object.entries(events)) {
        if (!this.isBackupRecord(value)) throw new Error(`Invalid event sound: ${where}.${key}.`);
        track(value, `${where}.${key}`);
      }
    });
  },

  validateLibraryRecords(entries) {
    this.validateBackupRecords(entries, "library", "id", (record, location) =>
      this.validateLibraryRecord(record, location));
  },

  validateEncounterRecord(record, location) {
    if (typeof record.id !== "string" || !record.id.trim() ||
        typeof record.name !== "string" || !record.name.trim() ||
        !["active", "preset", "saved"].includes(record.kind) ||
        (record.id === "active") !== (record.kind === "active")) {
      throw new Error(`Invalid encounter identity: ${location}.`);
    }
    this.validateBackupRecords(record.combatants, `${location}.combatants`, "id", (combatant, where) =>
      this.validateLibraryRecord(combatant, where));
    this.validateBackupNumbers(record, ["round"], location);
    this.validateBackupObject(record, "soundscape", location, (value, where) => this.validateBackupSoundscape(value, where));
    this.validateBackupObject(record, "presentation", location, (value, where) => {
      this.validateBackupObject(value, "soundscape", where, (audio, path) => this.validateBackupSoundscape(audio, path));
    });
    for (const field of ["timer", "timerConfig", "timerCheckpoint"]) {
      if (record[field] === null) continue;
      this.validateBackupObject(record, field, location, (value, where) => this.validateBackupNumbers(value, ["durationMs", "remainingMs", "endAt"], where));
    }
  },

  validateBackupPayload(payload) {
    this.validateBackupHeader(payload, "full");
    this.validateLibraryRecords(payload.library);
    this.validateBackupRecords(payload.encounters, "encounters", "id", (record, location) =>
      this.validateEncounterRecord(record, location));
    this.validateBackupRecords(payload.settings, "settings", "key", (record, location) => {
      if (record.key !== "app-settings") throw new Error(`Invalid settings key: ${location}.`);
    });
    this.validateBackupRecords(payload.meta, "meta", "key");
    if (Object.prototype.hasOwnProperty.call(payload, "snapshots")) {
      this.validateBackupRecords(payload.snapshots, "snapshots", null, (record, location) => {
        if (!this.isBackupRecord(record.encounter)) throw new Error(`Invalid snapshot encounter: ${location}.`);
        this.validateEncounterRecord(record.encounter, `${location}.encounter`);
      });
    }
  },

  // Resolve only after commit. If queuing a clear/write throws synchronously,
  // abort explicitly so already queued operations cannot commit on their own.
  async runImportTransaction(stores, schedule, result, label) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, "readwrite");
      let failure;
      tx.oncomplete = () => failure ? reject(failure) : resolve(result);
      tx.onerror = (event) => {
        failure ||= event?.target?.error || tx.error || new Error(`${label} failed.`);
        // Do not preventDefault: IndexedDB must abort on request errors.
      };
      tx.onabort = () => reject(failure || tx.error || new Error(`${label} was aborted.`));
      try {
        schedule(tx);
      } catch (error) {
        failure = error;
        try { tx.abort(); } catch (_) { reject(error); }
      }
    });
  },

  async importLibrary(entries, replace = true) {
    this.validateLibraryRecords(entries);
    const normalizedEntries = entries.map((entry) => ENC.normalizeLibraryEntry(entry));
    return this.runImportTransaction("library", (tx) => {
      const store = tx.objectStore("library");
      if (replace) store.clear();
      for (const entry of normalizedEntries) store.put(entry);
    }, normalizedEntries.length, "Library import");
  },

  async importDatabase(payload, replace = true) {
    this.validateBackupPayload(payload);

    const normalizedLibrary = payload.library.map((entry) => ENC.normalizeLibraryEntry(entry));
    const normalizedEncounters = payload.encounters.map((encounter) => ENC.normalizeEncounter(encounter));
    const normalizedSettings = payload.settings.map((settings) => ENC.normalizeSettings(settings));
    const normalizedMeta = payload.meta;
    const hasSnapshots = Object.prototype.hasOwnProperty.call(payload, "snapshots");
    const normalizedSnapshots = hasSnapshots ? payload.snapshots.map((snapshot) => ({
      createdAt: String(snapshot.createdAt || new Date().toISOString()),
      reason: String(snapshot.reason || "imported snapshot"),
      encounter: ENC.normalizeEncounter(snapshot.encounter),
    })) : [];
    const stores = ["library", "encounters", "settings", "meta"];
    if (hasSnapshots) stores.push("snapshots");

    return this.runImportTransaction(stores, (tx) => {
      const libraryStore = tx.objectStore("library");
      const encounterStore = tx.objectStore("encounters");
      const settingsStore = tx.objectStore("settings");
      const metaStore = tx.objectStore("meta");
      const snapshotStore = hasSnapshots ? tx.objectStore("snapshots") : null;

      if (replace) {
        libraryStore.clear();
        encounterStore.clear();
        settingsStore.clear();
        metaStore.clear();
        if (snapshotStore) snapshotStore.clear();
      }

      for (const entry of normalizedLibrary) libraryStore.put(entry);
      for (const encounter of normalizedEncounters) encounterStore.put(encounter);
      for (const settings of normalizedSettings) settingsStore.put(settings);
      for (const meta of normalizedMeta) metaStore.put(meta);
      for (const snapshot of normalizedSnapshots) snapshotStore.add(snapshot);
    }, undefined, "Backup import");
  },
};
