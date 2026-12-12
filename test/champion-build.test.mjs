import test from 'node:test';
import assert from 'node:assert/strict';
import {championDetails} from '../sources.mjs';

const champion={champion_id:82,key:'mordekaiser',name:'모데카이저',image_url:'https://example.org/Mordekaiser.png'};
const item=(id,name)=>({id,name,image_url:'https://example.org/item/'+id+'.png'});
const core=[item(4633,'균열 생성기'),item(3116,'라일라이의 수정홀'),item(3065,'정령의 형상')];
const records=lists=>'<script>self.__next_f.push('+JSON.stringify([1,'a:'+JSON.stringify(lists)+'\n'])+')</script>';
const section=(title,body)=>'<section><div>'+title+'</div>'+body+'</section>';
const table=items=>'<table>'+items.map(i=>'<tr><td><img src="'+i.image_url+'"><strong>'+i.name+'</strong></td></tr>').join('')+'</table>';
const purchases=core.map((metaItem,i)=>({ids:[metaItem.id],metaItem,pick_rate:70-i,play:13}));
const spells='QWER'.split('').map(key=>({key,name:key+' 스킬',max_rank:key==='R'?3:5,image_url:'https://example.org/spell/'+key+'.png'}));
const route=(ids,pick_rate,play,order)=>({ids,pick_rate,play,builds:[{order,play}]});
const augments=records([[{id:1,name:'거인',largeIcon:'icon',popular:2,tier:0,rarity:8}]]);

const filled=section('핵심 빌드',table(core))+section('아이템',table(core))+
  records([[{ids:core.map(i=>i.id),metaBuildItems:core,pick_rate:33.33,play:5}],purchases]);

function serve(t,{items=filled,skills='',skillStatus=200}) {
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.endsWith('/skills'))return new Response('16.24 패치'+skills,{status:skillStatus});
    return new Response('16.24 패치'+(url.endsWith('/augments')?augments:items));
  });
  return championDetails(champion,'16.24');
}

test('reads the most picked skill route, including champions that level four basic skills',async t=>{
  const order='QWEQQRQEQEREEWW'.split('');
  let {skills}=await serve(t,{skills:records([spells,[route(['Q','W','E'],.2667,4,'QWEQQRQWQWRWWEE'.split('')),route(['Q','E','W'],.7333,11,order)]])});
  assert.deepEqual(skills.priority,['Q','E','W']);
  assert.deepEqual(skills.order,order);
  assert.deepEqual([Math.round(skills.rate*100)/100,skills.games],[73.33,11]);
  assert.deepEqual(skills.spells.map(s=>s.key),['Q','W','E','R']);
  t.mock.restoreAll();
  ({skills}=await serve(t,{skills:records([spells,[route(['R','W','E','Q'],1,3,'WERRRWRWRWRWWEE'.split(''))]])}));
  assert.deepEqual(skills.priority,['R','W','E','Q']);
});

test('tells a skill order that is not counted yet from a skill page that could not be read',async t=>{
  assert.equal((await serve(t,{skills:records([spells])})).skills,null);
  t.mock.restoreAll();
  const offline=await serve(t,{skillStatus:503});
  assert.equal(offline.skills,undefined);
  assert.equal(offline.builds.length,1);
  assert.equal(offline.ranking[0].name,'거인');
});

test('keeps the top starting set with item counts',async t=>{
  const starter=(pick_rate,play,...metaStarterItems)=>({ids:[1],pick_rate,play,metaStarterItems});
  const starters=[starter(15.8,3,[item(3147,'기괴한 가면'),1]),starter(21.05,4,[item(2003,'체력 물약'),2],[item(3147,'기괴한 가면'),1]),starter(90,9,'$6f:0')];
  const result=await serve(t,{items:filled+records([starters])});
  assert.deepEqual(result.starter.items.map(i=>[i.name,i.count]),[['체력 물약',2],['기괴한 가면',1]]);
  assert.equal(result.starter.games,4);
  t.mock.restoreAll();
  assert.equal((await serve(t,{})).starter,null);
});

test('keeps augments for a champion without core builds, but rejects a changed source layout',async t=>{
  const empty='<p>데이터가 존재하지 않습니다.</p>';
  const result=await serve(t,{items:section('핵심 빌드',empty)+section('아이템',table(core))+records([purchases])});
  assert.deepEqual(result.builds,[]);
  assert.equal(result.items.length,3);
  assert.equal(result.ranking.length,1);
  t.mock.restoreAll();
  await assert.rejects(serve(t,{items:section('핵심 빌드',table(core))+section('아이템',empty)+records([purchases])}),/Source table unavailable/);
});
