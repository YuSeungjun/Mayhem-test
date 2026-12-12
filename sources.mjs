const OP = 'https://op.gg/ko/lol/modes/aram-mayhem';
import {augmentEffect, augmentPageEffect} from './effects.mjs';
const FEED = 'https://arammayhem.com/data/v1/latest/';
const RARITIES = {1: '실버', 4: '골드', 8: '프리즘'};

async function get(url, format) {
  const response = await fetch(url, {signal: AbortSignal.timeout(18000)});
  if (!response.ok) throw new Error('Source HTTP ' + response.status);
  return format === 'json' ? response.json() : response.text();
}

// Read the structured records that the public OP.GG page uses to draw its tables.
function pageLists(html) {
  const chunks = [...html.matchAll(/<script\b[^>]*>self\.__next_f\.push\((\[1,.*?\])\)<\/script>/gs)];
  const stream = chunks.map(match => JSON.parse(match[1])[1]).join('');
  const lists = [];
  function visit(value) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value) && value[0] && typeof value[0] === 'object' &&
        !Array.isArray(value[0]) && ('id' in value[0] || 'ids' in value[0] || 'max_rank' in value[0])) {
      lists.push(value);
      return;
    }
    Object.values(value).forEach(visit);
  }
  for (const line of stream.split('\n')) {
    const record = line.match(/^[0-9a-f]+:(\[[\s\S]*|\{[\s\S]*)$/);
    if (!record) continue;
    try { visit(JSON.parse(record[1])); } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  }
  return lists;
}

function requiredList(lists, test) {
  const found = lists.find(rows => test(rows[0]));
  if (!found) throw new Error('Source table unavailable');
  return found;
}

function rankedAugments(lists) {
  const entries = requiredList(lists, row => 'largeIcon' in row && 'popular' in row && 'tier' in row);
  return entries.filter(row => row.name && RARITIES[row.rarity] && Number.isInteger(row.tier) && row.tier >= 0 && row.tier < 6).map((row, index) => ({
    name: row.name, image: row.largeIcon, rarity: RARITIES[row.rarity], tier: 'SABCDE'[row.tier], rank: index + 1
  }));
}

function item(row) {
  if (!row?.name || !row?.image_url) throw new Error('Missing item');
  return {id:row.id, name:row.name, image:row.image_url};
}

// Early in a patch, rarely played champions have sections that say there is no data yet.
function emptySection(html, title) {
  const inside = '(?:(?!</section>)[\\s\\S])*?';
  return new RegExp('<section\\b' + inside + '>\\s*' + title + '\\s*<' + inside + '데이터가 존재하지 않습니다').test(html);
}

function topBoots(html, lists) {
  // Boots and ordinary items use the same table caption and record shape on OP.GG.
  const table = html.match(/>\s*신발\s*<(?:(?!<\/section>)[\s\S])*?<table\b[^>]*>([\s\S]*?)<\/table>/i)?.[1];
  if (!table) return [];
  const ids = [...new Set([...table.matchAll(/\/item\/(\d+)\.png/g)].map(match => Number(match[1])))];
  if (!ids.length) return [];
  const rows = lists.find(list => list[0].metaItem?.id === ids[0] &&
    ids.every(id => list.some(row => row.metaItem?.id === id)));
  if (!rows) return [];
  return rows.filter(row => ids.includes(row.metaItem?.id) && row.metaItem.name && row.metaItem.image_url && row.play > 0 &&
      Number.isFinite(row.pick_rate) && row.pick_rate >= 0 && row.pick_rate <= 100)
    .sort((a,b) => b.pick_rate - a.pick_rate || b.play - a.play)
    .filter((row,index,sorted) => sorted.findIndex(other => other.metaItem.id === row.metaItem.id) === index)
    .slice(0,2).map(row => ({...item(row.metaItem), rate:row.pick_rate}));
}

const byPickRate = (a,b) => b.pick_rate - a.pick_rate || b.play - a.play;

function topStarter(lists) {
  const rows = lists.find(list => Array.isArray(list[0].metaStarterItems)) ?? [];
  const best = rows.filter(row => Number.isFinite(row.pick_rate) && Number.isInteger(row.play) && Array.isArray(row.metaStarterItems) &&
      row.metaStarterItems.length && row.metaStarterItems.every(entry => Array.isArray(entry) && entry[0]?.name && entry[0].image_url))
    .sort(byPickRate)[0];
  return best ? {items: best.metaStarterItems.map(([entry,count]) => ({...item(entry), count: Number.isInteger(count) ? count : 1})),
    rate: best.pick_rate, games: best.play} : null;
}

// Skill pick rates are fractions on OP.GG, unlike the percentages used for items.
function skillPlan(lists) {
  const spells = lists.find(list => 'max_rank' in list[0])?.filter(row => /^[QWER]$/.test(row.key) && row.name && row.image_url)
    .map(({key,name,image_url}) => ({key, name, image:image_url}));
  const keys = value => Array.isArray(value) && value.length > 0 && value.every(key => /^[QWER]$/.test(key));
  const routes = lists.find(list => Array.isArray(list[0].ids) && Array.isArray(list[0].builds)) ?? [];
  const main = routes.filter(row => keys(row.ids) && Array.isArray(row.builds) && Number.isFinite(row.pick_rate) && Number.isInteger(row.play))
    .sort(byPickRate)[0];
  const order = main?.builds.find(build => keys(build?.order))?.order;
  if (!order || spells?.length !== 4) return null;
  return {priority:main.ids, order:order.slice(0,18), spells, rate:main.pick_rate * 100, games:main.play};
}

export async function championSpells(champion, patch) {
  if (!/^[a-z0-9]+$/i.test(champion.key)) throw new Error('Unknown champion key');
  const html = await get(OP + '/' + champion.key);
  if (!html.includes(patch + ' 패치')) throw new Error('Patch mismatch');
  const tables = [...html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)]
    .map(match => match[1]).filter(table => /<caption\b[^>]*>\s*SummonerSpells Table\s*<\/caption>/i.test(table));
  if (!tables.length) throw new Error('Missing summoner spell table');
  const pairs = [];
  const seen = new Set();
  for (const table of tables) {
    for (const [row] of table.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi)) {
      const images = [...row.matchAll(/<img\b[^>]*>/gi)];
      if (!images.length) continue;
      const pair = images.map(([tag]) => {
        const name = tag.match(/\salt="([^"]+)"/i)?.[1]?.trim();
        const url = new URL(tag.match(/\ssrc="([^"]+)"/i)?.[1]);
        if (!name || url.origin !== 'https://opgg-static.akamaized.net' ||
            !/^\/meta\/images\/lol\/[^/]+\/spell\/[\w-]+\.png$/i.test(url.pathname)) throw new Error('Invalid summoner spell');
        return {name, image:url.origin + url.pathname};
      });
      const key = pair.map(spell=>spell.image).sort().join('|');
      if (pair.length !== 2 || pair[0].image === pair[1].image) throw new Error('Incomplete spell pair');
      if (!seen.has(key)) { pairs.push(pair); seen.add(key); }
    }
  }
  return {id:champion.champion_id, pairs};
}

