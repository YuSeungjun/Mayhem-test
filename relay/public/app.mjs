import {fromBase64Url, isSecret, newSecret, openChannel} from './channel.mjs';

const $ = id => document.getElementById(id);
const view = $('view'), loadout = $('loadout'), sheet = $('sheet'), toast = $('toast'), news = $('news'), linkLabel = $('link');
const escape = value => String(value ?? '').replace(/[&<>"']/g,c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const storage = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key,value) { try { localStorage.setItem(key,value); } catch { /* Private browsing keeps the key in the address only. */ } }
};
// The key stays in the address too, so a page added to the Home Screen keeps its connection.
const secretFrom = text => { const value = String(text ?? '').trim().split('#').pop(); return isSecret(value) ? value : null; };
const given = secretFrom(location.hash), saved = secretFrom(storage.get('mayhem-key'));
const retired = () => (storage.get('mayhem-old') ?? '').split(' ').filter(isSecret);
function keep(key) {
  const before = secretFrom(storage.get('mayhem-key'));
  storage.set('mayhem-old',[...new Set([...retired(),before])].filter(old => old && old !== key).slice(-5).join(' '));
  storage.set('mayhem-key',key);
  history.replaceState(null,'','#' + key);
}
// A Home Screen icon keeps the address it was made with, so the address may carry a key that a newer QR has replaced.
// Both keys are tried before settling on one.
let secret = given ?? saved, spare = given && saved && given !== saved ? saved : null;
if (secret && !spare) keep(secret);
function tryOther() {
  if (!spare) return false;
  if (secret === given) { secret = saved; spare = given; }
  else if (retired().includes(given)) { spare = null; keep(saved); return false; }
  // Not an old key, so it is a new QR whose PC is not ready yet.
  else { secret = given; spare = null; keep(given); }
  connect();
  return true;
}

// ---- Connection -------------------------------------------------------------------------------------------------
const phone = newSecret();
// The PC ignores numbers it has already seen from this page, so the count continues across connections.
let count = 0;
let line = null, state = null, deadline = null, span = 0, alertKey = null, failures = 0, retry = null, hiddenAt = 0, replaced = false;
const pending = new Map();

const ready = () => Boolean(line?.epoch && line.socket.readyState === WebSocket.OPEN);
// Seconds matter from the search until the game starts.
const urgent = () => ['searching','ready','loading','select'].includes(state?.state);

async function connect() {
  clearTimeout(retry);
  replaced = false;
  const old = line;
  line = null;
  old?.socket.close();
  if (!secret) return render();
  const channel = await openChannel(secret,'phone');
  if (line) return;
  const socket = new WebSocket(location.origin.replace(/^http/,'ws') + '/room/' + channel.room + '?role=phone');
  socket.binaryType = 'arraybuffer';
  const own = line = {socket,channel,pc:null,epoch:null,nonce:null,asked:0,last:0,heard:Date.now(),pinged:0,inbox:Promise.resolve(),outbox:Promise.resolve()};
  socket.onmessage = event => {
    own.heard = Date.now();
    own.inbox = own.inbox.then(() => line === own && receive(own,event.data)).catch(() => {});
  };
  socket.onclose = event => {
    if (line !== own) return;
    line = null;
    // 4001: a newer page took this place. Coming straight back would push that one out, and so on endlessly.
    if (event.code === 4001) { replaced = true; return render(); }
    retry = setTimeout(connect,Math.min(urgent() && failures < 30 ? 2500 : 15000,800 * 2 ** failures++));
    render();
  };
  render();
}

async function greet(own) {
  if (Date.now() - own.asked < 1000) return;
  own.asked = Date.now();
  own.nonce = newSecret();
  own.socket.send(await own.channel.seal({hello:own.nonce,phone}));
}

async function receive(own, data) {
  if (typeof data === 'string') {
    if (data === 'pong') return;
    own.pc = JSON.parse(data).pc;
    if (!own.pc) {
      if (tryOther()) return;
      own.epoch = null;
      own.asked = 0;
      if (state?.state !== 'playing') state = null;
    } else if (!own.epoch) await greet(own);
    return render();
  }
  const message = await own.channel.open(data);
  // Only a reply to this page's own greeting proves that the PC is answering now.
  const greeted = Boolean(own.nonce) && message.hello === own.nonce;
  if (greeted) { own.epoch = message.epoch; own.last = 0; own.nonce = null; failures = 0; if (spare) { spare = null; keep(secret); } }
  if (message.epoch !== own.epoch) return greet(own);
  if (message.n <= own.last) return;
  own.last = message.n;
  const before = state?.state, waiting = unanswered();
  state = message.state;
  alertKey = message.alertKey;
  if (greeted) {
    // Sent on a line that has died. The answer to a match and the alert setting go again, anything else is left to the player.
    for (const [key,entry] of [...pending]) {
      if (entry.own === own) continue;
      const answer = ['accept','decline'].includes(key);
      if (key === 'alerts' || answer && unanswered()) transmit(entry);
      else { settle(entry.n,null); if (!answer && state.state === before) say('연결이 끊겨서 다시 연결했어요. 바뀌지 않았으면 다시 눌러 주세요.'); }
    }
    resubscribe();
  }
  const left = state.endsAt ? state.endsAt - message.now : null;
  // The bar runs from the time left when this phase was first seen. A moved deadline is a new phase.
  if (left !== null && (deadline === null || Math.abs(Date.now() + left - deadline) > 1500)) span = left;
  deadline = left === null ? null : Date.now() + left;
  if (message.result?.phone === phone) settle(message.result.n,message.result.ok);
  // A notice about the previous screen must not cover the new one, least of all the accept button.
  if (state.state !== before) say('');
  if (state.state === 'ready' && before !== 'ready') navigator.vibrate?.([200,100,200]);
  if (!unanswered() && (waiting || before === undefined)) clearAlert();
  render();
}

const unanswered = () => state?.state === 'ready' && state.response === 'None';

function settle(n, ok) {
  for (const [key,entry] of pending) {
    if (entry.n !== n) continue;
    clearTimeout(entry.timer);
    clearTimeout(entry.check);
    pending.delete(key);
    entry.done(ok);
  }
}

// key identifies the pressed control, so it shows progress until the PC answers.
// Resolves to the PC's answer, or to null when there was none and the reason is already on screen.
async function send(key, command) {
  if (pending.has(key)) return null;
  if (!ready()) { say('PC와 연결되면 다시 눌러 주세요.'); return null; }
  const entry = {command};
  const answer = new Promise(done => { entry.done = done; });
  entry.timer = setTimeout(() => { settle(entry.n,null); say('PC에서 응답이 없어요. 연결을 확인해 주세요.'); render(); },7000);
  pending.set(key,entry);
  transmit(entry);
  render();
  return answer;
}

function transmit(entry) {
  const own = entry.own = line, n = entry.n = ++count, sent = Date.now();
  own.outbox = own.outbox.then(async () => {
    own.socket.send(await own.channel.seal({epoch:own.epoch,phone,n,command:entry.command}));
    own.socket.send('ping');
  }).catch(() => {});
  // The relay answers a ping at once. Silence means the signal was lost while the line still looked open.
  clearTimeout(entry.check);
  entry.check = setTimeout(() => { if (line === own && own.heard < sent) connect(); },2000);
}

async function act(key, command) {
  say('');
  if (await send(key,{session:state?.session,...command}) === false) say('롤 클라이언트가 바꾸지 못했어요. 잠시 뒤 다시 눌러 주세요.');
}

let sayTimer;
function say(text) {
  clearTimeout(sayTimer);
  toast.textContent = text;
  if (text) sayTimer = setTimeout(say,4000,'');
}

// Phones freeze background pages and their sockets, so coming back starts a fresh connection.
document.addEventListener('visibilitychange',() => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (!line || Date.now() - hiddenAt > 5000) { failures = 0; connect(); }
  keepAwake();
});
addEventListener('online',() => { failures = 0; connect(); });
addEventListener('hashchange',() => {
  const next = secretFrom(location.hash);
  if (next && next !== secret) pairWith(next);
});
setInterval(() => {
  const own = line;
  if (!own || document.hidden) return;
  const now = Date.now(), quiet = now - own.heard, [ask,dead] = urgent() ? [2000,5000] : [10000,20000];
  if (own.socket.readyState !== WebSocket.OPEN) { if (quiet > 5000) connect(); }
  else if (quiet > dead) connect();
  else if (quiet > ask && now - own.pinged > ask) { own.pinged = now; own.socket.send('ping'); }
},1000);
// Tapping the alert brings this page forward even when its line has died unnoticed.
navigator.serviceWorker?.addEventListener('message',() => { if (!line || Date.now() - line.heard > 3000) { failures = 0; connect(); } });

