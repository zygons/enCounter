/* enCounter — ordinary write commit and Run save-status contracts. SPDX-License-Identifier: MIT */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
};

function harness() {
  const classes = new Set();
  const indicator = {textContent:'READY', classList:{toggle(name, on) { if(on) classes.add(name); else classes.delete(name); }}};
  const document = {addEventListener() {}, getElementById(id) { return id === 'saveIndicator' ? indicator : null; }};
  const window = {ENC:{}, location:{origin:'http://127.0.0.1:5500'}, setTimeout, clearTimeout};
  const context = vm.createContext({window, ENC:window.ENC, document, URL, setTimeout, clearTimeout,
    console:{warn(){},error(){},log(){}}});
  for (const file of ['core/config.js','core/db.js','modules/combat.js','main.js']) {
    const filename = path.join(root,'programs/app/js',file);
    vm.runInContext(fs.readFileSync(filename,'utf8'), context, {filename});
  }
  const ENC = window.ENC;
  const messages = [], broadcasts = [];
  let external = 0;
  ENC.app.toast = text => messages.push(text);
  ENC.app.renderSnapshots = async () => {};
  ENC.sync = {broadcast:(...args) => broadcasts.push(args)};
  ENC.backup = {scheduleExternalBackup:() => {external++;}};
  ENC.combat.encounter = ENC.normalizeEncounter({id:'active',name:'Test encounter',combatants:[]});
  return {ENC, indicator, classes, messages, broadcasts, external:()=>external};
}
function fakeWrite(h, method, {throwOnSchedule=false}={}) {
  const request = {result:'committed-key'};
  const trace = [];
  const tx = {
    objectStore() {return {[method]() {trace.push(method); if(throwOnSchedule) throw new Error('Synchronous write error'); return request;}};},
    abort() {trace.push('abort'); this.onabort?.();},
  };
  h.ENC.db.open = async () => ({transaction(store, mode) {assert.equal(mode,'readwrite'); return tx;}});
  h.ENC.db.getAll = async () => {trace.push('read snapshots'); return [];};
  return {request, tx, trace};
}
const operations = [
  ['put', db=>db.put('library',{id:'entry'}), 'committed-key'],
  ['delete', db=>db.delete('library','entry'), undefined],
  ['clear', db=>db.clear('library'), undefined],
  ['add', (db,h)=>db.addSnapshot(h.ENC.combat.encounter), undefined],
];
for (const [method, invoke, expected] of operations) {
  test(`${method}: resolves only after transaction completion`, async () => {
    const h = harness(); const {request,tx,trace} = fakeWrite(h,method);
    let settled = false;
    const action = invoke(h.ENC.db,h).then(result => {settled=true; return result;});
    await tick(); request.onsuccess(); await tick();
    assert.equal(settled,false,'request success is not a committed write');
    assert.equal(trace.includes('read snapshots'),false,'snapshot pruning must not begin before commit');
    tx.oncomplete?.(); assert.equal(await action,expected);
    if(method==='add') assert.ok(trace.includes('read snapshots'));
  });
  test(`${method}: successful request followed by abort rejects`, async () => {
    const h = harness(); const {request,tx,trace} = fakeWrite(h,method);
    const action = invoke(h.ENC.db,h);
    const rejected = assert.rejects(action,/late abort/);
    await tick(); request.onsuccess(); tx.error = new Error('late abort'); tx.onabort?.();
    await rejected; assert.equal(trace.includes('read snapshots'),false);
  });
}
test('write request error rejects with original error after abort', async () => {
  const h = harness(); const {request,tx} = fakeWrite(h,'put');
  const action = h.ENC.db.put('library',{id:'x'});
  const failure = new Error('quota exceeded'); const rejected = assert.rejects(action,error=>error===failure);
  await tick(); request.error=failure; request.onerror(); tx.onerror?.({target:request}); tx.onabort?.(); await rejected;
});
test('synchronous request scheduling error explicitly aborts transaction', async () => {
  const h = harness(); const {trace} = fakeWrite(h,'put',{throwOnSchedule:true});
  await assert.rejects(h.ENC.db.put('library',{id:'x'}),/Synchronous write error/);
  assert.deepEqual(trace,['put','abort']);
});
test('Run indicator shows SAVING until persistence completes, then SAVED', async () => {
  const h = harness(); const write = deferred(); h.ENC.db.saveActiveEncounter = () => write.promise;
  const action = h.ENC.combat.save(); assert.equal(h.indicator.textContent,'● SAVING…');
  assert.ok(h.classes.has('saving')); assert.equal(h.broadcasts.length,0); assert.equal(h.external(),0);
  write.resolve(); await action; assert.equal(h.indicator.textContent,'✓ SAVED');
  assert.equal(h.classes.has('saving'),false); assert.equal(h.broadcasts.length,1); assert.equal(h.external(),1);
});
test('failed active write remains visibly failed and does not publish a successful save', async () => {
  const h = harness(); h.ENC.db.saveActiveEncounter = async () => {throw new Error('write aborted');};
  await assert.rejects(h.ENC.combat.save(),/write aborted/);
  assert.equal(h.indicator.textContent,'! SAVE FAILED'); assert.ok(h.classes.has('failed'));
  assert.match(h.messages[0],/may not be saved/); assert.equal(h.broadcasts.length,0); assert.equal(h.external(),0);
  h.ENC.db.saveActiveEncounter = async () => {};
  await h.ENC.combat.save(); assert.equal(h.indicator.textContent,'✓ SAVED'); assert.equal(h.classes.has('failed'),false);
});
test('snapshot error explicitly distinguishes committed encounter from failed recovery snapshot', async () => {
  const h = harness(); h.ENC.db.saveActiveEncounter = async () => {};
  h.ENC.db.addSnapshot = async () => {throw new Error('snapshot failure');};
  await assert.rejects(h.ENC.combat.save('test'), /Recovery snapshot/);
  assert.equal(h.indicator.textContent,'! SAVE FAILED'); assert.match(h.messages[0],/Encounter saved, but recovery snapshot/);
  assert.equal(h.broadcasts.length,1); assert.equal(h.external(),1);
});
test('overlapping successes cannot announce SAVED while another save is pending', async () => {
  const h = harness(); const first=deferred(),second=deferred();
  h.ENC.db.saveActiveEncounter = (()=>{const writes=[first,second]; return ()=>writes.shift().promise;})();
  const a=h.ENC.combat.save(),b=h.ENC.combat.save(); second.resolve(); await b;
  assert.equal(h.indicator.textContent,'● SAVING…'); first.resolve(); await a;
  assert.equal(h.indicator.textContent,'✓ SAVED');
});
test('overlapping success cannot conceal a failure in the same batch', async () => {
  const h=harness(); const first=deferred(),second=deferred();
  h.ENC.db.saveActiveEncounter = (()=>{const writes=[first,second]; return ()=>writes.shift().promise;})();
  const a=h.ENC.combat.save(),b=h.ENC.combat.save(); const rejected=assert.rejects(a,/failed/);
  first.reject(new Error('failed')); await rejected; second.resolve(); await b;
  assert.equal(h.indicator.textContent,'! SAVE FAILED');
});
test('post-commit notification and refresh errors do not masquerade as a write failure', async () => {
  const h=harness(); h.ENC.db.saveActiveEncounter=async()=>{}; h.ENC.db.addSnapshot=async()=>{};
  h.ENC.sync.broadcast=()=>{throw new Error('broadcast');}; h.ENC.backup.scheduleExternalBackup=()=>{throw new Error('schedule');};
  h.ENC.app.renderSnapshots=async()=>{throw new Error('refresh');};
  await h.ENC.combat.save('snapshot'); await tick(); assert.equal(h.indicator.textContent,'✓ SAVED'); assert.equal(h.messages.length,0);
});
test('display-mode persistence also reports errors instead of hiding them in the console', async () => {
  const h=harness(); h.ENC.db.saveActiveEncounter=async()=>{throw new Error('mode write aborted');};
  h.ENC.app.broadcastDisplayState=()=>{}; h.ENC.app.updatePlayerDisplayButton=()=>{};
  h.ENC.app.setPlayerDisplayMode('combat'); await tick();
  assert.equal(h.ENC.combat.encounter.playerDisplayMode,'combat'); assert.equal(h.indicator.textContent,'! SAVE FAILED');
});
