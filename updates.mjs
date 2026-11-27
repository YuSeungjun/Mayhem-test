import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {createReadStream, createWriteStream} from 'node:fs';
import {mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {pipeline} from 'node:stream/promises';
import {installerName} from './download.mjs';
import {appVersion} from './version.mjs';

const repo='YuSeungjun/Mayhem-test';
const latest='https://api.github.com/repos/'+repo+'/releases/latest';
const stable=/^v?(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/;
const cdnHosts=new Set(['release-assets.githubusercontent.com','objects.githubusercontent.com']);
const hours=3600000;

function releaseForUpdate(release, installed) {
  const tag=release.tag_name;
  // The only pre-updater publication used a date instead of the app version.
  if(release.draft!==false || release.prerelease!==false || tag==='v2026.11.27' || !stable.test(tag))return null;
  const version=tag.replace(/^v/,''), parts=version.split('.').map(Number);
  const current=installed.split('.').map(Number);
  const difference=parts.findIndex((n,i)=>n!==current[i]);
  if(difference<0 || parts[difference]<current[difference] || parts.some(n=>n>65535))return null;
  const url='https://github.com/'+repo+'/releases/download/'+tag+'/'+installerName;
  const asset=release.assets?.find(a=>a.name===installerName && a.state==='uploaded' && a.browser_download_url===url);
  return {version,url,size:asset?.size,digest:asset?.digest};
}

async function assetResponse(request, url, signal) {
  for(let redirects=0;redirects<=3;redirects++){
    const response=await request(url,{redirect:'manual',signal});
    if(response.status===200 && response.body)return response;
    await response.body?.cancel();
    if(![301,302,303,307,308].includes(response.status))throw Error('Download failed');
    const next=new URL(response.headers.get('location') || '',url);
    if(next.protocol!=='https:' || !cdnHosts.has(next.hostname) || next.port || next.username || next.password ||
       !next.pathname.startsWith('/github-production-release-asset/'))throw Error('Unexpected download location');
    url=next.href;
  }
  throw Error('Too many redirects');
}

export function createUpdater({directory,install,request=fetch,installed=appVersion,now=Date.now}) {
  const cache=path.join(directory,'update');
  const preferences=path.join(directory,'update-later.json');
  const today=()=>new Date(now()).toLocaleDateString('sv-SE');
  let dismissed={date:'',versions:[]};
  let saved=readFile(preferences,'utf8').then(raw=>{
    const entry=JSON.parse(raw);
    if(typeof entry?.date==='string' && Array.isArray(entry.versions))dismissed=entry;
  }).catch(()=>{});
  let candidate=null,phase='idle',received=0,nextCheck=0,checking;
  const busy=()=>['downloading','verifying','installing'].includes(phase);
  function status(){
    const hidden=!busy() && dismissed.date===today() && dismissed.versions.includes(candidate?.version);
    return {installed,phase:hidden?'idle':phase,version:candidate?.version,received,total:candidate?.size || 0};
  }
  async function lookup(){
    const r=await request(latest,{redirect:'error',headers:{Accept:'application/vnd.github+json','User-Agent':'MayhemBoard/'+installed},
      signal:AbortSignal.timeout(7000)});
    if(!r.ok)throw Error('Release check failed');
    return releaseForUpdate(await r.json(),installed);
  }
  async function check(onOpen=false){
    await saved;
    if(!busy() && (onOpen || now()>=nextCheck) && !checking){
      checking=lookup().then(release=>{
        if(busy())return;
        if(phase!=='error' || release?.version!==candidate?.version)phase=release?'available':'idle';
        candidate=release;
        nextCheck=now()+6*hours;
      }).catch(()=>{nextCheck=now()+60000;}).finally(()=>{checking=null;});
    }
    if(!busy())await checking;
    return status();
  }
  async function download(release,retry,notify){
    const partial=path.join(cache,randomUUID()+'.part'), file=path.join(cache,installerName);
    try{
      if(retry){
        const refreshed=await lookup();
        if(refreshed?.version!==release.version){
          candidate=refreshed;phase=refreshed?'available':'idle';notify?.(status());return;
        }
        candidate=release=refreshed;
      }
      if(!/^sha256:[a-f0-9]{64}$/.test(release.digest) || !Number.isSafeInteger(release.size) || release.size<=0)
        throw Error('Invalid release metadata');
      await mkdir(cache,{recursive:true});
      const signal=AbortSignal.timeout(5*60*1000);
      const response=await assetResponse(request,release.url,signal);
      let lastPercent=0;
      await pipeline(response.body,async function*(chunks){
        for await(const chunk of chunks){
          if(received+chunk.length>release.size)throw Error('Size mismatch');
          received+=chunk.length;
          const percent=Math.floor(received*100/release.size);
          if(percent!==lastPercent){lastPercent=percent;notify?.(status());}
          yield chunk;
        }
      },createWriteStream(partial,{flags:'wx'}),{signal});
      if(received!==release.size)throw Error('Incomplete download');
      phase='verifying';
      notify?.(status());
      const hash=createHash('sha256');
      for await(const chunk of createReadStream(partial))hash.update(chunk);
      if('sha256:'+hash.digest('hex')!==release.digest)throw Error('Digest mismatch');
      await rename(partial,file);
      phase='installing';
      notify?.(status());
      await install(file);
    }catch{
      phase='error';
      notify?.(status());
    }finally{
      await rm(partial,{force:true}).catch(()=>{});
    }
  }
  function start(version,notify){
    if(!candidate || version!==candidate.version || !['available','error'].includes(status().phase))return false;
    const retry=phase==='error';
    received=0;phase='downloading';
    notify?.(status());
    void download(candidate,retry,notify);
    return true;
  }
  async function later(version){
    if(!candidate || candidate.version!==version || !['available','error'].includes(status().phase))return false;
    const date=today();
    dismissed={date,versions:[...(dismissed.date===date?dismissed.versions:[]),version]};
    const contents=JSON.stringify(dismissed);
    const write=saved.then(async()=>{
      await writeFile(preferences+'.tmp',contents);
      await rename(preferences+'.tmp',preferences);
    });
    saved=write.catch(()=>{});
    await write;
    return true;
  }
  return {check,status,start,later};
}

export async function serveUpdate(req,url,origin,updater,notify){
  const h=req.headers;
  if(h.host!==new URL(origin).host || h['sec-fetch-site']!=='same-origin' || h['x-mayhem-update']!=='1' ||
     (h.origin && h.origin!==origin))return {code:403,body:{}};
  if(url.search || h['transfer-encoding'] || Number(h['content-length'] || 0)!==0)return {code:400,body:{}};
  if(req.method==='GET' && url.pathname==='/api/update')return {code:200,body:await updater.check(h['x-mayhem-check']==='open')};
  if(!['/api/update/install','/api/update/later'].includes(url.pathname) || req.method!=='POST')return {code:405,body:{}};
  if(h.origin!==origin)return {code:403,body:{}};
  const version=h['x-mayhem-version'];
  const accepted=url.pathname==='/api/update/later'?await updater.later(version):updater.start(version,notify);
  return {code:accepted?200:409,body:updater.status()};
}