function pairWith(next) {
  secret = next;
  spare = null;
  state = null;
  keep(next);
  connect();
}

// iPhones keep the screen on only when asked during a tap. tapHelps turns false when even that is refused, as in power saving.
let lock = null, tapWanted = false, tapHelps = true;
async function keepAwake(event) {
  const wanted = !document.hidden && ['searching','ready','loading','select'].includes(state?.state) && ready();
  if (wanted && !lock) {
    const before = tapWanted;
    try {
      lock = {};
      lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release',() => { lock = null; });
      tapWanted = false;
    } catch (error) {
      lock = null;
      if (event) tapHelps = false;
      tapWanted = tapHelps && error.name === 'NotAllowedError';
    }
    if (tapWanted !== before) render();
  } else if (!wanted && lock?.release) lock.release();
}

document.addEventListener('pointerup',keepAwake);

// ---- Match alerts -----------------------------------------------------------------------------------------------
const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const installed = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const alertsPossible = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
// iPhones allow alerts only in a page opened from its Home Screen icon. Elsewhere the button explains how to get there.
const guided = apple && !installed;
// Other iPhone browsers and in-app pages add their own name to this text. Only Safari ends like this.
const safari = /Version\/\S+ (?:Mobile\/\S+ )?Safari\/\S+$/.test(navigator.userAgent);
let subscription = null, alertsBusy = false;