export async function championDetails(champion, patch) {
  if (!/^[a-z0-9]+$/i.test(champion.key)) throw new Error('Unknown champion key');
  const path = OP + '/' + champion.key;
  // The in-game overlay needs builds and augments, so a skill page outage must not block them.
  const [itemsPage, augPage, skillsPage] = await Promise.all([get(path + '/items'), get(path + '/augments'),
    get(path + '/skills').catch(() => '')]);
  for (const page of [itemsPage, augPage]) {
    if (!page.includes(patch + ' 패치')) throw new Error('Patch mismatch');
  }
  const lists = pageLists(itemsPage);
  const noBuilds = emptySection(itemsPage, '핵심 빌드');
  const builds = (noBuilds ? [] : requiredList(lists, row => Array.isArray(row.metaBuildItems)))
    .filter(row => row.metaBuildItems.length === 3 && Number.isFinite(row.pick_rate) && Number.isInteger(row.play))
    .sort((a,b) => b.pick_rate - a.pick_rate).slice(0,3)
    .map(row => ({items: row.metaBuildItems.map(item), rate: row.pick_rate, games: row.play}));
  if (!noBuilds && !builds.length) throw new Error('Missing core builds');
  // The page returns separate lists for boots and individual purchases. Match by the section heading.
  const itemTable = [...itemsPage.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/g)]
    .map(match => match[1]).filter(table => table.includes('/item/') && table.includes('<strong')).at(-1);
  const firstId = Number(itemTable?.match(/\/item\/(\d+)\.png/)?.[1]);
  const list = emptySection(itemsPage, '아이템') ? [] : requiredList(lists, row => row.metaItem && row.metaItem.id === firstId);
  const items = list.filter(row => Number.isFinite(row.pick_rate) && Number.isInteger(row.play))
    .sort((a,b) => b.pick_rate - a.pick_rate).slice(0,8)
    .map(row => ({...item(row.metaItem), rate: row.pick_rate, games: row.play}));
  const artKey = new URL(champion.image_url).pathname.split('/').pop().replace(/\.png$/i, '');
  const ranking = rankedAugments(pageLists(augPage));
  const augments = ranking.filter(row => row.tier === 'S');
  return {id: champion.champion_id, tier: champion.tier, name: champion.name, key: champion.key, rank: champion.rank, image: champion.image_url,
    art: 'https://ddragon.leagueoflegends.com/cdn/img/champion/splash/' + encodeURIComponent(artKey) + '_0.jpg',
    url: path, builds, items, boots:topBoots(itemsPage, lists), starter:topStarter(lists),
    // null means the source has no skill order yet; undefined means it must be requested again.
    skills: skillsPage.includes(patch + ' 패치') ? skillPlan(pageLists(skillsPage)) : undefined,
    augments, ranking};
}

