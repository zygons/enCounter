"""Run an isolated IndexedDB backup check in the default desktop browser.
SPDX-License-Identifier: MIT
Only Python's standard library is required. No campaign database is opened.
"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
import shutil
import webbrowser

ROOT = Path(__file__).resolve().parents[1]
HTML = '''<!doctype html><html lang="en"><meta charset="utf-8">
<title>enCounter isolated backup import checks</title>
<style>body{font:16px system-ui;max-width:850px;margin:3rem auto;padding:1rem}pre{white-space:pre-wrap;line-height:1.5}</style>
<h1>enCounter — isolated backup checks</h1><p>This page uses a new test-only IndexedDB on a temporary localhost port. It does not open your campaign database.</p>
<pre id="results">Running checks…</pre>
<script src="config.js"></script><script src="db.js"></script><script src="backup.js"></script><script src="check.js"></script></html>'''
JS = r'''(async () => {
  const output = document.getElementById('results');
  const lines = [];
  const report = msg => { lines.push(msg); output.textContent = lines.join('\n'); };
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const mustReject = async (fn) => {
    let rejected = false;
    try { await fn(); } catch (_) { rejected = true; }
    check(rejected, 'Expected import rejection');
  };
  ENC.DB_NAME = 'enCounter-isolated-backup-check-' + crypto.randomUUID();
  const dbName = ENC.DB_NAME;
  const old = ENC.normalizeLibraryEntry({id:'old',name:'Existing hero',type:'player'});
  const fresh = ENC.normalizeLibraryEntry({id:'new',name:'New creature',type:'npc'});
  const encounter = ENC.normalizeEncounter({id:'active',kind:'active',name:'Test encounter',combatants:[]});
  const initial = {app:ENC.APP_NAME,schemaVersion:ENC.DB_VERSION,exportType:'full',library:[old],encounters:[encounter],settings:[ENC.normalizeSettings()],meta:[{key:'marker',value:'original'}],snapshots:[{encounter,reason:'keep'}]};
  const stores = ['library','encounters','settings','meta','snapshots'];
  const state = async () => JSON.stringify(await Promise.all(stores.map(name => ENC.db.getAll(name))));
  const originalPut = IDBObjectStore.prototype.put;
  try {
    await ENC.db.importDatabase(initial);
    const baseline = await state();
    const savedSnapshots = JSON.stringify(await ENC.db.getAll('snapshots'));
    const disk = await ENC.db.exportDatabase(false);
    const malformed = {...disk}; delete malformed.encounters;
    await mustReject(() => ENC.db.importDatabase(malformed));
    check(await state() === baseline, 'Invalid full import changed data');
    report('PASS 1: Incomplete full backup rejected; all five stores unchanged.');
    try {
      IDBObjectStore.prototype.put = function(value,...args) {
        if (this.name === 'encounters') throw new Error('Forced synchronous failure');
        return originalPut.call(this,value,...args);
      };
      await mustReject(() => ENC.db.importDatabase({...disk,library:[fresh]}));
    } finally { IDBObjectStore.prototype.put = originalPut; }
    check(await state() === baseline, 'Full transaction rollback failed');
    report('PASS 2: Full import rolled back queued clears and writes.');
    try {
      IDBObjectStore.prototype.put = function(value,...args) {
        if (this.name === 'library') throw new Error('Forced Library write failure');
        return originalPut.call(this,value,...args);
      };
      await mustReject(() => ENC.db.importLibrary([fresh]));
    } finally { IDBObjectStore.prototype.put = originalPut; }
    check(await state() === baseline, 'Library transaction rollback failed');
    report('PASS 3: Library import rolled back after synchronous failure.');
    try {
      IDBObjectStore.prototype.put = function(value,...args) {
        if (this.name === 'library') { this.add(value); return this.add(value); }
        return originalPut.call(this,value,...args);
      };
      await mustReject(() => ENC.db.importLibrary([fresh]));
    } finally { IDBObjectStore.prototype.put = originalPut; }
    check(await state() === baseline, 'Asynchronous request rollback failed');
    report('PASS 4: Asynchronous IndexedDB constraint error rolled back all queued changes.');
    await ENC.db.importDatabase({...disk,library:[fresh]});
    check((await ENC.db.getAll('library'))[0].id==='new','Valid replacement did not import');
    check(JSON.stringify(await ENC.db.getAll('snapshots'))===savedSnapshots,'Omitted snapshots lost');
    report('PASS 5: Valid disk backup restored; omitted snapshots retained.');
    await ENC.backup.importFile({text:async()=>JSON.stringify({app:ENC.APP_NAME,schemaVersion:ENC.DB_VERSION,exportType:'library-entry',entry:old})});
    check((await ENC.db.getAll('library')).length===2,'Single-entry import cleared Library');
    report('PASS 6: Single-entry import merged without clearing Library.');
    await ENC.db.importDatabase({...disk,snapshots:[]});
    check((await ENC.db.getAll('snapshots')).length===0,'Explicit snapshot replacement failed');
    report('PASS 7: Explicit empty snapshot collection applied correctly.');
    report('\nRESULT: 7/7 PASSED');
  } catch (error) {
    report('FAIL: ' + (error.stack || error.message || error));
  } finally {
    IDBObjectStore.prototype.put = originalPut;
    if (ENC.db.connection) ENC.db.connection.close();
    ENC.db.connection = null;
    try {
      await new Promise((resolve,reject) => {
        const request=indexedDB.deleteDatabase(dbName);
        request.onsuccess=resolve; request.onerror=()=>reject(request.error);
        request.onblocked=()=>reject(new Error('Test database cleanup blocked'));
      });
      report('Temporary test database removed.');
    } catch (error) { report('Test database cleanup warning: ' + error.message); }
    report('You can close this tab and press Ctrl+C in Git Bash.');
  }
})();'''


def main():
    with TemporaryDirectory(prefix="encounter-backup-check-") as temp:
        directory = Path(temp)
        for name in ("core/config.js", "core/db.js", "modules/backup.js"):
            source = ROOT / "programs/app/js" / name
            shutil.copyfile(source, directory / source.name)
        (directory / "index.html").write_text(HTML, encoding="utf-8")
        (directory / "check.js").write_text(JS, encoding="utf-8")
        handler = partial(SimpleHTTPRequestHandler, directory=str(directory))
        with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
            url = f"http://127.0.0.1:{server.server_port}/"
            print(f"Open {url} in your browser if it does not open automatically.", flush=True)
            print("After the results appear, close the test tab and press Ctrl+C here.", flush=True)
            webbrowser.open(url)
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                print("\nTest server stopped.")


if __name__ == "__main__":
    main()
