/*
 * Copyright (C) 2026 Zygons
 * SPDX-License-Identifier: MIT
 * This file is part of enCounter. See LICENSE for the full license terms.
 */

ENC.backup = {
  externalTimer: null,
  externalQueue: Promise.resolve(),
  externalPending: 0,
  externalHealth: { state: "unknown", lastSuccessfulAt: null },
  externalHealthRevision: 0,
  externalEnabled: null,

  renderExternalHealth() {
    if (typeof document === "undefined") return;
    const status = document.getElementById("externalBackupStatus");
    const date = document.getElementById("externalBackupLastSuccess");
    const button = document.getElementById("writeExternalBackupBtn");
    const enabled = this.externalEnabled ?? ENC.settingsUI?.settings?.externalBackup;
    const health = this.externalHealth;
    const state = enabled === false ? "disabled" : this.externalPending ? "writing" : health.state;
    const labels = {
      disabled: "Disabled", unknown: "Not checked yet", writing: "Backup in progress…",
      ready: "Latest disk backup verified", missing: "No disk backup yet",
      invalid: "Latest disk backup is unreadable or invalid",
      unavailable: "Disk backup status unavailable", failed: "Last backup attempt failed",
      historyWarning: "Latest backup saved; hourly history update failed",
    };
    if (status) {
      status.textContent = labels[state] || labels.unknown;
      status.dataset.state = state;
    }
    if (date) {
      const time = Date.parse(health.lastSuccessfulAt || "");
      date.textContent = Number.isFinite(time) ? new Date(time).toLocaleString() : "Not available";
    }
    if (button) button.disabled = enabled === false || this.externalPending > 0;
  },

  async refreshExternalHealth(enabled) {
    if (typeof enabled === "boolean") this.externalEnabled = enabled;
    this.renderExternalHealth();
    const revision = ++this.externalHealthRevision;
    if (this.externalPending) return;
    let next;
    try {
      const response = await fetch("/api/backup/status", { cache: "no-store" });
      if (!response.ok) throw new Error("Backup status unavailable");
      next = await response.json();
      if (!["ready", "missing", "invalid"].includes(next.state)) throw new Error("Invalid backup status");
    } catch (error) {
      next = { state: "unavailable", lastSuccessfulAt: this.externalHealth.lastSuccessfulAt };
    }
    if (revision !== this.externalHealthRevision || this.externalPending) return;
    // A read-only status check must not hide a failed write in this session.
    if (["failed", "historyWarning"].includes(this.externalHealth.state) && next.state === "ready") {
      next.state = this.externalHealth.state;
    }
    this.externalHealth = next;
    this.renderExternalHealth();
  },

  safeFilename(value, fallback = "enCounter-export") {
    const cleaned = String(value || "")
      .replace(/[^a-z0-9._-]+/gi, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 100);
    return cleaned || fallback;
  },

  downloadJson(filename, payload) {
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = this.safeFilename(filename, "enCounter-export.json");
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  },

  async exportEverything() {
    // "Everything" includes browser recovery snapshots. Automatic disk backups
    // intentionally remain smaller and omit snapshots.
    const payload = await ENC.db.exportDatabase(true);
    const date = new Date().toISOString().slice(0, 10);
    this.downloadJson(`enCounter-Backup-${date}.json`, payload);
    return payload;
  },

  async exportLibrary() {
    const payload = {
      app: ENC.APP_NAME,
      appVersion: ENC.APP_VERSION,
      schemaVersion: ENC.DB_VERSION,
      exportType: "library",
      exportedAt: new Date().toISOString(),
      library: await ENC.db.getAll("library"),
    };
    const date = new Date().toISOString().slice(0, 10);
    this.downloadJson(`enCounter-Library-${date}.json`, payload);
    return payload;
  },

  validateLibraryPayload(payload) {
    ENC.db.validateBackupHeader(payload, "library");
    ENC.db.validateLibraryRecords(payload.library);
  },

  async importFile(file, replace = true) {
    let payload;
    try {
      payload = JSON.parse(await file.text());
    } catch (error) {
      throw new Error("The selected file is not valid JSON.");
    }

    if (payload?.exportType === "library") {
      this.validateLibraryPayload(payload);
      await ENC.db.importLibrary(payload.library, replace);
      return { type: "library", count: payload.library.length };
    }

    if (payload?.exportType === "library-entry") {
      ENC.db.validateBackupHeader(payload, "library-entry");
      ENC.db.validateLibraryRecords([payload.entry]);
      // A single-entry import never clears the rest of the Library.
      await ENC.db.importLibrary([payload.entry], false);
      return { type: "library entry", count: 1 };
    }

    await ENC.db.importDatabase(payload, replace);
    return { type: "full", count: (payload.library || []).length };
  },

  scheduleExternalBackup() {
    clearTimeout(this.externalTimer);
    this.externalTimer = setTimeout(() => {
      this.externalTimer = null;
      this.writeExternalBackup();
    }, 1200);
  },

  writeExternalBackup() {
    // Serialize both the export and HTTP submission. Capturing a payload before
    // entering the queue could let an old snapshot overwrite a newer one.
    if (this.externalTimer !== null && typeof clearTimeout === "function") clearTimeout(this.externalTimer);
    this.externalTimer = null;
    this.externalHealthRevision++;
    this.externalPending++;
    this.renderExternalHealth();
    const operation = this.externalQueue.then(() => this.performExternalBackup());
    const settled = operation.finally(() => {
      this.externalPending--;
      this.renderExternalHealth();
    });
    this.externalQueue = settled.catch(() => false);
    return settled;
  },

  async performExternalBackup() {
    try {
      const settings = await ENC.db.getSettings();
      this.externalEnabled = Boolean(settings.externalBackup);
      if (!settings.externalBackup) return false;
      const payload = await ENC.db.exportDatabase(false);
      const response = await fetch("/api/backup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error(`Backup request failed (${response.status || "unknown status"})`);
      // Older compatible servers may not supply the timestamp or warning.
      const result = typeof response.json === "function" ? await response.json() : {};
      this.externalHealth = {
        state: result.historyWarning ? "historyWarning" : "ready",
        lastSuccessfulAt: result.lastSuccessfulAt || new Date().toISOString(),
      };
      if (result.historyWarning) ENC.app?.toast?.("Latest disk backup saved; hourly history update failed. See Data & Tools.");
      return true;
    } catch (error) {
      console.warn("External backup unavailable", error);
      const alreadyFailed = this.externalHealth.state === "failed";
      this.externalHealth = { ...this.externalHealth, state: "failed" };
      if (!alreadyFailed) ENC.app?.toast?.("External backup failed. Check Data & Tools. Your browser data is separate.");
      return false;
    }
  },

  async restoreLatestExternal() {
    const response = await fetch("/api/backup/latest", { cache: "no-store" });
    if (!response.ok) throw new Error("No external backup is available.");
    const payload = await response.json();
    await ENC.db.importDatabase(payload, true);
    return payload;
  },

  async storageStatus() {
    const result = { persisted: false, usage: null, quota: null };
    try {
      if (navigator.storage?.persisted) {
        result.persisted = await navigator.storage.persisted();
      }
      if (navigator.storage?.estimate) {
        const estimate = await navigator.storage.estimate();
        result.usage = estimate.usage ?? null;
        result.quota = estimate.quota ?? null;
      }
    } catch (error) {
      console.warn("Storage status unavailable", error);
    }
    return result;
  },

  async requestPersistentStorage() {
    if (!navigator.storage?.persist) return false;
    return navigator.storage.persist();
  },
};
