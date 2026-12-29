import {createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign} from 'node:crypto';

// Web Push straight from this PC to the phone maker's push service (RFC 8291 and RFC 8292).
const base64Url = value => Buffer.from(value).toString('base64url');
const services = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)notify\.windows\.com$/];

export function validSubscription(value) {
  try {
    const url = new URL(value.endpoint);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && value.endpoint.length < 1024 &&
      services.some(host => host.test(url.hostname)) &&
      Buffer.from(value.keys.p256dh,'base64url').length === 65 && Buffer.from(value.keys.auth,'base64url').length === 16;
  } catch { return false; }
}

export function createPushKeys() {
  const {privateKey} = generateKeyPairSync('ec',{namedCurve:'P-256'});
  const jwk = privateKey.export({format:'jwk'});
  const publicKey = Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x,'base64url'),Buffer.from(jwk.y,'base64url')]);
  return {publicKey:base64Url(publicKey),privateKey:jwk};
}

export function encryptPush(text, keys, {salt = randomBytes(16), privateKey} = {}) {
  const sender = createECDH('prime256v1');
  if (privateKey) sender.setPrivateKey(privateKey); else sender.generateKeys();
  const receiver = Buffer.from(keys.p256dh,'base64url'), own = sender.getPublicKey();
  const info = Buffer.concat([Buffer.from('WebPush: info\0'),receiver,own]);
  const secret = Buffer.from(hkdfSync('sha256',sender.computeSecret(receiver),Buffer.from(keys.auth,'base64url'),info,32));
  const key = Buffer.from(hkdfSync('sha256',secret,salt,'Content-Encoding: aes128gcm\0',16));
  const nonce = Buffer.from(hkdfSync('sha256',secret,salt,'Content-Encoding: nonce\0',12));
  const cipher = createCipheriv('aes-128-gcm',key,nonce);
  const body = Buffer.concat([cipher.update(Buffer.from(text + '\x02')),cipher.final(),cipher.getAuthTag()]);
  const header = Buffer.alloc(5);
  header.writeUInt32BE(4096);
  header[4] = own.length;
  return Buffer.concat([salt,header,own,body]);
}

// Push services ask senders to reuse a token instead of signing one per message.
const tokens = new WeakMap();
function authorization(aud, sub, keys, seconds) {
  if (!tokens.has(keys)) tokens.set(keys,new Map());
  const saved = tokens.get(keys), old = saved.get(aud);
  if (old && old.sub === sub && old.exp - seconds > 3600) return old.value;
  const claims = {aud,exp:seconds + 7200,sub};
  const token = base64Url(JSON.stringify({typ:'JWT',alg:'ES256'})) + '.' + base64Url(JSON.stringify(claims));
  const signature = sign('sha256',Buffer.from(token),{key:createPrivateKey({key:keys.privateKey,format:'jwk'}),dsaEncoding:'ieee-p1363'});
  const value = 'vapid t=' + token + '.' + base64Url(signature) + ', k=' + keys.publicKey;
  saved.set(aud,{sub,exp:claims.exp,value});
  return value;
}

// Resolves to false when the phone has withdrawn the subscription.
export async function sendPush(subscription, message, keys, {contact, ttl, request = fetch, now = Date.now}) {
  if (!validSubscription(subscription)) return false;
  const response = await request(subscription.endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
    body:encryptPush(JSON.stringify(message),subscription.keys),
    headers:{TTL:String(ttl),Urgency:'high','Content-Encoding':'aes128gcm','Content-Type':'application/octet-stream',
      Authorization:authorization(new URL(subscription.endpoint).origin,contact,keys,Math.floor(now() / 1000))}});
  await response.body?.cancel();
  if (response.status === 404 || response.status === 410) return false;
  if (!response.ok) throw Error('Push service HTTP ' + response.status);
  return true;
}
