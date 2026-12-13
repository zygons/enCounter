/* enCounter — full backup snapshot consistency. SPDX-License-Identifier: MIT */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appVersion = read('docs/VERSION.txt').match(/^Version:\s*(\S+)/m)[1];
const primary = ['library','encounters','settings','meta'];
const tick = () => new Promise(resolve => setImmediate(resolve));
function harness({throwAt} = {}) {
  const ENC = {APP_NAME:'enCounter',APP_VERSION:appVersion,DB_VERSION:3};
  const ctx = vm.createContext({ENC, console:{warn(){}}});
  for (const file of ['core/db.js','modules/backup.js']) {
    vm.runInContext(read('programs/app/js/' + file),ctx);
  }
  const calls = [], requests = new Map(), scheduled = [];
  let aborts = 0, opens = 0;
  const tx = {
    objectStore(name) { return {getAll() {
      scheduled.push(name);
      if (name===throwAt) throw new Error('forced scheduling error');
      const request = {result:[{marker:name}]}; requests.set(name,request); return request;
    }}; },
    abort() { aborts++; this.onabort(); },
  };
  ENC.db.open = async () => {opens++; return {transaction(names,mode){calls.push([Array.from(names),mode]);return tx;}};};
  ENC.db.getAll = async () => {throw new Error('separate read transaction not allowed');};
  return {ENC,ctx,tx,calls,requests,scheduled,aborts:()=>aborts,opens:()=>opens,
    succeed:()=>{for(const request of requests.values()) request.onsuccess();}};
}
for(const include of [false,true]) {
  test(`full export uses one readonly transaction; snapshots ${include?'included':'omitted'}`, async()=>{
    const h=harness(), names=include?[...primary,'snapshots']:primary;
    let settled=false;
    const action=h.ENC.db.exportDatabase(include).then(payload=>{settled=true;return payload;});
    await tick();
    assert.equal(h.opens(),1); assert.deepEqual(h.calls,[[names,'readonly']]); assert.deepEqual(h.scheduled,names);
    h.succeed(); await tick(); assert.equal(settled,false,'must await transaction completion');
    h.tx.oncomplete(); const payload=await action;
    assert.equal(payload.app,'enCounter'); assert.equal(payload.appVersion,appVersion);
    assert.equal(payload.schemaVersion,3); assert.equal(payload.exportType,'full'); assert.ok(Number.isFinite(Date.parse(payload.exportedAt)));
    assert.equal(Object.hasOwn(payload,'snapshots'),include);
    for(const name of names) assert.equal(payload[name][0].marker,name);
  });
}
test('export rejects if transaction aborts after all read requests succeed',async()=>{
  const h=harness(), p=h.ENC.db.exportDatabase(true), rejected=assert.rejects(p,/late abort/);
  await tick(); h.succeed(); h.tx.error=new Error('late abort'); h.tx.onabort(); await rejected;
});
test('export propagates request failure and does not return partial data',async()=>{
  const h=harness(), p=h.ENC.db.exportDatabase(true), error=new Error('read failure');
  const rejected=assert.rejects(p,e=>e===error); await tick();
  h.requests.get('library').onsuccess(); const request=h.requests.get('encounters'); request.error=error; request.onerror();
  h.tx.onerror({target:request}); h.tx.onabort(); await rejected;
});
test('synchronous read scheduling failure aborts the transaction',async()=>{
  const h=harness({throwAt:'settings'}); await assert.rejects(h.ENC.db.exportDatabase(),/forced scheduling error/); assert.equal(h.aborts(),1);
});
test('manual export does not download a partial backup after transaction failure',async()=>{
  const h=harness(); let downloads=0; h.ENC.backup.downloadJson=()=>downloads++;
  const p=h.ENC.backup.exportEverything(), rejected=assert.rejects(p,/export was aborted/);
  await tick(); h.succeed(); h.tx.onabort(); await rejected; assert.equal(downloads,0);
});
test('automatic export does not send a partial backup after transaction failure',async()=>{
  const h=harness(); let posts=0; h.ENC.db.getSettings=async()=>({externalBackup:true}); h.ctx.fetch=async()=>{posts++;return {ok:true};};
  const p=h.ENC.backup.writeExternalBackup(); await tick(); h.succeed(); h.tx.onabort(); assert.equal(await p,false); assert.equal(posts,0);
});
test('manual and automatic backup paths preserve their snapshot inclusion policy',async()=>{
  const h=harness(); const calls=[]; h.ENC.db.exportDatabase=async include=>{calls.push(include);return include?{snapshots:[]}:{}};
  let downloaded, posted; h.ENC.backup.downloadJson=(_,p)=>downloaded=p; h.ENC.db.getSettings=async()=>({externalBackup:true});
  h.ctx.fetch=async(_,options)=>{posted=JSON.parse(options.body);return {ok:true};};
  await h.ENC.backup.exportEverything(); assert.equal(await h.ENC.backup.writeExternalBackup(),true);
  assert.deepEqual(calls,[true,false]); assert.ok(Object.hasOwn(downloaded,'snapshots')); assert.equal(Object.hasOwn(posted,'snapshots'),false);
});
test('Compendium preview stays in normal grid flow with no inherited top offset',()=>{
  const css=read('programs/app/css/base.css');
  const rules=[...css.matchAll(/\.compendium-preview\s*\{([^}]+)\}/g)].map(m=>m[1]);
  assert.ok(rules.length); assert.match(rules[0],/position:\s*relative\s*;/); assert.match(rules[0],/top:\s*auto\s*;/);
  assert.ok(rules.every(rule=>!/\btop:\s*\d/.test(rule)));
  const html=read('programs/app/index.html'); assert.match(html,/<\/aside>\s*<\/div>\s*<div class="compendium-attribution hint">/);
});
