/*
 * Copyright (C) 2026 Zygons
 * SPDX-License-Identifier: MIT
 * This file is part of enCounter. See LICENSE for the full license terms.
 */

// A DM document owns an exclusive, origin-scoped Web Lock for its lifetime.
// Never use a timeout or steal a lock: a hidden/suspended DM may still have
// queued database writes. A waiting document initializes from disk only after
// the previous document has closed or navigated away.
ENC.dmController = {
  lockName: "enCounter-dm-controller",
  state: "idle",
  initialize: null,

  showGate(message, canWait = false) {
    document.body.classList.add("dm-controller-blocked");
    const gate = document.getElementById("dmControllerGate");
    gate.hidden = false;
    document.getElementById("dmControllerStatus").textContent = message;
    const button = document.getElementById("dmControllerWaitBtn");
    button.hidden = !canWait;
    button.disabled = !canWait;
    if (canWait) button.focus();
  },

  hideGate() {
    document.getElementById("dmControllerGate").hidden = true;
    document.body.classList.remove("dm-controller-blocked");
  },

  start(initialize) {
    if (this.state !== "idle") return;
    this.initialize = initialize;
    document.getElementById("dmControllerWaitBtn").addEventListener("click", () => this.wait());
    // A history-restored document must acquire a fresh lock and reload data,
    // not resume an old in-memory encounter.
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) {
        this.showGate("Reopening the DM Console safely…");
        window.location.reload();
      }
    });
    if (typeof navigator.locks?.request !== "function") {
      this.state = "unavailable";
      this.showGate("Exclusive console control is unavailable in this browser. Open enCounter in a current browser using the normal localhost launcher. No encounter data has been loaded or changed by this console.");
      return;
    }
    this.acquire(false);
  },

  wait() {
    if (this.state !== "blocked") return;
    this.acquire(true);
    try { ENC.sync.broadcast("dm-control-requested"); }
    catch (error) { console.warn("Unable to notify the active DM Console", error); }
  },

  acquire(wait) {
    this.state = wait ? "waiting" : "checking";
    this.showGate(wait
      ? "Waiting for the active DM Console to close. Finish any saves there, then close that browser tab (do not use Exit enCounter, which stops the server). This console will load fresh data when control is available."
      : "Checking for another active DM Console…");
    const failed = (error) => {
      console.error("DM Console lock failed", error);
      this.state = "unavailable";
      this.showGate("Unable to obtain exclusive console control. Reload this page or open enCounter in a supported browser. No second console will be started.");
    };
    try {
      const options = wait ? { mode: "exclusive" } : { mode: "exclusive", ifAvailable: true };
      navigator.locks.request(this.lockName, options, async (lock) => {
        if (!lock) {
          this.state = "blocked";
          this.showGate("Another DM Console is active in this browser. To switch consoles, request control below, finish any saves in the original tab, then close that tab. Player Displays can remain open.", true);
          return;
        }
        this.state = "active";
        this.hideGate();
        try {
          await this.initialize();
        } catch (error) {
          console.error("enCounter could not start", error);
          this.state = "startup-failed";
          this.showGate("enCounter could not start: " + (error?.message || String(error)) + ". Close or reload this tab before opening another DM Console.");
        }
        // Keep the lock even if initialization partially failed: callbacks may
        // already be registered. Only destroying the document releases it.
        await new Promise(() => {});
      }).catch(failed);
    } catch (error) { failed(error); }
  },
};