if ('serviceWorker' in navigator) {
  // An alert appears only once its pictures have loaded. The other one is already on this page, so both are kept on the phone.
  new Image().src = '/badge-96.png';
  navigator.serviceWorker.register('/sw.js').then(async registration => {
    subscription = await registration.pushManager?.getSubscription() ?? null;
    resubscribe();
    render();
  }).catch(() => {});
}
const sameKey = existing => {
  const current = existing.options?.applicationServerKey;
  return !current || !alertKey || String(new Uint8Array(current)) === String(fromBase64Url(alertKey));
};
// The PC may have been offline when alerts were turned on, so a connected phone repeats its subscription.
function resubscribe() {
  if (subscription && !alertsBusy && ready() && sameKey(subscription) && Notification.permission === 'granted') void send('alerts',{type:'alerts',on:true,subscription:subscription.toJSON()});
}
// The notification stays on the lock screen until someone removes it.
async function clearAlert() {
  try { for (const shown of await (await navigator.serviceWorker.getRegistration()).getNotifications()) shown.close(); } catch { /* There is none to remove. */ }
}
// A reconnected phone may still be repeating its subscription, and a second request under the same name would be dropped.
const alertsWait = () => alertsBusy || pending.has('alerts');
async function setAlerts(on) {
  if (alertsWait()) return;
  if (!ready()) return say('PC와 연결되면 다시 눌러 주세요.');
  alertsBusy = true;
  say('');
  render();
  try {
    if (on) {
      if (await Notification.requestPermission() !== 'granted') return;
      const registration = await navigator.serviceWorker.ready;
      let next = await registration.pushManager.getSubscription();
      if (next && !sameKey(next)) { await next.unsubscribe(); next = null; }
      next ??= await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:fromBase64Url(alertKey)});
      if (!await send('alerts',{type:'alerts',on:true,subscription:next.toJSON()})) throw Error('alerts');
      subscription = next;
      say('매칭 알림을 켰어요.');
    } else {
      await send('alerts',{type:'alerts',on:false,subscription:subscription.toJSON()});
      await subscription.unsubscribe();
      subscription = null;
      say('매칭 알림을 껐어요.');
    }
  } catch { say('알림 설정을 바꾸지 못했어요. 다시 눌러 주세요.'); }
  finally { alertsBusy = false; render(); }
}
const row = (name,title,detail,button = '') => '<section class="row ' + name + '"><div><h2>' + title + '</h2>' + (detail && '<p class="hint">' + detail + '</p>') + '</div>' + button + '</section>';
function alertsPanel() {
  const panel = (...parts) => row('alerts',...parts);
  const button = (action,label,off = false) => '<button type="button" class="button' + (action === 'alerts-off' ? '' : ' main') + '" data-key="alerts" data-do="' + action + '"' + (off ? ' disabled' : '') + '>' + label + '</button>';
  if (guided) return panel('잠금화면 알림','화면을 꺼 두어도 알려 줘요.',button('alerts-guide','알림 켜기'));
  if (!alertsPossible) return panel('잠금화면 알림',apple ? 'iOS 16.4 이상에서 받을 수 있어요. 아이폰을 업데이트해 주세요.' : '이 브라우저에서는 받을 수 없어요. 이 화면을 켜 두세요.');
  if (Notification.permission === 'denied') return panel('알림이 막혀 있어요',installed ? '핸드폰 설정의 알림에서 이 앱을 허용하고 다시 여세요.' : '브라우저의 사이트 설정에서 알림을 허용하고 다시 여세요.');
  // Turning alerts on or off needs the PC, which holds the key and the list of phones.
  if (subscription && sameKey(subscription)) return panel('매칭 알림 켜짐','',ready() ? button('alerts-off','알림 끄기',alertsWait()) : '');
  return panel('잠금화면 알림',ready() ? '화면을 꺼 두어도 알려 줘요.' : state?.state === 'playing' ? '게임이 끝나면 켤 수 있어요.' : 'PC와 연결되면 켤 수 있어요.',button('alerts-on','알림 켜기',alertsWait() || !ready()));
}
// copied: null before the button is pressed, false when the browser refused. Then the address is shown to copy by hand.
let copied = null;
const pageAddress = () => location.origin + '/#' + secret;
function guideView() {
  const steps = safari ? ['아래에서 연결 주소를 복사하세요.','공유 버튼을 누르고 <b>홈 화면에 추가</b>를 고르세요. 공유 버튼이 안 보이면 오른쪽 아래 점 세 개(⋯) 안에 있어요.',
    '홈 화면에 생긴 <b>짭줴줴야</b> 아이콘으로 열고 <b>알림 켜기</b>를 누르세요. 연결 주소를 물으면 붙여넣거나 PC 화면의 QR을 찍으세요.'] :
    ['아래에서 연결 주소를 복사하세요.','<b>Safari</b>를 열고 주소창에 붙여넣으세요.','Safari 화면에서 <b>알림 켜기</b>를 누르고 이어서 따라 하세요.'];
  return sheetHead('아이폰에서 알림 켜기') +
    '<p class="hint">아이폰은 홈 화면에 추가한 아이콘에서만 알림을 켤 수 있어요.</p><ol class="steps">' + steps.map(step => '<li>' + step + '</li>').join('') + '</ol>' +
    (copied === false ? '<label for="address">복사하지 못했어요. 아래 주소를 길게 눌러 복사하세요.</label><input id="address" readonly value="' + escape(pageAddress()) + '">' :
      '<button type="button" class="button main" data-key="copy" data-do="copy">' + (copied ? '복사했어요' : '연결 주소 복사') + '</button>');
}

