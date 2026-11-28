import test from 'node:test';
import assert from 'node:assert/strict';
import {championSpells} from '../sources.mjs';

const img=(key,name)=>'<img alt="'+name+'" src="https://opgg-static.akamaized.net/meta/images/lol/16.23.1/spell/'+key+'.png?w=64&amp;q=80">';
const flash=img('SummonerFlash','점멸'), mark=img('SummonerSnowball','표식'), ghost=img('SummonerHaste','유체화');
const table=(body,caption='SummonerSpells Table')=>'<table><caption>'+caption+'</caption><tbody><tr><td>'+body+'</td></tr></tbody></table>';
const champion={champion_id:9,key:'fiddlesticks'};

test('uses the Mayhem overview spell tables in source order and removes duplicate pairs',async t=>{
  const html='16.23 패치'+table(ghost+mark,'Other Table')+table(flash+mark)+table(mark+flash)+table(flash+ghost);
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,'https://op.gg/ko/lol/modes/aram-mayhem/fiddlesticks');
    return new Response(html);
  });
  const {id,pairs}=await championSpells(champion,'16.23');
  assert.equal(id,9);
  assert.deepEqual(pairs.map(pair=>pair.map(s=>s.name)),[['점멸','표식'],['점멸','유체화']]);
  assert.ok(pairs.flat().every(spell=>!spell.image.includes('?')));
  await assert.rejects(championSpells(champion,'16.24'),/Patch mismatch/);
});

test('distinguishes an empty spell table from a partial pair or missing source',async t=>{
  let html=table('');
  t.mock.method(globalThis,'fetch',async()=>new Response('16.23 패치'+html));
  assert.deepEqual((await championSpells(champion,'16.23')).pairs,[]);
  html=table(flash);
  await assert.rejects(championSpells(champion,'16.23'),/Incomplete spell pair/);
  html=table(flash+mark,'Other Table');
  await assert.rejects(championSpells(champion,'16.23'),/Missing summoner spell table/);
});
