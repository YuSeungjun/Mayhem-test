import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createRemote,phoneState} from '../remote.mjs';
import {newSecret,openChannel} from '../relay/public/channel.mjs';

const relay='https://relay.example';
const subscription=n=>({endpoint:'https://fcm.googleapis.com/fcm/send/'+n,
  keys:{p256dh:'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',auth:'BTBZMqHH6r4Tts7J_aSIgg'}});

// Stands in for the relay: every PC socket stays reachable from the test.
function sockets(){
  const list=[];
  class Socket extends EventTarget{
    readyState=0; sent=[];
    constructor(url){super();this.url=url;list.push(this);queueMicrotask(()=>{this.readyState=1;this.dispatchEvent(new Event('open'));});}
    send(data){this.sent.push(data);}
    close(code=1000){if(this.readyState===3)return;this.readyState=3;queueMicrotask(()=>this.dispatchEvent(Object.assign(new Event('close'),{code})));}
    receive(data){this.dispatchEvent(new MessageEvent('message',{data}));}
  }
  return {Socket,list};
}
async function fixture(t){
  const directory=await mkdtemp(path.join(os.tmpdir(),'mayhem-remote-'));
  t.after(()=>rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:50}));
  const net=sockets(), f={directory,net,draft:{state:'idle'},commands:[],pushes:[],accepted:true,time:1000};
  f.options={directory,relay,Socket:net.Socket,now:()=>f.time,readDraft:async()=>f.draft,describe:draft=>draft,
    command:async command=>{f.commands.push(command);if(!f.accepted)throw Error('rejected');},
    push:async(...args)=>{f.pushes.push(args);return true;}};
  f.remote=await createRemote(f.options);
  f.pair=async()=>{
    const secret=f.remote.status().address.split('#')[1];
    await f.remote.tick();
    await delay(5);
    const socket=net.list.at(-1), channel=await openChannel(secret,'phone'), phone=newSecret();
    let n=0, epoch;
    const read=async()=>{await delay(15);return Promise.all(socket.sent.splice(0).filter(d=>typeof d!=='string').map(d=>channel.open(d)));};
    socket.receive('{"phones":1}');
    // Whatever should be answered is waited for, however busy the computer is.
    const answer=async()=>{let reply=[];for(let i=0;!reply.length && i<100;i++)reply=await read();return reply;};
    const first=await answer();
    epoch=first.at(-1)?.epoch;
    return {socket,channel,phone,first,read,packet:(command,extra={})=>channel.seal({epoch,phone,n:++n,command,...extra}),
      send:async(command,extra)=>{socket.receive(await channel.seal({epoch,phone,n:++n,command,...extra}));return extra?read():answer();}};
  };
  return f;
}

test('stays off and connects nowhere until the player turns it on',async t=>{
  const {remote,net,options}=await fixture(t);
  await remote.tick();
  assert.equal(net.list.length,0);
  assert.deepEqual(remote.status(),{available:true,enabled:false,linked:false,phones:0,alerts:0,client:'offline',address:null,qr:null});
  const hidden=await createRemote({...options,relay:''});
  assert.equal(hidden.status().available,false);
  await assert.rejects(hidden.configure(true));
});

test('the relay sees a room name and encrypted bytes, never the key',async t=>{
  const f=await fixture(t);
  await f.remote.configure(true);
  f.draft={state:'select',session:'77',endsAt:9000,marker:'visible only after decryption'};
  const {address}=f.remote.status(), secret=address.split('#')[1];
  const {socket,first,channel}=await f.pair();
  assert.equal(socket.url,'wss://relay.example/room/'+channel.room+'?role=pc');
  assert.ok(!socket.url.includes(secret));
  assert.equal(first.at(-1).state.marker,'visible only after decryption');
  await assert.rejects(openChannel('short','pc'));
  const stranger=await openChannel(newSecret(),'phone');
  await assert.rejects(stranger.open(await (await openChannel(secret,'pc')).seal({})));
});

test('runs each command once and refuses replayed, reflected and outdated messages',async t=>{
  const f=await fixture(t);
  await f.remote.configure(true);
  const secret=f.remote.status().address.split('#')[1];
  const {socket,read,packet,send,phone}=await f.pair();
  const packetOnce=await packet({type:'accept'});
  socket.receive(packetOnce);
  assert.deepEqual((await read()).at(-1).result,{phone,n:1,ok:true});
  socket.receive(packetOnce);
  await read();
  await send({type:'accept'},{epoch:newSecret()});
  await send({type:'accept'},{n:1});
  const pc=await openChannel(secret,'pc');
  socket.receive(await pc.seal({epoch:'x',phone,n:99,command:{type:'accept'}}));
  socket.receive(new Uint8Array(40));
  await read();
  assert.equal(f.commands.length,1);
  f.accepted=false;
  assert.equal((await send({type:'champion',id:1})).at(-1).result.ok,false);
});

test('sends only real changes and rests while a game is running',async t=>{
  const f=await fixture(t);
  await f.remote.configure(true);
  f.draft={state:'select',session:'77',endsAt:9000};
  const {read,socket}=await f.pair();
  f.draft={...f.draft,endsAt:9040};
  await f.remote.tick();
  assert.deepEqual(await read(),[]);
  f.draft={...f.draft,champion:9};
  await f.remote.tick();
  assert.equal((await read()).length,1);
  f.draft={state:'playing'};
  await f.remote.tick();
  assert.equal((await read()).at(-1).state.state,'playing');
  assert.equal(socket.readyState,3);
  await f.remote.tick();
  assert.equal(f.net.list.length,1);
  f.draft={state:'idle'};
  f.time+=60000;
  await f.remote.tick();
  assert.equal(f.net.list.length,2);
});

