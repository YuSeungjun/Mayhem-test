import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile, writeFile, mkdir, rename, stat} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {getBoard, getUsage, championDetails, championSpells, augmentPage} from './sources.mjs';
import {addsDetail} from './effects.mjs';
import {currentPick, readDraft, readSpellSelection, sendDraftCommand, shopPanel} from './league-client.mjs';
import {createSpellSetup, spellIds} from './spell-setup.mjs';
import {createRemote, phoneState} from './remote.mjs';
import {windowsDownload, installerName} from './download.mjs';
import {createUpdater, serveUpdate} from './updates.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(root, 'data');
const port = 41739;
const origin = 'http://127.0.0.1:' + port;
const ttl = 6 * 60 * 60 * 1000;
const snapshots = {}, failures = {}, retryAfter = {}, pending = new Map();
const load = {board:getBoard, usage:getUsage};

await mkdir(path.join(dir, 'images'), {recursive:true});
await mkdir(path.join(dir, 'champions'), {recursive:true});
for (const key of Object.keys(load)) {
  try { snapshots[key] = JSON.parse(await readFile(path.join(dir, key + '.json'), 'utf8')); } catch {}
}

async function sync(key) {
  // Snapshots saved by earlier versions lack the augment effects and page names.
  const compatible = key === 'board' ? snapshots.board?.catalog && snapshots.board?.augmentNames && snapshots.board?.effects :
    snapshots.usage?.augments?.some(row => row.slug);
  if ((compatible && snapshots[key] && Date.now() - snapshots[key].checked < ttl) || Date.now() < (retryAfter[key] || 0)) return;
  if (pending.has(key)) return pending.get(key);
  const task = (async () => {
    try {
      const data = await load[key]();
      const file = path.join(dir,key + '.json');
      await writeFile(file + '.tmp',JSON.stringify(data));
      await rename(file + '.tmp',file);
      snapshots[key] = data;
      augmentPages.clear();
      delete failures[key];
    } catch (error) {
      console.error(key, error.message);
      failures[key] = true;
      retryAfter[key] = Date.now() + 60000;
    }
  })().finally(() => pending.delete(key));
  pending.set(key,task);
  return task;
}

const assets = {'/':['index.html','text/html'], '/app.js':['app.js','text/javascript'], '/update.js':['update.js','text/javascript'], '/style.css':['style.css','text/css']};
const images = new Map();
async function cachedImage(source) {
  const url = new URL(source);
  const allowed = (url.hostname === 'opgg-static.akamaized.net' && url.pathname.startsWith('/meta/images/lol/')) ||
    (url.hostname === 'ddragon.leagueoflegends.com' && url.pathname.startsWith('/cdn/img/champion/splash/'));
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search || !allowed || !/\.(jpg|png)$/i.test(url.pathname)) throw Error('Invalid image');
  const file = path.join(dir,'images',createHash('sha256').update(url.href).digest('hex') + path.extname(url.pathname));
  try {return await readFile(file);} catch {}
  if (images.has(file)) return images.get(file);
  const task = (async () => {
    const r = await fetch(url, {signal:AbortSignal.timeout(12000), redirect:'error'});
    if (!r.ok || !r.headers.get('content-type')?.startsWith('image/')) throw Error('Missing image');
    const bytes = Buffer.from(await r.arrayBuffer());
    await writeFile(file + '.tmp',bytes);
    await rename(file + '.tmp',file);
    return bytes;
  })().finally(() => images.delete(file));
  images.set(file,task);
  return task;
}