// ---- Scanning the PC's QR ---------------------------------------------------------------------------------------
// iPhones never hand a scanned address to a Home Screen icon, so the page reads the QR itself. The picture stays on the phone.
const canScan = Boolean(navigator.mediaDevices?.getUserMedia);
// The three squares sit where the corner squares of the PC's QR fall when it fills 72% of the picture.
const marks = '<svg class="marks" viewBox="0 0 100 100" aria-hidden="true">' + [[14,14],[72.4,14],[14,72.4]].map(([x,y]) =>
  '<rect x="' + x + '" y="' + y + '" width="13.6" height="13.6"/><rect class="core" x="' + (x + 3.9) + '" y="' + (y + 3.9) + '" width="5.8" height="5.8"/>').join('') + '</svg>';
const scanIcon = '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="M2 2h6v6H2zM12 2h6v6h-6zM2 12h6v6H2z"/><path class="core" d="M14 14h3v3h-3z"/></svg>';
let scanning = null;
// Some iPhones show only black in the page's camera. A photo is taken by the phone's own camera instead.
function scanView() {
  return sheetHead('QR 찍기') + '<div class="finder"><video playsinline muted></video>' + marks + '</div><p class="note" role="status"></p>' +
    '<label class="button photo">사진으로 찍기<input type="file" accept="image/*" capture="environment"></label>';
}
function note(text) {
  const line = sheet.querySelector('.note');
  if (line && line.textContent !== text) line.textContent = text;
}
function stopCamera() {
  const own = scanning;
  scanning = null;
  clearTimeout(own?.next);
  clearTimeout(own?.slow);
  for (const track of own?.stream?.getTracks() ?? []) track.stop();
}
async function startCamera() {
  stopCamera();
  const own = scanning = {}, video = sheet.querySelector('video'), reader = import('/qr-read.mjs').catch(() => null);
  note('카메라를 켜는 중…');
  own.slow = setTimeout(() => note('화면이 검거나 잘 안 읽히면 사진으로 찍어 보세요.'),8000);
  try {
    const stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment',width:{ideal:1280},height:{ideal:720}}});
    // Closed while the phone was still asking for permission.
    if (scanning !== own) { for (const track of stream.getTracks()) track.stop(); return; }
    own.stream = stream;
    video.srcObject = stream;
    await video.play();
  } catch (error) {
    if (scanning !== own) return;
    stopCamera();
    return note(error.name === 'NotAllowedError' ? '카메라를 쓸 수 없게 되어 있어요. 사진으로 찍거나, 핸드폰 설정에서 카메라를 허용하고 다시 여세요.' : '카메라를 켜지 못했어요. 사진으로 찍어 주세요.');
  }
  const read = (await reader)?.readQr;
  if (scanning !== own) return;
  if (!read) { stopCamera(); return note('인터넷 연결을 확인하고 다시 눌러 주세요.'); }
  note('PC의 핸드폰 연결 창에 나온 QR을\n네모 세 개에 맞추세요.');
  const canvas = document.createElement('canvas');
  const look = () => {
    if (scanning !== own) return;
    const side = Math.min(video.videoWidth,video.videoHeight);
    if (side && scanned(pixels(canvas,read,video,(video.videoWidth - side) / 2,(video.videoHeight - side) / 2,side,side,720),canvas)) return;
    own.next = setTimeout(look,120);
  };
  look();
}
// Returns the text of the QR in the given part of a picture, or null when there is none.
function pixels(canvas, read, source, x, y, width, height, most, effort) {
  const scale = Math.min(1,most / Math.max(width,height)), brush = canvas.getContext('2d',{willReadFrequently:true});
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  brush.drawImage(source,x,y,width,height,0,0,canvas.width,canvas.height);
  try { return read(brush.getImageData(0,0,canvas.width,canvas.height),effort); } catch { return null; }
}
function scanned(text, canvas) {
  if (text === null) return false;
  const next = text.startsWith(location.origin + '/#') ? secretFrom(text) : null;
  if (!next) { note('짭줴줴야 QR이 아니에요.\nPC의 핸드폰 연결 창에 나온 QR을 찍으세요.'); return false; }
  // The camera goes off first, because iPhones lose it when the address changes. The picture just read stays in its place.
  stopCamera();
  const finder = sheet.querySelector('.finder');
  finder.querySelector('video').replaceWith(canvas);
  finder.dataset.found = '';
  note('QR을 읽었어요.');
  navigator.vibrate?.(60);
  setTimeout(() => { if (finder.isConnected && shows === 'scan') sheet.close(); },600);
  pairWith(next);
  return true;
}
async function readPhoto(file) {
  stopCamera();
  note('사진을 읽는 중…');
  const read = (await import('/qr-read.mjs').catch(() => null))?.readQr;
  if (!read) return note('인터넷 연결을 확인하고 다시 눌러 주세요.');
  let text = null;
  const canvas = document.createElement('canvas');
  try {
    const picture = await createImageBitmap(file);
    text = pixels(canvas,read,picture,0,0,picture.width,picture.height,1600,{effort:Infinity,timeLimit:3000});
  } catch { /* Not a picture this browser can open. */ }
  if (text === null) note('사진에서 QR을 찾지 못했어요.\nQR이 크고 또렷하게 나오게 다시 찍어 주세요.');
  else scanned(text,canvas);
}
sheet.addEventListener('close',stopCamera);
document.addEventListener('visibilitychange',() => {
  if (document.hidden) stopCamera();
  else if (sheet.open && shows === 'scan' && !sheet.querySelector('[data-found]')) void startCamera();
});
document.addEventListener('change',event => { if (event.target.type === 'file' && event.target.files[0]) { void readPhoto(event.target.files[0]); event.target.value = ''; } });
document.addEventListener('cancel',event => { if (event.target.type === 'file' && sheet.open) void startCamera(); },true);

