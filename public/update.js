'use strict';
(() => {
  const notice=document.getElementById('update-notice');
  const title=document.getElementById('update-title');
  const message=document.getElementById('update-message');
  const progress=document.getElementById('update-progress');
  const percent=document.getElementById('update-percent');
  const install=document.getElementById('update-install');
  const later=document.getElementById('update-later');
  const headers={'X-Mayhem-Update':'1'};
  let current={phase:'idle'}, firstVersion, sequence=0, timer, posting=false;
  function paint(state){
    if(firstVersion && state.installed && state.installed!==firstVersion){location.reload();return;}
    firstVersion ||= state.installed;
    current=state;
    const active=['downloading','verifying','installing'].includes(state.phase);
    notice.hidden=state.phase==='idle' || !state.version;
    if(notice.hidden)return;
    title.textContent=active?'버전 '+state.version+' 업데이트':'새 버전 '+state.version+'이 나왔어요';
    install.parentElement.hidden=active;
    install.disabled=later.disabled=posting;
    install.textContent=state.phase==='error'?'다시 시도':'지금 업데이트';
    progress.hidden=percent.hidden=!active;
    if(active){
      const value=state.total?Math.floor(100*state.received/state.total):0;
      progress.value=value;
      percent.textContent=value+'%';
    }
    const descriptions={
      available:'설치가 끝나면 아수라장이 다시 열려요.',
      downloading:'설치 파일 다운로드 중',
      verifying:'다운로드 완료 · 파일 확인 중',
      installing:'다운로드 완료 · 자동 설치 중',
      error:'업데이트를 마치지 못했어요. 지금 버전으로 계속 쓸 수 있어요.'
    };
    const text=descriptions[state.phase] || '';
    if(message.textContent!==text)message.textContent=text;
  }
  function schedule(){
    clearTimeout(timer);
    const active=['downloading','verifying','installing'].includes(current.phase);
    timer=setTimeout(check,active?600:current.phase==='idle'?60000:15000);
  }
  async function check(onOpen=false){
    if(posting)return;
    const ticket=++sequence;
    try{
      const r=await fetch('/api/update',{headers:onOpen?{...headers,'X-Mayhem-Check':'open'}:headers,cache:'no-store'});
      if(r.ok && ticket===sequence){
        const state=await r.json();
        if(ticket===sequence)paint(state);
      }
    }catch{/* Offline checks leave the board available. */}
    finally{if(ticket===sequence)schedule();}
  }
  async function showDownload(response){
    const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending='';
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      const lines=(pending+value).split('\n');
      pending=lines.pop();
      for(const line of lines)paint(JSON.parse(line));
    }
  }
  async function act(command){
    if(posting)return;
    ++sequence;clearTimeout(timer);posting=true;paint(current);
    try{
      const r=await fetch('/api/update/'+command,{method:'POST',headers:{...headers,'X-Mayhem-Version':current.version,Accept:'application/x-ndjson'}});
      if(!r.ok && r.status!==409)throw Error('update');
      if(r.headers.get('content-type')?.startsWith('application/x-ndjson'))await showDownload(r);
      else paint(await r.json());
    }catch{
      if(current.phase!=='installing')paint({...current,phase:'error'});
    }finally{posting=false;install.disabled=later.disabled=false;schedule();}
  }
  install.onclick=()=>act('install');
  later.onclick=()=>act('later');
  window.addEventListener('online',()=>check(true));
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)check();});
  void check(true);
})();