const detailsPending = new Map(), detailCache = new Map();
// Details saved by earlier versions lack the newer fields.
const complete = value => Array.isArray(value?.boots) && value.skills !== undefined;
async function details(board, entry, spellsOnly=false) {
  const id = entry.champion_id;
  const featured = !spellsOnly && board.champions.find(c => c.id === id);
  if (complete(featured)) return featured;
  const key = board.patch + '-' + id + (spellsOnly ? '-spells' : '');
  if (detailsPending.has(key)) return detailsPending.get(key);
  const task = (async () => {
    const file = path.join(dir,'champions',key + '.json');
    let cached = detailCache.get(key);
    if (!cached) {
      try { cached = JSON.parse(await readFile(file,'utf8')); } catch {}
    }
    if (cached?.value?.id !== id || !Array.isArray(spellsOnly ? cached.value.pairs : cached.value.ranking)) cached=null;
    if (!cached && featured) cached={checked:board.checked,value:featured};
    const partial = !spellsOnly && !complete(cached?.value);
    if ((!cached || partial || Date.now()-cached.checked >= ttl) && Date.now()>=(cached?.retryAfter ?? 0)) {
      try {
        const value = spellsOnly ? await championSpells(entry, board.patch) : await championDetails(entry, board.patch);
        cached = {checked:Date.now(),value};
        if (!spellsOnly && !complete(value)) cached.retryAfter=Date.now()+60000;
        await writeFile(file+'.tmp',JSON.stringify(cached));
        await rename(file+'.tmp',file);
      } catch (err) {
        if (!cached) throw err;
        cached.retryAfter=Date.now()+60000;
      }
    }
    detailCache.set(key,cached);
    return cached.value;
  })().finally(()=>detailsPending.delete(key));
  detailsPending.set(key,task);
  return task;
}

// Numbers that OP.GG leaves out of an augment's effect, when arammayhem.com has them.
const augmentPages = new Map();
async function augmentDetail(name) {
  const slug = snapshots.usage?.augments?.find(row => row.name.replace(/^퀘스트: /,'') === name)?.slug;
  if (!slug) return {};
  if (!augmentPages.has(slug)) {
    augmentPages.set(slug,augmentPage(slug));
    augmentPages.get(slug).catch(() => augmentPages.delete(slug));
  }
  const page = await augmentPages.get(slug);
  return addsDetail(snapshots.board?.effects?.[name],page) ? {text:page.text,url:page.url} : {};
}

async function activeChampion(includeInventory=false) {
  const pick = await currentPick();
  if (!['selected','playing'].includes(pick.state)) return pick;
  await sync('board');
  const key = pick.key?.toLowerCase();
  const entry = snapshots.board?.catalog?.find(row => row.champion_id===pick.id || row.name===pick.name ||
    (key && (row.key.toLowerCase()===key || row.image_url.split('/').pop().toLowerCase()===key+'.png')));
  return entry ? {state:pick.state,session:pick.session,id:entry.champion_id,name:entry.name,tier:entry.tier,
    ...(includeInventory?{inventory:pick.inventory}:{})}
    : {state:'unlisted',session:pick.session};
}

const savedSpells=JSON.parse((await readFile(path.join(root,'public','index.html'),'utf8'))
  .match(/<script type="application\/json" id="spell-snapshot">([\s\S]*?)<\/script>/)?.[1] || '{}');
async function spellBuild(board,entry){
  try{return await details(board,entry,true);}catch(error){
    const pairs=savedSpells.pairs?.[entry.champion_id];
    if(savedSpells.patch!==board.patch || !pairs)throw error;
    return {id:entry.champion_id,savedPatch:board.patch,
      pairs:pairs.map(pair=>pair.map(name=>({name,image:savedSpells.images[name]})))};
  }
}
const spellSetup=await createSpellSetup({directory:dir,readSelection:readSpellSelection,recommend:async id=>{
  await sync('board');
  const board=snapshots.board, entry=board?.catalog?.find(c=>c.champion_id===id);
  return entry ? (await spellBuild(board,entry)).pairs[0] : null;
}});

