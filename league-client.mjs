import https from 'node:https';
import path from 'node:path';
import {readFile} from 'node:fs/promises';

const ca = await readFile(new URL('./riotgames.pem',import.meta.url));
const mayhem = new Set([2400,2401,2403,2405,2410,3240,3270]);
const livePhases = new Set(['GameStart','InProgress','Reconnect']);
let lastLock;

async function connection() {
  const metadata = path.join(process.env.ProgramData || 'C:/ProgramData','Riot Games','Metadata','league_of_legends.live','league_of_legends.live.product_settings.yaml');
  const settings = await readFile(metadata,'utf8').catch(()=> '');
  const match = settings.match(/^product_install_full_path:\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\r\n#]+))/m);
  const install = match && (match[1] || match[2] || match[3]).trim();
  const candidates = new Set([lastLock, install && path.join(install,'lockfile'), 'C:/Riot Games/League of Legends/lockfile']);
  for (const file of candidates) {
    if (!file) continue;
    const fields = (await readFile(file,'utf8').catch(()=> '')).trim().split(':');
    const port = Number(fields[2]);
    if (fields[0] === 'LeagueClient' && fields[4] === 'https' && fields[3] && Number.isInteger(port) && port>0 && port<65536) {
      lastLock = file;
      return {port,auth:'riot:'+fields[3]};
    }
  }
}

function localJson(connection, resource, spells) {
  return new Promise((resolve,reject) => {
    const request = https.request({hostname:'127.0.0.1',...connection,path:resource,ca,signal:AbortSignal.timeout(2200),
      method:spells?'PATCH':'GET', headers:spells?{'Content-Type':'application/json'}:undefined}, res => {
      if (spells) {
        res.resume();
        if(res.statusCode>=200 && res.statusCode<300)resolve(true);
        else reject(Error('Spell selection rejected'));
        return;
      }
      if (res.statusCode !== 200) {res.resume();resolve(null);return;}
      let raw = '';
      res.setEncoding('utf8');
      res.on('data',chunk=>{raw+=chunk;});
      res.on('error',reject);
      res.on('end',()=>{try{resolve(JSON.parse(raw));}catch{resolve(null);}});
    });
    request.on('error',reject);
    request.end(spells?JSON.stringify(spells):undefined);
  });
}

export async function detectSpellSelection(readClient) {
  const flow=await readClient('/lol-gameflow/v1/session');
  if(flow?.phase!=='ChampSelect' || !mayhem.has(flow.gameData?.queue?.id))return null;
  const select=await readClient('/lol-champ-select/v1/session');
  const self=select?.myTeam?.find(p=>p.cellId===select.localPlayerCellId);
  const flowId=flow.gameData.gameId;
  const session=select?.gameId || flowId;
  // Mayhem can use separate game IDs for gameflow and champion select.
  // Identify the lobby by its own game ID when both APIs report the same queue.
  if(select?.queueId>0){
    if(select.queueId!==flow.gameData.queue.id)return null;
  }else if(select?.gameId && flowId && String(select.gameId)!==String(flowId))return null;
  if(!session || String(session)==='0' || !Number.isInteger(select?.localPlayerCellId) || select.isSpectating ||
      !Number.isInteger(self?.championId) || self.championId<=0 ||
      ![self.spell1Id,self.spell2Id].every(id=>Number.isInteger(id) && id>0))return null;
  return {session:String(session),id:self.championId,spells:[self.spell1Id,self.spell2Id],
    apply:([spell1Id,spell2Id])=>readClient('/lol-champ-select/v1/session/my-selection',{spell1Id,spell2Id})};
}

export async function readSpellSelection() {
  const conn=await connection();
  return conn ? detectSpellSelection((resource,spells)=>localJson(conn,resource,spells)) : null;
}

export async function detectPick(readFlow, readLive) {
  const flow = await readFlow('/lol-gameflow/v1/session');
  if (!flow || (flow.phase !== 'ChampSelect' && !livePhases.has(flow.phase))) return {state:'idle'};
  if (!mayhem.has(flow.gameData?.queue?.id)) return {state:'other'};
  const session = String(flow.gameData.gameId || '');
  if (flow.phase === 'ChampSelect') {
    const select = await readFlow('/lol-champ-select/v1/session');
    const self = select?.myTeam?.find(p=>Number.isInteger(select.localPlayerCellId) && p.cellId===select.localPlayerCellId);
    const id = self?.championId || await readFlow('/lol-champ-select/v1/current-champion');
    return Number.isInteger(id) && id>0 ? {state:'selected',id,session} : {state:'selecting',session};
  }
  const [active,players] = await Promise.all(['/liveclientdata/activeplayer','/liveclientdata/playerlist'].map(readLive));
  if (!active || !Array.isArray(players)) return {state:'loading',session};
  const exact = players.find(p=>active.riotId && p.riotId===active.riotId);
  const matches = players.filter(p=>active.summonerName && p.summonerName===active.summonerName);
  const own = exact || (matches.length===1 && matches[0]);
  if (!own) return {state:'loading',session};
  const inventory=Array.isArray(own.items) && own.items.every(item=>item && (Number(item.itemID)>0 || item.displayName)) ? own.items.map(item=>({
    id:item.itemID, name:item.displayName, count:item.count ?? 1
  })) : null;
  return {state:'playing',session,key:own.rawChampionName?.replace(/^game_character_displayname_/i,''),name:own.championName,inventory};
}

// The fully stacked Tear items share a purchase with their unstacked core.
const tearCores=new Map([[3003,3003],[3040,3003],[3004,3004],[3042,3004],[3119,3119],[3121,3119]]);
function purchaseId(id) {
  id=Number(id);
  const base=id>=220000 && id<230000 ? id-220000 : id;
  return tearCores.get(base) ?? base;
}
const itemName=value=>typeof value==='string'?value.normalize('NFKC').replace(/\s/g,''):'';
export function shopBuild(build,inventory) {
  const stock=inventory?.map(item=>({...item,amount:Number.isInteger(item.count)?item.count:1}));
  return build.map(item=>{
    const id=item.id || Number(item.image?.match(/\/item\/(\d+)\.png(?:\?|$)/)?.[1]);
    const name=itemName(item.name);
    const slot=stock?.find(entry=>entry.amount>0 &&
      ((id>0 && purchaseId(entry.id)===purchaseId(id)) || (name && itemName(entry.name)===name)));
    if(slot)slot.amount--;
    return {...item,owned:stock?Boolean(slot):null};
  });
}

// Everything the in-game shop panel lists. Other items skip what the core build and boots already show.
export function shopPanel(value,inventory) {
  const core=value.builds?.[0], boots=value.boots ?? [];
  const shown=new Set([...(core?.items ?? []),...boots].map(item=>item.name));
  return {items:shopBuild(core?.items ?? [],inventory),coreRate:core?.rate ?? null,boots:shopBuild(boots,inventory),
    others:shopBuild((value.items ?? []).filter(item=>!shown.has(item.name)).slice(0,6),inventory),
    starter:shopBuild(value.starter?.items ?? [],inventory),starterRate:value.starter?.rate ?? null};
}

let latest, until=0, pending;
export async function currentPick() {
  if (Date.now()<until) return latest;
  if (pending) return pending;
  pending = (async()=>{
    try {
      const conn=await connection();
      latest = conn ? await detectPick(p=>localJson(conn,p),p=>localJson({port:2999},p).catch(()=>null)) : {state:'offline'};
    } catch {latest={state:'offline'};}
    until=Date.now()+1000;
    return latest;
  })().finally(()=>{pending=null;});
  return pending;
}

