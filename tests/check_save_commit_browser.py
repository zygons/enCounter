"""Verify late-abort rollback for ordinary IndexedDB writes in an isolated browser.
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
<title>enCounter isolated save commit checks</title>
<style>body{font:16px system-ui;max-width:850px;margin:3rem auto;padding:1rem}pre{white-space:pre-wrap;line-height:1.5}</style>
<h1>enCounter — isolated save commit checks</h1>
<p>This page uses a uniquely named test database on a temporary localhost port, never your campaign database.</p>
<pre id="results">Running checks…</pre>
<script src="config.js"></script><script src="db.js"></script><script src="check.js"></script></html>'''
JS = r'''(async () => {
  const output = document.getElementById('results');
  const lines = [];
  const report = msg => {lines.push(msg); output.textContent = lines.join('\n');};
  const check = (condition, message) => {if (!condition) throw new Error(message);};
  ENC.DB_NAME = 'enCounter-isolated-save-check-' + crypto.randomUUID();
  const dbName = ENC.DB_NAME;
  const storePrototype = IDBObjectStore.prototype;
  const encounter = ENC.normalizeEncounter({id:'active',name:'Synthetic encounter',combatants:[]});
  const state = async () => JSON.stringify(await Promise.all(['library','snapshots'].map(store => ENC.db.getAll(store))));
  let passed = 0;
  async function verifyAbort(method, action, label, baseline) {
    const original = storePrototype[method];
    let requestSucceeded = false;
    let rejected = false;
    try {
      storePrototype[method] = function(...args) {
        const request = original.apply(this,args);
        const tx = this.transaction;
        request.addEventListener('success', () => {requestSucceeded = true; tx.abort();}, {once:true});
        return request;
      };
      try {await action();} catch (_) {rejected = true;}
    } finally {storePrototype[method] = original;}
    check(requestSucceeded, label + ': did not reach request success');
    check(rejected, label + ': reported success despite transaction abort');
    check(await state() === baseline, label + ': aborted transaction changed stored data');
    report('PASS ' + (++passed) + ': ' + label + ' rejected after request success; data unchanged.');
  }
  try {
    const key = await ENC.db.put('library',{id:'original',name:'Synthetic original'});
    check(key === 'original', 'Committed put did not return its key');
    check((await ENC.db.get('library','original')).name === 'Synthetic original', 'Committed record missing');
    await ENC.db.addSnapshot(encounter,'baseline');
    check((await ENC.db.getAll('snapshots')).length === 1, 'Committed snapshot missing');
    report('PASS ' + (++passed) + ': Normal put and snapshot commit.');
    const baseline = await state();
    await verifyAbort('put', () => ENC.db.put('library',{id:'original',name:'Changed'}), 'Record save', baseline);
    await verifyAbort('delete', () => ENC.db.delete('library','original'), 'Record deletion', baseline);
    await verifyAbort('clear', () => ENC.db.clear('library'), 'Collection clear', baseline);
    await verifyAbort('add', () => ENC.db.addSnapshot(encounter,'must roll back'), 'Snapshot creation', baseline);
    report('\nRESULT: 5/5 PASSED');
  } catch(error) {
    report('FAIL: ' + (error.stack || error.message || error));
    report('\nRESULT: ' + passed + '/5 PASSED — FAILED');
  } finally {
    if (ENC.db.connection) ENC.db.connection.close();
    ENC.db.connection = null;
    try {
      await new Promise((resolve,reject) => {
        const request=indexedDB.deleteDatabase(dbName);
        request.onsuccess=resolve; request.onerror=()=>reject(request.error);
        request.onblocked=()=>reject(new Error('Test database cleanup blocked'));
      });
      report('Temporary test database removed.');
    } catch(error) {report('Test database cleanup warning: ' + error.message);}
    report('You can close this tab and press Ctrl+C in Git Bash.');
  }
})();'''


def main():
    with TemporaryDirectory(prefix="encounter-save-check-") as temp:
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
