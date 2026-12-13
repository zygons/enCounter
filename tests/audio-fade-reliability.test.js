/*
 * Copyright (C) 2026 Zygons
 * SPDX-License-Identifier: MIT
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function harness({ deferred = false, manualTimers = false } = {}) {
  const players = [], frames = new Map(), toasts = [], timers = new Map();
  let now = 0, frameId = 0, timerId = 0;
  class FakeAudio {
    constructor(src) {
      this.src = src; this.volume = 0; this.paused = true;
      this.currentTime = 0; this.listeners = new Map(); players.push(this);
    }
    play() {
      if (!deferred) { this.paused = false; return Promise.resolve(); }
      return new Promise((resolve, reject) => {
        this.resolve = () => { this.paused = false; resolve(); };
        this.reject = reject;
      });
    }
    pause() { this.paused = true; }
    addEventListener(name, fn) { this.listeners.set(name, fn); }
    fire(name) { this.listeners.get(name)?.(); }
  }
  const c = { console: { ...console, warn() {} }, Audio: FakeAudio, URL,
    performance: { now: () => now }, structuredClone,
    requestAnimationFrame(fn) { frames.set(++frameId, fn); return frameId; },
    // Deliberately allow a queued cancelled callback to run: the fade token
    // must guard against it even if it has already been dispatched.
    cancelAnimationFrame() {},
    setTimeout: manualTimers ? (fn, delay) => { timers.set(++timerId, { fn, at: now + delay }); return timerId; } : setTimeout,
    clearTimeout: manualTimers ? id => timers.delete(id) : clearTimeout,
    document: { getElementById: () => null } };
  c.window = c; c.location = { origin: 'http://127.0.0.1:5500' }; c.ENC = {};
  vm.createContext(c);
  for (const file of ['core/config.js', 'modules/audio.js', 'modules/combat.js', 'modules/soundscape.js', 'modules/encounters.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'programs/app/js', file), 'utf8'), c, { filename: file });
  }
  const { ENC } = c;
  ENC.app = { toast: m => toasts.push(m) };
  ENC.settingsUI = { settings: ENC.normalizeSettings({ combatEventSoundsEnabled: true }) };
  ENC.combat.save = async () => {};
  ENC.combat.render = () => {};
  ENC.combat.followCurrentTurn = () => {};
  function step(ms) {
    now += ms;
    const batch = [...frames.values()]; frames.clear(); batch.forEach(fn => fn(now));
  }
  function advanceTimers(ms) {
    now += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= now && timers.delete(id)) timer.fn();
  }
  return { ENC, players, step, frames, toasts, advanceTimers, context: c };
}
const track = (name, volume = 1, extra = {}) => ({ asset: `/assets/sounds/custom/${name}.wav`, volume, ...extra });
const mix = (extra = {}) => ({ masterVolume: 1, fadeMs: 1000, scene: { music: track('scene') }, combat: { music: track('combat') }, ...extra });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('master mute during fade-in stays silent through all queued frames and restores track gain', async () => {
  const { ENC, players, step } = harness(); ENC.audio.setSoundscape(mix());
  await ENC.audio.playScene(); step(250); near(players[0].volume, .25);
  ENC.audio.setMasterVolume(0); near(players[0].volume, 0);
  step(750); near(players[0].volume, 0);
  ENC.audio.setMasterVolume(.4); near(players[0].volume, .4);
});
test('repeated slider changes remain effective during an unfinished fade', async () => {
  const { ENC, players, step } = harness(); ENC.audio.setSoundscape(mix());
  await ENC.audio.playScene(); step(200); ENC.audio.setMasterVolume(.5); near(players[0].volume, .1);
  step(200); ENC.audio.setMasterVolume(.25); near(players[0].volume, .1);
  step(600); near(players[0].volume, .25);
});
test('outgoing crossfade audio obeys mute and cannot be revived by an old fade', async () => {
  const { ENC, players, step } = harness(); ENC.audio.setSoundscape(mix());
  await ENC.audio.playScene(); step(500); await ENC.audio.playCombat(); step(250);
  assert.ok(players[0].volume > 0 && players[1].volume > 0);
  ENC.audio.setMasterVolume(0); players.forEach(p => near(p.volume, 0));
  step(750); assert.equal(players[0].paused, true); players.forEach(p => near(p.volume, 0));
  ENC.audio.setMasterVolume(1); near(players[0].volume, 0); near(players[1].volume, 1);
});
test('Stop during a fade-in stays stopped even if old frame callbacks run', async () => {
  const { ENC, players, step } = harness(); ENC.audio.setSoundscape(mix());
  await ENC.audio.playScene(); step(300); ENC.audio.stopAll(0); step(2000);
  assert.equal(ENC.audio.mode, 'stopped'); assert.equal(players[0].paused, true); near(players[0].volume, 0);
});
test('Stop with a fade preserves fade-out and a second immediate Stop clears outgoing audio', async () => {
  const { ENC, players, step } = harness(); ENC.audio.setSoundscape(mix());
  await ENC.audio.playScene(); step(1000); ENC.audio.stopAll(); step(300); near(players[0].volume, .7);
  ENC.audio.stopAll(0); step(1000); assert.ok(players[0].paused); near(players[0].volume, 0);
});
test('rapid mode changes cannot accumulate players in the same track slot', async () => {
  const { ENC, players, step } = harness(); ENC.audio.setSoundscape(mix());
  await ENC.audio.playScene(); step(250); await ENC.audio.playCombat(); step(100); await ENC.audio.playScene();
  assert.ok(players[0].paused); assert.equal(ENC.audio.mode, 'scene');
  step(1000); assert.equal(players.filter(p => !p.paused).length, 1); near(players.at(-1).volume, 1);
});
test('duck, continue and stop ambience retain correct gains through master changes', async () => {
  const { ENC, players, step } = harness(); ENC.audio.setSoundscape(mix({ scene: { ambience: [
    track('duck', .8, { combatBehavior: 'duck', combatVolume: .2 }),
    track('continue', .6, { combatBehavior: 'continue' }), track('stop', .7, { combatBehavior: 'stop' })] } }));
  await ENC.audio.playScene(); step(1000); await ENC.audio.playCombat(); step(500); ENC.audio.setMasterVolume(.5); step(500);
  near(players[0].volume, .1); near(players[1].volume, .3); assert.ok(players[2].paused); near(players[3].volume, .5);
});
test('late play resolution after Stop cannot restart a player or mode', async () => {
  const { ENC, players, step } = harness({ deferred: true }); ENC.audio.setSoundscape(mix());
  const pending = ENC.audio.playScene(); ENC.audio.stopAll(0); players[0].resolve();
  assert.equal((await pending).cancelled, true); step(1000); assert.ok(players[0].paused); near(players[0].volume, 0); assert.equal(ENC.audio.mode, 'stopped');
});
test('late rejection of replaced track cannot remove the newer player', async () => {
  const { ENC, players, step } = harness({ deferred: true }); ENC.audio.setSoundscape(mix());
  const first = ENC.audio.playScene(); const second = ENC.audio.playScene(); players[1].resolve(); await second;
  players[0].reject(new Error('old')); assert.equal((await first).cancelled, true);
  step(1000); ENC.audio.setMasterVolume(.4); near(players[1].volume, .4); assert.equal(ENC.audio.mode, 'scene');
});
test('late scene completion cannot overwrite newer Combat state', async () => {
  const { ENC, players, step } = harness({ deferred: true }); ENC.audio.setSoundscape(mix());
  const first = ENC.audio.playScene(); const second = ENC.audio.playCombat(); players[1].resolve(); await second;
  players[0].resolve(); assert.equal((await first).cancelled, true); step(1000); assert.ok(players[0].paused); assert.equal(ENC.audio.mode, 'combat');
});
test('pending scene ambience starts at the duck target during Combat', async () => {
  const { ENC, players, step } = harness({ deferred: true }); ENC.audio.setSoundscape(mix({ scene: { ambience: [track('duck', .9, {combatBehavior:'duck', combatVolume:.2})] } }));
  const first = ENC.audio.playScene(); const second = ENC.audio.playCombat(); players[0].resolve(); players[1].resolve(); await first; await second;
  step(1000); near(players[0].volume, .2); assert.equal(ENC.audio.mode, 'combat');
});
test('repeated Combat previews preserve the ability to return to Scene', async () => {
  const { ENC, players, step } = harness(); ENC.audio.setSoundscape(mix());
  await ENC.audio.playScene(); await ENC.audio.playCombat(); await ENC.audio.playCombat(); await ENC.audio.returnToScene(); step(1000);
  assert.equal(ENC.audio.mode, 'scene'); assert.equal(players.filter(p => !p.paused).length, 1);
});
test('manual one-shot cues follow master changes without affecting music or mode', async () => {
  const { ENC, players, step } = harness(); ENC.audio.setSoundscape(mix()); await ENC.audio.playScene();
  await ENC.audio.playCue(track('cue', .8)); assert.equal(players[1].loop, false); ENC.audio.setMasterVolume(.25);
  near(players[1].volume, .2); step(1000); near(players[0].volume, .25); assert.equal(ENC.audio.mode, 'scene');
  players[1].fire('ended'); ENC.audio.setMasterVolume(.5); near(players[1].volume, .2);
});
test('late one-shot playback after Stop stays silent', async () => {
  const { ENC, players } = harness({ deferred: true }); ENC.audio.setSoundscape(mix());
  const pending = ENC.audio.playCue(track('cue', .8)); ENC.audio.stopAll(0); players[0].resolve(); await pending;
  assert.ok(players[0].paused); near(players[0].volume, 0);
});
test('one-shot playback failure remains visible and failed players are cleaned up', async () => {
  const { ENC, players } = harness({ deferred: true }); ENC.audio.setSoundscape(mix());
  const pending = ENC.audio.playCue(track('cue', .8)); players[0].fire('error'); players[0].reject(new Error('missing'));
  await assert.rejects(pending, /Sound cue could not start/); ENC.audio.setMasterVolume(.4); near(players[0].volume, 0);
});
test('actual combat damage and downed events share a one-shot cue and obey mute during playback', async () => {
  const { ENC, players, step } = harness();
  const soundscape = mix({ eventTriggers: ENC.combatEventSoundTriggersFromAssignments([{...track('hurt', .8), events:['damage','downed']}]) });
  ENC.combat.encounter = ENC.normalizeEncounter({ name:'Test', combatants:[{id:'pc', name:'PC',type:'player',systemId:'dnd5e',maxHp:10,hp:10}], soundscape });
  ENC.audio.setSoundscape(ENC.combat.encounter.soundscape); await ENC.audio.playScene(); step(500);
  await ENC.combat.setHp(ENC.combat.encounter.combatants[0], 0);
  assert.equal(players.length, 2); assert.equal(players[1].loop, false); near(players[1].volume, .8);
  ENC.audio.setMasterVolume(0); step(500); players.forEach(p => near(p.volume, 0));
  ENC.audio.setMasterVolume(.5); near(players[1].volume, .4); near(players[0].volume, .5); assert.equal(ENC.audio.mode, 'scene');
});
test('actual event cues stay silent when muted and respect the global opt-in toggle', async () => {
  const { ENC, players } = harness();
  ENC.combat.encounter = ENC.normalizeEncounter({soundscape:mix({masterVolume:0,eventTriggers:{damage:track('hit',.7)}})});
  ENC.audio.setSoundscape(ENC.combat.encounter.soundscape); ENC.combat.triggerCombatEventSounds('damage');
  assert.equal(players.length,1); near(players[0].volume,0); ENC.settingsUI.settings.combatEventSoundsEnabled=false;
  ENC.combat.triggerCombatEventSounds('damage'); assert.equal(players.length,1);
});
test('live master persists in working presentation across phase normalization and manual cues', async () => {
  const { ENC, players } = harness(); ENC.combat.encounter = ENC.normalizeEncounter({soundscape:mix()});
  ENC.audio.setSoundscape(ENC.combat.encounter.soundscape); ENC.soundscapeUI.setLiveMasterVolume(0);
  ENC.applyEncounterPresentation(ENC.combat.encounter); ENC.audio.setSoundscape(ENC.combat.encounter.soundscape);
  await ENC.audio.playCue(track('cue', .8)); near(players[0].volume,0);
  assert.equal(ENC.combat.encounter.presentation.soundscape.masterVolume,0);
});
test('live event assignments survive canonical presentation normalization and saved state capture', () => {
  const { ENC } = harness(); ENC.combat.encounter = ENC.normalizeEncounter({soundscape:mix()});
  const next = mix({eventTriggers:{damage:track('new-hit', .6)}});
  ENC.soundscapeUI.applyWorkingMix(next); ENC.applyEncounterPresentation(ENC.combat.encounter);
  assert.equal(ENC.combat.encounter.soundscape.eventTriggers.damage.asset, track('new-hit').asset);
  ENC.soundscapeUI.collect = () => ENC.normalizeSoundscape(mix({eventTriggers:{healing:track('heal',.4)}}));
  ENC.encounterUI.captureEncounterConfiguration(); const saved = ENC.normalizeEncounter(ENC.combat.encounter);
  assert.equal(saved.soundscape.eventTriggers.healing.asset, track('heal').asset);
});


test('stalled background track times out, reports failure, and can be retried', async () => {
  const { ENC, players, advanceTimers } = harness({ deferred: true, manualTimers: true });
  ENC.audio.setSoundscape(mix());
  const first = ENC.audio.playScene();
  assert.equal(ENC.audio.starting, true);
  advanceTimers(8000);
  await assert.rejects(first, /Audio could not start/);
  assert.equal(ENC.audio.starting, false);
  assert.equal(ENC.audio.mode, 'stopped');
  const retry = ENC.audio.playScene(); players[1].resolve(); await retry;
  players[0].resolve(); await new Promise(setImmediate);
  assert.equal(players[0].paused, true);
  assert.equal(ENC.audio.mode, 'scene');
});
test('cancelling pending startup settles immediately without waiting for media', async () => {
  const { ENC, players } = harness({ deferred: true, manualTimers: true });
  ENC.audio.setSoundscape(mix());
  const pending = ENC.audio.playScene(); ENC.audio.stopAll(0);
  assert.equal((await pending).cancelled, true);
  assert.equal(ENC.audio.starting, false);
  assert.equal(players[0].paused, true);
});
test('one stalled ambience does not silence the working music and is reported as partial', async () => {
  const { ENC, players, advanceTimers, step } = harness({ deferred: true, manualTimers: true });
  ENC.audio.setSoundscape(mix({scene:{music:track('music'),ambience:[track('stall')]}}));
  const pending = ENC.audio.playScene(); players[0].resolve();
  await new Promise(setImmediate);
  step(1000); near(players[0].volume, 1);
  advanceTimers(7000);
  const result = await pending; assert.equal(result.started,1); assert.equal(result.failed,1);
  assert.equal(ENC.audio.mode,'scene'); assert.ok(players[1].paused);
});
test('fade finishes even when animation frames stop, and still respects mute', async () => {
  const { ENC, players, advanceTimers } = harness({ manualTimers: true });
  ENC.audio.setSoundscape(mix()); await ENC.audio.playScene();
  ENC.audio.setMasterVolume(0); advanceTimers(1000); near(players[0].volume,0);
  ENC.audio.setMasterVolume(.4); near(players[0].volume,.4);
  ENC.audio.stopAll(); advanceTimers(1000); assert.ok(players[0].paused);
});
test('phase is saved and rendered before slow playback resolves; returning to scene supersedes pending combat', async () => {
  const { ENC, players, toasts } = harness({ deferred: true, manualTimers: true });
  ENC.combat.encounter = ENC.normalizeEncounter({phase:'prepared',soundscape:mix()});
  ENC.encounterUI.renderPhase = () => {};
  const saves = [], renders = [];
  ENC.combat.save = async () => saves.push(ENC.combat.encounter.phase);
  ENC.combat.render = () => renders.push(ENC.combat.encounter.phase);
  const first = ENC.encounterUI.setPhase('scene','scene');
  assert.deepEqual(saves,['scene']); assert.deepEqual(renders,['scene']);
  players[0].resolve(); await first;
  const second = ENC.encounterUI.setPhase('combat','combat');
  assert.equal(ENC.audio.intent,'combat'); assert.equal(ENC.audio.mode,'scene');
  const third = ENC.encounterUI.setPhase('scene','scene',{transition:'end-combat'});
  assert.deepEqual(saves,['scene','combat','scene']);
  players[2].resolve(); await third; await second;
  assert.equal(ENC.audio.mode,'scene'); assert.ok(players[1].paused);
  assert.deepEqual(toasts,[]);
});
test('repeat Scene Audio click during startup does not restart a pending track', async () => {
  const { ENC, players } = harness({ deferred: true, manualTimers: true });
  ENC.combat.encounter = ENC.normalizeEncounter({soundscape:mix()});
  const pending = ENC.encounterUI.startSceneAudio();
  await ENC.encounterUI.startSceneAudio(); assert.equal(players.length,1);
  players[0].resolve(); await pending;
  assert.equal(ENC.audio.mode,'scene');
});
test('saved audio selection survives initially empty dropdown and temporarily missing assets', () => {
  const { ENC, context } = harness();
  const asset = track('scene').asset;
  let value = '';
  const select = {dataset:{audioPrefix:'sounds/'}, options:[],
    set innerHTML(_) { this.options = [{value:''}]; value = ''; },
    set value(v) { value = this.options.some(o=>o.value===v) ? v : ''; },
    get value() { return value; }, appendChild(o) { this.options.push(o); }};
  let inventory = [{url:asset,category:'sounds/custom',name:'scene.wav'}];
  ENC.assets = {byPrefix:()=>inventory};
  context.document = {getElementById:id=>id==='sceneMusicAsset'?select:null, createElement:()=>({}),querySelectorAll:()=>[select]};
  ENC.soundscapeUI.setTrackRow('sceneMusic',track('scene'));
  assert.equal(select.value,asset);
  inventory = []; ENC.soundscapeUI.refreshAudioSelects();
  assert.equal(select.value,asset); assert.match(select.options[1].textContent,/Unavailable/);
  assert.equal(ENC.soundscapeUI.trackFromRow('sceneMusic','Scene Music').asset,asset);
  inventory = [{url:asset,category:'sounds/custom',name:'scene.wav'}]; ENC.soundscapeUI.refreshAudioSelects();
  assert.equal(select.value,asset); assert.doesNotMatch(select.options[1].textContent,/Unavailable/);
});
test('startup recognizes audio-only encounters and canonical saved media', () => {
  const { ENC } = harness();
  const fresh = ENC.createDefaultEncounter();
  assert.equal(ENC.isMeaningfulEncounter(fresh),false);
  fresh.presentation.soundscape.combat.ambience = [track('combat-amb')];
  assert.equal(ENC.isMeaningfulEncounter(fresh),true);
  fresh.presentation.soundscape = ENC.normalizeSoundscape({eventTriggers:{damage:track('hit')}});
  assert.equal(ENC.isMeaningfulEncounter(fresh),true);
  fresh.presentation.soundscape = ENC.normalizeSoundscape({cues:[track('cue')]});
  assert.equal(ENC.isMeaningfulEncounter(fresh),true);
});
