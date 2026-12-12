"""Verify full backup export consistency using real IndexedDB in an isolated browser.
SPDX-License-Identifier: MIT
Requires only the Python standard library and a desktop browser.
"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
import shutil
import webbrowser

ROOT = Path(__file__).resolve().parents[1]
HTML = '''<!doctype html><html lang="en"><meta charset="utf-8">
<title>enCounter isolated backup export checks</title>
<style>body{font:16px system-ui;max-width:850px;margin:3rem auto;padding:1rem}pre{white-space:pre-wrap;line-height:1.5}</style>
<h1>enCounter — isolated backup export checks</h1>
<p>This page uses a uniquely named test database on a temporary localhost port, never your campaign database.</p>
<pre id="results">Running checks…</pre>
<script src="config.js"></script><script src="db.js"></script><script src="check.js"></script></html>'''
JS = r'''(async () => {
  const output = document.getElementById('results');
  const lines = [];
  const report = msg => {lines.push(msg); output.textContent = lines.join('\n');};
  const check = (condition,message) => {if (!condition) throw new Error(message);};
  ENC.DB_NAME = 'enCounter-isolated-export-check-' + crypto.randomUUID();
  const dbName = ENC.DB_NAME;
  const stores = ['library','encounters','settings','meta','snapshots'];
  const prototype = IDBDatabase.prototype;
  const originalTransaction = prototype.transaction;
  const originalGetAll = IDBObjectStore.prototype.getAll;
  let passed=0;
  try {
    const db = await ENC.db.open();
    const fixture = (name, marker) => name === 'settings' || name === 'meta'
      ? {key:'fixture',marker} : {id:name==='snapshots'?1:'fixture',marker};
    const write = tx => new Promise((resolve,reject)=>{
      tx.oncomplete=resolve; tx.onerror=()=>reject(tx.error); tx.onabort=()=>reject(tx.error || new Error('Fixture write aborted'));
      for (const name of stores) tx.objectStore(name).put(fixture(name,'after'));
    });
    for(const name of stores) await ENC.db.put(name,fixture(name,'before'));
    const expected = (payload,marker,names) => names.every(name=>payload[name]?.length===1 && payload[name][0].marker===marker);
    // Queue a writer at the instant the export creates its read transaction.
    // The writer must wait for all export reads, not slip between collections.
    let queuedWrite, exportTransactions=0;
    try {
      prototype.transaction = function(names,mode,...args) {
        const tx = originalTransaction.call(this,names,mode,...args);
        if(this===db && mode==='readonly') {
          exportTransactions++;
          if(!queuedWrite) queuedWrite=write(originalTransaction.call(this,stores,'readwrite'));
        }
        return tx;
      };
      const snapshot = await ENC.db.exportDatabase(true);
      check(exportTransactions===1,'Export created multiple read transactions');
      check(expected(snapshot,'before',stores),'Concurrent write mixed revisions in the backup');
      check(queuedWrite,'Concurrent writer was not queued');
      await queuedWrite;
      report('PASS '+(++passed)+': concurrent writer cannot mix revisions across stores.');
    } finally {prototype.transaction=originalTransaction; if(queuedWrite) await queuedWrite;}
    const after = await ENC.db.exportDatabase(false);
    check(expected(after,'after',stores.slice(0,4)),'Later export did not observe committed changes');
    check(!Object.hasOwn(after,'snapshots'),'Automatic export includes snapshots');
    report('PASS '+(++passed)+': subsequent automatic export contains the new revision without snapshots.');
    let reachedSuccess=false, rejected=false;
    try {
      IDBObjectStore.prototype.getAll=function(...args){
        const request=originalGetAll.apply(this,args);
        if(this.name==='snapshots') {
          const tx=this.transaction;
          request.addEventListener('success',()=>{reachedSuccess=true;tx.abort();},{once:true});
        }
        return request;
      };
      try {await ENC.db.exportDatabase(true);} catch (_) {rejected=true;}
    } finally {IDBObjectStore.prototype.getAll=originalGetAll;}
    check(reachedSuccess && rejected,'Export returned a backup despite late transaction abort');
    report('PASS '+(++passed)+': late read transaction abort rejects the export.');
    report('\nRESULT: 3/3 PASSED');
  } catch(error) {
    report('FAIL: '+(error.stack || error.message || error));
    report('\nRESULT: '+passed+'/3 PASSED — FAILED');
  } finally {
    prototype.transaction=originalTransaction;
    IDBObjectStore.prototype.getAll=originalGetAll;
    if(ENC.db.connection) ENC.db.connection.close();
    ENC.db.connection=null;
    try {
      await new Promise((resolve,reject)=>{
        const request=indexedDB.deleteDatabase(dbName);
        request.onsuccess=resolve;request.onerror=()=>reject(request.error);
        request.onblocked=()=>reject(new Error('Test database cleanup blocked'));
      });
      report('Temporary test database removed.');
    } catch(error) {report('Test database cleanup warning: '+error.message);}
    report('You can close this tab and press Ctrl+C in Git Bash.');
  }
})();'''


def main():
    with TemporaryDirectory(prefix="encounter-export-check-") as temp:
        directory = Path(temp)
        for name in ("config.js", "db.js"):
            shutil.copyfile(ROOT / "programs/app/js/core" / name, directory / name)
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