test('alerts subscribed phones once per ready check and forgets withdrawn ones',async t=>{
  const f=await fixture(t);
  await f.remote.configure(true);
  const {send}=await f.pair();
  assert.equal((await send({type:'alerts',on:true,subscription:{endpoint:'https://example.com/x',keys:{}}})).at(-1).result.ok,false);
  for(const n of [1,2,2])await send({type:'alerts',on:true,subscription:subscription(n)});
  assert.equal(f.remote.status().alerts,2);
  f.draft={state:'ready',response:'None'};
  await f.remote.tick();
  await f.remote.tick();
  assert.deepEqual(f.pushes.map(([to,message,,{contact,ttl}])=>[to.endpoint.at(-1),message.type,contact,ttl]),[['1','ready',relay,15],['2','ready',relay,15]]);
  f.draft={state:'searching'};
  await f.remote.tick();
  f.draft={state:'ready',response:'None'};
  await f.remote.tick();
  assert.equal(f.pushes.length,4);
  await send({type:'alerts',on:false,subscription:subscription(1)});
  assert.equal(f.remote.status().alerts,1);
  assert.deepEqual(f.commands,[]);
});

test('one unanswered read keeps the ready check on the phone and alerts only once',async t=>{
  const f=await fixture(t);
  await f.remote.configure(true);
  const {send,socket}=await f.pair();
  // The reply comes once the phone is saved, which the next copy reads from disk.
  await send({type:'alerts',on:true,subscription:subscription(1)});
  const answer=f.options.readDraft;
  let failing=false;
  const remote=await createRemote({...f.options,readDraft:async()=>{if(failing)throw Error('timeout');return answer();}});
  f.remote.stop();
  f.draft={state:'ready',response:'None'};
  await remote.tick();
  await delay(5);
  const own=f.net.list.at(-1);
  assert.notEqual(own,socket);
  failing=true;
  await remote.tick();
  await remote.tick();
  assert.equal(remote.status().client,'ready');
  assert.equal(own.readyState,1);
  failing=false;
  await remote.tick();
  assert.equal(f.pushes.length,1);
  failing=true;
  for(let i=0;i<3;i++)await remote.tick();
  assert.equal(remote.status().client,'offline');
  assert.equal(own.readyState,3);
});

test('an older read that finishes last does not undo what a command changed',async t=>{
  const f=await fixture(t), waiting=[];
  let slow=false;
  f.options.readDraft=()=>slow ? new Promise(done=>waiting.push(done)) : Promise.resolve(f.draft);
  f.remote=await createRemote(f.options);
  await f.remote.configure(true);
  f.draft={state:'ready',response:'None'};
  const {send,read}=await f.pair();
  slow=true;
  const ticking=f.remote.tick();
  slow=false;
  f.draft={state:'ready',response:'Accepted'};
  assert.equal((await send({type:'accept'})).at(-1).state.response,'Accepted');
  waiting[0]({state:'ready',response:'None'});
  await ticking;
  assert.deepEqual(await read(),[]);
});

test('a PC replaced by another one waits instead of taking the connection back',async t=>{
  const f=await fixture(t);
  await f.remote.configure(true);
  await f.pair();
  f.net.list[0].close(4001);
  await delay(5);
  f.time+=60000;
  await f.remote.tick();
  assert.equal(f.net.list.length,1);
  f.time+=600000;
  await f.remote.tick();
  assert.equal(f.net.list.length,2);
});

test('a new QR code cuts off earlier phones, while off and on keeps them paired',async t=>{
  const f=await fixture(t);
  await f.remote.configure(true);
  const {send,socket}=await f.pair(), before=f.remote.status().address;
  await send({type:'alerts',on:true,subscription:subscription(1)});
  await f.remote.configure(false);
  assert.equal(socket.readyState,3);
  assert.equal(f.remote.status().address,null);
  const restarted=await createRemote(f.options);
  await restarted.configure(true);
  assert.equal(restarted.status().address,before);
  assert.equal(restarted.status().alerts,1);
  const renewed=await restarted.configure(true,true);
  assert.notEqual(renewed.address,before);
  assert.equal(renewed.alerts,0);
  assert.ok(!(await readFile(path.join(f.directory,'remote.json'),'utf8')).includes(before.split('#')[1]));
});

test('describes champions with the board tiers and orders spells by the saved Flash key',()=>{
  const catalog=[{champion_id:9,name:'피들스틱',image_url:'https://img/9.png',tier:1,rank:5},{champion_id:37,name:'소나',image_url:'https://img/37.png',tier:0,rank:0}];
  const pair=['SummonerFlash','SummonerSnowball'].map(key=>({name:key,image:'/spell/'+key+'.png'}));
  const draft={state:'select',session:'7',endsAt:1,champion:9,cards:[],bench:[37,1000],swaps:[{id:3,champion:37,state:'SENT'}],spells:[4,6],action:12};
  const state=phoneState(draft,{catalog,pairs:[pair],flashKey:'F'});
  assert.deepEqual(state.champion,{id:9,name:'피들스틱',image:'https://img/9.png',tier:1,rank:5});
  assert.deepEqual(state.bench.map(c=>[c.name,c.tier]),[['소나',null],['챔피언 1000',null]]);
  assert.deepEqual(state.swaps[0].champion.name,'소나');
  assert.deepEqual(state.pairs,[[32,4]]);
  assert.equal('action' in state,false);
  assert.equal(state.open,true);
  assert.equal(phoneState({...draft,action:null}).open,false);
  assert.deepEqual(phoneState({state:'searching'}),{state:'searching'});
});
