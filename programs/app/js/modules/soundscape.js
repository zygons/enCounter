/*
 * Copyright (C) 2026 Zygons
 * SPDX-License-Identifier: MIT
 * This file is part of enCounter. See LICENSE for the full license terms.
 */

ENC.soundscapeUI = {
  maxEventSoundCards: 8,

  trackFromRow(prefix, defaultName, defaultVolume = 0.4, defaultBehavior = "stop") {
    const asset = document.getElementById(`${prefix}Asset`)?.value || "";
    const volume = Number(document.getElementById(`${prefix}Volume`)?.value ?? defaultVolume * 100) / 100;
    const behavior = document.getElementById(`${prefix}Behavior`)?.value || defaultBehavior;
    const combatVolume = Number(document.getElementById(`${prefix}CombatVolume`)?.value ?? 15) / 100;
    return ENC.normalizeAudioTrack({
      name: defaultName,
      asset,
      volume,
      loop: true,
      combatBehavior: behavior,
      combatVolume,
    }, { name: defaultName, volume: defaultVolume, combatBehavior: defaultBehavior });
  },

  cueFromRow(index) {
    const asset = document.getElementById(`cue${index}Asset`)?.value || "";
    const name = document.getElementById(`cue${index}Name`)?.value.trim() || `Cue ${index}`;
    const volume = Number(document.getElementById(`cue${index}Volume`)?.value ?? 80) / 100;
    return { ...ENC.normalizeAudioTrack({ name, asset, volume, loop: false }, { name, volume: 0.8 }), loop: false };
  },

  populateAudioSelect(select, selected = "") {
    if (!select) return;
    const audioItems = ENC.assets.byPrefix("sounds/");
    const prefix = select.dataset.audioPrefix || "sounds/";
    select.innerHTML = '<option value="">— None —</option>';
    for (const item of audioItems.filter((entry) => entry.category.startsWith(prefix))) {
      const option = document.createElement("option");
      option.value = item.url;
      option.textContent = `${item.category.replace("sounds/", "")} / ${item.name}`;
      select.appendChild(option);
    }
    // Never silently erase a saved selection if the asset inventory is stale
    // or the file is temporarily missing. Keep it visible for repair.
    const safeSelected = ENC.sanitizeAudioUrl(selected);
    if (safeSelected && ![...select.options].some(option => option.value === safeSelected)) {
      const missing = document.createElement("option");
      missing.value = safeSelected;
      missing.textContent = `Unavailable: ${safeSelected.split("/").pop()}`;
      select.appendChild(missing);
    }
    select.value = safeSelected || "";
  },

  refreshAudioSelects() {
    for (const select of document.querySelectorAll("select[data-audio-select]")) {
      this.populateAudioSelect(select, select.value);
    }
  },

  createEventSoundCheckbox(event, checked = false) {
    const label = document.createElement("label");
    label.className = "event-sound-checkbox";

    const input = document.createElement("input");
    input.type = "checkbox";
    input.dataset.combatEvent = event.id;
    input.checked = checked;

    const text = document.createElement("span");
    text.textContent = event.label;

    label.append(input, text);
    return label;
  },

  createEventSoundCard(container, assignment = {}, options = {}) {
    if (!container) return null;

    const card = document.createElement("article");
    card.className = "event-sound-card";
    card.dataset.eventSoundCard = "true";

    const header = document.createElement("div");
    header.className = "event-sound-card-header";
    const title = document.createElement("strong");
    title.className = "event-sound-card-title";
    title.textContent = "EVENT SOUND";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "event-sound-remove danger-outline";
    remove.textContent = "Remove";
    remove.title = "Remove this event sound assignment";
    header.append(title, remove);

    const controls = document.createElement("div");
    controls.className = "event-sound-controls";

    const soundLabel = document.createElement("label");
    soundLabel.className = "event-sound-asset-field";
    const soundText = document.createElement("span");
    soundText.textContent = "Sound Effect";
    const select = document.createElement("select");
    select.dataset.audioSelect = "true";
    select.dataset.audioPrefix = "sounds/";
    soundLabel.append(soundText, select);

    const volumeLabel = document.createElement("label");
    volumeLabel.className = "event-sound-volume-field";
    const volumeText = document.createElement("span");
    volumeText.textContent = "Volume %";
    const volume = document.createElement("input");
    volume.type = "number";
    volume.min = "0";
    volume.max = "100";
    volume.value = String(Math.round(Number(assignment.volume ?? 0.8) * 100));
    volumeLabel.append(volumeText, volume);

    controls.append(soundLabel, volumeLabel);

    if (options.preview !== false) {
      const preview = document.createElement("button");
      preview.type = "button";
      preview.className = "event-sound-preview";
      preview.textContent = "▶ Preview";
      controls.appendChild(preview);
    }

    const eventArea = document.createElement("div");
    eventArea.className = "event-sound-events";
    const selectedEvents = new Set(
      (Array.isArray(assignment.events) ? assignment.events : []).filter((eventId) =>
        ENC.COMBAT_EVENT_SOUND_EVENT_IDS.has(eventId),
      ),
    );

    for (const group of ENC.COMBAT_EVENT_SOUND_GROUPS) {
      const section = document.createElement("section");
      section.className = "event-sound-group";
      section.dataset.eventGroup = group.id;
      const heading = document.createElement("strong");
      heading.className = "event-sound-group-title";
      heading.textContent = group.label;
      const checkGrid = document.createElement("div");
      checkGrid.className = "event-sound-check-grid";
      for (const eventId of group.events) {
        const event = ENC.getCombatEventSoundDefinition(eventId);
        if (!event) continue;
        checkGrid.appendChild(
          this.createEventSoundCheckbox(event, selectedEvents.has(eventId)),
        );
      }
      section.append(heading, checkGrid);
      eventArea.appendChild(section);
    }

    card.append(header, controls, eventArea);
    container.appendChild(card);
    this.populateAudioSelect(select, assignment.asset || "");
    this.renumberEventSoundCards(container);
    return card;
  },

  renumberEventSoundCards(container) {
    const cards = [...(container?.querySelectorAll?.("[data-event-sound-card]") || [])];
    cards.forEach((card, index) => {
      const title = card.querySelector(".event-sound-card-title");
      if (title) title.textContent = `EVENT SOUND ${index + 1}`;
      const remove = card.querySelector(".event-sound-remove");
      if (remove) remove.disabled = cards.length <= 1;
    });
  },

  eventSoundAssignmentFromCard(card) {
    if (!card) return null;
    const asset = card.querySelector("select[data-audio-select]")?.value || "";
    const rawVolume = Number(card.querySelector('input[type="number"]')?.value ?? 80);
    const volume = Math.min(1, Math.max(0, Number.isFinite(rawVolume) ? rawVolume / 100 : 0.8));
    const events = [...card.querySelectorAll('input[type="checkbox"][data-combat-event]:checked')]
      .map((input) => input.dataset.combatEvent)
      .filter((eventId) => ENC.COMBAT_EVENT_SOUND_EVENT_IDS.has(eventId));
    return { asset, volume, events };
  },

  collectEventSoundAssignments(containerId) {
    const container = document.getElementById(containerId);
    if (!container) return [];
    return [...container.querySelectorAll("[data-event-sound-card]")]
      .map((card) => this.eventSoundAssignmentFromCard(card))
      .filter((assignment) => assignment?.asset && assignment.events.length);
  },

  collectEventSoundTriggers(containerId) {
    return ENC.combatEventSoundTriggersFromAssignments(
      this.collectEventSoundAssignments(containerId),
    );
  },

  renderEventSoundCards(containerId, eventTriggers = {}, options = {}) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = "";
    const assignments = ENC.groupCombatEventSoundAssignments(eventTriggers);
    const cards = assignments.length ? assignments : [{ asset: "", volume: 0.8, events: [] }];
    cards.slice(0, this.maxEventSoundCards).forEach((assignment) =>
      this.createEventSoundCard(container, assignment, options),
    );
  },

  enforceUniqueEventAssignment(container, changedInput) {
    if (!container || !changedInput?.checked) return;
    const eventId = changedInput.dataset.combatEvent;
    if (!eventId) return;
    for (const input of container.querySelectorAll(
      `input[type="checkbox"][data-combat-event="${eventId}"]`,
    )) {
      if (input !== changedInput) input.checked = false;
    }
  },

  bindEventSoundEditor(containerId, addButtonId, options = {}) {
    const container = document.getElementById(containerId);
    const addButton = document.getElementById(addButtonId);
    if (!container) return;

    addButton?.addEventListener("click", () => {
      const cards = container.querySelectorAll("[data-event-sound-card]");
      if (cards.length >= this.maxEventSoundCards) {
        return ENC.app?.toast?.(`A maximum of ${this.maxEventSoundCards} event sounds can be configured.`);
      }
      this.createEventSoundCard(container, { asset: "", volume: 0.8, events: [] }, options);
      options.onChange?.();
    });

    container.addEventListener("click", async (event) => {
      const card = event.target.closest?.("[data-event-sound-card]");
      if (!card) return;

      if (event.target.closest?.(".event-sound-remove")) {
        if (container.querySelectorAll("[data-event-sound-card]").length <= 1) return;
        card.remove();
        this.renumberEventSoundCards(container);
        options.onChange?.();
        return;
      }

      if (event.target.closest?.(".event-sound-preview")) {
        const assignment = this.eventSoundAssignmentFromCard(card);
        if (!assignment?.asset) return ENC.app?.toast?.("Choose a sound for this event assignment first.");
        try {
          await ENC.audio.playCue({
            ...ENC.normalizeAudioTrack(
              { name: "Combat Event Preview", asset: assignment.asset, volume: assignment.volume, loop: false },
              { name: "Combat Event Preview", volume: 0.8 },
            ),
            loop: false,
          });
        } catch (error) {
          ENC.app?.toast?.(error.message);
        }
      }
    });

    container.addEventListener("change", (event) => {
      if (event.target.matches?.('input[type="checkbox"][data-combat-event]')) {
        this.enforceUniqueEventAssignment(container, event.target);
      }
      options.onChange?.();
    });
    container.addEventListener("input", () => options.onChange?.());
  },

  collect() {
    const sceneAmbience = [1, 2, 3]
      .map((index) => this.trackFromRow(`sceneAmb${index}`, `Scene Ambience ${index}`, 0.4, "duck"))
      .filter((track) => track.asset);
    const combatAmbience = [1, 2]
      .map((index) => this.trackFromRow(`combatAmb${index}`, `Combat Ambience ${index}`, 0.35, "continue"))
      .filter((track) => track.asset);
    const cues = [1, 2, 3]
      .map((index) => this.cueFromRow(index))
      .filter((track) => track.asset);

    return ENC.normalizeSoundscape({
      enabled: true,
      masterVolume: Number(document.getElementById("soundscapeMasterVolume")?.value ?? 80) / 100,
      fadeMs: Number(document.getElementById("soundscapeFadeSeconds")?.value ?? 2.5) * 1000,
      autoSwitchToCombat: document.getElementById("soundscapeAutoCombat")?.checked !== false,
      returnToSceneAfterCombat: document.getElementById("soundscapeReturnScene")?.checked !== false,
      scene: {
        music: this.trackFromRow("sceneMusic", "Scene Music", 0.35, "stop"),
        ambience: sceneAmbience,
      },
      combat: {
        music: this.trackFromRow("combatMusic", "Combat Music", 0.65, "continue"),
        ambience: combatAmbience,
      },
      eventTriggers: this.collectEventSoundTriggers("combatEventSoundCards"),
      cues,
    });
  },

  setTrackRow(prefix, track = {}, behavior = "stop") {
    const asset = document.getElementById(`${prefix}Asset`);
    const volume = document.getElementById(`${prefix}Volume`);
    const behaviorSelect = document.getElementById(`${prefix}Behavior`);
    const combatVolume = document.getElementById(`${prefix}CombatVolume`);
    if (asset) this.populateAudioSelect(asset, track.asset || "");
    if (volume) volume.value = Math.round(Number(track.volume ?? 0.4) * 100);
    if (behaviorSelect) behaviorSelect.value = track.combatBehavior || behavior;
    if (combatVolume) combatVolume.value = Math.round(Number(track.combatVolume ?? 0.15) * 100);
  },

  render() {
    const soundscape = ENC.normalizeSoundscape(ENC.combat?.encounter?.soundscape);
    const master = document.getElementById("soundscapeMasterVolume");
    const fade = document.getElementById("soundscapeFadeSeconds");
    const auto = document.getElementById("soundscapeAutoCombat");
    const returnScene = document.getElementById("soundscapeReturnScene");
    if (master) master.value = Math.round(soundscape.masterVolume * 100);
    if (fade) fade.value = soundscape.fadeMs / 1000;
    if (auto) auto.checked = soundscape.autoSwitchToCombat;
    if (returnScene) returnScene.checked = soundscape.returnToSceneAfterCombat;

    this.setTrackRow("sceneMusic", soundscape.scene.music, "stop");
    [1, 2, 3].forEach((index) => this.setTrackRow(`sceneAmb${index}`, soundscape.scene.ambience[index - 1] || {}, "duck"));
    this.setTrackRow("combatMusic", soundscape.combat.music, "continue");
    [1, 2].forEach((index) => this.setTrackRow(`combatAmb${index}`, soundscape.combat.ambience[index - 1] || {}, "continue"));
    this.renderEventSoundCards("combatEventSoundCards", soundscape.eventTriggers, { preview: true });

    [1, 2, 3].forEach((index) => {
      const cue = soundscape.cues[index - 1] || {};
      const name = document.getElementById(`cue${index}Name`);
      const asset = document.getElementById(`cue${index}Asset`);
      const volume = document.getElementById(`cue${index}Volume`);
      if (name) name.value = cue.name || `Cue ${index}`;
      if (asset) this.populateAudioSelect(asset, cue.asset || "");
      if (volume) volume.value = Math.round(Number(cue.volume ?? 0.8) * 100);
    });
    this.refreshAudioSelects();
    // Reapply event assignments because refreshAudioSelects rebuilds options.
    const assignments = ENC.groupCombatEventSoundAssignments(soundscape.eventTriggers);
    const eventCards = [...document.querySelectorAll("#combatEventSoundCards [data-event-sound-card]")];
    eventCards.forEach((card, index) => {
      const assignment = assignments[index];
      if (!assignment) return;
      const select = card.querySelector("select[data-audio-select]");
      if (select && [...select.options].some((option) => option.value === assignment.asset)) {
        select.value = assignment.asset;
      }
    });

    this.renderStatus();
    ENC.encounterUI?.renderCues?.();
  },

  renderStatus() {
    const status = document.getElementById("soundscapeStatus");
    const live = document.getElementById("encounterAudioStatus");
    const mode = ENC.audio?.mode;
    const intent = ENC.audio?.intent || mode;
    const label = ENC.audio?.starting && intent !== "stopped"
      ? `${intent.toUpperCase()} AUDIO STARTING…`
      : mode === "scene" ? "SCENE AUDIO PLAYING" : mode === "combat" ? "COMBAT AUDIO PLAYING" : "AUDIO STOPPED";
    if (status) status.textContent = label;
    if (live) live.textContent = label;
  },

  // The working encounter presentation is canonical on save/load and phase
  // changes. Mirror live audio edits there without modifying the source template.
  applyWorkingMix(next) {
    const encounter = ENC.combat?.encounter;
    if (!encounter) return;
    encounter.soundscape = ENC.normalizeSoundscape(next);
    encounter.presentation = ENC.normalizeEncounterPresentation(encounter.presentation, encounter);
    encounter.presentation.soundscape = ENC.deepClone(encounter.soundscape);
    ENC.audio.setSoundscape(encounter.soundscape);
    return encounter.soundscape;
  },

  setLiveMasterVolume(value) {
    ENC.audio.setMasterVolume(value);
    const encounter = ENC.combat?.encounter;
    if (!encounter) return;
    const master = ENC.audio.soundscape.masterVolume;
    encounter.soundscape.masterVolume = master;
    encounter.presentation = ENC.normalizeEncounterPresentation(encounter.presentation, encounter);
    encounter.presentation.soundscape.masterVolume = master;
  },

  async save() {
    if (!ENC.combat?.encounter) return;
    this.applyWorkingMix(this.collect());
    await ENC.combat.save("soundscape updated");
    this.renderStatus();
    ENC.encounterUI?.renderCues?.();
    ENC.app.toast("Live mix applied to the active encounter. Use DM → Encounters to prepare reusable encounter audio before play.");
  },

  async previewScene() {
    this.applyWorkingMix(this.collect());
    try { await ENC.audio.playScene(); this.renderStatus(); } catch (error) { ENC.app.toast(error.message); }
  },

  async previewCombat() {
    this.applyWorkingMix(this.collect());
    try { await ENC.audio.playCombat(); this.renderStatus(); } catch (error) { ENC.app.toast(error.message); }
  },

  async playCue(index) {
    const cue = this.cueFromRow(index);
    if (!cue.asset) return ENC.app.toast("Choose a sound for this cue first.");
    try { await ENC.audio.playCue(cue); } catch (error) { ENC.app.toast(error.message); }
  },

  bind() {
    document.getElementById("saveSoundscapeBtn")?.addEventListener("click", () => this.save());
    document.getElementById("previewSceneAudioBtn")?.addEventListener("click", () => this.previewScene());
    document.getElementById("previewCombatAudioBtn")?.addEventListener("click", () => this.previewCombat());
    document.getElementById("stopSoundscapeBtn")?.addEventListener("click", () => { ENC.audio.stopAll(); this.renderStatus(); });
    [1, 2, 3].forEach((index) => document.getElementById(`playCue${index}Btn`)?.addEventListener("click", () => this.playCue(index)));
    this.bindEventSoundEditor("combatEventSoundCards", "addCombatEventSoundBtn", { preview: true });

    document.getElementById("soundscapeMasterVolume")?.addEventListener("input", (event) => this.setLiveMasterVolume(Number(event.target.value) / 100));

    document.getElementById("uploadAudioBtn")?.addEventListener("click", async () => {
      const file = document.getElementById("audioUploadFile")?.files[0];
      const category = document.getElementById("audioUploadCategory")?.value || "sounds/custom";
      if (!file) return ENC.app.toast("Choose an audio file first.");
      try {
        await ENC.assets.upload(file, category);
        this.refreshAudioSelects();
        ENC.app.toast("Audio imported.");
      } catch (error) {
        ENC.app.toast(error.message);
      }
    });

    ENC.audio.onStateChange(() => this.renderStatus());
  },

  initialize() {
    ENC.audio.setSoundscape(ENC.combat?.encounter?.soundscape);
    this.bind();
    this.render();
  },
};
