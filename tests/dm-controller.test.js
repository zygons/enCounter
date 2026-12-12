/* enCounter — exclusive DM control contracts. SPDX-License-Identifier: MIT */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname,'..');
const source = fs.readFileSync(path.join(root,'programs/app/js/core/dm-controller.js'),'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

// Simulates origin-wide Web Locks, including document destruction releasing a
// held lock. Real browser semantics are checked separately on localhost.
function manager() {
  let owner = null;
  const queue = [];
  const requests = [];
  function grant(item) {
    owner = item.tab;
    item.callback({name:item.name,mode:'exclusive'});
  }
  return {
    requests,
    forTab(tab) {return {request(name, options, callback) {
      requests.push({tab,name,options});
      const item = {tab,name,callback};
      if (!owner && !queue.length) {grant(item); return new Promise(()=>{});}
      if (options.ifAvailable) return Promise.resolve(callback(null));
      queue.push(item); return new Promise(()=>{});
    }};},
    close(tab) {
      for(let i=queue.length-1;i>=0;i--) if(queue[i].tab===tab) queue.splice(i,1);
      if(owner===tab) {owner=null; if(queue.length) grant(queue.shift());}
    },
    owner:()=>owner,
  };
}
function harness(locks, init) {
  const elements = Object.fromEntries(['dmControllerGate','dmControllerStatus','dmControllerWaitBtn'].map(id=>[id,{hidden:false,disabled:false,textContent:'',focus(){},addEventListener(type,fn){this[type]=fn;}}]));
  const classes = new Set(['dm-controller-blocked']);
  const events = {}, messages = [];
  let starts = 0, reloads = 0;
  const ENC={sync:{broadcast:type=>messages.push(type)}};
  const context = vm.createContext({ENC,navigator:{locks},document:{body:{classList:{add:c=>classes.add(c),remove:c=>classes.delete(c)}},getElementById:id=>elements[id]},window:{addEventListener:(name,fn)=>events[name]=fn,location:{reload:()=>reloads++}},console:{error(){},warn(){}}});
  vm.runInContext(source,context);
  const start = () => ENC.dmController.start(async()=>{starts++; await init?.();});
  return {controller:ENC.dmController,start,starts:()=>starts,reloads:()=>reloads,events,messages,classes,elements};
}
test('first console acquires an exclusive lock before startup',()=>{
  const m=manager(), a=harness(m.forTab('a'));
  a.start(); assert.equal(a.starts(),1); assert.equal(m.owner(),'a');
  assert.equal(m.requests[0].options.mode,'exclusive');
  assert.equal(a.classes.has('dm-controller-blocked'),false);
});
test('second console does not initialize or expose controls',()=>{
  const m=manager(), a=harness(m.forTab('a')), b=harness(m.forTab('b'));
  a.start(); b.start(); assert.equal(b.starts(),0); assert.equal(b.controller.state,'blocked');
  assert.equal(b.elements.dmControllerWaitBtn.hidden,false); assert.ok(b.classes.has('dm-controller-blocked'));
  assert.equal(m.requests[1].name,m.requests[0].name);
});
test('requesting control queues, never steals, and starts only after owner closes',()=>{
  const m=manager(), a=harness(m.forTab('a')), b=harness(m.forTab('b'));
  a.start(); b.start(); b.elements.dmControllerWaitBtn.click(); b.controller.wait();
  assert.equal(m.requests.length,3); assert.equal(m.requests[2].options.steal,undefined);
  assert.equal(b.starts(),0); assert.equal(b.controller.state,'waiting'); assert.deepEqual(b.messages,['dm-control-requested']);
  m.close('a'); assert.equal(b.starts(),1); assert.equal(m.owner(),'b');
});
test('three DM consoles hand off in queue order without parallel startup',()=>{
  const m=manager(), a=harness(m.forTab('a')), b=harness(m.forTab('b')), c=harness(m.forTab('c'));
  a.start(); b.start(); c.start(); b.controller.wait(); c.controller.wait();
  m.close('a'); assert.equal(b.starts(),1); assert.equal(c.starts(),0);
  m.close('b'); assert.equal(c.starts(),1);
});
test('closing a waiting console cancels its pending ownership',()=>{
  const m=manager(), a=harness(m.forTab('a')), b=harness(m.forTab('b')), c=harness(m.forTab('c'));
  a.start(); b.start(); c.start(); b.controller.wait(); c.controller.wait();
  m.close('b'); m.close('a'); assert.equal(b.starts(),0); assert.equal(c.starts(),1);
});
test('repeated startup calls do not register or start twice',()=>{
  const m=manager(), a=harness(m.forTab('a')); a.start(); a.start();
  assert.equal(m.requests.length,1); assert.equal(a.starts(),1);
});
test('unsupported browsers fail closed before initialization',()=>{
  const a=harness(undefined); a.start(); assert.equal(a.starts(),0);
  assert.equal(a.controller.state,'unavailable'); assert.ok(a.classes.has('dm-controller-blocked'));
});
test('lock request rejection fails closed',async()=>{
  const a=harness({request(){return Promise.reject(new Error('denied'));}}); a.start(); await tick();
  assert.equal(a.starts(),0); assert.equal(a.controller.state,'unavailable');
});
test('startup failure keeps exclusive ownership until document destruction',async()=>{
  const m=manager(), a=harness(m.forTab('a'),()=>{throw Error('startup error');}), b=harness(m.forTab('b'));
  a.start(); await tick(); b.start(); assert.equal(a.controller.state,'startup-failed');
  assert.ok(a.classes.has('dm-controller-blocked')); assert.equal(b.starts(),0);
  b.controller.wait(); m.close('a'); assert.equal(b.starts(),1);
});
test('history-restored consoles reload instead of resuming stale in-memory state',()=>{
  const m=manager(), a=harness(m.forTab('a')); a.start();
  a.events.pageshow({persisted:false}); assert.equal(a.reloads(),0);
  a.events.pageshow({persisted:true}); assert.equal(a.reloads(),1); assert.ok(a.classes.has('dm-controller-blocked'));
});
test('DM entry point is gated; Player Display remains independent',()=>{
  const read = file=>fs.readFileSync(path.join(root,'programs/app',file),'utf8');
  const html=read('index.html'), display=read('display.html'), main=read('js/main.js'), css=read('css/base.css');
  assert.match(html,/<body class="dm-body dm-controller-blocked">/);
  assert.match(html,/id="dmControllerGate"/);
  assert.ok(html.indexOf('js/core/dm-controller.js') < html.indexOf('js/main.js'));
  assert.match(main,/ENC\.dmController\.start\(\(\) => ENC\.app\.start\(\)\)/);
  assert.match(css,/body\.dm-controller-blocked > :not\(#dmControllerGate\)/);
  assert.doesNotMatch(display,/dm-controller\.js|dm-controller-blocked/);
});