// ---- Screens ----------------------------------------------------------------------------------------------------
const portrait = champion => '<span class="portrait" aria-hidden="true">' + escape(champion.name[0]) + (champion.image ? '<img src="' + escape(champion.image) + '" alt="">' : '') + '</span>';
// Gold marks the best rank among the champions this player could end up with.
const tier = (champion,best) => champion.tier ? '<span class="tier"' + (best ? ' data-best' : '') + '><b>' + champion.tier + '</b>티어</span>' : '<span class="tier none">집계 전</span>';
const rank = champion => champion.rank ? '<span class="rank">' + champion.rank + '위</span>' : '';
const standing = (champion,best) => '<span class="standing">' + tier(champion,best) + ' ' + rank(champion) + '</span>';
const bestOf = champions => champions.reduce((best,c) => c?.rank && !(best?.rank <= c.rank) ? c : best,null)?.id;
const busy = key => pending.has(key) ? ' aria-busy="true"' : '';
const message = (title,...rest) => '<section class="message"><h1>' + title + '</h1>' + rest.join('') + '</section>';
const championButton = (champion,best,chosen) => '<li><button type="button" class="champion" data-key="champion-' + champion.id + '" data-champion="' + champion.id + '"' +
  (chosen === undefined ? '' : ' aria-pressed="' + chosen + '"') + busy('champion-' + champion.id) + '>' + portrait(champion) + '<strong>' + escape(champion.name) + '</strong>' +
  '<span class="facts">' + rank(champion) + (chosen ? '<span class="mine">내 픽</span>' : '') + '</span>' + tier(champion,best) + '</button></li>';

const answerButton = (swap,answer,label,main) => '<button type="button" class="button' + (main ? ' main' : '') + '" data-key="swap-' + swap.id + '-' + answer + '" data-swap="' + swap.id + '" data-answer="' + answer + '"' +
  busy('swap-' + swap.id + '-' + answer) + ' aria-label="' + escape(swap.champion.name) + ' ' + label + '">' + label + '</button>';
