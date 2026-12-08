// Hibernating WebSocket fan-out. The worker authenticates the dashboard
// session before this object accepts the socket. Payloads are revision
// notices, not transcripts.
export function socketAllowed({user, origin, targetOrigin}) {
 if (!user) return {ok: false, status: 401, error: 'Sign in to view the dashboard'};
 if (!origin || !targetOrigin || origin !== targetOrigin) return {ok: false, status: 403, error: 'Cross-origin request denied'};
 return {ok: true};
}

export class InboxEvents {
 constructor(ctx, env) {
  this.ctx = ctx;
  this.env = env;
 }
 async fetch(request) {
  const url = new URL(request.url);
  if (request.headers.get('Upgrade') === 'websocket') {
   const pair = new WebSocketPair();
   const expires = url.searchParams.get('expires') || '';
   const session = url.searchParams.get('session') || '';
   this.ctx.acceptWebSocket(pair[1]);
   pair[1].serializeAttachment?.({expires, session});
   try {return new Response(null, {status: 101, webSocket: pair[0]});}
   catch (error) {
    if (!/status/i.test(String(error?.message || error))) throw error;
    return {status: 101, webSocket: pair[0]};
   }
  }
  if (url.pathname === '/notify' && request.method === 'POST') {
   const body = await request.json();
   const message = JSON.stringify({type: 'changes', changes: Array.isArray(body.changes) ? body.changes : []});
   for (const ws of this.ctx.getWebSockets()) {
    const attachment = ws.deserializeAttachment?.() || {};
    if (attachment.expires && attachment.expires <= new Date().toISOString()) {
     try {ws.close(4001, 'session expired');} catch { /* already closed */ }
     continue;
    }
    try {ws.send(message);} catch { /* a closed socket is not a lost write */ }
   }
   return new Response('ok');
  }
  if (url.pathname === '/logout' && request.method === 'POST') {
   const body = await request.json();
   for (const ws of this.ctx.getWebSockets()) {
    const attachment = ws.deserializeAttachment?.() || {};
    if (attachment.session && attachment.session === body.session) {
     try {ws.close(4001, 'logged out');} catch { /* already closed */ }
    }
   }
   return new Response('ok');
  }
  return new Response('Not found', {status: 404});
 }
 async webSocketMessage(ws, message) {
  const attachment = ws.deserializeAttachment?.() || {};
  if (!attachment.expires || attachment.expires <= new Date().toISOString()) {
   try {ws.close(4001, 'session expired');} catch { /* already closed */ }
   return;
  }
  if (String(message) === 'ping') {
   try {ws.send(JSON.stringify({type: 'pong'}));} catch { /* already closed */ }
  }
 }
 async webSocketClose(ws, code, reason) {
  try {ws.close(code || 1000, reason || 'closed');} catch { /* already closed */ }
 }
 async webSocketError(ws) {
  try {ws.close(1011, 'socket error');} catch { /* already closed */ }
 }
}
