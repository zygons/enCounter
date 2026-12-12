/* enCounter — backup import regression contracts. SPDX-License-Identifier: MIT */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// No browser or real IndexedDB: the harness records transaction scheduling.
// Browser transaction durability will be verified separately.
function harness({ throwOnPut = false } = {}) {
  const window = { ENC: {}, location: { origin: 'http://127.0.0.1:5500' },
    crypto: { randomUUID: (() => { let n = 0; return () => `test-${++n}`; })() } };
  const context = vm.createContext({ window, ENC: window.ENC, URL, console, setTimeout, clearTimeout });
  for (const file of ['core/config.js', 'core/db.js', 'modules/backup.js']) {
    const filename = path.join(__dirname, '..', 'programs/app/js', file);
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  }
  const ENC = window.ENC;
  const calls = [];
  ENC.db.open = async () => {
    calls.push(['open']);
    return {
      transaction(names, mode) {
        const stores = typeof names === 'string' ? [names] : Array.from(names);
        calls.push(['transaction', stores, mode]);
        const tx = {
          objectStore(name) {
            assert.ok(stores.includes(name));
            return {
              clear() { calls.push(['clear', name]); },
              put(value) {
                calls.push(['put', name, value.id ?? value.key]);
                if (throwOnPut) throw new Error('Synthetic synchronous write failure');
              },
              add(value) { calls.push(['add', name, value.reason]); },
            };
          },
          abort() { calls.push(['abort']); this.aborted = true; },
        };
        setImmediate(() => {
          if (tx.aborted) tx.onabort?.();
          else tx.oncomplete?.();
        });
        return tx;
      },
    };
  };
  const entry = ENC.normalizeLibraryEntry({id:'lib-1',name:'Test creature',type:'npc'});
  const encounter = ENC.normalizeEncounter({id:'active',kind:'active',name:'Test encounter',combatants:[]});
  const payload = { app: ENC.APP_NAME, appVersion: ENC.APP_VERSION, schemaVersion: ENC.DB_VERSION,
    exportType:'full', library:[entry], encounters:[encounter], settings:[ENC.normalizeSettings()], meta:[] };
  const file = value => ({text: async () => JSON.stringify(value)});
  return {ENC, calls, payload, entry, file};
}
async function rejectBeforeOpen(h, action) {
  await assert.rejects(action, e => e && typeof e.message === 'string' && e.message.length > 0);
  assert.deepEqual(h.calls, [], 'invalid input must not open or modify the database');
}