const spellChoices=Object.entries(savedSpells.images ?? {}).flatMap(([name,image])=>{
  const id=spellIds.get(image.split('/').pop().replace('.png',''));
  return id ? [{id,name,image}] : [];
});
const phonePairs=new Map();
// The phone shows the draft at once. Recommended spells join it when their lookup finishes.
function recommendedPairs(id){
  const board=snapshots.board, entry=board?.catalog?.find(c=>c.champion_id===id);
  if(!entry)return [];
  const key=board.patch+'/'+id;
  if(!phonePairs.has(key)){
    phonePairs.set(key,[]);
    spellBuild(board,entry).then(value=>phonePairs.set(key,value.pairs),()=>setTimeout(()=>phonePairs.delete(key),60000).unref());
  }
  return phonePairs.get(key);
}
const remote=await createRemote({directory:dir,readDraft,
  command:request=>sendDraftCommand(request,{allowedSpells:new Set(spellIds.values()),beforeSpells:spellSetup.keepManual}),
  describe:draft=>{
    if(draft.state==='select')void sync('board');
    return phoneState(draft,{catalog:snapshots.board?.catalog,choices:spellChoices,
      pairs:draft.champion?recommendedPairs(draft.champion):[],flashKey:spellSetup.status().flashKey});
  }});

let overlayEnabled=true, overlayProcess=null, overlayError='', nextLaunch=0;
let shuttingDown=false;
let overlayCommand=Promise.resolve();
const prefFile = path.join(dir,'overlay.json');
try {overlayEnabled = JSON.parse(await readFile(prefFile,'utf8')).enabled !== false;} catch {}
function overlayState() {
  return {overlayEnabled,overlayRunning:Boolean(overlayProcess?.pid && !overlayProcess.killed),overlayError};
}
function launchOverlay(manual=false) {
  if (shuttingDown || !overlayEnabled || overlayProcess || (!manual && Date.now()<nextLaunch)) return;
  nextLaunch=Date.now()+15000;
  const child = spawn(path.join(root,'overlay','MayhemOverlay.exe'),['--server-pid',String(process.pid)],{windowsHide:true,stdio:'ignore'});
  overlayProcess=child;
  overlayError='';
  const ended = code => {
    if (overlayProcess!==child) return;
    overlayProcess=null;
    if (overlayEnabled && code) overlayError=code===12?'Windows에 한국어 OCR을 설치해 주세요.':'실행하지 못했어요. 다시 켜 주세요.';
  };
  child.once('error',()=>{if (!child.pid) ended(1);});
  child.once('exit',ended);
  return once(child,'spawn').catch(()=>{});
}
function setOverlay(enabled) {
  const command=overlayCommand.then(async()=>{
    if (enabled!==overlayEnabled) {
      await writeFile(prefFile+'.tmp',JSON.stringify({enabled}));
      await rename(prefFile+'.tmp',prefFile);
      overlayEnabled=enabled;
    }
    if (enabled) {
      await launchOverlay(true);
    } else {
      overlayError='';
      const child=overlayProcess;
      if (child) {
        const stopped=once(child,'close');
        child.kill();
        await stopped;
      }
    }
    return {enabled:overlayEnabled,...overlayState()};
  });
  overlayCommand=command.catch(()=>{});
  return command;
}

const updater=createUpdater({directory:dir,install:async file=>{
  const args=['/VERYSILENT','/SP-','/SUPPRESSMSGBOXES','/NORESTART','/MAYHEMPARENT='+process.pid];
  if(path.dirname(process.execPath).toLowerCase()===root.toLowerCase())args.push('/DIR='+root);
  shuttingDown=true;
  // Setup waits for this PID before replacing the bundled Node runtime.
  let stoppedOverlay=false;
  try{
    await overlayCommand;
    const child=overlayProcess;
    if(child && child.exitCode===null && child.signalCode===null){
      const closed=once(child,'close');
      child.kill();
      await closed;
      stoppedOverlay=true;
    }
    const setup=spawn(file,args,{cwd:path.dirname(file),detached:true,stdio:'ignore',windowsHide:true});
    await once(setup,'spawn');
    setup.unref();
  }catch(error){
    shuttingDown=false;
    if(stoppedOverlay)await launchOverlay(true);
    throw error;
  }
  remote.stop();
  server.close();
  process.exit(0);
}});

