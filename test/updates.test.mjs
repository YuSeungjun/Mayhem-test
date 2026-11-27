import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createUpdater,serveUpdate} from '../updates.mjs';

const data=Buffer.from('fixture for download verification');
const repo='YuSeungjun/Mayhem-test';
const metadata='https://api.github.com/repos/'+repo+'/releases/latest';
const origin='http://127.0.0.1:41739';
function release(version){
  const url='https://github.com/'+repo+'/releases/download/v'+version+'/Mayhem-Setup.exe';
  return {tag_name:'v'+version,draft:false,prerelease:false,assets:[{
    name:'Mayhem-Setup.exe',state:'uploaded',browser_download_url:url,size:data.length,
    digest:'sha256:'+createHash('sha256').update(data).digest('hex')
  }]};
}
async function fixture(t){
  const directory=await mkdtemp(path.join(os.tmpdir(),'mayhem-update-test-'));
  t.after(()=>rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:50}));
  const f={directory,release:release('1.10.0'),date:new Date(2026,5,2,12),calls:[],launches:[],
    asset:()=>new Response(data),offline:false};
  function open(){
    return createUpdater({directory,installed:'1.9.0',now:()=>f.date.getTime(),
      request:async url=>{
        f.calls.push(url);
        if(f.offline)throw Error('offline');
        if(url===metadata)return Response.json(f.release);
        return f.asset(url);
      },install:async file=>{f.launches.push(await readFile(file));}});
  }
  return Object.assign(f,{open,app:open()});
}
async function until(condition){
  for(let i=0;i<500;i++){if(condition())return;await delay(10);}
  assert.fail('Timed out waiting for updater state');
}

