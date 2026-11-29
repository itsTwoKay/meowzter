/* (v36) Meowzter in the browser: this service worker looks after the app's page (/app/). Every request
   the page makes for /api/… (the library, covers, songs) is handed to the page, which passes it
   straight to your computer over the direct connection and streams the answer back here, piece by
   piece — so a song plays (and seeks) as if it came from a server, but it never touches one.
   /api/acct/… is the website's own (sign-in, finding your computer) and goes to the website. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

/* (v37) Kept on this device: albums you chose to keep play from here (and seek) with no connection at
   all, and the app itself (its page, styles and pictures) is kept as it last loaded, so it opens offline. */
const KEEP = 'mz-keep', SHELL = 'mz-shell';
const isShell = (p) => p === '/app/' || p === '/app' || p === '/app.css' || p === '/app.js' || p.startsWith('/web/') || /^\/app\/(icon-|apple-touch|manifest)/.test(p);

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin) return;
  if (e.request.method === 'GET' && isShell(u.pathname)) return e.respondWith(netFirst(e.request));
  if (!u.pathname.startsWith('/api/') || u.pathname.startsWith('/api/acct/')) return;
  e.respondWith((async () => (await kept(e.request, u)) || viaPage(e, u))());
});

async function netFirst(req) {
  try {
    const r = await fetch(req);
    if (r.ok && r.type === 'basic') { const c = r.clone(); caches.open(SHELL).then((s) => s.put(req, c)).catch(() => {}); }
    return r;
  } catch (err) {
    const hit = await caches.match(req, { cacheName: SHELL }) || (req.mode === 'navigate' && await caches.match('/app/', { cacheName: SHELL }));
    if (hit) return hit;
    throw err;
  }
}

async function kept(req, u) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return null;
  let hit; try { hit = await (await caches.open(KEEP)).match(u.pathname + u.search); } catch { return null; }
  if (!hit) return null;
  if (!u.pathname.startsWith('/api/stream/')) return hit;
  const b = await hit.blob(), n = b.size, type = hit.headers.get('content-type') || b.type || 'audio/mpeg';
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
  if (!m) return new Response(req.method === 'HEAD' ? null : b, { status: 200, headers: { 'content-type': type, 'content-length': String(n), 'accept-ranges': 'bytes' } });
  let a = m[1] === '' ? Math.max(0, n - +m[2]) : +m[1], z = m[1] === '' || m[2] === '' ? n - 1 : Math.min(+m[2], n - 1);
  if (a >= n) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${n}` } });
  const part = b.slice(a, z + 1);
  return new Response(req.method === 'HEAD' ? null : part, { status: 206, headers: { 'content-type': type, 'content-length': String(part.size), 'content-range': `bytes ${a}-${z}/${n}`, 'accept-ranges': 'bytes' } });
}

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
