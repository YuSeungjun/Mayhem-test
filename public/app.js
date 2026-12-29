'use strict';
const $ = id => document.getElementById(id);
const view = $('view'), championPage = $('champion-page');
const grades = ['전체','실버','골드','프리즘'];
const gradeNames = {silver:'실버',gold:'골드',prismatic:'프리즘'};
const colors = {'실버':'silver','골드':'gold','프리즘':'prism'};
const state = {data:{}, kind:'champions', search:'', page:0, boardRarity:'전체'};
const pageSize = 15;
const icons = {
  blade:'<path d="m6 3 13 13-3 3L3 6V3h3Z M13 19l6-6 M17.5 17.5l3 3"/>',
  unpicked:'<path d="M1 1h17.5L23 5.5V23H4.5L1 19.5Z" fill="var(--surface)" stroke-opacity=".38" stroke-width=".6"/>'+
    '<path d="M8.3 8.8c.3-1.9 1.8-3.1 4-3.1 2.2 0 3.7 1.3 3.7 3.2 0 1.6-1 2.5-2.4 3.4-1.3.9-1.8 1.6-1.8 2.9" stroke-width="2"/>'+
    '<circle cx="11.8" cy="18.5" r="1.15" fill="currentColor" stroke="none"/>'
};
const icon = name => '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">'+icons[name]+'</svg>';
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const im = (url,extra='') => '<img src="/image?url='+encodeURIComponent(url)+'" alt="" '+extra+'>';
const pct = n => n.toFixed(2)+'%';
const dateText = timestamp => new Intl.DateTimeFormat('ko-KR',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'Asia/Seoul'}).format(timestamp);
const dateIso = iso => iso.replaceAll('-','.');
// Older bookmarks use #usage/champions/.
const championId = (hash=location.hash) => Number(hash.match(/^#(?:usage\/)?champions\/(\d+)$/)?.[1]) || 0;
const route = (hash=location.hash) => championId(hash) ? 'champion' : hash==='#mine' ? 'mine' : hash==='#usage' ? 'usage' : 'board';
const tag = rarity => '<span class="rarity r-'+(colors[rarity] || 'silver')+'">'+escape(rarity)+'</span>';
const source = (url,label) => '<a class="source" href="'+escape(url)+'" target="_blank" rel="noopener">'+label+'</a>';
const tierMark = tier => /^[SABCDE]$/.test(tier) ? '<span class="tier-mark" data-tier="'+tier+'">'+tier+'티어</span>' : '미집계';

function filterButtons(values,active,attribute,label) {
  return '<div class="filters" role="group" aria-label="'+label+'">'+values.map(([value,text]) =>
    '<button type="button" data-'+attribute+'="'+escape(value)+'" aria-pressed="'+(active===value)+'">'+text+'</button>').join('')+'</div>';
}
const augmentButton = (name,content,extra='') => '<button type="button" class="augment-open'+(extra&&' '+extra)+'" data-augment="'+escape(name)+'" aria-haspopup="dialog">'+content+'</button>';
function cardAugments(champ) {
  const shown = (champ.augments || []).filter(a => state.boardRarity==='전체' || a.rarity===state.boardRarity).slice(0,3);
  const rows = shown.map(a => '<li>'+augmentButton(a.name,im(a.image,'width="30" height="30"')+'<span>'+escape(a.name)+'</span>'+tag(a.rarity))+'</li>').join('');
  return rows ? '<ul class="card-aug-list">'+rows+'</ul>' : '<p class="empty">집계된 S티어 증강이 없어요.</p>';
}
function cardStats(champ) {
  const build = champ.builds[0];
  const core = build?.items.map(i => '<div class="item">'+im(i.image)+'<span>'+escape(i.name)+'</span></div>').join('<span class="arrow" aria-hidden="true">›</span>');
  return '<div class="line"><h4>'+icon('blade')+'3코어 빌드</h4>'+(build?'<span class="stat">픽률 <b>'+pct(build.rate)+'</b></span>':'')+'</div>'+
    (build?'<div class="core">'+core+'</div>':'<p class="empty">이번 패치는 아직 집계되지 않았어요.</p>')+'<div class="card-augs"><div class="line"><h4>'+tierMark('S')+'추천 증강</h4></div>'+
    '<div data-augments-for="'+champ.id+'">'+cardAugments(champ)+'</div></div>';
}
function championCard(champ) {
  const image=champ.image_url || champ.image;
  const art=champ.art ? im(champ.art,'data-fallback="'+escape(image)+'"') : im(image);
  const stats=champ.builds ? cardStats(champ) :
    '<p class="empty">빌드와 증강을 불러오는 중…</p>';
  return '<article class="card"><div class="art" data-key="'+escape(champ.key)+'">'+art+
    (champ.tier ? '<span class="card-tier">'+escape(champ.tier)+'티어</span>' : '')+
    '<div class="art-title"><span class="rank">'+champ.rank+'<small>위</small></span><h3>'+escape(champ.name)+'</h3></div></div>'+
    '<div class="card-body"><div'+(champ.builds?'':' data-missing-stats="'+champ.champion_id+'"')+'>'+stats+'</div>'+
    '<a class="details-btn" href="#champions/'+(champ.champion_id ?? champ.id)+'" aria-label="'+escape(champ.name)+' 상세 보기">챔피언 상세</a></div></article>';
}
function cardPageButton(step, label) {
  return '<button type="button" data-card-step="'+step+'" aria-controls="champion-cards" aria-label="'+label+'">'+
    '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8.5 5 7 7-7 7"/></svg></button>';
}
function boardView(board) {
  const pool=board.catalog?.length ? board.catalog : board.champions;
  const champions=pool.filter(c=>Number.isInteger(c.rank) && c.rank>0).sort((a,b)=>a.rank-b.rank).slice(0,6)
    .map(c=>({...board.champions.find(detail=>detail.id===(c.champion_id ?? c.id)),...c}));
  const heading='<div class="section-head"><h2>챔피언 순위 <span class="counter">상위 '+champions.length+'명</span></h2>'+
    '<a class="board-more" href="#usage" aria-label="챔피언 픽률 통계 더보기">더보기 <span aria-hidden="true">›</span></a></div>';
  if(!champions.length)return heading+'<p class="empty">이번 패치에 집계된 챔피언 순위가 없어요.</p>';
  const pages=[];
  for(let start=0; start<champions.length; start+=3){
    pages.push('<div class="card-page" role="group" aria-label="'+(pages.length+1)+'페이지"'+(start?' inert':'')+'><div class="page-cards">'+
      champions.slice(start,start+3).map(championCard).join('')+'</div></div>');
  }
  return heading+'<div class="board-controls"><div class="filter-wrap board-rarity"><span class="filter-label">추천 증강 희귀도</span>'+
    filterButtons(grades.map(g=>[g,g]),state.boardRarity,'board-rarity','추천 증강 희귀도')+'</div>'+
    '<div class="card-nav" id="card-nav" role="group" aria-label="챔피언 순위 페이지"'+(pages.length<2?' hidden':'')+'>'+
    cardPageButton(-1,'이전 페이지')+'<span role="status" aria-atomic="true"><span class="sr-only">현재 페이지 </span><span class="card-position">1</span></span>'+
    cardPageButton(1,'다음 페이지')+'</div></div>'+
    '<div class="cards" id="champion-cards" role="region" aria-label="챔피언 순위 카드" tabindex="'+(pages.length>1?'0':'-1')+'">'+pages.join('')+'</div>';
}
// Older snapshots feature only tier-one champions. Fill the other ranked cards independently.
async function fillCardStats(board, slot) {
  const id=Number(slot.dataset.missingStats);
  try {
    const response=await fetch('/api/champions/'+id);
    if(!response.ok)throw Error('detail');
    const champ=await response.json();
    if(!board.champions.some(c=>c.id===id))board.champions.push(champ);
    if(!slot.isConnected)return;
    slot.innerHTML=cardStats(champ);
    slot.removeAttribute('data-missing-stats');
    const art=slot.closest('.card').querySelector('.art img');
    art.dataset.fallback=champ.image;
    art.src='/image?url='+encodeURIComponent(champ.art);
  } catch {
    if(slot.isConnected)slot.innerHTML='<p class="empty">빌드와 증강을 불러오지 못했어요. <button type="button" class="retry" data-retry-card>다시 시도</button></p>';
  }
}
function slideCardPage(rail, destination) {
  const groups=rail.querySelectorAll('.page-cards');
  const before=groups[0].getBoundingClientRect().left;
  for(const group of groups)group.getAnimations().forEach(animation=>animation.cancel());
  rail.scrollTo({left:destination.offsetLeft,behavior:'instant'});
  // Start at the cards' current visual position, including a slide reversed midway.
  const distance=before-groups[0].getBoundingClientRect().left;
  if(Math.abs(distance)<1 || matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  for(const group of groups){
    group.animate([{transform:'translateX('+distance+'px)'},{transform:'none'}],
      {duration:340,easing:'cubic-bezier(.22,.72,.22,1)'});
  }
}
function updateCardNav(move=0) {
  const rail=$('champion-cards');
  if(!rail?.clientWidth)return;
  const pages=Array.from(rail.children);
  const last=pages.length-1;
  const stride=pages[1]?.offsetLeft || rail.clientWidth;
  const requested=move ? Number(rail.dataset.page || 0)+move : Math.round(rail.scrollLeft/stride);
  const index=Math.max(0,Math.min(last,requested));
  const nav=$('card-nav');
  const focused=document.activeElement;
  rail.dataset.page=String(index);
  if(rail.contains(focused) && !pages[index].contains(focused))rail.focus({preventScroll:true});
  pages.forEach((page,i)=>{page.inert=i!==index;});
  nav.firstElementChild.disabled=index===0;
  nav.lastElementChild.disabled=index===last;
  if(nav.contains(focused) && focused.disabled)nav.querySelector('button:enabled')?.focus({preventScroll:true});
  const label=String(index+1);
  const position=nav.querySelector('.card-position');
  if(position.textContent!==label)position.textContent=label;
  if(move)slideCardPage(rail,pages[index]);
}
view.addEventListener('keydown',event=>{
  if(!event.target.closest('#champion-cards, #card-nav') || !['ArrowLeft','ArrowRight'].includes(event.key))return;
  event.preventDefault();
  updateCardNav(event.key==='ArrowLeft'?-1:1);
});
async function loadSpellPairs(host,id) {
  if(host.dataset.state==='loading' || host.dataset.state==='ready')return;
  host.dataset.state='loading';
  host.textContent='주문 조합을 불러오는 중…';
  let pairs, savedPatch;
  try {
    const response=await fetch('/api/champions/'+id+'/spells');
    if(!response.ok)throw Error('spells');
    ({pairs,savedPatch}=await response.json());
  } catch {
    if(!host.isConnected)return;
    const saved=JSON.parse($('spell-snapshot')?.textContent || '{}');
    if(saved.patch===state.data.board?.patch && saved.pairs?.[id]){
      savedPatch=saved.patch;
      pairs=saved.pairs[id].map(pair=>pair.map(name=>({name,image:saved.images[name]})));
    }else{
      host.dataset.state='error';
      host.innerHTML='주문 조합을 불러오지 못했어요. <button type="button" class="retry">다시 시도</button>';
      host.querySelector('button').onclick=()=>loadSpellPairs(host,id);
      return;
    }
  }
  if(!host.isConnected)return;
  const [first,...others]=pairs;
  const names=pair=>pair.map(spell=>escape(spell.name)).join(' + ');
  host.innerHTML=first ? '<div class="spell-pair"><span class="icon-row">'+first.map(spell=>thumb(spell,46)).join('')+'</span>'+
    '<div><p class="spell-names">'+names(first)+'</p>'+
    others.map(pair=>'<p class="spell-alternative">다른 조합 <span>'+names(pair)+'</span></p>').join('')+
    (savedPatch?'<p class="spell-snapshot-note">'+escape(savedPatch)+' 패치 저장본</p>':'')+'</div></div>'
    : '이 챔피언의 주문 조합은 아직 집계되지 않았어요.';
  host.dataset.state='ready';
}
const rateGames=row=>'<span class="rate-games"><b>'+row.rate.toFixed(1)+'%</b> <span>'+row.games.toLocaleString('ko-KR')+'판</span></span>';
const thumb=(item,size,extra='')=>'<span class="item-icon" title="'+escape(item.name)+'">'+im(item.image,'width="'+size+'" height="'+size+'"')+extra+'</span>';
const itemIcon=(item,size,count=1)=>thumb(item,size,'<span class="sr-only">'+escape(item.name)+(count>1?' '+count+'개':'')+'</span>'+(count>1?'<b aria-hidden="true">'+count+'</b>':''));
// Every row on the right shares these columns: title, content, pick rate.
const buildRow=(title,body,kind='')=>'<section class="build-row '+kind+'"><h3>'+title+'</h3><div>'+body+'</div></section>';
const buildSet=(body,row)=>'<div class="build-set">'+body+rateGames(row)+'</div>';
const notCounted=text=>'<p class="empty">'+text+'</p>';

// Tier and rank come from OP.GG, pick rates from arammayhem.com. Either can arrive after the champion itself.
function championFacts(id) {
  const {board,usage}=state.data;
  const entry=board?.catalog?.find(c=>c.champion_id===id);
  const row=entry && usage?.champions.find(r=>r.key===entry.key || r.name===entry.name);
  const missing='<span class="pending">집계 전</span>';
  const ranked=entry?.rank>0;
  const facts=[
    ['티어',entry?.tier>0?entry.tier+'티어':missing],
    ['챔피언 순위',ranked?entry.rank+'위<small>/ '+board.catalog.length+'명</small>':missing],
    ['픽률',row?row.rate.toFixed(2)+'%':missing],
    ['픽률 순위',row?row.rank+'위':missing],
    ['지난 패치 대비 픽률',row?usageDelta(row.change):missing]
  ];
  return facts.map(([label,value])=>'<div><dt>'+label+'</dt><dd>'+value+'</dd></div>').join('');
}
function refreshFacts() {
  for(const facts of document.querySelectorAll('[data-facts-for]'))facts.innerHTML=championFacts(Number(facts.dataset.factsFor));
}
function augmentBoard(ranking) {
  return grades.slice(1).map(rarity=>{
    const picks=ranking.filter(a=>a.rarity===rarity && a.rank>0).slice(0,8);
    const rows=picks.map(a=>'<li data-tier="'+escape(a.tier)+'">'+augmentButton(a.name,'<span class="augment-icon">'+im(a.image,'width="42" height="42"')+
      '<b aria-hidden="true">'+escape(a.tier)+'</b></span><span>'+escape(a.name)+'<span class="sr-only"> '+escape(a.tier)+'티어</span></span>')+'</li>').join('');
    return '<div class="rarity-column r-'+colors[rarity]+'"><h4>'+rarity+'</h4>'+(rows?'<ol>'+rows+'</ol>':'<p class="empty">아직 집계된 증강이 없어요.</p>')+'</div>';
  }).join('');
}
function coreRanks(builds) {
  if(!builds.length)return buildRow('코어 아이템',notCounted('이번 패치 3코어 빌드는 아직 집계되지 않았어요.'));
  const rows=builds.map((build,i)=>'<li><span class="core-rank">'+(i+1)+'<span>순위</span></span>'+
    '<ol class="core-items">'+build.items.map(item=>'<li>'+(i?itemIcon(item,36):thumb(item,56)+'<span class="core-name">'+escape(item.name)+'</span>')+'</li>').join('')+'</ol>'+rateGames(build)+'</li>').join('');
  return '<section class="core-build"><h3>코어 아이템</h3><ol class="core-ranks">'+rows+'</ol></section>';
}
function rateRow(title,items) {
  return buildRow(title,items.length?'<ul class="item-rates">'+items.map(item=>
    '<li>'+itemIcon(item,32)+'<b>'+item.rate.toFixed(item.rate<9.95?1:0)+'%</b></li>').join('')+'</ul>':notCounted('집계 전'));
}
function earlyRows(c) {
  return buildRow('시작 아이템',c.starter?buildSet('<span class="icon-row">'+c.starter.items.map(i=>itemIcon(i,32,i.count)).join('')+'</span>',c.starter):notCounted('집계 전'))+
    rateRow('신발',c.boots || []);
}
function itemRows(c) {
  const core=new Set((c.builds[0]?.items || []).map(i=>i.name));
  return '<div class="build-group">'+coreRanks(c.builds)+'</div><div class="build-group">'+rateRow('다른 아이템',c.items.filter(i=>!core.has(i.name)).slice(0,4))+'</div>';
}
function skillRoute(skills) {
  if(!skills)return buildRow('스킬 순서',notCounted(skills===null?'이번 패치 스킬 순서는 아직 집계되지 않았어요.':'스킬 순서를 불러오지 못했어요. 잠시 뒤 다시 열어 주세요.'));
  const priority='<span class="icon-row"><span class="sr-only">먼저 올리는 순서 </span>'+skills.priority.map(key=>
    thumb(skills.spells.find(s=>s.key===key),32,'<b>'+key+'</b>')).join('<span class="step" aria-hidden="true">›</span>')+'</span>';
  const rows=skills.spells.map(spell=>'<tr><th scope="row">'+spell.key+'<span class="sr-only"> '+escape(spell.name)+'</span></th>'+
    skills.order.map((key,i)=>key===spell.key?'<td class="on">'+(i+1)+'</td>':'<td></td>').join('')+'</tr>').join('');
  return buildRow('스킬 순서',buildSet(priority,skills))+
    '<table class="skill-grid" aria-label="레벨마다 올리는 스킬"><tbody>'+rows+'</tbody></table>';
}
function renderChampionStats(host,c) {
  const prefix=host.id;
  const top=c.builds[0];
  const thin=!top || top.games<30;
  const ranking=(c.ranking || []).slice().sort((a,b)=>(a.rank>0?a.rank:Infinity)-(b.rank>0?b.rank:Infinity));
  host.innerHTML='<div class="build-tabs" role="tablist" aria-label="챔피언 정보">'+
    '<button type="button" role="tab" id="'+prefix+'-tab-build" aria-selected="true">빌드</button>'+
    '<button type="button" role="tab" id="'+prefix+'-tab-augs" aria-selected="false" tabindex="-1">증강 순위</button></div>'+
    '<section class="facts"><h2>아수라장 통계</h2><dl data-facts-for="'+c.id+'">'+championFacts(c.id)+'</dl></section>'+
    '<div role="tabpanel" aria-labelledby="'+prefix+'-tab-build"><div class="build-panel">'+
      '<section class="augment-board"><div class="board-head"><h3>추천 증강</h3><span class="sub">희귀도별 순위 순서예요. 누르면 효과가 나와요.</span></div><div class="rarity-columns">'+augmentBoard(ranking)+'</div>'+
      '<button type="button" class="all-augments">전체 증강 '+ranking.length+'개 순위 보기</button></section>'+
      '<div class="build-side"><div class="build-group">'+buildRow('소환사 주문','<div class="spell-loadout" role="status"></div>','spells')+earlyRows(c)+'</div>'+
      itemRows(c)+'<div class="build-group">'+skillRoute(c.skills)+'</div></div>'+
      '<p class="build-note">'+(thin?'<strong>이번 패치 표본이 아직 적어요.</strong> '+(top?'가장 많이 간 빌드가 '+top.games+'판이에요. ':''):'')+
      '<span>픽률과 판수는 아수라장 게임만 집계했어요.</span> '+source(c.url+'/items','OP.GG 아이템')+' '+source(c.url+'/skills','OP.GG 스킬')+'</p></div></div>'+
    '<div role="tabpanel" aria-labelledby="'+prefix+'-tab-augs" hidden><div class="usage-panel rank-panel"></div></div>';
  renderAugmentRanks(host.querySelector('.rank-panel'),ranking,c.url);
  const tabs=[...host.querySelectorAll('[role=tab]')], panels=[...host.querySelectorAll('[role=tabpanel]')];
  const select=(index,focus)=>{
    tabs.forEach((tab,i)=>{tab.setAttribute('aria-selected',String(i===index));tab.tabIndex=i===index?0:-1;panels[i].hidden=i!==index;});
    if(focus)tabs[index].focus({preventScroll:true});
    if(host.getBoundingClientRect().top<0)host.scrollIntoView({block:'start'});
  };
  tabs.forEach((tab,i)=>{
    tab.onclick=()=>select(i);
    tab.onkeydown=event=>{
      const next={ArrowLeft:(i+tabs.length-1)%tabs.length,ArrowRight:(i+1)%tabs.length,Home:0,End:tabs.length-1}[event.key];
      if(next===undefined)return;
      event.preventDefault();
      select(next,true);
    };
  });
  host.querySelector('.all-augments').onclick=()=>select(1,true);
  loadSpellPairs(host.querySelector('.spell-loadout'),c.id);
}
function renderAugmentRanks(host,ranking,url) {
  let rarity='전체';
  try {
    const saved=localStorage.getItem('mayhem-rank-rarity');
    if(grades.includes(saved))rarity=saved;
  } catch {}
  const tiers=['S','A','B','C','D','E'].filter(tier=>ranking.some(a=>a.tier===tier));
  host.innerHTML='<div class="rank-tools"><div class="filter-wrap"><span class="filter-label">희귀도</span>'+filterButtons(grades.map(g=>[g,g]),rarity,'rank-rarity','증강 희귀도')+'</div>'+
    '<select class="detail-tier" aria-label="증강 티어"><option value="">전체 티어</option>'+tiers.map(tier=>'<option value="'+tier+'">'+tier+'티어</option>').join('')+'</select></div>'+
    '<p class="rank-count sub" role="status"></p><div class="rank-table"></div><p class="build-note">'+source(url+'/augments','OP.GG 증강 통계')+'</p>';
  const select=host.querySelector('.detail-tier');
  const buttons=host.querySelectorAll('[data-rank-rarity]');
  function renderRanks(){
    const all=rarity==='전체';
    const pool=all?ranking:ranking.filter(a=>a.rarity===rarity);
    const total=pool.filter(a=>a.rank>0).length;
    const rows=pool.map((a,i)=>({a,rank:all?a.rank:i+1})).filter(({a})=>!select.value || a.tier===select.value);
    host.querySelector('.rank-count').textContent=rarity+' 증강 '+total+'개'+(select.value?' 중 '+select.value+'티어 '+rows.length+'개':'');
    const tr=rows.map(({a,rank})=>'<tr><td>'+(a.rank>0?rank+'위':'미집계')+(!all && a.rank>0?'<small>전체 '+a.rank+'위</small>':'')+'</td>'+
      '<th scope="row">'+augmentButton(a.name,(a.image?im(a.image,'width="36" height="36" loading="lazy"'):'')+'<span>'+escape(a.name)+'</span>','rank-name')+'</th>'+
      '<td>'+(a.rarity?tag(a.rarity):'')+'</td><td>'+tierMark(a.tier)+'</td></tr>').join('');
    host.querySelector('.rank-table').innerHTML=rows.length?'<table class="augment-ranks"><thead><tr><th scope="col">순위</th><th scope="col">증강</th><th scope="col">희귀도</th><th scope="col">티어</th></tr></thead><tbody>'+tr+'</tbody></table>':'<p class="empty">이 조건에 맞는 증강이 없어요.</p>';
    for(const btn of buttons)btn.setAttribute('aria-pressed',String(btn.dataset.rankRarity===rarity));
  }
  for(const btn of buttons)btn.onclick=()=>{
    rarity=btn.dataset.rankRarity;
    try{localStorage.setItem('mayhem-rank-rarity',rarity);}catch{}
    renderRanks();
  };
  select.onchange=renderRanks;
  renderRanks();
}
// Shared by the champion page and 내 챔피언. A newer call replaces the body, which drops the older response.
async function loadChampion(host,id,bodyId) {
  host.innerHTML='<div id="'+bodyId+'" class="champion-build"><p class="loading" role="status">빌드와 증강을 불러오는 중…</p></div>';
  const body=host.firstElementChild;
  try{
    const champion=await championDetails(id);
    if(!body.isConnected)return null;
    renderChampionStats(body,champion);
    return champion;
  }catch{
    if(!body.isConnected)return null;
    body.innerHTML='<p class="notice">빌드와 증강을 불러오지 못했어요. <button type="button" class="retry">다시 시도</button></p>';
    body.querySelector('button').onclick=()=>loadChampion(host,id,bodyId).then(champion=>{if(champion && championId()===id)nameChampionPage(champion);});
    return null;
  }
}
// Older saved pick-rate snapshots only have the Korean name and rarity.
const savedAugmentIcons=JSON.parse($('augment-icon-files')?.textContent || '{}');
function usageAugment(row, rarityTag) {
  const file=savedAugmentIcons[row.name];
  const image=row.image || (file && 'https://arammayhem.com/augments/'+file);
  return augmentButton(row.name,'<span class="augment-portrait" aria-hidden="true">'+
    (image?'<img src="'+escape(image)+'" alt="" decoding="async" width="42" height="42">':'')+
    '</span><span class="augment-label"><strong>'+escape(row.name)+'</strong>'+rarityTag+'</span>','usage-augment');
}
function usageDelta(change) {
  if(!Number.isFinite(change))return '<span class="patch-delta pending">집계 전</span>';
  const rounded=Number(change.toFixed(2));
  if(!rounded)return '<span class="patch-delta steady">변동 없음</span>';
  const up=rounded>0;
  return '<span class="patch-delta '+(up?'gain':'loss')+'"><span class="trend-mark" aria-hidden="true">'+(up?'↗':'↘')+
    '</span><span>'+(up?'+':'−')+Math.abs(rounded).toFixed(2)+'<small>%p</small></span></span>';
}
function usageTable() {
  const data = state.data.usage;
  const query = state.search.trim().replace(/\s/g,'').toLowerCase();
  const matches = data[state.kind].filter(r=>r.name.replace(/\s/g,'').toLowerCase().includes(query));
  const pages = Math.max(1,Math.ceil(matches.length/pageSize));
  state.page = Math.min(state.page,pages-1);
  const rows = matches.slice(state.page*pageSize,(state.page+1)*pageSize);
  const previous = data.previous ? '패치 '+escape(data.previous) : '이전 패치';
  const augments=state.kind==='augments';
  const tr = rows.map(row=>{
    const rarityTag=gradeNames[row.rarity]?tag(gradeNames[row.rarity]):'';
    const champion=state.kind==='champions' && (state.catalog?.get(row.key)||state.catalog?.get(row.name));
    const name=champion ? '<a class="champion-link" href="#champions/'+champion.champion_id+'">'+
      im(champion.image_url,'width="36" height="36" decoding="async"')+'<strong>'+escape(row.name)+'</strong></a>' :
      augments?usageAugment(row,rarityTag):'<strong>'+escape(row.name)+'</strong>';
    const rate='<span class="pick-rate"><b>'+row.rate.toFixed(2)+'<small>%</small></b><span class="rate-track" aria-hidden="true"><i style="width:'+Math.min(100,Math.max(0,row.rate))+'%"></i></span></span>';
    return '<tr><td class="usage-rank">'+row.rank+'</td><td>'+name+'</td>'+(augments?'<td class="usage-rarity-cell">'+rarityTag+'</td>':'')+'<td>'+rate+'</td><td>'+usageDelta(row.change)+'</td></tr>';
  }).join('');
  $('usage-table').innerHTML='<table class="usage-stats"><thead><tr><th scope="col">순위</th><th scope="col">'+(augments?'증강':'챔피언')+'</th>'+
    (augments?'<th scope="col" class="usage-rarity-cell">희귀도</th>':'')+'<th scope="col">픽률</th><th scope="col"><span>'+previous+'</span> 대비</th></tr></thead><tbody>'+tr+'</tbody></table>'+
    (rows.length?'':'<p class="empty">이름을 바꿔서 검색해 보세요.</p>')+
    '<div class="pager"><button data-step="-1" '+(state.page===0?'disabled':'')+'>이전</button><span>'+(state.page+1)+' / '+pages+'</span><button data-step="1" '+(state.page+1===pages?'disabled':'')+'>다음</button></div>';
}
function usageView(data) {
  return '<section class="usage-panel"><div class="usage-toolbar">'+filterButtons([['champions','챔피언'],['augments','증강']],state.kind,'kind','픽률 통계 종류')+
    '<input class="search" id="search" type="search" autocomplete="off" aria-label="이름 검색" placeholder="이름 검색" value="'+escape(state.search)+'"></div>'+
    '<p class="usage-note">arammayhem.com 집계'+(state.kind==='augments'?' (모든 챔피언 기준)':'')+'</p><div id="usage-table"></div></section>';
}
// One popover shows the effect of whichever augment was pressed.
const tip=$('augment-tip'), augmentDetails=new Map();
let tipFor=null, tipClosed={button:null,at:0};
const tipLines=text=>text.split('\n').map(line=>'<p>'+line.split(/(\d+(?:\.\d+)?%?|^(?:퀘스트|보상):)/).map((part,i)=>i%2?'<b>'+escape(part)+'</b>':escape(part)).join('')+'</p>').join('');
function placeTip() {
  const at=tipFor.getBoundingClientRect(), gap=8, edge=12, width=document.documentElement.clientWidth;
  const below=at.bottom+gap, above=at.top-gap-tip.offsetHeight;
  tip.style.left=window.scrollX+Math.max(edge,Math.min(at.left,width-tip.offsetWidth-edge))+'px';
  tip.style.top=window.scrollY+(below+tip.offsetHeight>window.innerHeight-edge && above>edge?above:below)+'px';
}
async function openAugment(button) {
  const shown=button.dataset.augment, name=shown.replace(/^퀘스트: /,'');
  const effect=state.data.board?.effects?.[name], image=button.querySelector('img:not([hidden])');
  tip.innerHTML='<div class="tip-head">'+(image?'<img src="'+escape(image.getAttribute('src'))+'" alt="" width="40" height="40">':'')+
    '<h3 id="augment-tip-name">'+escape(shown)+'</h3>'+(effect?tag(effect.rarity):'')+'</div>'+
    '<div class="tip-effect">'+tipLines(effect?.text || '')+'</div><div class="tip-more" role="status"></div>';
  tipFor=button;
  tip.showPopover();
  tip.focus({preventScroll:true});
  button.classList.add('opened');
  placeTip();
  if(effect && !effect.partial)return;
  const more=tip.querySelector('.tip-more');
  if(!effect?.text)more.textContent='효과를 불러오는 중…';
  let detail=augmentDetails.get(name);
  if(!detail){
    try{
      const response=await fetch('/api/augment?name='+encodeURIComponent(name));
      if(!response.ok)throw Error('augment');
      detail=await response.json();
      augmentDetails.set(name,detail);
    }catch{detail={failed:true};}
  }
  if(!more.isConnected)return;
  more.innerHTML=detail.text?'<div class="tip-effect">'+tipLines(detail.text)+'</div>'+source(detail.url,'arammayhem.com 설명'):
    effect?.text?'<p>일부 수치는 OP.GG에 나와 있지 않아요.</p>':'<p>'+(detail.failed?'효과 설명을 불러오지 못했어요. 잠시 뒤 다시 눌러 주세요.':'아직 효과 설명이 올라오지 않은 증강이에요.')+'</p>';
  placeTip();
}
const closeTip=()=>{if(tip.matches(':popover-open'))tip.hidePopover();};
tip.addEventListener('beforetoggle',event=>{
  if(event.newState==='open')return;
  tipFor?.classList.remove('opened');
  tipClosed={button:tipFor,at:performance.now()};
});
document.addEventListener('click',event=>{
  const button=event.target.closest('[data-augment]');
  if(!button)return;
  // Pressing the same augment again closes it; the browser has already done so by now.
  if(tipClosed.button===button && performance.now()-tipClosed.at<400){tipClosed.button=null;return;}
  if(tip.matches(':popover-open'))tip.hidePopover();
  else openAugment(button);
});
let viewKey=null;
function render() {
  const tab=route(), isBoard=tab==='board', isMine=tab==='mine', isChampion=tab==='champion';
  const data=tab==='usage'?state.data.usage:state.data.board;
  for(const link of document.querySelectorAll('.mast nav a')){
    if(link.id==='nav-'+tab)link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  document.body.dataset.tab=tab;
  $('back').hidden=$('title-portrait').hidden=!isChampion;
  $('follow-strip').hidden=isChampion;
  if(!isChampion){
    $('title').textContent=isMine?'내 챔피언':isBoard?'아수라장 티어표':'아수라장 픽률';
    document.title=$('title').textContent;
  }
  $('meta').innerHTML=data?'<span class="patch">패치 '+escape(data.patch)+'</span><small>'+(tab==='usage'?dateIso(data.date)+' 집계':dateText(data.checked)+' 확인')+'</small>':'';
  $('status').innerHTML=state.data.failures?.[tab==='usage'?'usage':'board']&&data?'<p class="notice">통계를 갱신하지 못했어요. 마지막으로 저장한 통계예요.</p>':'';
  view.hidden=isMine || isChampion;
  $('my-champion').hidden=!isMine;
  championPage.hidden=!isChampion;
  renderPickSummary();
  if(!isMine && mineKey!==null){$('my-champion').replaceChildren();mineKey=null;}
  if(!isChampion && pageKey!==null){championPage.replaceChildren();pageKey=null;}
  if(isMine){renderMine();refreshFacts();return;}
  if(isChampion){renderChampionPage(championId());refreshFacts();return;}
  // Coming back from a champion keeps the list exactly as it was left.
  const key=[tab,data?.checked,data?.patch,Boolean(state.data.failures)].join('/');
  if(viewKey===key){
    const rail=isBoard && $('champion-cards');
    if(rail){rail.scrollTo({left:rail.children[Number(rail.dataset.page || 0)].offsetLeft,behavior:'instant'});updateCardNav();}
    return;
  }
  viewKey=key;
  if(!data){view.innerHTML=state.data.failures?'<p class="notice">통계를 불러오지 못했어요. <button class="retry">다시 시도</button></p>':'<p class="loading">통계를 불러오는 중…</p>';return;}
  view.innerHTML=isBoard?boardView(data):usageView(data);
  if(!isBoard)usageTable();
  else if($('champion-cards')){
    $('champion-cards').onscrollend=()=>updateCardNav();
    updateCardNav();
    for(const slot of view.querySelectorAll('[data-missing-stats]'))fillCardStats(data,slot);
  }
}
view.addEventListener('click',event=>{
  if(event.target.closest('.board-more') && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey){
    state.kind='champions';state.search='';state.page=0;
    return;
  }
  const b=event.target.closest('button');
  if(!b)return;
  if(b.hasAttribute('data-retry-card')){
    b.disabled=true;
    fillCardStats(state.data.board,b.closest('[data-missing-stats]'));
    return;
  }
  if(b.dataset.boardRarity){
    state.boardRarity=b.dataset.boardRarity;
    for(const button of view.querySelectorAll('[data-board-rarity]'))button.setAttribute('aria-pressed',String(button===b));
    for(const slot of view.querySelectorAll('[data-augments-for]')){
      const champ=state.data.board.champions.find(c=>c.id===Number(slot.dataset.augmentsFor));
      if(champ)slot.innerHTML=cardAugments(champ);
    }
    return;
  }
  if(b.dataset.cardStep){updateCardNav(Number(b.dataset.cardStep));return;}
  if(b.dataset.kind){state.kind=b.dataset.kind;state.page=0;state.search='';viewKey=null;render();view.querySelector('[data-kind="'+state.kind+'"]').focus({preventScroll:true});}
  if(b.dataset.step){state.page+=Number(b.dataset.step);usageTable();}
  if(b.classList.contains('retry'))loadData();
});
view.addEventListener('input',event=>{if(event.target.id==='search'){state.search=event.target.value;state.page=0;usageTable();}});
document.addEventListener('error',event=>{
  const image=event.target;
  if(image instanceof HTMLImageElement && image.parentElement?.classList.contains('augment-portrait'))image.hidden=true;
  if(image instanceof HTMLImageElement && image.dataset.fallback){
    const url=image.dataset.fallback;delete image.dataset.fallback;image.src='/image?url='+encodeURIComponent(url);
  }
},true);
// The list stays in the document while a champion page is open, so its place can be restored.
history.scrollRestoration='manual';
let list={tab:'usage',scroll:0,focus:null,opened:false};
const listNames={board:'티어표',usage:'픽률 통계'};
function syncRoute(previousTab) {
  const tab=route();
  if(tab==='champion'){
    if(listNames[previousTab])list={tab:previousTab,scroll:window.scrollY,focus:document.activeElement,opened:true};
    else if(previousTab!=='champion')list.opened=false;
    $('back').href='#'+list.tab;
    $('back-name').textContent=listNames[list.tab];
  }
  render();
  if(tab===previousTab && tab!=='champion')return;
  const returning=previousTab==='champion' && list.tab===tab && list.opened;
  window.scrollTo(0,returning?list.scroll:0);
  if(returning && list.focus?.isConnected)list.focus.focus({preventScroll:true});
  else if(tab==='champion' && previousTab)$('title').focus({preventScroll:true});
}
window.addEventListener('hashchange',event=>{
  closeTip();
  syncRoute(route(new URL(event.oldURL).hash));
});
$('back').addEventListener('click',event=>{
  if(!list.opened || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)return;
  event.preventDefault();
  history.back();
});

let loading=false, lastCheck=0;
async function loadData(){
  if(loading)return;
  loading=true;
  try {
    const response=await fetch('/api/data');
    if(!response.ok)throw Error('service');
    const data=await response.json();
    if(data.refreshing)setTimeout(loadData,4000);
    const previousBoard=state.data.board;
    if(data.board && previousBoard?.checked===data.board.checked && previousBoard?.patch===data.board.patch){
      data.board=previousBoard;
    }
    const unchanged=state.data.board?.checked===data.board?.checked && state.data.usage?.checked===data.usage?.checked &&
      JSON.stringify(state.data.failures)===JSON.stringify(data.failures);
    if(state.data.board?.checked && state.data.board.checked!==data.board?.checked)mineKey=pageKey=null;
    state.data=data;
    state.catalog=new Map((data.board?.catalog||[]).flatMap(c=>[[c.name,c],[c.key,c]]));
    if(!unchanged)render();
  } catch {
    state.data.failures={board:true,usage:true};render();
  } finally {loading=false;lastCheck=Date.now();}
}
let pick=null, pickState='checking', mineKey=null, pageKey=null, lastSession='', detectedId=0, polling=false, settingOverlay=false;
const pickPhases={
  checking:'클라이언트 확인 중…', idle:'선택창 대기 중', offline:'클라이언트 연결 대기 중',
  other:'아수라장 대기 중', selecting:'챔피언 배정 중', selected:'선택 중',
  loading:'게임 연결 중', playing:'게임 중', unlisted:'챔피언 데이터 확인 중', disconnected:'보드 서버 연결 대기 중'
};
const pickImage=$('pick-image');
pickImage.onload=()=>{pickImage.hidden=!pickImage.naturalWidth;};
pickImage.onerror=()=>{pickImage.hidden=true;};
function renderPickSummary(){
  const name=pick?.name || '';
  const summary=$('pick-summary'), nameLabel=$('pick-name');
  summary.toggleAttribute('data-picked',Boolean(pick));
  summary.dataset.phase=pickState;
  if(nameLabel.textContent!==name){
    nameLabel.textContent=name;
    nameLabel.hidden=!name;
    $('pick-status-name').textContent=name ? name+' ' : '';
    $('pick-initial').textContent=name[0] || '?';
  }
  const phase=pickPhases[pickState] || '연결 확인 중';
  if($('pick-phase').textContent!==phase)$('pick-phase').textContent=phase;
  $('pick-open').hidden=!pick || route()==='mine';

  const board=state.data.board;
  const image=pick && (board?.catalog?.find(c=>c.champion_id===pick.id)?.image_url ||
    board?.champions?.find(c=>c.id===pick.id)?.image);
  const src=image ? '/image?url='+encodeURIComponent(image) : null;
  if(pickImage.getAttribute('src')!==src){
    pickImage.hidden=true;
    if(src)pickImage.src=src;
    else pickImage.removeAttribute('src');
  }
}
const autoPick=$('auto-pick'), overlayOn=$('overlay-on'), overlayOff=$('overlay-off'), overlayStatus=$('overlay-status');
const settingsToggle=$('settings-toggle'), settingsPanel=$('pick-settings');
const phoneToggle=$('phone-toggle'), phonePanel=$('phone-panel');
const stripPanels=[[settingsToggle,settingsPanel],[phoneToggle,phonePanel]];
function showStripPanel(open){
  for(const [toggle,panel] of stripPanels){
    toggle.setAttribute('aria-expanded',String(panel===open));
    panel.hidden=panel!==open;
  }
}
settingsToggle.onclick=event=>{
  const open=settingsPanel.hidden;
  showStripPanel(open?settingsPanel:null);
  if(open && event.detail===0)autoPick.focus();
};
phoneToggle.onclick=()=>{
  const open=phonePanel.hidden;
  showStripPanel(open?phonePanel:null);
  if(open)void loadPhone();
};
settingsToggle.closest('.follow-strip').addEventListener('keydown',event=>{
  const opened=stripPanels.find(([,panel])=>!panel.hidden);
  if(event.key==='Escape' && opened){
    showStripPanel(null);
    opened[0].focus();
  }
});
let overlayState=null, overlayRevision=0;
try {autoPick.checked=localStorage.getItem('mayhem-auto-pick')!=='off';} catch {}
function openPick(){if(pick?.id && route()!=='mine')location.hash='mine';}
async function championDetails(id) {
  const cached=state.data.board?.champions?.find(c=>c.id===id);
  if(cached && cached.skills!==undefined)return cached;
  const response=await fetch('/api/champions/'+id);
  if(!response.ok)throw Error('detail');
  return response.json();
}
const waitingForPick={
  checking:'클라이언트를 확인하고 있어요.',
  offline:'롤 클라이언트를 열고 아수라장에서 챔피언을 선택하세요.',
  disconnected:'티어표 서버에 다시 연결하고 있어요.',
  other:'아수라장 모드에서 선택한 챔피언이 여기에 표시돼요.',
  loading:'게임에 연결하면 챔피언 정보가 표시돼요.',
  unlisted:'선택한 챔피언의 통계를 확인하고 있어요.'
};
function renderMine() {
  const host=$('my-champion');
  const key=pick?'pick/'+pick.session+'/'+pick.id:'wait/'+pickState;
  if(mineKey===key)return;
  mineKey=key;
  closeTip();
  if(!pick){
    host.innerHTML='<div class="mine-wait">'+icon('unpicked')+'<div><h2>챔피언 선택 대기 중</h2><p>'+escape(waitingForPick[pickState]||'챔피언을 선택하면 추천 증강과 빌드가 여기에 떠요.')+'</p></div></div>';
    return;
  }
  loadChampion(host,pick.id,'mine-build');
}
function nameChampionPage({name,image}) {
  $('title').textContent=name;
  document.title=name+' 아수라장 빌드';
  const portrait=$('title-portrait'), src=image?'/image?url='+encodeURIComponent(image):'';
  portrait.hidden=!src;
  if(src && portrait.getAttribute('src')!==src)portrait.src=src;
}
function renderChampionPage(id) {
  const entry=state.data.board?.catalog?.find(c=>c.champion_id===id);
  if(entry)nameChampionPage({name:entry.name,image:entry.image_url});
  else if(pageKey!==id)nameChampionPage({name:'챔피언 상세'});
  if(pageKey===id)return;
  pageKey=id;
  loadChampion(championPage,id,'page-build').then(champion=>{if(champion && championId()===id)nameChampionPage(champion);});
}
$('pick-open').onclick=openPick;
autoPick.onchange=()=>{
  try{localStorage.setItem('mayhem-auto-pick',autoPick.checked?'on':'off');}catch{}
  if(autoPick.checked)openPick();
};
function showOverlayStatus(message='') {
  const running=overlayState?.overlayRunning, enabled=overlayState?.overlayEnabled;
  overlayOn.disabled=settingOverlay || !overlayState || running;
  overlayOff.disabled=settingOverlay || !overlayState || !enabled;
  const error=overlayState?.overlayError;
  const text=message || error || (!overlayState?'서버 연결 대기 중':running?'실행 중':enabled?'자동 실행 대기':'꺼짐');
  if(overlayStatus.textContent!==text)overlayStatus.textContent=text;
  overlayStatus.dataset.state=(error||message&&!settingOverlay)?'error':running?'running':'idle';
}
async function changeOverlay(enabled) {
  if(settingOverlay)return;
  settingOverlay=true;
  ++overlayRevision;
  showOverlayStatus(enabled?'켜는 중…':'끄는 중…');
  let message='';
  try{
    const res=await fetch('/api/overlay?enabled='+(enabled?'1':'0'),{method:'POST'});
    if(!res.ok)throw Error('overlay');
    overlayState=await res.json();
  }catch{message='요청을 마치지 못했어요. 다시 눌러 주세요.';}
  finally{++overlayRevision;settingOverlay=false;showOverlayStatus(message);}
}
overlayOn.onclick=()=>changeOverlay(true);
overlayOff.onclick=()=>changeOverlay(false);
const spellSettings=$('spell-settings'), autoSpells=$('auto-spells'), spellMessage=$('spell-setup-status');
const flashChoices=[...spellSettings.querySelectorAll('[name="flash-slot"]')];
let spellState=null,savingSpells=false,spellRevision=0,openingSpellSettings=true;
function showSpellSettings(value,warning=''){
  spellState=value;
  spellSettings.disabled=savingSpells || !value;
  autoSpells.checked=Boolean(value?.enabled);
  for(const button of flashChoices)button.checked=button.value===value?.flashKey;
  const labels={off:'꺼짐',waiting:'아수라장 픽 대기 중',looking:'추천 주문 확인 중…',
    applied:value?.loadout+' 적용됨',manual:'직접 고른 주문 유지',unavailable:'추천 조합 대기 중',retry:'클라이언트 응답 대기 중'};
  const message=warning || labels[value?.phase] || '로컬 앱을 다시 시작하면 설정할 수 있어요.';
  if(spellMessage.textContent!==message)spellMessage.textContent=message;
}
async function saveSpellSettings(enabled,key,opening=false){
  const focused=spellSettings.contains(document.activeElement)?document.activeElement:null;
  let warning='';
  ++spellRevision;savingSpells=true;spellSettings.disabled=true;
  try{
    const params=new URLSearchParams({enabled:enabled?'1':'0',flash:key});
    if(opening)params.set('open','1');
    const r=await fetch('/api/spell-setup?'+params,{
      method:'POST',headers:{'X-Mayhem-Setting':'1'}});
    if(!r.ok)throw Error('setting');
    spellState=await r.json();
  }catch{
    warning='설정을 저장하지 못했어요. 다시 선택해 주세요.';
  }finally{
    ++spellRevision;savingSpells=false;showSpellSettings(spellState,warning);
    if(focused && !settingsPanel.hidden && document.activeElement===document.body)focused.focus({preventScroll:true});
  }
}
spellSettings.onchange=()=>{
  if(!spellState || savingSpells)return;
  void saveSpellSettings(autoSpells.checked,flashChoices.find(r=>r.checked).value);
};
function receiveSpellSettings(value){
  if(value && openingSpellSettings){
    openingSpellSettings=false;
    if(!value.enabled){
      spellState=value;
      void saveSpellSettings(true,value.flashKey,true);
      return;
    }
  }
  showSpellSettings(value);
}
async function loadSpellSettings(){
  const ticket=spellRevision;
  try{
    const response=await fetch('/api/spell-setup',{cache:'no-store'});
    const value=response.ok?await response.json():null;
    if(ticket===spellRevision && !savingSpells && !spellState)receiveSpellSettings(value);
  }catch{
    if(!spellState)showSpellSettings(null,'로컬 앱 연결 대기 중');
  }
}
const phonePower=$('phone-power'), phoneRenew=$('phone-renew'), phoneQr=$('phone-qr'), phoneMessage=$('phone-status');
let phoneState=null,savingPhone=false,phoneRevision=0;
function phoneProgress({enabled,phones,alerts,linked,client}){
  if(!enabled)return '밖에서도 핸드폰 데이터로 매칭을 수락하고 챔피언과 스펠을 바꿀 수 있어요. 아수라장에서만 돼요.';
  if(phones)return '핸드폰 '+phones+'대가 연결됐어요.'+(alerts?' 매칭 알림도 켜져 있어요.':'');
  if(client==='playing')return '게임 중이라 연결을 쉬고 있어요. 게임이 끝나면 다시 연결돼요.';
  if(client==='offline')return '핸드폰 카메라로 QR을 찍어 두세요. 롤을 켜면 연결돼요.';
  if(!linked)return '인터넷으로 연결하는 중…';
  return '핸드폰 카메라로 QR을 찍으세요. 한 번 연결하면 다음부터는 핸드폰에서 그 화면만 열면 돼요.';
}
function showPhoneLink(remote){
  phoneToggle.hidden=!remote?.available;
  const linked=remote?.phones>0;
  phoneToggle.toggleAttribute('data-linked',linked);
  const label=linked?'핸드폰 연결됨':'핸드폰 연결';
  if($('phone-toggle-label').textContent!==label)$('phone-toggle-label').textContent=label;
}
function showPhone(value,warning=''){
  phoneState=value;
  const on=Boolean(value?.enabled);
  phonePower.hidden=!value;
  phonePower.textContent=on?'끄기':'켜기';
  phonePower.toggleAttribute('data-main',!on);
  for(const element of [phoneRenew,$('phone-renew-help'),$('phone-warning')])element.hidden=!on;
  for(const button of [phonePower,phoneRenew])button.setAttribute('aria-busy',String(savingPhone));
  phoneQr.toggleAttribute('hidden',!value?.qr);
  const path=value?.qr?.path ?? '';
  if(phoneQr.firstElementChild.getAttribute('d')!==path){
    if(path)phoneQr.setAttribute('viewBox','0 0 '+value.qr.size+' '+value.qr.size);
    phoneQr.firstElementChild.setAttribute('d',path);
  }
  const message=warning || (value?phoneProgress(value):'로컬 앱 연결 대기 중');
  if(phoneMessage.textContent!==message)phoneMessage.textContent=message;
  if(value)showPhoneLink(value);
}
async function loadPhone(){
  const ticket=phoneRevision;
  let value=null;
  try{
    const response=await fetch('/api/remote',{cache:'no-store'});
    if(response.ok)value=await response.json();
  }catch{}
  if(ticket===phoneRevision && !savingPhone)showPhone(value);
}
async function changePhone(change){
  if(savingPhone)return;
  let warning='';
  ++phoneRevision;savingPhone=true;showPhone(phoneState);
  try{
    const response=await fetch('/api/remote?change='+change,{method:'POST',headers:{'X-Mayhem-Setting':'1'}});
    if(!response.ok)throw Error('remote');
    phoneState=await response.json();
  }catch{warning='바꾸지 못했어요. 다시 눌러 주세요.';}
  finally{++phoneRevision;savingPhone=false;showPhone(phoneState,warning);}
}
phonePower.onclick=()=>changePhone(phoneState?.enabled?'off':'on');
phoneRenew.onclick=()=>changePhone('renew');
window.setInterval(()=>{if(!phonePanel.hidden && !document.hidden)void loadPhone();},2000);
async function pollPick(){
  if(polling)return;
  polling=true;
  const revision=overlayRevision;
  const spellTicket=spellRevision;
  try{
    const r=await fetch('/api/pick',{cache:'no-store'});
    if(!r.ok)throw Error('client');
    const result=await r.json();
    if(!savingSpells && spellTicket===spellRevision)receiveSpellSettings(result.spellSetup || null);
    if(!settingOverlay && revision===overlayRevision){overlayState=result;showOverlayStatus();}
    showPhoneLink(result.remote);
    pickState=result.state;
    const sameGameLoading=result.state==='loading' && pick?.session && pick.session===result.session;
    pick=result.id?result:sameGameLoading?pick:null;
    renderPickSummary();
    if(result.id){
      const changed=result.id!==detectedId || (lastSession && result.session && result.session!==lastSession);
      detectedId=result.id;if(result.session)lastSession=result.session;
      if(changed && autoPick.checked && !championId())openPick();
    }else if(!sameGameLoading){
      detectedId=0;lastSession='';
    }
    if(route()==='mine')renderMine();
  }catch{
    pick=null;pickState='disconnected';renderPickSummary();
    if(route()==='mine')renderMine();
    if(!settingOverlay && revision===overlayRevision){overlayState=null;showOverlayStatus();}
  }
  finally{polling=false;}
}
syncRoute();
void changeOverlay(true);
loadData();
loadSpellSettings();
pollPick();
window.setInterval(pollPick,2300);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)pollPick();});
window.setInterval(loadData,6*60*60*1000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&Date.now()-lastCheck>15*60*1000)loadData();});
