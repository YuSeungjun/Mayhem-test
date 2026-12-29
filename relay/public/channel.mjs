// Shared by the desktop app and the phone page. The relay only ever sees a room name and encrypted bytes.
const encode = text => new TextEncoder().encode(text);
export const toBase64Url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
export const fromBase64Url = text => Uint8Array.from(atob(text.replace(/-/g,'+').replace(/_/g,'/')),c => c.charCodeAt(0));
export const isSecret = value => typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value);
export const newSecret = () => toBase64Url(crypto.getRandomValues(new Uint8Array(16)));

// side is 'pc' or 'phone'. Binding it to each message stops the relay from returning a message to its sender.
export async function openChannel(secret, side) {
  if (!isSecret(secret)) throw Error('Invalid connection key');
  const base = await crypto.subtle.importKey('raw',fromBase64Url(secret),'HKDF',false,['deriveBits','deriveKey']);
  const use = info => ({name:'HKDF',hash:'SHA-256',salt:encode('mayhem-remote-1'),info:encode(info)});
  const room = toBase64Url(await crypto.subtle.deriveBits(use('room'),base,128));
  const key = await crypto.subtle.deriveKey(use('messages'),base,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const peer = side === 'pc' ? 'phone' : 'pc';
  return {
    room,
    async seal(message) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const body = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encode(side)},key,encode(JSON.stringify(message)));
      const packet = new Uint8Array(12 + body.byteLength);
      packet.set(iv);
      packet.set(new Uint8Array(body),12);
      return packet;
    },
    async open(packet) {
      const bytes = new Uint8Array(packet);
      const body = await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.subarray(0,12),additionalData:encode(peer)},key,bytes.subarray(12));
      return JSON.parse(new TextDecoder().decode(body));
    }
  };
}
