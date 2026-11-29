/* (v36) Meowzter in the browser: this service worker looks after the app's page (/app/). Every request
   the page makes for /api/… (the library, covers, songs) is handed to the page, which passes it
   straight to your computer over the direct connection and streams the answer back here, piece by
   piece — so a song plays (and seeks) as if it came from a server, but it never touches one.
   /api/acct/… is the website's own (sign-in, finding your computer) and goes to the website. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || !u.pathname.startsWith('/api/') || u.pathname.startsWith('/api/acct/')) return;
  e.respondWith(viaPage(e, u));
});

async function pageFor(e) {
  const own = e.clientId && (await self.clients.get(e.clientId));
  if (own) return own;
  const all = await self.clients.matchAll({ type: 'window' });
  return all.find((c) => new URL(c.url).pathname.startsWith('/app')) || all[0];
}

async function viaPage(e, u) {
  const page = await pageFor(e);
  if (!page) return new Response(JSON.stringify({ error: 'Meowzter isn’t open' }), { status: 503, headers: { 'content-type': 'application/json' } });
  const r = e.request, h = {};
  for (const k of ['range', 'content-type', 'accept', 'if-none-match', 'x-name']) { const v = r.headers.get(k); if (v) h[k] = v; }
  const body = r.method === 'GET' || r.method === 'HEAD' ? null : await r.arrayBuffer();
  const ch = new MessageChannel();
  page.postMessage({ t: 'mz-req', m: r.method, u: u.pathname + u.search, h, b: body }, body ? [ch.port2, body] : [ch.port2]);
  return new Promise((resolve) => {
    let ctl, done = false;
    const stream = new ReadableStream({
      start(c) { ctl = c; },
      cancel() { done = true; ch.port1.postMessage({ t: 'cancel' }); ch.port1.close(); },
    });
    const fail = (msg, status = 502) => { resolve(new Response(JSON.stringify({ error: msg }), { status, headers: { 'content-type': 'application/json' } })); try { ctl.error(new Error(msg)); } catch { /* already over */ } };
    ch.port1.onmessage = ({ data: d }) => {
      if (done) return;
      if (d.t === 'head') resolve(new Response([101, 204, 205, 304].includes(d.s) || r.method === 'HEAD' ? null : stream, { status: d.s, headers: d.h || {} }));
      else if (d.t === 'data') ctl.enqueue(new Uint8Array(d.b));
      else if (d.t === 'end') { done = true; try { ctl.close(); } catch { /* closed */ } ch.port1.close(); }
      else if (d.t === 'err') { done = true; fail(d.e || 'Your computer didn’t answer', d.s || 502); ch.port1.close(); }
    };
    if (e.request.signal) e.request.signal.addEventListener('abort', () => { if (!done) { done = true; ch.port1.postMessage({ t: 'cancel' }); } });
  });
}
