import {DurableObject} from 'cloudflare:workers';

// Passes encrypted messages between one PC and its phones. Nothing is stored or readable here.
const maxPhones = 3, maxBytes = 16384;
const isOpen = socket => socket.readyState === WebSocket.OPEN;

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx,env);
    // Answered without waking the room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping','pong'));
  }

  sockets(role) {
    return this.ctx.getWebSockets(role).filter(isOpen).sort((a,b) => a.deserializeAttachment().since - b.deserializeAttachment().since);
  }

  async fetch(request) {
    const role = new URL(request.url).searchParams.get('role');
    const {0:client, 1:server} = new WebSocketPair();
    const present = this.sockets(role);
    const extra = present.length + 1 - (role === 'pc' ? 1 : maxPhones);
    this.ctx.acceptWebSocket(server,[role]);
    server.serializeAttachment({role,since:Date.now()});
    for (const old of present.slice(0,Math.max(0,extra))) old.close(4001,'Replaced by a newer connection');
    this.announce();
    return new Response(null,{status:101,webSocket:client});
  }

  announce() {
    const pcs = this.sockets('pc'), phones = this.sockets('phone');
    for (const pc of pcs) pc.send(JSON.stringify({phones:phones.length}));
    for (const phone of phones) phone.send(JSON.stringify({pc:pcs.length}));
  }

  webSocketMessage(socket, message) {
    if (typeof message === 'string' || message.byteLength > maxBytes) return socket.close(1008,'Unexpected message');
    const {role} = socket.deserializeAttachment();
    for (const other of this.sockets(role === 'pc' ? 'phone' : 'pc')) other.send(message);
  }

  webSocketClose(socket) {
    try { socket.close(); } catch { /* It is already closed. */ }
    this.announce();
  }

  webSocketError() { this.announce(); }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const room = url.pathname.match(/^\/room\/([A-Za-z0-9_-]{22})$/)?.[1];
    if (!room) return url.pathname.startsWith('/room/') ? new Response('Not found',{status:404}) : env.ASSETS.fetch(request);
    const role = url.searchParams.get('role');
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('WebSocket required',{status:426});
    if (!['pc','phone'].includes(role)) return new Response('Unknown role',{status:400});
    // Browsers always send Origin, so another website cannot open a room as a phone.
    if (role === 'phone' && request.headers.get('Origin') !== url.origin) return new Response('Forbidden',{status:403});
    return env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(request);
  }
};