test('current, older, legacy, draft and prerelease builds stay quiet',async t=>{
  const f=await fixture(t);
  for(const r of [release('1.9.0'),release('1.8.9'),release('2026.11.27'),
    release('1.10.0-beta.1'),{...release('2.0.0'),draft:true},{...release('2.0.0'),prerelease:true}]){
    f.release=r;
    assert.equal((await f.open().check()).phase,'idle');
  }
  assert.ok(f.calls.every(url=>url===metadata));
});
test('reopening the board checks for a newly published release while the server is still running',async t=>{
  const f=await fixture(t);f.release=release('1.9.0');
  assert.equal((await f.app.check(true)).phase,'idle');
  f.release=release('1.10.0');
  assert.equal((await f.app.check()).phase,'idle');
  assert.equal((await f.app.check(true)).phase,'available');
  assert.deepEqual(f.calls,[metadata,metadata]);
});
test('offline startup stays idle and a later check recovers',async t=>{
  const f=await fixture(t);f.offline=true;
  assert.equal((await f.app.check()).phase,'idle');
  f.offline=false;f.date.setMinutes(f.date.getMinutes()+2);
  assert.equal((await f.app.check()).version,'1.10.0');
  assert.deepEqual(f.calls,[metadata,metadata]);
});
test('later persists for the local calendar day and only for that release',async t=>{
  const f=await fixture(t);
  f.date.setHours(23,59,59);
  await f.app.check();
  assert.ok(await f.app.later('1.10.0'));
  assert.equal(f.app.start('1.10.0'),false);
  assert.equal((await f.open().check(true)).phase,'idle');
  f.release=release('1.10.1');
  assert.equal((await f.app.check(true)).phase,'available');
  assert.ok(await f.app.later('1.10.1'));
  f.release=release('1.10.0');
  assert.equal((await f.app.check(true)).phase,'idle');
  f.date.setSeconds(f.date.getSeconds()+2);
  assert.equal((await f.open().check()).phase,'available');
  assert.ok(f.calls.every(url=>url===metadata));
});
test('only consent starts a download; progress, allowed CDN and one verified launch',async t=>{
  const f=await fixture(t),gate=Promise.withResolvers();
  const cdn='https://release-assets.githubusercontent.com/github-production-release-asset/1/example';
  f.asset=url=>url!==cdn ? new Response(null,{status:302,headers:{location:cdn}}) :
    new Response(new ReadableStream({async start(c){c.enqueue(data.subarray(0,5));await gate.promise;c.enqueue(data.subarray(5));c.close();}}));
  const state=await f.app.check();
  assert.equal(state.version,'1.10.0');
  assert.deepEqual(f.calls,[metadata]);
  assert.equal(await f.app.start('1.9.9'),false);
  const frames=[];
  assert.ok(f.app.start(state.version,frame=>frames.push(frame)));
  assert.equal(f.app.start(state.version),false);
  await until(()=>f.app.status().received===5);
  assert.equal((await f.app.check()).phase,'downloading');
  assert.equal(f.launches.length,0);
  gate.resolve();await until(()=>f.launches.length===1);
  assert.deepEqual(f.launches,[data]);
  assert.deepEqual(frames.map(s=>[s.phase,s.received]),[
    ['downloading',0],['downloading',5],['downloading',data.length],
    ['verifying',data.length],['installing',data.length]
  ]);
  assert.equal(await f.app.start(state.version),false);
  assert.equal(f.calls.length,3);
});
test('offline download, incorrect digest and incomplete file allow retry without launching',async t=>{
  const f=await fixture(t);
  await f.app.check();f.offline=true;
  await f.app.start('1.10.0');
  await until(()=>f.app.status().phase==='error');
  f.offline=false;
  for(const bad of [Buffer.alloc(data.length),data.subarray(0,3),Buffer.alloc(data.length+1)]){
    f.asset=()=>new Response(bad);
    await f.app.start('1.10.0');
    await until(()=>f.app.status().phase==='error');
    assert.deepEqual(f.launches,[]);
  }
  f.asset=()=>new Response(data);
  await f.app.start('1.10.0');
  await until(()=>f.launches.length===1);
});
test('requires the named repository asset, SHA-256 and a trusted redirect',async t=>{
  const f=await fixture(t);
  const external='https://example.org/Mayhem-Setup.exe';
  for(const overrides of [{digest:null},{browser_download_url:external},{name:'other.exe'}]){
    f.release=release('1.10.0');Object.assign(f.release.assets[0],overrides);
    const app=f.open();await app.check();await app.start('1.10.0');await until(()=>app.status().phase==='error');
  }
  assert.ok(f.calls.every(url=>url===metadata));
  f.release=release('1.10.0');f.asset=()=>new Response(null,{status:302,headers:{location:external}});
  const app=f.open();await app.check();await app.start('1.10.0');await until(()=>app.status().phase==='error');
  assert.ok(!f.calls.includes(external));assert.deepEqual(f.launches,[]);
});
test('only same-origin web UI can submit the consent for the offered version',async t=>{
  const f=await fixture(t);await f.app.check();
  const headers={host:'127.0.0.1:41739',origin,'sec-fetch-site':'same-origin','x-mayhem-update':'1','x-mayhem-version':'1.10.0'};
  const call=(method,changes={},route='/api/update/install')=>serveUpdate({method,headers:{...headers,...changes}},new URL(route,origin),origin,f.app);
  for(const bad of [{origin:'https://example.org'},{origin:undefined},{host:'example.org'},{'sec-fetch-site':'cross-site'},{'x-mayhem-update':undefined}]){
    assert.equal((await call('POST',bad)).code,403);
  }
  assert.equal((await call('GET')).code,405);
  assert.equal((await call('POST',{},'/api/update/install?file=custom.exe')).code,400);
  assert.equal((await call('POST',{'content-length':'1'})).code,400);
  assert.deepEqual(f.calls,[metadata]);
  assert.equal((await call('POST',{origin:'https://example.org'},'/api/update/later')).code,403);
  assert.equal((await call('POST')).code,200);
  await until(()=>f.launches.length===1);
});
