import path from 'node:path';
import {readFile, rename, writeFile} from 'node:fs/promises';
import {isSecret, newSecret, openChannel} from './relay/public/channel.mjs';
import {qrImage} from './qr.mjs';
import {spellSlots} from './spell-setup.mjs';
import {createPushKeys, sendPush, validSubscription} from './webpush.mjs';

// Where relay/ is deployed. MAYHEM_RELAY points a development copy at a local relay.
export const relayOrigin = process.env.MAYHEM_RELAY || 'https://mayhem-remote.jjapjwe.workers.dev';
const maxPhones = 3;

// Turns client data into what the phone draws. Teammates appear only as the champion they hold.
export function phoneState(draft, {catalog = [], choices = [], pairs = [], flashKey = 'F'} = {}) {
  if (draft.state !== 'select') return draft;
  const champion = id => {
    const entry = catalog.find(row => row.champion_id === id);
    return {id, name:entry?.name ?? '챔피언 ' + id, image:entry?.image_url ?? null, tier:entry?.tier > 0 ? entry.tier : null, rank:entry?.rank > 0 ? entry.rank : null};
  };
  const {state, session, endsAt, spells} = draft;
  // open: the pick is not locked yet, so the champion may only be highlighted on the PC.
  return {state, session, endsAt, spells, choices, open:draft.action !== null,
    champion:draft.champion && champion(draft.champion), cards:draft.cards.map(champion), bench:draft.bench.map(champion),
    swaps:draft.swaps.map(swap => ({...swap,champion:champion(swap.champion)})),
    pairs:pairs.map(pair => spellSlots(pair,flashKey)?.map(spell => spell.id)).filter(Boolean).slice(0,3)};
}

