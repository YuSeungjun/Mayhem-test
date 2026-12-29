import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {detectSpellSelection} from '../league-client.mjs';
import {createSpellSetup, spellSlots} from '../spell-setup.mjs';

const flash={name:'점멸',image:'/spell/SummonerFlash.png'};
const mark={name:'표식',image:'/spell/SummonerSnowball.png'};
const ghost={name:'유체화',image:'/spell/SummonerHaste.png'};
const ids=slots=>slots.map(spell=>spell.id);

async function fixture(t){
  const directory=await mkdtemp(path.join(os.tmpdir(),'mayhem-spells-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const game={session:'11',id:9,spells:[6,4],writes:[],reads:0,time:0};
  const options={
    directory,
    now:()=>game.time,
    recommend:async id=>id===9?[mark,flash]:[ghost,flash],
    readSelection:async()=>{
      ++game.reads;
      if(!game.id)return null;
      return {session:game.session,id:game.id,spells:[...game.spells],apply:async next=>{
        game.writes.push(next);
        game.spells=next;
      }};
    }
  };
  return {options,game,setup:await createSpellSetup(options)};
}

test('places Flash on either preferred key and keeps the source order for pairs without Flash',()=>{
  assert.deepEqual(ids(spellSlots([mark,flash],'D')),[4,32]);
  assert.deepEqual(ids(spellSlots([flash,mark],'F')),[32,4]);
  assert.deepEqual(ids(spellSlots([mark,ghost],'D')),[32,6]);
  for(const invalid of [[],null,[flash,flash],[mark,{name:'new',image:'/spell/Unknown.png'}]]){
    assert.equal(spellSlots(invalid,'D'),null);
  }
});

test('only the local player in Mayhem champion select can receive a spell pair',async()=>{
  const flow={phase:'ChampSelect',gameData:{gameId:17,queue:{id:2400}}};
  const self={cellId:2,championId:9,spell1Id:6,spell2Id:4};
  const select={gameId:17,localPlayerCellId:2,myTeam:[{cellId:1,championId:37},self]};
  const calls=[];
  const read=async(resource,payload)=>{
    calls.push([resource,payload]);
    if(resource==='/lol-gameflow/v1/session')return flow;
    if(resource==='/lol-champ-select/v1/session')return select;
    assert.equal(resource,'/lol-champ-select/v1/session/my-selection');
  };
  const pick=await detectSpellSelection(read);
  assert.equal(pick.id,9);
  assert.deepEqual(pick.spells,[6,4]);
  await pick.apply([4,32]);
  assert.deepEqual(calls.at(-1)[1],{spell1Id:4,spell2Id:32});
  self.spell1Id=0;
  assert.equal(await detectSpellSelection(read),null);
  self.spell1Id=6;select.gameId=44;
  assert.equal(await detectSpellSelection(read),null);
  select.gameId=17;select.isSpectating=true;
  assert.equal(await detectSpellSelection(read),null);
  select.isSpectating=false;select.localPlayerCellId=3;
  assert.equal(await detectSpellSelection(read),null);
  for(const [phase,queue] of [['ChampSelect',420],['Lobby',2400],['InProgress',2400]]){
    flow.phase=phase;flow.gameData.queue.id=queue;calls.length=0;
    assert.equal(await detectSpellSelection(read),null);
    assert.equal(calls.length,1);
  }
});

test('a fresh install applies the recommended pair with Flash on F',async t=>{
  const {game,setup}=await fixture(t);
  assert.deepEqual(setup.status(),{enabled:true,flashKey:'F',phase:'waiting',loadout:''});
  await setup.tick();
  assert.deepEqual(game.writes,[[32,4]]);
});

test('follows Mayhem picks and trades when gameflow and champ select assign different game IDs',async t=>{
  const {options}=await fixture(t);
  const clarity={name:'총명',image:'/spell/SummonerMana.png'};
  const flow={phase:'ChampSelect',gameData:{gameId:1701,queue:{id:2400}}};
  const self={cellId:6,championId:0,spell1Id:13,spell2Id:4};
  const lobby={gameId:2902,queueId:2400,localPlayerCellId:6,myTeam:[self]};
  const writes=[];
  const read=async(resource,spells)=>{
    if(resource==='/lol-gameflow/v1/session')return flow;
    if(resource==='/lol-champ-select/v1/session')return lobby;
    assert.equal(resource,'/lol-champ-select/v1/session/my-selection');
    writes.push([self.championId,spells.spell1Id,spells.spell2Id]);
    Object.assign(self,spells);
  };
  const app=await createSpellSetup({...options,readSelection:()=>detectSpellSelection(read),
    recommend:async id=>id===37?[flash,clarity]:[flash,mark]});
  await app.tick();
  assert.equal(app.status().phase,'waiting');
  self.championId=37;
  await app.tick();
  assert.equal(app.status().loadout,'D 총명 · F 점멸');
  assert.deepEqual(writes,[]);
  self.championId=777;
  await app.tick();
  await app.tick();
  self.championId=37;
  await app.tick();
  assert.deepEqual(writes,[[777,32,4],[37,13,4]]);
  // A select response for a different queue must never receive a write, even with matching game IDs.
  lobby.gameId=flow.gameData.gameId;
  lobby.queueId=420;
  assert.equal(await detectSpellSelection(read),null);
});

test('opening the board enables saved preferences and preserves the Flash key and manual edits',async t=>{
  const {options,game,setup}=await fixture(t);
  await setup.configure(false,'D');
  await setup.tick();
  assert.equal(game.reads,0);
  const app=await createSpellSetup(options);
  assert.equal(app.status().flashKey,'D');
  assert.equal(app.status().enabled,false);
  await app.configure(true);
  await app.tick();
  assert.deepEqual(game.writes,[[4,32]]);
  assert.equal(app.status().loadout,'D 점멸 · F 표식');
  await app.tick();
  game.spells=[7,6];
  await app.configure(false,'D');
  await app.configure(true);
  await app.tick();
  const restarted=await createSpellSetup(options);
  await restarted.tick();
  assert.equal(restarted.status().phase,'manual');
  assert.equal(game.writes.length,1);
  game.id=37;
  await restarted.tick();
  assert.deepEqual(game.writes.at(-1),[4,6]);
  game.session='12';game.spells=[4,6];
  await restarted.tick();
  assert.equal(restarted.status().phase,'applied');
  assert.equal(game.writes.length,2);
  await restarted.configure(true,'F');
  await restarted.tick();
  assert.deepEqual(game.writes.at(-1),[6,4]);
  assert.equal(game.writes.length,3);
});

test('opening another tab keeps the latest Flash key when preferences are being saved',async t=>{
  const {options,setup}=await fixture(t);
  await Promise.all([setup.configure(false,'D'),setup.configure(true)]);
  const restarted=await createSpellSetup(options);
  assert.equal(restarted.status().flashKey,'D');
  assert.equal(restarted.status().enabled,true);
  await Promise.all([setup.configure(true),setup.configure(false,'F')]);
  assert.equal(setup.status().enabled,false);
});

test('aborts a pending recommendation when the player trades, edits spells, leaves or disables it',async t=>{
  for(const change of ['trade','manual','leave','disable','new game']){
    await t.test(change,async t=>{
      const {options,game}=await fixture(t);
      let ready,release;
      const started=new Promise(resolve=>{ready=resolve;});
      const pair=new Promise(resolve=>{release=resolve;});
      const app=await createSpellSetup({...options,recommend:()=>{ready();return pair;}});
      await app.configure(true,'D');
      const pending=app.tick();
      await started;
      await app.tick();
      if(change==='trade')game.id=37;
      if(change==='manual')game.spells=[21,4];
      if(change==='leave')game.id=0;
      if(change==='disable')await app.configure(false,'D');
      if(change==='new game')game.session='12';
      release([mark,flash]);
      await pending;
      assert.deepEqual(game.writes,[]);
      assert.equal(app.status().phase,change==='manual'?'manual':change==='disable'?'off':'waiting');
    });
  }
});

test('waits for valid data, retries failures and reconciles a PATCH whose response timed out',async t=>{
  const {options,game}=await fixture(t);
  let available=false;
  const app=await createSpellSetup({...options,
    recommend:async()=>available?[mark,flash]:null,
    readSelection:async()=>{
      const pick=await options.readSelection();
      return {...pick,apply:async next=>{await pick.apply(next);throw Error('timeout');}};
    }});
  await app.configure(true,'D');
  await app.tick();
  assert.equal(app.status().phase,'unavailable');
  available=true;
  await app.tick();
  assert.deepEqual(game.writes,[]);
  game.time+=16000;
  await app.tick();
  assert.equal(app.status().phase,'retry');
  await app.tick();
  assert.equal(app.status().phase,'applied');
  assert.deepEqual(game.writes,[[4,32]]);
});

test('keeps a pair chosen on the phone, even when it arrives during the recommendation lookup',async t=>{
  const {options,game}=await fixture(t);
  let ready,release;
  const started=new Promise(resolve=>{ready=resolve;});
  const pair=new Promise(resolve=>{release=resolve;});
  const app=await createSpellSetup({...options,recommend:()=>{ready();return pair;}});
  const pending=app.tick();
  await started;
  await app.keepManual('11',9);
  game.spells=[21,4];
  release([mark,flash]);
  await pending;
  await app.tick();
  assert.deepEqual(game.writes,[]);
  assert.equal(app.status().phase,'manual');
  const restarted=await createSpellSetup(options);
  await restarted.tick();
  assert.deepEqual(game.writes,[]);
  game.id=37;
  await restarted.tick();
  assert.deepEqual(game.writes,[[6,4]]);
  await restarted.configure(false,'F');
  await restarted.keepManual('11',37);
  assert.equal(restarted.status().phase,'off');
});
