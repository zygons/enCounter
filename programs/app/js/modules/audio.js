/*
 * Copyright (C) 2026 Zygons
 * SPDX-License-Identifier: MIT
 * This file is part of enCounter. See LICENSE for the full license terms.
 */

window.ENC = window.ENC || {};

(function (ENC) {
  "use strict";

  const active = new Map();
  const retiring = new Set();
  const cuePlayers = new Map();
  let mode = "stopped";
  let intent = "stopped";
  let starting = false;
  let operation = 0;
  let resumeSceneAfterCombat = false;
  let soundscape = ENC.createDefaultSoundscape();
  let stateListener = null;
  const START_TIMEOUT_MS = 8000;

  function emit(reason = "updated") {
    if (typeof stateListener === "function") {
      stateListener({ mode, soundscape: ENC.deepClone(soundscape), reason });
    }
  }

  function clamp(value) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(1, Math.max(0, number)) : 0;
  }

  // Fade track gain independently of master volume. Every frame uses the
  // current master, including outgoing tracks and one-shot event sounds.
  function applyVolume(entry) {
    entry.audio.volume = clamp(entry.gain * soundscape.masterVolume);
  }

  function cancelFade(entry) {
    entry.fadeToken += 1;
    if (entry.frame != null) cancelAnimationFrame(entry.frame);
    entry.frame = null;
    if (entry.fadeTimer != null) clearTimeout(entry.fadeTimer);
    entry.fadeTimer = null;
  }

  function silence(audio) {
    audio.volume = 0;
    audio.pause();
    audio.currentTime = 0;
  }

  function finishTrack(entry) {
    cancelFade(entry);
    entry.disposed = true;
    entry.cancelStart?.();
    if (active.get(entry.key) === entry) active.delete(entry.key);
    retiring.delete(entry);
    silence(entry.audio);
  }

  function fadeGain(entry, target, durationMs, onDone = null) {
    cancelFade(entry);
    const token = entry.fadeToken;
    const duration = Math.max(0, Number(durationMs || 0));
    const start = performance.now();
    const from = entry.gain;
    const to = clamp(target);
    if (!duration) {
      entry.gain = to;
      applyVolume(entry);
      onDone?.();
      return;
    }
    const complete = () => {
      if (entry.disposed || entry.fadeToken !== token) return;
      cancelFade(entry);
      entry.gain = to;
      applyVolume(entry);
      onDone?.();
    };
    const tick = (now) => {
      if (entry.disposed || entry.fadeToken !== token) return;
      const ratio = clamp((now - start) / duration);
      entry.gain = from + (to - from) * ratio;
      applyVolume(entry);
      if (ratio < 1) entry.frame = requestAnimationFrame(tick);
      else complete();
    };
    entry.frame = requestAnimationFrame(tick);
    // Animation frames can stop when the DM tab is in the background.
    entry.fadeTimer = setTimeout(complete, duration);
  }

  function startTrack(key, track, fadeMs = null) {
    if (!track?.asset) return Promise.resolve(null);
    stopTrack(key, 0);
    // Rapid toggles must not accumulate outgoing copies of one track slot.
    for (const entry of [...retiring]) {
      if (entry.key === key) finishTrack(entry);
    }
    const audio = new Audio(track.asset);
    audio.preload = "auto";
    audio.loop = track.loop !== false;
    audio.volume = 0;
    const entry = {
      key, audio, track: ENC.deepClone(track), gain: 0,
      targetGain: clamp(track.volume), fadeToken: 0, frame: null,
      started: false, disposed: false, fadeTimer: null,
    };
    active.set(key, entry);
    entry.ready = (async () => {
      let timeout;
      try {
        const cancelled = new Promise(resolve => { entry.cancelStart = () => resolve(false); });
        const deadline = new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error("Audio startup timed out")), START_TIMEOUT_MS);
        });
        // Call play synchronously in the user gesture, then guard a late
        // resolution even if cancellation or timeout already settled the race.
        const playback = Promise.resolve(audio.play()).then(() => {
          if (entry.disposed || active.get(key) !== entry) {
            silence(audio);
            return false;
          }
          return true;
        });
        const played = await Promise.race([playback, cancelled, deadline]);
        if (!played || entry.disposed || active.get(key) !== entry) {
          silence(audio);
          return null;
        }
        entry.started = true;
        fadeGain(entry, entry.targetGain, fadeMs ?? soundscape.fadeMs);
        return audio;
      } catch (error) {
        const cancelled = entry.disposed || active.get(key) !== entry;
        finishTrack(entry);
        if (cancelled) return null;
        console.warn("Audio playback could not start:", track.asset, error);
        throw new Error(`Audio could not start (${track.name || track.asset}). Check the audio file and retry.`, { cause: error });
      } finally {
        clearTimeout(timeout);
        entry.cancelStart = null;
      }
    })();
    return entry.ready;
  }

  function stopTrack(key, fadeMs = null) {
    const entry = active.get(key);
    if (!entry) return;
    active.delete(key);
    if (!entry.started) {
      finishTrack(entry);
      return;
    }
    retiring.add(entry);
    fadeGain(entry, 0, fadeMs ?? soundscape.fadeMs, () => finishTrack(entry));
  }

  function stopGroup(prefix, fadeMs = null) {
    for (const key of [...active.keys()]) {
      if (key.startsWith(prefix)) stopTrack(key, fadeMs);
    }
  }

  function setTrackGain(key, gain, fadeMs = null) {
    const entry = active.get(key);
    if (!entry) return;
    entry.targetGain = clamp(gain);
    if (entry.started) fadeGain(entry, entry.targetGain, fadeMs ?? soundscape.fadeMs);
  }

  function superseded() {
    return { started: 0, failed: 0, cancelled: true };
  }

  async function playScene() {
    const request = ++operation;
    intent = "scene";
    starting = true;
    emit("scene-starting");
    resumeSceneAfterCombat = false;
    stopGroup("combat:");
    stopGroup("scene:");

    const tasks = [];
    if (soundscape.scene.music?.asset) {
      tasks.push(startTrack("scene:music", soundscape.scene.music));
    }
    soundscape.scene.ambience.forEach((track, index) => {
      if (track.asset) tasks.push(startTrack(`scene:amb:${index}`, track));
    });
    if (!tasks.length) {
      mode = intent = "stopped";
      starting = false;
      emit("scene-no-audio");
      throw new Error("No Scene audio is configured for this encounter.");
    }

    const results = await Promise.allSettled(tasks);
    if (request !== operation) return superseded();
    starting = false;
    const started = results.filter(
      (result) => result.status === "fulfilled" && result.value,
    ).length;
    const failed = results.length - started;

    if (!started) {
      mode = intent = "stopped";
      emit("scene-failed");
      const firstFailure = results.find((result) => result.status === "rejected");
      throw new Error(
        firstFailure?.reason?.message || "Scene audio could not start.",
      );
    }

    mode = "scene";
    emit(failed ? "scene-started-partial" : "scene-started");
    return { started, failed };
  }

  async function playCombat() {
    const request = ++operation;
    if (intent !== "combat") resumeSceneAfterCombat = intent === "scene";
    intent = "combat";
    starting = true;
    emit("combat-starting");
    // Scene music always yields to combat music.
    stopTrack("scene:music");

    for (const [key, entry] of [...active]) {
      if (!key.startsWith("scene:amb:")) continue;
      const track = soundscape.scene.ambience[Number(key.split(":").pop())];
      if (!track || track.asset !== entry.track.asset) {
        stopTrack(key);
        continue;
      }
      if (track.combatBehavior === "continue") {
        setTrackGain(key, track.volume);
      } else if (track.combatBehavior === "duck") {
        setTrackGain(key, track.combatVolume ?? 0.15);
      } else {
        stopTrack(key);
      }
    }

    stopGroup("combat:");
    const tasks = [];
    if (soundscape.combat.music?.asset) {
      tasks.push(startTrack("combat:music", soundscape.combat.music));
    }
    soundscape.combat.ambience.forEach((track, index) => {
      if (track.asset) tasks.push(startTrack(`combat:amb:${index}`, track));
    });
    // Continuing ambience may still be starting during a rapid Scene -> Combat.
    const continuing = [...active.values()].filter((entry) =>
      entry.key.startsWith("scene:amb:") && !entry.started);
    const [results] = await Promise.all([
      Promise.allSettled(tasks),
      Promise.allSettled(continuing.map((entry) => entry.ready)),
    ]);
    if (request !== operation) return superseded();
    starting = false;
    const started = results.filter(
      (result) => result.status === "fulfilled" && result.value,
    ).length;
    const failed = results.length - started;
    const hasContinuingAudio = [...active.keys()].some(
      (key) => key.startsWith("scene:amb:") || key.startsWith("combat:"),
    );

    if (tasks.length && !started && !hasContinuingAudio) {
      mode = intent = "stopped";
      emit("combat-failed");
      const firstFailure = results.find((result) => result.status === "rejected");
      throw new Error(
        firstFailure?.reason?.message || "Combat audio could not start.",
      );
    }

    if (!hasContinuingAudio) {
      mode = intent = "stopped";
      emit("combat-no-audio");
      return { started: 0, failed };
    }

    mode = "combat";
    emit(failed ? "combat-started-partial" : "combat-started");
    return { started, failed };
  }

  async function returnToScene() {
    if (resumeSceneAfterCombat) {
      await playScene();
    } else {
      stopAll();
    }
  }

  function stopAll(fadeMs = null) {
    operation += 1;
    // Previously outgoing tracks also belong to this stop request.
    for (const entry of [...retiring]) finishTrack(entry);
    for (const key of [...active.keys()]) stopTrack(key, fadeMs);
    for (const [audio, entry] of cuePlayers) {
      entry.cancelled = true;
      cuePlayers.delete(audio);
      silence(audio);
    }
    mode = intent = "stopped";
    starting = false;
    resumeSceneAfterCombat = false;
    emit("stopped");
  }

  async function playCue(cue) {
    const normalized = ENC.normalizeAudioTrack(cue, { name: "Cue", volume: 0.8 });
    if (!normalized.asset) return;
    const audio = new Audio(normalized.asset);
    audio.preload = "auto";
    audio.loop = false;
    const entry = { audio, gain: normalized.volume };
    applyVolume(entry);
    cuePlayers.set(audio, entry);
    const cleanup = () => cuePlayers.delete(audio);
    audio.addEventListener("ended", cleanup, { once: true });
    audio.addEventListener("error", cleanup, { once: true });
    try {
      await audio.play();
      if (!cuePlayers.has(audio)) silence(audio);
    } catch (error) {
      const cancelled = entry.cancelled;
      cleanup();
      silence(audio);
      if (!cancelled) throw new Error("Sound cue could not start.");
    }
  }

  function refreshMasterVolume() {
    for (const entry of active.values()) applyVolume(entry);
    for (const entry of retiring) applyVolume(entry);
    for (const entry of cuePlayers.values()) applyVolume(entry);
  }

  function setSoundscape(next) {
    soundscape = ENC.normalizeSoundscape(next);
    // Keep current track mix until explicitly restarted, but immediately
    // respect the new master volume for every live player.
    refreshMasterVolume();
    emit("configuration-updated");
  }

  function setMasterVolume(value) {
    soundscape.masterVolume = clamp(value);
    refreshMasterVolume();
    emit("master-volume");
  }

  ENC.audio = {
    get mode() {
      return mode;
    },
    get starting() {
      return starting;
    },
    get intent() {
      return intent;
    },
    get soundscape() {
      return ENC.deepClone(soundscape);
    },
    setSoundscape,
    setMasterVolume,
    playScene,
    playCombat,
    returnToScene,
    stopAll,
    playCue,
    onStateChange(listener) {
      stateListener = typeof listener === "function" ? listener : null;
    },
    getState() {
      return { mode, soundscape: ENC.deepClone(soundscape) };
    },
  };
})(window.ENC);