const server = http.createServer(async (req,res) => {
  function send(code,type,body,cache='no-store') {
    res.writeHead(code,{'Content-Type':type,'Cache-Control':cache,'X-Content-Type-Options':'nosniff',
      'X-Frame-Options':'DENY','Content-Security-Policy':"frame-ancestors 'none'; script-src 'self'; base-uri 'none'"});
    res.end(body);
  }
  try {
    if (req.headers.host !== new URL(origin).host || req.headers['sec-fetch-site']==='cross-site') return send(403,'text/plain','Forbidden');
    const url = new URL(req.url,origin);
    if(url.pathname==='/api/spell-setup'){
      if(req.method==='GET')return send(200,'application/json',JSON.stringify(spellSetup.status()));
      if(req.method!=='POST' || req.headers.origin!==origin || req.headers['sec-fetch-site']!=='same-origin' ||
          req.headers['x-mayhem-setting']!=='1')return send(403,'text/plain','Forbidden');
      const enabled=url.searchParams.get('enabled'), key=url.searchParams.get('flash');
      if(!['0','1'].includes(enabled) || !['D','F'].includes(key))return send(400,'text/plain','Invalid setting');
      const opening=enabled==='1' && url.searchParams.get('open')==='1';
      const result=await spellSetup.configure(enabled==='1',opening?undefined:key);
      if(!shuttingDown)void spellSetup.tick();
      return send(200,'application/json',JSON.stringify(result));
    }
    if(url.pathname==='/api/remote'){
      if(req.method==='GET')return send(200,'application/json',JSON.stringify(remote.status()));
      if(req.method!=='POST' || req.headers.origin!==origin || req.headers['sec-fetch-site']!=='same-origin' ||
          req.headers['x-mayhem-setting']!=='1')return send(403,'text/plain','Forbidden');
      const change=url.searchParams.get('change');
      if(!['on','off','renew'].includes(change))return send(400,'text/plain','Invalid setting');
      await remote.configure(change!=='off',change==='renew');
      if(!shuttingDown)void remote.tick();
      return send(200,'application/json',JSON.stringify(remote.status()));
    }
    if(url.pathname==='/api/update' || url.pathname.startsWith('/api/update/')){
      if(process.platform!=='win32')return send(404,'application/json','{}');
      const notify=req.headers.accept==='application/x-ndjson' ? state=>{
        if(res.destroyed || res.writableEnded)return;
        if(!res.headersSent)res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
        const line=JSON.stringify(state)+'\n';
        if(state.phase==='downloading' || state.phase==='verifying')res.write(line);
        else res.end(line);
      } : undefined;
      const {code,body}=await serveUpdate(req,url,origin,updater,notify);
      if(res.headersSent || res.destroyed)return;
      return send(code,'application/json; charset=utf-8',JSON.stringify(body));
    }
    if (req.method==='POST' && url.pathname==='/api/overlay' && req.headers.origin===origin) {
      if(shuttingDown)return send(503,'text/plain','Installing update');
      const value=url.searchParams.get('enabled');
      if (!['0','1'].includes(value)) return send(400,'text/plain','Invalid setting');
      return send(200,'application/json; charset=utf-8',JSON.stringify(await setOverlay(value==='1')));
    }
    if (req.method !== 'GET') return send(405,'text/plain','Method not allowed');
    const installer=url.pathname==='/downloads/'+installerName;
    if (installer || url.pathname === '/downloads/mayhem-overlay-win64.zip') {
      const file=installer?path.join(root,'release',installerName):await windowsDownload();
      res.writeHead(200,{'Content-Type':installer?'application/octet-stream':'application/zip','Content-Length':(await stat(file)).size,
        'Content-Disposition':'attachment; filename="'+path.basename(file)+'"','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'});
      await pipeline(createReadStream(file),res).catch(()=>res.destroy());
      return;
    }
    if (url.pathname === '/shop-preview.png') return send(200,'image/png',await readFile(path.join(root,'public','shop-preview.png')));
    if (url.pathname === '/api/pick') {
      const pick=await activeChampion();
      if (pick.state==='playing') launchOverlay();
      return send(200,'application/json; charset=utf-8',JSON.stringify({...pick,...overlayState(),spellSetup:spellSetup.status(),remote:remote.summary()}));
    }
    if (url.pathname === '/api/overlay/cards' || url.pathname === '/api/overlay/shop') {
      if (!overlayEnabled) return send(200,'application/json','{"active":false}');
      const pick=await activeChampion(true);
      if (pick.state!=='playing') return send(200,'application/json','{"active":false}');
      const board=snapshots.board;
      const value=await details(board,board.catalog.find(row=>row.champion_id===pick.id));
      const payload={active:true,session:pick.session,champion:value.name,...shopPanel(value,pick.inventory)};
      if (url.pathname.endsWith('/shop')) return send(200,'application/json; charset=utf-8',JSON.stringify(payload));
      const rows=value.ranking.map(({name,tier,rank})=>({name,tier,rank}));
      const known=new Set(rows.map(a=>a.name));
      for(const name of board.augmentNames || []) if(!known.has(name)) rows.push({name,tier:null,rank:0});
      return send(200,'application/json; charset=utf-8',JSON.stringify({...payload,rows}));
    }
    const champId = url.pathname.match(/^\/api\/champions\/(\d+)(\/spells)?$/);
    if (champId) {
      await sync('board');
      const board=snapshots.board;
      const entry=board?.catalog?.find(row=>row.champion_id===Number(champId[1]));
      if (!entry) return send(404,'text/plain','Unknown champion');
      const value=champId[2]?await spellBuild(board,entry):await details(board,entry);
      return send(200,'application/json; charset=utf-8',JSON.stringify(value));
    }
    if (url.pathname === '/api/augment') return send(200,'application/json; charset=utf-8',JSON.stringify(await augmentDetail(url.searchParams.get('name'))));
    if (url.pathname === '/api/health') return send(200,'application/json','{"app":"mayhem-board"}');
    if (url.pathname === '/api/data') {
      const refresh=Promise.all(Object.keys(load).map(sync));
      if(!snapshots.board && !snapshots.usage)await refresh;
      return send(200,'application/json; charset=utf-8',JSON.stringify({...snapshots,failures,refreshing:pending.size>0}));
    }
    if (url.pathname === '/image') {
      const source = url.searchParams.get('url');
      const bytes = await cachedImage(source);
      return send(200,source.endsWith('.jpg')?'image/jpeg':'image/png',bytes,'public, max-age=86400');
    }
    if (Object.hasOwn(assets,url.pathname)) {
      const [file,type] = assets[url.pathname];
      return send(200,type+'; charset=utf-8',await readFile(path.join(root,'public',file)));
    }
    send(404,'text/plain','Not found');
  } catch (error) {
    send(502,'text/plain','Resource unavailable');
  }
});
function openBrowser() {
  if (process.argv.includes('--open')) {
    const child = spawn('rundll32.exe',['url.dll,FileProtocolHandler',origin],{detached:true,stdio:'ignore',windowsHide:true});
    child.unref();
  }
}
server.on('error', async error => {
  if (error.code === 'EADDRINUSE') {
    try {
      const current = await fetch(origin+'/api/health',{signal:AbortSignal.timeout(2000)});
      if ((await current.json()).app === 'mayhem-board') { openBrowser(); return; }
    } catch {}
  }
  console.error(error.message);
  process.exitCode = 1;
});
server.listen(port,'127.0.0.1',()=>{
  setInterval(()=>{if(!shuttingDown)void spellSetup.tick();},1800).unref();
  setInterval(()=>{if(!shuttingDown)void remote.tick();},1000).unref();
  openBrowser();
});