function trade(swap) {
  const answers = {AVAILABLE:() => answerButton(swap,'request','교환 요청'),SENT:() => answerButton(swap,'cancel','요청 취소'),
    RECEIVED:() => answerButton(swap,'decline','거절') + answerButton(swap,'accept','수락',true),BUSY:() => '<span class="hint">다른 교환 중</span>'}[swap.state]();
  const note = {SENT:'답을 기다리는 중',RECEIVED:'교환을 요청했어요'}[swap.state];
  return '<li>' + portrait(swap.champion) + '<div><strong>' + escape(swap.champion.name) + '</strong>' + (note ? '<span class="hint">' + note + '</span>' : standing(swap.champion)) + '</div><div class="answers">' + answers + '</div></li>';
}
// A teammate waiting for an answer is shown next to the thumb, where it cannot push the champions around.
const incoming = () => state.swaps.find(swap => swap.state === 'RECEIVED');

function selectView() {
  const {champion, cards, bench} = state, swaps = state.swaps.filter(swap => swap !== incoming());
  const title = cards.length ? '챔피언 고르기' : champion ? '벤치에서 바꾸기' : '챔피언 배정 중';
  const hint = cards.length ? '' : bench.length ? '누르면 내 챔피언과 바꿔요.' : champion ? '지금은 벤치에 챔피언이 없어요.' : '받은 챔피언이 곧 여기에 나와요.';
  const best = bestOf([champion,...cards,...bench]);
  return '<section class="group"><div class="heading"><h1>' + title + '</h1><span class="clock" role="timer" aria-label="남은 시간"></span></div><div class="time" aria-hidden="true"></div>' +
    (hint && '<p class="hint">' + hint + '</p>') +
    (cards.length ? '<ul role="list" class="cards" data-count="' + cards.length + '">' + cards.map(c => championButton(c,c.id === best,c.id === champion?.id)).join('') + '</ul>' : '') +
    (bench.length ? '<ul role="list" class="bench">' + bench.map(c => championButton(c,c.id === best)).join('') + '</ul>' : '') + '</section>' +
    (swaps.length ? '<section class="group"><h2>팀원과 교환</h2><ul role="list" class="trades">' + swaps.map(trade).join('') + '</ul></section>' : '');
}

// Waiting for a match, finding one and accepting it all happen around one ring, like the ready check in the League client.
const status = (ring,title,detail = '',buttons = '') => '<section class="status" data-ring="' + ring + '"><div class="ring" aria-hidden="true"><svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="57"/><circle class="arc" cx="60" cy="60" r="57" pathLength="100"/></svg>' +
  (ring === 'done' ? '<svg class="tick" viewBox="0 0 48 48"><path d="m10 25 10 10 19-22"/></svg>' : '<img src="/icon-192.png" alt="">') + '</div><h1>' + title + '</h1>' + (detail && '<p>' + detail + '</p>') + '</section>' + buttons;

const pairing = (title,detail,label) => (canScan ? row('scan',title,detail,'<button type="button" class="button main" data-key="scan" data-do="scan">' + scanIcon + 'QR 찍기</button>') : '') +
  '<form id="pair"><label for="code">' + label + '</label><div><input id="code" name="code" autocomplete="off" autocapitalize="off" spellcheck="false" required>' +
  '<button class="button' + (canScan ? '' : ' main') + '">연결</button></div></form>';

function screen() {
  if (!secret) {
    return message('PC와 연결하세요','<ol><li>PC에서 짭줴줴야를 열고 <b>핸드폰 연결</b>을 켜세요.</li><li>' + (canScan ? '화면에 나온 QR을 아래 <b>QR 찍기</b>로 찍으세요.' : '화면에 나온 QR을 핸드폰 카메라로 찍으세요.') + '</li></ol>') +
      pairing('PC 화면의 QR로 연결','','연결 주소가 있다면');
  }
  if (replaced) {
    return message('다른 화면에서 쓰고 있어요','<p>핸드폰 화면은 한 번에 3개까지 연결돼요. 나중에 연 화면이 먼저예요.</p>',
      '<button type="button" class="button main" data-do="reconnect">여기서 다시 연결</button>');
  }
  const phase = state?.state;
  if (phase === 'playing') return status('rest','게임 중이에요','게임이 끝나면 PC와 다시 연결돼요.') + alertsPanel();
  if (!line || line.pc === null) return status('search','연결하는 중…');
  if (!line.pc) {
    return message('PC를 기다리고 있어요','<p>아래를 확인해 주세요. 준비되면 자동으로 연결돼요.</p>',
      '<ul><li>PC가 켜져 있고 절전 상태가 아닌지</li><li>롤과 짭줴줴야가 실행 중인지</li><li>PC에서 핸드폰 연결이 켜져 있는지</li></ul>',
      '<p>게임 중에는 연결을 쉬어요.' + (canScan ? '' : ' PC에서 새 QR을 만들었다면 다시 찍어 주세요.') + '</p>') +
      pairing('새 QR을 만들었다면','찍으면 바로 연결돼요.','새 연결 주소가 있다면') + alertsPanel();
  }
  if (!line.epoch || !state) return status('search','연결하는 중…');
  if (phase === 'ready') {
    if (state.response === 'Declined') return status('rest','거절했어요');
    if (state.response === 'Accepted') return status('done','수락했어요','다른 플레이어를 기다리고 있어요.');
    return status('found','매칭이 잡혔어요','','<div class="decide"><button type="button" class="button" data-key="decline" data-do="decline"' + busy('decline') + '>거절</button>' +
      '<button type="button" class="button main" data-key="accept" data-do="accept"' + busy('accept') + '>수락</button></div>');
  }
  if (phase === 'select') return selectView();
  if (phase === 'searching') return status('search','매칭을 찾고 있어요',tapWanted ? '화면을 한 번 누르면 꺼지지 않게 해 둘게요.' : '잡히면 여기서 바로 수락할 수 있어요.') + alertsPanel();
  if (phase === 'idle') return status('rest','PC에서 매칭을 시작하세요','매칭이 잡히면 여기서 수락할 수 있어요.') + alertsPanel();
  if (phase === 'other') return status('rest','아수라장에서만 쓸 수 있어요','아수라장 매칭을 시작하면 이 화면이 바뀌어요.') + alertsPanel();
  return status('search',phase === 'loading' ? '선택창을 불러오는 중…' : '연결하는 중…');
}

