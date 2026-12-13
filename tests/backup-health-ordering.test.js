/* enCounter — backup health, ordering and nested validation. SPDX-License-Identifier: MIT */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return {promise, resolve}; };
const stamp = '2026-12-12T12:00:00Z';
const response = (body = {}, ok = true) => ({ok, status: ok ? 200 : 500, json: async () => body});
function harness() {
  let n = 0;
  const window = {ENC:{}, location:{origin:'http://127.0.0.1:5500'}, crypto:{randomUUID:()=>`test-${++n}`}};
  const ENC = window.ENC, toasts = [], nodes = {};
  for (const id of ['externalBackupStatus','externalBackupLastSuccess','writeExternalBackupBtn']) nodes[id] = {dataset:{}};
  const ctx = vm.createContext({window, ENC, URL, console:{warn(){}}, setTimeout, clearTimeout,
    document:{getElementById:id=>nodes[id] || null}});
  for (const file of ['core/config.js','core/db.js','modules/backup.js']) vm.runInContext(read('programs/app/js/' + file), ctx);
  ENC.app = {toast:message=>toasts.push(message)};
  ENC.settingsUI = {settings:{externalBackup:true}};
  ENC.db.getSettings = async () => ENC.settingsUI.settings;
  ENC.db.exportDatabase = async () => ({revision:1});
  ctx.fetch = async () => response({lastSuccessfulAt:stamp});
  return {ENC, ctx, nodes, toasts, backup:ENC.backup};
}
test('automatic backup serializes export and submission, not merely fetch', async () => {
  const h = harness(), first = deferred(), calls = [];
  let revision = 1;
  h.ENC.db.exportDatabase = async include => { assert.equal(include,false); calls.push(`export:${revision}`); return {revision}; };
  h.ctx.fetch = async (_, options) => {const value=JSON.parse(options.body).revision; calls.push(`post:${value}`); if(value===1) await first.promise; return response({lastSuccessfulAt:stamp});};
  const a = h.backup.writeExternalBackup(); await tick();
  revision=2; const b=h.backup.writeExternalBackup(); await tick();
  assert.deepEqual(calls,['export:1','post:1']);
  assert.equal(h.nodes.externalBackupStatus.dataset.state,'writing');
  first.resolve(); assert.equal(await a,true); assert.equal(await b,true);
  assert.deepEqual(calls,['export:1','post:1','export:2','post:2']);
  assert.equal(h.nodes.externalBackupStatus.dataset.state,'ready');
});
test('failed request does not poison queue and warns once until successful retry', async () => {
  const h=harness(); let calls=0;
  h.ctx.fetch=async()=>++calls<3?response({},false):response({lastSuccessfulAt:stamp});
  assert.equal(await h.backup.writeExternalBackup(),false);
  assert.equal(h.nodes.externalBackupStatus.dataset.state,'failed');
  assert.equal(await h.backup.writeExternalBackup(),false); assert.equal(h.toasts.length,1);
  assert.equal(await h.backup.writeExternalBackup(),true); assert.equal(h.nodes.externalBackupStatus.dataset.state,'ready');
  assert.equal(h.backup.externalHealth.lastSuccessfulAt,stamp);
});
test('a failed later backup retains the time of the last successful write',async()=>{
  const h=harness(); await h.backup.writeExternalBackup();
  h.ctx.fetch=async()=>{throw new Error('offline');};
  assert.equal(await h.backup.writeExternalBackup(),false);
  assert.equal(h.backup.externalHealth.lastSuccessfulAt,stamp);
  assert.notEqual(h.nodes.externalBackupLastSuccess.textContent,'Not available');
});
test('queued requests recheck settings and do not export when disabled',async()=>{
  const h=harness(), gate=deferred(); let posts=0, exports=0;
  h.ENC.db.exportDatabase=async()=>{exports++;return {};};
  h.ctx.fetch=async()=>{posts++;await gate.promise;return response({lastSuccessfulAt:stamp});};
  const a=h.backup.writeExternalBackup();await tick();const b=h.backup.writeExternalBackup();
  h.ENC.settingsUI.settings.externalBackup=false;gate.resolve();
  assert.equal(await a,true);assert.equal(await b,false);assert.equal(posts,1);assert.equal(exports,1);
  assert.equal(h.nodes.externalBackupStatus.dataset.state,'disabled');assert.equal(h.nodes.writeExternalBackupBtn.disabled,true);
});
test('explicit write cancels pending debounce timer',async()=>{
  const h=harness();let timerCleared=false;
  h.ctx.setTimeout=()=>17;h.ctx.clearTimeout=value=>{if(value===17)timerCleared=true;};
  h.backup.scheduleExternalBackup();await h.backup.writeExternalBackup();assert.equal(timerCleared,true);assert.equal(h.backup.externalTimer,null);
});
test('status reads distinguish missing, invalid and ready without posting',async()=>{
  const h=harness();let count=0;
  for(const state of ['missing','invalid','ready']){
    h.ctx.fetch=async(url,options)=>{assert.equal(url,'/api/backup/status');assert.equal(options.method,undefined);count++;return response({state,lastSuccessfulAt:state==='ready'?stamp:null});};
    await h.backup.refreshExternalHealth(true);assert.equal(h.nodes.externalBackupStatus.dataset.state,state);
  }
  assert.equal(count,3);assert.equal(h.backup.externalHealth.lastSuccessfulAt,stamp);
});
test('late status response cannot overwrite newer backup result',async()=>{
  const h=harness(), pending=deferred();h.ctx.fetch=async(url)=>url.endsWith('/status')?pending.promise:response({lastSuccessfulAt:stamp});
  const read=h.backup.refreshExternalHealth(true);await tick();await h.backup.writeExternalBackup();
  pending.resolve(response({state:'missing',lastSuccessfulAt:null}));await read;
  assert.equal(h.backup.externalHealth.state,'ready');assert.equal(h.backup.externalHealth.lastSuccessfulAt,stamp);
});
test('verified older disk file does not hide failed write in current session',async()=>{
  const h=harness();h.ctx.fetch=async()=>response({},false);await h.backup.writeExternalBackup();
  h.ctx.fetch=async()=>response({state:'ready',lastSuccessfulAt:stamp});await h.backup.refreshExternalHealth(true);
  assert.equal(h.backup.externalHealth.state,'failed');assert.equal(h.backup.externalHealth.lastSuccessfulAt,stamp);
});
test('hourly history warning is visible separately from latest backup success',async()=>{
  const h=harness();h.ctx.fetch=async()=>response({lastSuccessfulAt:stamp,historyWarning:true});
  assert.equal(await h.backup.writeExternalBackup(),true);assert.equal(h.nodes.externalBackupStatus.dataset.state,'historyWarning');assert.equal(h.toasts.length,1);
});
function payload(h) {
  const entry=h.ENC.normalizeLibraryEntry({id:'hero',name:'Hero',maxHp:10,stats:{speed:'30 ft.',custom1:'<b>text</b>'},abilities:[{id:'a',name:'Spell',usesMax:'',usesRemaining:''}],resources:[{id:'r',name:'Mana',current:3,max:5}],tags:['tag']});
  const encounter=h.ENC.normalizeEncounter({id:'active',kind:'active',name:'Encounter',combatants:[{...entry,id:'c',hp:4}],soundscape:{eventTriggers:{damage:{asset:'/assets/sounds/sfx/test.mp3',volume:.5}}}});
  return {app:'enCounter',schemaVersion:3,exportType:'full',library:[entry],encounters:[encounter],settings:[h.ENC.normalizeSettings({combatEventSoundsEnabled:true})],meta:[]};
}
test('normalized records, unlimited abilities, literal custom stats and legacy numeric strings are accepted',()=>{
  const h=harness(),p=payload(h);p.library[0].maxHp='10';p.library[0].resources[0].current='2.5';p.encounters[0].combatants[0].hp=-1;
  assert.doesNotThrow(()=>h.ENC.db.validateBackupPayload(p));
});
test('malformed nested Library records are rejected before opening storage',async()=>{
  const h=harness();let opens=0;h.ENC.db.open=async()=>{opens++;throw new Error('must not open');};
  for(const patch of [{maxHp:true},{maxHp:'NaN'},{stats:{ac:{bad:1}}},{tags:[{}]},{abilities:[{name:'A',usesMax:[]} ]},{abilities:[{id:'a'},{id:'a'}]},{resources:[{current:'garbage'}]},{resources:[{name:[]}]}]){
    const p=payload(h);Object.assign(p.library[0],patch);await assert.rejects(()=>h.ENC.db.importDatabase(p));
    await assert.rejects(()=>h.ENC.db.importLibrary(p.library));
  }
  assert.equal(opens,0);
});
test('invalid combatant, snapshot and event sound data are rejected before import',async()=>{
  const h=harness();let opens=0;h.ENC.db.open=async()=>{opens++;throw new Error('must not open');};
  for(const edit of [p=>p.encounters[0].combatants[0].initiative=[],p=>p.encounters[0].combatants[0].dnd5eDeathSaves={successes:'bad'},p=>p.encounters[0].timer={durationMs:{}},p=>p.encounters[0].presentation.soundscape.eventTriggers.damage={volume:'bad'},p=>p.encounters[0].soundscape.eventTriggers.damage={asset:[]},p=>p.snapshots=[{encounter:{...p.encounters[0],round:{}}}]]){
    const p=payload(h);edit(p);await assert.rejects(()=>h.ENC.db.importDatabase(p));
  }
  assert.equal(opens,0);
});
test('valid event-sound assignments and global enable flag survive actual import normalization', async()=>{
  const h=harness(),p=payload(h),puts=[];
  h.ENC.db.runImportTransaction=async(stores,schedule)=>{schedule({objectStore:store=>({clear(){},put(value){puts.push([store,value]);}})});};
  await h.ENC.db.importDatabase(p);
  const encounter=puts.find(([store])=>store==='encounters')[1];
  const settings=puts.find(([store])=>store==='settings')[1];
  assert.equal(encounter.soundscape.eventTriggers.damage.asset,'/assets/sounds/sfx/test.mp3');
  assert.equal(encounter.presentation.soundscape.eventTriggers.damage.volume,.5);
  assert.equal(settings.combatEventSoundsEnabled,true);
});
test('health controls are accessible and bound to existing data tools',()=>{
  const html=read('programs/app/index.html'),main=read('programs/app/js/main.js');
  assert.match(html,/id="externalBackupStatus" role="status" aria-live="polite"/);
  assert.match(html,/id="externalBackupLastSuccess"/);assert.match(html,/id="writeExternalBackupBtn"/);
  assert.match(main,/getElementById\("writeExternalBackupBtn"\)\?\.addEventListener/);
});