test('invalid JSON and foreign application backups are rejected before storage opens', async () => {
  const h = harness();
  await rejectBeforeOpen(h, () => h.ENC.backup.importFile({text:async()=>'{broken'}));
  await rejectBeforeOpen(h, () => h.ENC.db.importDatabase({...h.payload,app:'other'}));
});
test('full backups must include all four primary collections before replacement', async () => {
  for (const field of ['library','encounters','settings','meta']) {
    const h = harness(); const payload = {...h.payload}; delete payload[field];
    await rejectBeforeOpen(h, () => h.ENC.db.importDatabase(payload));
  }
});
test('full backups reject invalid or future schema versions before storage opens', async () => {
  for (const schemaVersion of [undefined,null,'not-a-version',0,-1,1.5,999]) {
    const h = harness();
    await rejectBeforeOpen(h, () => h.ENC.db.importDatabase({...h.payload,schemaVersion}));
  }
});
test('full backups reject malformed collection types before storage opens', async () => {
  for (const field of ['library','encounters','settings','meta','snapshots']) {
    const h = harness();
    await rejectBeforeOpen(h, () => h.ENC.db.importDatabase({...h.payload,[field]:{}}));
  }
});
test('full backups reject invalid individual records rather than inventing replacements', async () => {
  for (const [field, value] of [['library',null],['encounters',42],['settings',[]],['meta',{}],['snapshots',null]]) {
    const h = harness();
    await rejectBeforeOpen(h, () => h.ENC.db.importDatabase({...h.payload,[field]:[value]}));
  }
});
test('duplicate library identifiers are rejected before storage opens', async () => {
  const h = harness();
  await rejectBeforeOpen(h, () => h.ENC.db.importDatabase({...h.payload,library:[h.entry,{...h.entry,name:'Duplicate'}]}));
});
test('library-only files reject malformed schema and records before storage opens', async () => {
  for (const patch of [{schemaVersion:'invalid'},{library:[null]}]) {
    const h = harness();
    const payload={app:h.ENC.APP_NAME, schemaVersion:h.ENC.DB_VERSION,exportType:'library',library:[h.entry],...patch};
    await rejectBeforeOpen(h, () => h.ENC.backup.importFile(h.file(payload)));
  }
});
test('single-entry files reject array-shaped entries before storage opens', async () => {
  const h = harness();
  await rejectBeforeOpen(h, () => h.ENC.backup.importFile(h.file({app:h.ENC.APP_NAME,schemaVersion:h.ENC.DB_VERSION,exportType:'library-entry',entry:[]})));
});
test('valid full backup replacement schedules one transaction and restores explicit snapshots', async () => {
  const h = harness();
  await h.ENC.db.importDatabase({...h.payload,snapshots:[{id:1,createdAt:'2026-12-01T00:00:00Z',reason:'test',encounter:h.payload.encounters[0]}]});
  assert.deepEqual(h.calls.filter(c=>c[0]==='transaction'),[['transaction',['library','encounters','settings','meta','snapshots'],'readwrite']]);
  assert.ok(h.calls.some(c=>c[0]==='add'&&c[1]==='snapshots'));
  assert.ok(h.calls.some(c=>c[0]==='clear'&&c[1]==='snapshots'));
});
test('valid automatic disk backup omitting snapshots must preserve existing snapshots', async () => {
  const h = harness(); await h.ENC.db.importDatabase(h.payload);
  assert.equal(h.calls.filter(c=>c[0]==='transaction').length,1);
  assert.equal(h.calls.some(c=>c[0]==='clear'&&c[1]==='snapshots'),false);
});
test('library-only replacement and single-entry import stay within the library store', async () => {
  const h = harness();
  await h.ENC.backup.importFile(h.file({app:h.ENC.APP_NAME,schemaVersion:h.ENC.DB_VERSION,exportType:'library',library:[h.entry]}));
  assert.deepEqual(h.calls.filter(c=>c[0]==='transaction'),[['transaction',['library'],'readwrite']]);
  assert.deepEqual(h.calls.filter(c=>c[0]==='clear'),[['clear','library']]);
  h.calls.length=0;
  await h.ENC.backup.importFile(h.file({app:h.ENC.APP_NAME,schemaVersion:h.ENC.DB_VERSION,exportType:'library-entry',entry:h.entry}));
  assert.deepEqual(h.calls.filter(c=>c[0]==='transaction'),[['transaction',['library'],'readwrite']]);
  assert.equal(h.calls.some(c=>c[0]==='clear'),false);
});
test('valid full merge never clears a store', async () => {
  const h = harness(); await h.ENC.db.importDatabase(h.payload,false);
  assert.equal(h.calls.some(c=>c[0]==='clear'),false);
});
test('synchronous full-import write failure explicitly aborts the transaction', async () => {
  const h = harness({throwOnPut:true});
  await assert.rejects(()=>h.ENC.db.importDatabase(h.payload), /Synthetic synchronous write failure|import.*(?:abort|fail)/i);
  assert.ok(h.calls.some(c=>c[0]==='abort'),'must abort queued clears');
});
test('synchronous library-import write failure explicitly aborts the transaction', async () => {
  const h = harness({throwOnPut:true});
  await assert.rejects(()=>h.ENC.db.importLibrary([h.entry]), /Synthetic synchronous write failure|import.*(?:abort|fail)/i);
  assert.ok(h.calls.some(c=>c[0]==='abort'),'must abort queued clears');
});