export async function getBoard() {
  const html = await get(OP);
  const patch = html.match(/(\d+\.\d+) 패치 기준/)?.[1];
  if (!patch) throw new Error('Missing patch');
  const lists = pageLists(html);
  const champions = requiredList(lists, row => 'champion_id' in row && 'rank' in row && 'tier' in row);
  const leaders = champions.filter(row => Number.isInteger(row.rank) && row.rank > 0).sort((a,b) => a.rank - b.rank).slice(0,6);
  if (!leaders.length) throw new Error('Missing champion ranks');
  const featured = [];
  for (let i = 0; i < leaders.length; i += 3) {
    featured.push(...await Promise.all(leaders.slice(i, i + 3).map(c => championDetails(c,patch))));
  }
  const catalog = champions.map(({champion_id, key, name, image_url, tier, rank}) => ({champion_id, key, name, image_url, tier, rank}));
  const augments = rankedAugments(lists);
  const effects = Object.fromEntries(requiredList(lists, row => 'largeIcon' in row && 'tooltip' in row)
    .filter(row => row.name && RARITIES[row.rarity]).map(row => [row.name, {rarity:RARITIES[row.rarity], ...augmentEffect(row)}]));
  return {patch, url: OP, catalog, augmentNames: [...new Set(augments.map(a=>a.name))], champions: featured, globalAugments: augments.filter(a => a.tier === 'S'), effects, checked: Date.now()};
}

function usageIcons(html) {
  const images = new Map();
  for (const link of html.matchAll(/<a\b[^>]*\bhref="\/augments\/([a-z0-9-]+)\/"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const path = link[2].match(/<img\b[^>]*\bsrc="(\/augments\/[^"<>/?#]+\.webp)"/i)?.[1];
    if (path) images.set(link[1], new URL(path.replaceAll('&amp;', '&'), FEED).href);
  }
  return images;
}

export async function augmentPage(slug) {
  if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('Unknown augment page');
  const url = 'https://arammayhem.com/ko-kr/augments/' + slug + '/';
  return {url, ...augmentPageEffect(await get(url))};
}

export async function getUsage() {
  const [champions, augments, images] = await Promise.all([
    get(FEED + 'champions.json','json'),
    get(FEED + 'augments.json','json'),
    get('https://arammayhem.com/augments/').then(usageIcons).catch(() => new Map())
  ]);
  if (!champions.meta?.statsDate || !champions.meta?.patch || champions.meta.releaseId !== augments.meta?.releaseId ||
      !champions.rows?.length || !augments.rows?.length) throw new Error('Incomplete pick-rate snapshot');
  const simplify = rows => rows.filter(row => typeof row.name?.['ko-KR'] === 'string' && Number.isFinite(row.pickRate) &&
    Number.isInteger(row.pickRateRank)).map(row => ({...(row.championId?{key:row.championId.toLowerCase()}:{}), name: row.name['ko-KR'], rate: row.pickRate,
      rank: row.pickRateRank, change: row.pickRateChange, rarity: row.rarity,
      ...(row.augmentId ? {slug: row.slug} : {}), ...(row.augmentId && images.has(row.slug) ? {image: images.get(row.slug)} : {})})).sort((a,b) => a.rank-b.rank);
  const championRows = simplify(champions.rows), augmentRows = simplify(augments.rows);
  if (!championRows.length || !augmentRows.length) throw new Error('Missing pick rates');
  return {checked:Date.now(), patch:champions.meta.patch, date:champions.meta.statsDate, previous:champions.meta.comparedTo?.patch,
    champions:championRows, augments:augmentRows};
}