const spellOf = id => state.choices.find(spell => spell.id === id);
const spellImage = spell => spell ? '<img src="' + escape(spell.image) + '" alt="">' : '';
function loadoutBar() {
  const {champion, spells, cards, bench} = state, request = incoming();
  const mine = !champion ? '<span class="portrait" aria-hidden="true">?</span><div class="hint">아직 고르지 않았어요</div>' :
    portrait(champion) + '<div><strong>' + escape(champion.name) + '</strong>' + standing(champion,champion.id === bestOf([champion,...cards,...bench])) + '</div>' + ['D','F'].map((key,i) =>
      '<button type="button" class="slot" data-key="slot-' + key + '" data-slot="' + i + '" aria-haspopup="dialog" aria-label="' + key + ' 스펠 바꾸기, 지금은 ' + escape(spellOf(spells[i])?.name ?? '알 수 없음') + '"' + busy('spells') + '>' +
      spellImage(spellOf(spells[i])) + '<b aria-hidden="true">' + key + '</b></button>').join('');
  return (request ? '<div class="request"><p>교환 요청을 받았어요</p>' + portrait(request.champion) + '<div><strong>' + escape(request.champion.name) + '</strong>' + standing(request.champion) + '</div><div class="answers">' +
    answerButton(request,'decline','거절') + answerButton(request,'accept','수락',true) + '</div></div>' : '') + '<div class="mine-bar">' + mine + '</div>';
}
let slot = 0;
function spellView() {
  const {spells, choices, pairs} = state;
  return sheetHead('스펠 바꾸기') +
    (pairs.length ? '<section class="pairs"><h3>' + escape(state.champion.name) + ' 추천 조합</h3>' + pairs.map(pair => '<button type="button" class="pair" data-pair="' + pair.join() + '" aria-pressed="' + (pair.join() === spells.join()) + '">' + pair.map(id => spellImage(spellOf(id))).join('') +
      '<span>' + pair.map((id,i) => 'DF'[i] + ' ' + escape(spellOf(id)?.name)).join(', ') + '</span>' + (pair.join() === spells.join() ? '<span class="mine">사용 중</span>' : '') + '</button>').join('') + '</section>' : '') +
    '<section><h3>하나씩 고르기</h3><div class="keys" role="group" aria-label="바꿀 자리">' + ['D','F'].map((key,i) => '<button type="button" data-key="tab-' + key + '" data-tab="' + i + '" aria-pressed="' + (slot === i) + '"><b>' + key + '</b>' + escape(spellOf(spells[i])?.name ?? '') + '</button>').join('') + '</div>' +
    '<ul role="list" class="spells">' + choices.map(spell => '<li><button type="button" class="spell" data-key="spell-' + spell.id + '" data-spell="' + spell.id + '" aria-pressed="' + (spells[slot] === spell.id) + '">' + spellImage(spell) + escape(spell.name) + '</button></li>').join('') + '</ul></section>';
}

// The sheet at the bottom shows one of these at a time.
const sheets = {spells:spellView,guide:guideView,scan:scanView};
let shows = 'spells';
const sheetHead = title => '<div class="sheet-head"><h2 id="sheet-title">' + title + '</h2><button type="button" data-do="close">닫기</button></div>';
function openSheet(kind) {
  shows = kind;
  drawn.delete(sheet);
  draw(sheet,sheets[kind]());
  sheet.showModal();
}