export async function createRemote({directory, readDraft, command, describe, relay = relayOrigin, Socket = WebSocket, push = sendPush, now = Date.now}) {
  const file = path.join(directory,'remote.json');
  let settings = {enabled:false,secret:null,push:null,phones:[]};
  try {
    const saved = JSON.parse(await readFile(file,'utf8'));
    if (isSecret(saved.secret) && saved.push?.publicKey && saved.push.privateKey) {
      settings = {enabled:saved.enabled === true,secret:saved.secret,push:saved.push,
        phones:Array.isArray(saved.phones) ? saved.phones.filter(validSubscription) : []};
    }
  } catch { /* The phone connection has not been set up yet. */ }

  let channel = settings.secret && await openChannel(settings.secret,'pc');
  let link = null, revision = 0, reads = 0, applied = 0, misses = 0, busy = false, failures = 0, retryAt = 0, alerted = false, current = {state:'offline'};
  let writes = Promise.resolve(), changes = Promise.resolve();

  function save() {
    const writing = writes.then(async () => {
      await writeFile(file + '.tmp',JSON.stringify(settings));
      await rename(file + '.tmp',file);
    });
    writes = writing.catch(() => {});
    return writing;
  }

  function status() {
    if (!relay) return {available:false,enabled:false,phones:0};
    const address = settings.enabled ? relay + '/#' + settings.secret : null;
    return {available:true,enabled:settings.enabled,linked:Boolean(link?.open),phones:link?.phones ?? 0,alerts:settings.phones.length,
      client:current.state,address,qr:address && qrImage(address)};
  }
  const summary = () => ({available:Boolean(relay),enabled:Boolean(relay) && settings.enabled,phones:link?.phones ?? 0});

  function disconnect() {
    const old = link;
    link = null;
    old?.socket.close(1000);
  }

  function connect() {
    if (link || now() < retryAt) return;
    const socket = new Socket(relay.replace(/^http/,'ws') + '/room/' + channel.room + '?role=pc');
    socket.binaryType = 'arraybuffer';
    // A new epoch per connection makes commands recorded from an earlier connection useless.
    const own = link = {socket,channel,epoch:newSecret(),open:false,openedAt:0,heard:now(),pinged:now(),phones:0,sequence:0,sent:null,
      counters:new Map(),inbox:Promise.resolve(),outbox:Promise.resolve()};
    socket.addEventListener('open',() => { own.open = true; own.openedAt = own.heard = now(); });
    socket.addEventListener('message',event => {
      own.heard = now();
      own.inbox = own.inbox.then(() => link === own && receive(own,event.data)).catch(() => {});
    });
    socket.addEventListener('close',event => {
      failures = own.open && now() - own.openedAt > 15000 ? 0 : failures + 1;
      if (link !== own) return;
      link = null;
      // 4001: another PC holds this key. Coming straight back would make the two replace each other endlessly.
      retryAt = now() + (event.code === 4001 ? 600000 : Math.min(30000,1000 * 2 ** failures) * (0.5 + Math.random() / 2));
    });
    socket.addEventListener('error',() => {});
  }

  function transmit(own, message) {
    own.outbox = own.outbox.then(async () => {
      const packet = await own.channel.seal({epoch:own.epoch,n:++own.sequence,now:now(),...message});
      if (own.socket.readyState === 1) own.socket.send(packet);
    }).catch(() => {});
    return own.outbox;
  }

  // The remaining time drifts by a few milliseconds per read, which must not count as a change.
  function changed(before, after) {
    if (!before) return true;
    const {endsAt:a,...first} = before, {endsAt:b,...second} = after;
    return Math.abs((a ?? 0) - (b ?? 0)) > 1500 || JSON.stringify(first) !== JSON.stringify(second);
  }
  function publish(own, extra) {
    if (!own?.open || !own.phones || (!extra && !changed(own.sent,current))) return;
    own.sent = current;
    return transmit(own,{state:current,alertKey:settings.push.publicKey,...extra});
  }

  async function receive(own, data) {
    if (typeof data === 'string') {
      if (data === 'pong') return;
      const phones = JSON.parse(data).phones;
      if (Number.isInteger(phones)) {
        own.phones = phones;
        own.sent = null;
        publish(own);
      }
      return;
    }
    const message = await own.channel.open(data);
    if (typeof message.hello === 'string') return publish(own,{hello:message.hello.slice(0,40)});
    const {epoch, phone, n} = message;
    if (epoch !== own.epoch || !isSecret(phone) || !Number.isInteger(n) || n <= (own.counters.get(phone) ?? 0)) return;
    own.counters.delete(phone);
    own.counters.set(phone,n);
    if (own.counters.size > 20) own.counters.delete(own.counters.keys().next().value);
    let ok = true;
    try { await run(message.command); } catch { ok = false; }
    if (link !== own) return;
    await refresh();
    return publish(own,{result:{phone,n,ok}});
  }

  async function run(request) {
    if (request?.type === 'alerts') {
      const {subscription} = request;
      if (!validSubscription(subscription)) throw Error('Unknown push service');
      const {endpoint, keys:{p256dh, auth}} = subscription;
      const others = settings.phones.filter(phone => phone.endpoint !== endpoint);
      settings.phones = request.on ? [...others,{endpoint,keys:{p256dh,auth}}].slice(-maxPhones) : others;
      return save();
    }
    return command(request);
  }

  function alertPhones() {
    const {push:keys, secret} = settings;
    for (const phone of settings.phones) {
      push(phone,{type:'ready'},keys,{contact:relay,ttl:15}).then(active => {
        if (active || settings.secret !== secret) return;
        settings.phones = settings.phones.filter(other => other.endpoint !== phone.endpoint);
        return save();
      }).catch(error => console.error('alert',error.message));
    }
  }

  async function refresh() {
    const version = revision, read = ++reads;
    let draft = await readDraft().catch(() => null);
    // A command reads again on its own, so an older read may finish last.
    if (version !== revision || read < applied) return;
    applied = read;
    // One slow answer from the client says nothing about the match. The last state stays until three in a row fail.
    misses = draft ? 0 : misses + 1;
    if (!draft && misses < 3) return;
    draft ??= {state:'offline'};
    if (draft.state !== 'ready') alerted = false;
    else if (!alerted && draft.response === 'None') { alerted = true; alertPhones(); }
    current = describe(draft);
  }

  async function tick() {
    if (!relay || !settings.enabled || busy) return;
    busy = true;
    try {
      await refresh();
      if (!settings.enabled) return;
      // Nothing can be changed from the phone during a game, so the connection rests until it ends.
      const resting = ['offline','playing'].includes(current.state);
      if (!resting) connect();
      const own = link;
      if (own) {
        await publish(own);
        if (now() - own.heard > 90000) disconnect();
        else if (own.open && now() - own.pinged > 45000) { own.pinged = now(); own.socket.send('ping'); }
      }
      if (resting) disconnect();
    } catch (error) {
      console.error('remote',error.message);
    } finally { busy = false; }
  }

  // renew replaces the key, so phones paired with the old QR code lose access.
  function configure(enabled, renew = false) {
    const change = changes.then(async () => {
      if (!relay) throw Error('Relay is not configured');
      const next = {...settings,enabled};
      if (enabled && (renew || !next.secret)) Object.assign(next,{secret:newSecret(),push:createPushKeys(),phones:[]});
      const replaced = next.secret !== settings.secret;
      const opened = replaced ? await openChannel(next.secret,'pc') : channel;
      ++revision;
      settings = next;
      channel = opened;
      if (replaced || !enabled) disconnect();
      failures = retryAt = 0;
      await save();
      return status();
    });
    changes = change.catch(() => {});
    return change;
  }

  return {status, summary, tick, configure, stop:disconnect};
}
