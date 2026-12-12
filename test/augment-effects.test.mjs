import test from 'node:test';
import assert from 'node:assert/strict';
import {augmentEffect, augmentPageEffect, addsDetail} from '../effects.mjs';
import {augmentPage} from '../sources.mjs';
import {appFiles} from '../download.mjs';

const effect=(tooltip,desc='',key='Any')=>augmentEffect({key,tooltip,desc});

test('keeps complete tooltips as plain lines and drops counters and flavor text',()=>{
  assert.deepEqual(effect("<crit>치명타 확률이 25%</crit> 증가합니다.<br><br>체력 회복량: 총 ?<br><rules><flavorText>벌은 날 수 없어야. .. </flavorText></rules>"),
    {text:'치명타 확률이 25% 증가합니다.',partial:false});
  assert.deepEqual(effect('사망 시 중첩을 65% 잃습니다.<br>------------------------<br>현재 ?중첩을 보유 중이며, 다음 능력치를 얻습니다.<br>이동 속도 +?%'),
    {text:'사망 시 중첩을 65% 잃습니다.',partial:false});
  assert.equal(effect('핵심 룬을 얻습니다.<li>선제공격: 피해량 &amp; 골드').text,'핵심 룬을 얻습니다.\n• 선제공격: 피해량 & 골드');
});

test('names the affected ability instead of showing a question mark',()=>{
  const slot="<font color='#F0C200'>?</font>";
  assert.equal(effect(slot+' 스킬 피해량이 25% 증가합니다.').text,'선택한 스킬 피해량이 25% 증가합니다.');
  assert.equal(effect(slot+' 스킬 가속을 100 얻습니다.').text,'선택한 스킬의 스킬 가속을 100 얻습니다.');
  assert.equal(effect('강화 '+slot+' 스킬은 피해량이 10% 증가합니다.','','GoH_PentakillAug_Q').text,'강화 Q 스킬은 피해량이 10% 증가합니다.');
});

test('never shows a number the source does not have',()=>{
  const cases={
    '공격 사거리가 ? 증가합니다.':'공격 사거리가 증가합니다.',
    '<attention>치명타 확률을 ?</attention>, <attackSpeed>공격 속도를 ?</attackSpeed> 얻습니다.':'치명타 확률 및 공격 속도를 얻습니다.',
    '투사체 1+?개를 발사해 각각 <magicDamage>?의 마법 피해</magicDamage>를 입힙니다.':'투사체 여러 개를 발사해 각각 마법 피해를 입힙니다.',
    '퀘스트: 처치 관여를 ?회 달성해야 합니다.<br>보상: 황금 뒤집개<br><br>처치 관여: ?':'퀘스트: 처치 관여를 여러 번 달성해야 합니다.\n보상: 황금 뒤집개'
  };
  for(const [tooltip,text] of Object.entries(cases))assert.deepEqual(effect(tooltip),{text,partial:true});
  assert.deepEqual(effect('알 수 없는 ? 문장 ?입니다.','짧은 설명입니다.'),{text:'짧은 설명입니다.',partial:true});
  assert.deepEqual(effect('',''),{text:'',partial:true});
});

const page=body=>'<h1 class="x">광신자</h1><span data-slot="badge" class="a [&amp;&gt;svg]:size-3">실버</span></div><div class="y">'+body+'</div><p><time datetime="2026-12-12">최근 업데이트</time></p>';

test('reads the second source and uses it only where it says more',async t=>{
  const full=augmentPageEffect(page('<span>35%</span><span> </span><span>(+ 주문력 100당 5%)</span><span> 공격 속도</span><span>를 얻습니다.</span>'));
  assert.deepEqual(full,{text:'35% (+ 주문력 100당 5%) 공격 속도를 얻습니다.',partial:false});
  const vague=augmentPageEffect(page('모든 피해 흡혈을 일정 수의 얻습니다.'));
  assert.deepEqual(vague,{text:'모든 피해 흡혈을 얻습니다.',partial:true});
  assert.deepEqual(augmentPageEffect('<h1>바뀐 화면</h1>'),{text:'',partial:true});
  const base=effect('공격 속도를 ? 얻습니다.');
  assert.equal(addsDetail(base,full),true);
  assert.equal(addsDetail(base,vague),false);
  assert.equal(addsDetail({text:'',partial:true},vague),true);
  assert.equal(addsDetail({text:'공격 속도를 60% 얻습니다.',partial:false},full),false);
  assert.equal(addsDetail(undefined,{text:'',partial:true}),false);

  t.mock.method(globalThis,'fetch',async url=>new Response(url.endsWith('/ko-kr/augments/zealot/')?page('공격 속도를 35% 얻습니다.'):'',{status:200}));
  assert.equal((await augmentPage('zealot')).text,'공격 속도를 35% 얻습니다.');
  await assert.rejects(augmentPage('../data'));
});

test('ships the effect module with the app',()=>{
  assert.ok(appFiles.includes('effects.mjs'));
});