// Replacing only what changed keeps images and focus steady while updates arrive.
const drawn = new WeakMap();
function draw(host, html) {
  if (drawn.get(host) === html) return;
  const focused = host.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  drawn.set(host,html);
  host.innerHTML = html;
  if (focused) host.querySelector('[data-key="' + CSS.escape(focused) + '"]')?.focus({preventScroll:true});
}
function render() {
  const connected = ready() && line.pc > 0;
  linkLabel.dataset.state = connected ? 'on' : 'waiting';
  const label = connected ? 'PC 연결됨' : secret ? 'PC 연결 대기' : '연결 전';
  if (linkLabel.textContent !== label) linkLabel.textContent = label;
  draw(view,screen());
  const title = view.querySelector('h1').textContent;
  if (news.textContent !== title) news.textContent = title;
  const selecting = connected && state?.state === 'select', equipped = selecting && state.champion;
  loadout.hidden = !selecting;
  if (selecting) draw(loadout,loadoutBar());
  // The guide and the camera step aside for a found match.
  if (sheet.open) { if (shows === 'spells' ? equipped : !['ready','loading','select'].includes(state?.state)) draw(sheet,sheets[shows]()); else sheet.close(); }
  document.title = state?.state === 'ready' && state.response === 'None' ? '매칭이 잡혔어요' : '짭줴줴야 리모컨';
  tickClock();
  keepAwake();
}
const calm = matchMedia('(prefers-reduced-motion: reduce)');
function tickClock() {
  const clock = view.querySelector('.clock');
  if (!clock) return;
  const seconds = deadline === null ? null : Math.max(0,Math.ceil((deadline - Date.now()) / 1000));
  const html = seconds === null ? '' : seconds + '<small>초</small>';
  if (clock.innerHTML !== html) clock.innerHTML = html;
  clock.toggleAttribute('data-late',seconds !== null && seconds <= 5);
  const time = view.querySelector('.time');
  time.hidden = seconds === null;
  time.style.setProperty('--left',Math.min(1,Math.max(0,(calm.matches ? seconds * 1000 : deadline - Date.now()) / span)));
}
setInterval(tickClock,250);

function setSpells(pair) {
  sheet.close();
  if (pair.join() !== state.spells.join()) void act('spells',{type:'spells',champion:state.champion.id,spells:pair});
}
document.addEventListener('click',async event => {
  // The phone's own camera cannot open while this page holds it.
  if (event.target.type === 'file') return stopCamera();
  if (event.target === sheet) {
    // Only the darkened area outside closes it, not the gaps between its own buttons.
    const box = sheet.getBoundingClientRect();
    if (event.clientY < box.top || event.clientY > box.bottom || event.clientX < box.left || event.clientX > box.right) sheet.close();
    return;
  }
  const button = event.target.closest('button');
  if (!button || button.getAttribute('aria-busy') === 'true') return;
  const {do:action, champion, swap, answer, slot:chosen, tab, spell, pair} = button.dataset;
  if (action === 'accept' || action === 'decline') return act(action,{type:action});
  if (action === 'close') return sheet.close();
  if (action === 'alerts-on' || action === 'alerts-off') return setAlerts(action === 'alerts-on');
  if (action === 'alerts-guide') { copied = null; return openSheet('guide'); }
  if (action === 'scan') { openSheet('scan'); return startCamera(); }
  if (action === 'reconnect') return connect();
  if (action === 'copy') {
    try { await navigator.clipboard.writeText(pageAddress()); copied = true; } catch { copied = false; }
    return render();
  }
  if (champion) return Number(champion) === state.champion?.id && !state.open ? undefined : act(button.dataset.key,{type:'champion',id:Number(champion)});
  if (swap) return act(button.dataset.key,{type:'swap',id:Number(swap),champion:state.swaps.find(other => other.id === Number(swap))?.champion.id,answer});
  if (chosen) { slot = Number(chosen); return openSheet('spells'); }
  if (tab) { slot = Number(tab); return draw(sheet,spellView()); }
  if (pair) return setSpells(pair.split(',').map(Number));
  if (spell) {
    const next = [...state.spells], id = Number(spell);
    // Choosing the spell on the other key trades places with it.
    if (next[1 - slot] === id) next[1 - slot] = next[slot];
    next[slot] = id;
    setSpells(next);
  }
});
document.addEventListener('submit',event => {
  event.preventDefault();
  const next = secretFrom(new FormData(event.target).get('code'));
  if (next) pairWith(next); else say('연결 주소가 맞지 않아요. 전체를 복사했는지 확인해 주세요.');
});
document.addEventListener('error',event => { if (event.target instanceof HTMLImageElement) event.target.hidden = true; },true);

render();
connect();
