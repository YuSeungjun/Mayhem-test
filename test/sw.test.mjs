import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const code = await readFile(new URL('../relay/public/sw.js',import.meta.url),'utf8');

// Runs the phone's service worker against a stand-in for the notifications on the lock screen.
function phone({failing = false} = {}) {
  const log = [], handlers = {};
  let shown = [];
  const registration = {
    getNotifications:async () => { if (failing) throw Error('unavailable'); return [...shown]; },
    showNotification:async (title,options = {}) => {
      if (options.renotify && !options.tag) throw new TypeError('renotify needs a tag');
      const own = {title,options,close() { log.push('close'); shown = shown.filter(other => other !== own); }};
      log.push(options.tag && shown.some(other => other.options.tag === options.tag) ? 'replace' : 'show');
      shown = [...shown.filter(other => !options.tag || other.options.tag !== options.tag),own];
    }
  };
  vm.runInNewContext(code,{self:{registration,addEventListener:(type,handler) => { handlers[type] = handler; }}});
  return {log,registration,shown:() => shown,push:async () => { let work; handlers.push({waitUntil:promise => { work = promise; }}); await work; }};
}

test('an alert arrives as new even when the previous one was never dismissed',async () => {
  const f = phone();
  await f.registration.showNotification('매칭이 잡혔어요',{tag:'ready'});
  await f.push();
  await f.push();
  assert.deepEqual(f.log,['show','close','show','close','show']);
  assert.equal(f.shown().length,1);
  assert.equal(f.shown()[0].title,'매칭이 잡혔어요');
  assert.notEqual(f.shown()[0].options.silent,true);
});

test('an alert still arrives when the previous ones cannot be read',async () => {
  const f = phone({failing:true});
  await f.push();
  assert.deepEqual(f.log,['show']);
});
