// =====================================================================
// (v36) MEOWZTER IN THE BROWSER
// =====================================================================
/* The website serves this same app at /app/ (window.__meowzterWeb is set). Your music stays on your
   computer: this page finds the computer on your account that's running Meowzter, opens a direct
   connection to it (WebRTC — the website only introduces the two), and a service worker (/app/sw.js)
   hands every request for /api/… to this page, which passes it down the connection and streams the
   answer back. Where a direct line can't be made (some networks block it), small requests go
   through the website instead (songs in pieces, so they still seek).
   Everything else is the app as it is on the computer. In the desktop app this file does nothing. */
const WEB = !!window.__meowzterWeb;
const WEB_DL = 'https://github.com/itsTwoKay/meowzter/releases/latest/download/';
if (WEB && !('serviceWorker' in navigator)) {
  document.body.innerHTML = '<p style="font:15px system-ui;padding:40px">This browser can’t run Meowzter (it has no service workers — a private window, perhaps). Try a normal window, or another browser.</p>';
  throw new Error('no service worker');
}
// the service worker has to be looking after this page before anything asks for the library: on the
// very first visit it's put in place and the page starts again (once)
if (WEB && !navigator.serviceWorker.controller) {
  navigator.serviceWorker.addEventListener('controllerchange', () => location.reload());
  navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).then(() => navigator.serviceWorker.ready).then(() => setTimeout(() => location.reload(), 1500));
  throw new Error('starting the service worker');
}
const WebLink = {
  dev: null, devices: [], mode: '', pc: null, dc: null, next: 1, jobs: new Map(), ready: null,
  CHUNK: 1536 * 1024,
  init() {
    if (!WEB) { this.ready = Promise.resolve(); return; }
    document.documentElement.classList.add('web');
    this.ready = new Promise((r) => (this._ok = r));
    navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).catch(() => {}); // picks up a newer one
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.t === 'mz-req') this.handle(e.data, e.ports[0]); });
    this.pick();
  },
  // ---- which computer
  async pick(again) {
    this.screen(again ? 'Reconnecting…' : 'Finding your computer…');
    let r;
    try { r = await fetch('/api/acct/devices', { credentials: 'same-origin' }); } catch { return this.retry('Can’t reach Meowzter. Check your connection.'); }
    if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent('/app/'); return; }
    const { devices = [] } = await r.json().catch(() => ({}));
    this.devices = devices;
    const on = devices.filter((d) => d.online), pref = localStorage.getItem('mz.webDev');
    const d = on.find((x) => x.id === pref) || on[0];
    if (!d) return this.offline(devices.length > 0);
    this.dev = d; localStorage.setItem('mz.webDev', d.id);
    this.screen(`Connecting to ${d.name || 'your computer'}…`);
    try { if (localStorage.getItem('mz.forceRelay')) throw new Error('relay asked for'); await this.direct(d); this.mode = 'direct'; } catch (e) {
      console.warn('Meowzter: no direct line, going through the website', e); this.mode = 'relay';
      // (v37) a computer that was just closed still looks online for a little while: check it answers
      if (!(await this.probe())) return this.offline(true);
    }
    this.screen(null);
    this._ok?.(); this._ok = null;
    document.dispatchEvent(new CustomEvent('mz-link', { detail: { mode: this.mode, dev: d } }));
  },
  /** Choose another of the account's computers (from the devices menu). */
  async use(id) { localStorage.setItem('mz.webDev', id); try { this.pc?.close(); } catch { /* gone */ } location.reload(); },
  // ---- the direct line
  async direct(d) {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }] });
    const dc = pc.createDataChannel('mz', { ordered: true }); dc.binaryType = 'arraybuffer';
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise((ok) => { if (pc.iceGatheringState === 'complete') ok(); pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && ok()); setTimeout(ok, 3000); });
    const r = await fetch('/api/acct/offer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ device: d.id, sdp: pc.localDescription }) });
    const v = await r.json().catch(() => ({}));
    if (!r.ok || v.status !== 200) { pc.close(); throw new Error(v.error || 'no answer'); }
    await pc.setRemoteDescription(JSON.parse(v.body));
    await new Promise((ok, no) => { dc.onopen = ok; setTimeout(() => no(new Error('the line didn’t open')), 9000); });
    this.pc = pc; this.dc = dc;
    dc.onmessage = (e) => this.got(e.data);
    const lost = () => { if (this.dc !== dc) return; this.dc = null; for (const [, j] of this.jobs) j.port.postMessage({ t: 'err', e: 'The connection to your computer dropped' }); this.jobs.clear(); this.mode = 'relay'; setTimeout(() => this.reconnect(), 1500); };
    dc.onclose = lost; pc.addEventListener('connectionstatechange', () => { if (['failed', 'closed'].includes(pc.connectionState)) lost(); });
  },
  async probe() {
    try {
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 8000);
      const r = await fetch('/api/acct/tunnel', { method: 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ device: this.dev.id, req: { m: 'GET', u: '/api/datadir', h: {}, off: 0 } }) });
      clearTimeout(t); return r.ok;
    } catch { return false; }
  },
  async reconnect() { try { await this.direct(this.dev); this.mode = 'direct'; } catch { /* stays on the website route */ } document.dispatchEvent(new CustomEvent('mz-link', { detail: { mode: this.mode, dev: this.dev } })); },
  got(data) {
    if (typeof data === 'string') {
      let m; try { m = JSON.parse(data); } catch { return; }
      const j = this.jobs.get(m.id); if (!j) return;
      if (m.t === 'head') j.port.postMessage({ t: 'head', s: m.s, h: m.h });
      else if (m.t === 'end') { j.port.postMessage({ t: 'end' }); this.jobs.delete(m.id); }
      else if (m.t === 'err') { j.port.postMessage({ t: 'err', e: m.e, s: 502 }); this.jobs.delete(m.id); }
      return;
    }
    const id = new DataView(data).getUint32(0), j = this.jobs.get(id); if (!j) return;
    const b = data.slice(4); j.port.postMessage({ t: 'data', b }, [b]);
  },
  // ---- one request from the page (by way of the service worker)
  async handle(req, port) {
    await this.ready;
    if (this.mode === 'offline') return Keep.answer(req, port);
    if (this.mode === 'direct' && this.dc?.readyState === 'open') {
      const id = this.next++;
      this.jobs.set(id, { port });
      port.onmessage = (e) => { if (e.data?.t === 'cancel' && this.jobs.has(id)) { this.jobs.delete(id); try { this.dc?.send(JSON.stringify({ t: 'cancel', id })); } catch { /* gone */ } } };
      this.dc.send(JSON.stringify({ t: 'req', id, m: req.m, u: req.u, h: req.h, b: req.b ? b64(req.b) : undefined }));
      return;
    }
    this.relay(req, port);
  },
  /** Through the website: a song in pieces of 1.5 MB (the player asks for the next as it goes), anything
      else in pages, put back together here. */
  async relay(req, port) {
    let stop = false; port.onmessage = (e) => { if (e.data?.t === 'cancel') stop = true; };
    const h = { ...req.h }, m = /^bytes=(\d+)-(\d*)$/.exec(h.range || '');
    if (m) { const a = +m[1], b = m[2] ? Math.min(+m[2], a + this.CHUNK - 1) : a + this.CHUNK - 1; h.range = `bytes=${a}-${b}`; }
    let off = 0, head = false;
    try {
      for (;;) {
        const r = await fetch('/api/acct/tunnel', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ device: this.dev.id, req: { m: req.m, u: req.u, h, b: req.b ? b64(req.b) : undefined, off } }) });
        const v = await r.json().catch(() => ({}));
        if (!r.ok) return port.postMessage({ t: 'err', e: v.error || 'Your computer didn’t answer', s: r.status });
        const out = JSON.parse(v.body || '{}');
        if (stop) return;
        if (!head) { const hh = { ...(out.h || {}) }; if (out.total != null) hh['content-length'] = String(out.total); port.postMessage({ t: 'head', s: out.s, h: hh }); head = true; }
        const bytes = unb64(out.b || ''); if (bytes.byteLength) port.postMessage({ t: 'data', b: bytes.buffer }, [bytes.buffer]);
        off += bytes.byteLength;
        if (out.total == null || off >= out.total || !bytes.byteLength) break;
      }
      port.postMessage({ t: 'end' });
    } catch (e) { port.postMessage({ t: 'err', e: String(e.message || e) }); }
  },
  // ---- what you see while it connects
  screen(text, extra = '') {
    let s = document.getElementById('webScreen');
    if (text == null) { if (s) { s.classList.add('gone'); setTimeout(() => s.remove(), 400); } return; }
    if (!s) { s = document.createElement('div'); s.id = 'webScreen'; s.className = 'web-screen'; document.body.append(s); }
    s.innerHTML = `<div class="ws-box"><span class="ws-disc" aria-hidden="true"></span><p class="ws-t">${text}</p>${extra}</div>`;
  },
  retry(msg) { this.screen(msg, `<div class="ws-acts"><button class="bubble pink" data-ws="retry">Try again</button>${Keep.offerBtn()}</div>`); this.wire(); Keep.offerLater(); },
  /** (v37) No computer to reach: play what's kept on this device. */
  goOffline() {
    clearTimeout(this._t); this.mode = 'offline'; this.screen(null);
    this._ok?.(); this._ok = null;
    document.dispatchEvent(new CustomEvent('mz-link', { detail: { mode: 'offline' } }));
    Keep.watchBack();
  },
  offline(had) {
    const os = /Mac/.test(navigator.platform) ? 'cdshelf-macos-arm64.zip' : /Linux/.test(navigator.platform) ? 'cdshelf-linux-x64.zip' : 'meowzter-setup-windows-x64.exe';
    this.screen(had ? 'Open Meowzter on your computer' : 'Your music lives on your computer', `<p class="ws-sub">${had ? 'It plays from there, so it needs to be on. This page connects by itself as soon as it is.' : 'Get Meowzter there and sign in with this account; then this page plays from it, wherever you are.'}</p>
      <div class="ws-acts">${had ? '' : `<a class="bubble pink" href="${WEB_DL + os}">Download Meowzter</a>`}${Keep.offerBtn()}<a class="bubble ghost" href="/account">Your account</a></div>`);
    this.wire(); Keep.offerLater();
    clearTimeout(this._t); this._t = setTimeout(() => this.pick(), 6000);
  },
  wire() { document.getElementById('webScreen')?.addEventListener('click', (e) => { if (e.target.closest('[data-ws=retry]')) this.pick(); if (e.target.closest('[data-ws=offline]')) this.goOffline(); }); },
  /** The banner at the top: the app plays your music without a browser tab, and starts with the computer. */
  banner() {
    if (!WEB || localStorage.getItem('mz.noAppBanner') || document.documentElement.classList.contains('phone')) return;
    const os = /Mac/.test(navigator.platform) ? ['macOS', 'cdshelf-macos-arm64.zip'] : /Linux/.test(navigator.platform) ? ['Linux', 'cdshelf-linux-x64.zip'] : ['Windows', 'meowzter-setup-windows-x64.exe'];
    const b = document.createElement('div'); b.className = 'get-app'; b.id = 'getApp';
    b.innerHTML = `<span>Meowzter is better as an app on your computer.</span><a class="ga-dl" href="${WEB_DL + os[1]}">Download for ${os[0]}</a><button class="ga-x" aria-label="Close">✕</button>`;
    b.querySelector('.ga-x').onclick = () => { localStorage.setItem('mz.noAppBanner', '1'); b.classList.add('gone'); document.documentElement.classList.remove('has-banner'); setTimeout(() => { b.remove(); dispatchEvent(new Event('resize')); }, 300); };
    document.body.prepend(b); document.documentElement.classList.add('has-banner');
  },
};
function b64(buf) { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }
function unb64(s) { const bin = atob(s), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
// (v36) a phone gets the phone layout (the browser version on a phone, or a very narrow window)
{
  const phone = () => document.documentElement.classList.toggle('phone', matchMedia('(max-width: 700px)').matches || (WEB && matchMedia('(pointer: coarse) and (max-width: 940px)').matches));
  phone(); matchMedia('(max-width: 700px)').addEventListener('change', phone);
}
/* (v37) Keep on this device: an album's songs and cover saved in the browser, so they play on the train
   with no signal. The service worker plays them from here whenever they're asked for, online or not;
   with no computer to reach, the app opens with just these. */
const Keep = {
  CACHE: 'mz-keep', META: '/__keep/meta.json', meta: { albums: {}, tracks: {}, sizes: {}, at: {} }, busy: null,
  get ok() { return WEB && 'caches' in window; },
  async load() {
    if (!this.ok) return;
    try { const r = await (await caches.open(this.CACHE)).match(this.META); if (r) this.meta = { albums: {}, tracks: {}, sizes: {}, at: {}, ...(await r.json()) }; } catch { /* nothing kept */ }
  },
  async save() { const c = await caches.open(this.CACHE); await c.put(this.META, new Response(JSON.stringify(this.meta), { headers: { 'content-type': 'application/json' } })); },
  has(id) { return !!this.meta.albums[id]; },
  get count() { return Object.keys(this.meta.albums).length; },
  get bytes() { return Object.values(this.meta.sizes).reduce((n, x) => n + x, 0); },
  /** The album menu's line (the browser version only). */
  item(a) {
    if (!this.ok || !a || a.remote || !a.tracks?.length) return null;
    if (this.busy?.id === a.id) return { label: `Keeping on this device… ${this.busy.pct}%`, disabled: true };
    return this.has(a.id) ? { label: 'Remove from this device', act: () => this.drop(a.id) } : { label: 'Keep on this device', icon: 'dl', disabled: !!this.busy || WebLink.mode === 'offline', act: () => this.keep(a) };
  },
  pill(text, pct) {
    let p = document.getElementById('keepPill');
    if (text == null) { p?.remove(); return; }
    if (!p) { p = document.createElement('span'); p.id = 'keepPill'; p.className = 'scan-pill fs-pill'; (document.getElementById('tbStatus') || document.body).append(p); }
    p.innerHTML = `${pct == null ? '' : `<span class="dl-ring busy" style="--p:${pct}"></span>`}${esc(text)}`;
  },
  async keep(a) {
    if (this.busy) return;
    navigator.storage?.persist?.().catch(() => {});
    const ids = a.tracks.filter((id) => S.tracks[id] && !S.tracks[id].url), c = await caches.open(this.CACHE);
    const total = ids.reduce((n, id) => n + (S.tracks[id].size || 0), 0) || ids.length;
    let got = 0, bytes = 0;
    this.busy = { id: a.id, pct: 0 };
    const tick = () => { this.busy.pct = Math.min(99, Math.round((got / total) * 100)); this.pill(`${a.title} · ${this.busy.pct}%`, this.busy.pct); };
    tick();
    try {
      for (const u of [coverUrl(a), coverUrl(a, true)].filter((x) => x && x.startsWith('/api/'))) { const r = await fetch(u).catch(() => null); if (r?.ok) await c.put(u, r); }
      for (const id of ids) {
        const u = `/api/stream/${id}`;
        if (await c.match(u)) { const n = (await (await c.match(u)).blob()).size; bytes += n; got += S.tracks[id].size || 1; tick(); continue; }
        const r = await fetch(u); if (!r.ok) throw new Error(`${S.tracks[id].title} didn’t come through`);
        const rd = r.body.getReader(), parts = []; let n = 0;
        for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.byteLength; if (S.tracks[id].size) { got += value.byteLength; tick(); } }
        if (!S.tracks[id].size) { got += 1; tick(); }
        await c.put(u, new Response(new Blob(parts, { type: r.headers.get('content-type') || 'audio/mpeg' }), { headers: { 'content-type': r.headers.get('content-type') || 'audio/mpeg', 'content-length': String(n) } }));
        bytes += n;
      }
      this.meta.albums[a.id] = { ...a, hay: undefined, tracks: ids };
      for (const id of ids) this.meta.tracks[id] = { ...S.tracks[id] };
      this.meta.sizes[a.id] = bytes; this.meta.at[a.id] = Date.now();
      await this.save();
      this.busy = null; this.pill(`${a.title} is on this device`); setTimeout(() => this.pill(null), 3000);
    } catch (e) {
      this.busy = null; this.pill(`Couldn’t keep ${a.title}: ${e.message || e}`); setTimeout(() => this.pill(null), 6000);
    }
    this.draw();
  },
  async drop(id) {
    const a = this.meta.albums[id]; if (!a) return;
    const c = await caches.open(this.CACHE), still = new Set(Object.entries(this.meta.albums).filter(([k]) => k !== id).flatMap(([, x]) => x.tracks));
    for (const t of a.tracks) if (!still.has(t)) { await c.delete(`/api/stream/${t}`); delete this.meta.tracks[t]; }
    for (const u of [coverUrl(a), coverUrl(a, true)].filter(Boolean)) await c.delete(u);
    delete this.meta.albums[id]; delete this.meta.sizes[id]; delete this.meta.at[id];
    await this.save(); this.draw();
  },
  async dropAll() { await caches.delete(this.CACHE); this.meta = { albums: {}, tracks: {}, sizes: {}, at: {} }; this.draw(); },
  /** Settings: what's kept here and the room it takes. */
  async draw() {
    const box = document.getElementById('keepBox'); if (!box) return;
    const list = Object.values(this.meta.albums).sort((x, y) => (this.meta.at[y.id] || 0) - (this.meta.at[x.id] || 0));
    const est = await navigator.storage?.estimate?.().catch(() => null);
    box.innerHTML = list.length ? `<p class="muted set-note">${list.length} album${list.length === 1 ? '' : 's'} · ${keepBytes(this.bytes)}${est?.quota ? ` of ${keepBytes(est.quota)} this browser allows` : ''}</p>
      <div class="keep-list">${list.map((a) => `<div class="keep-row"><img src="${esc(coverUrl(a, true) || '')}" alt="" loading="lazy"><span><b>${esc(a.title)}</b><small>${esc(a.artist || '')} · ${keepBytes(this.meta.sizes[a.id] || 0)}</small></span><button class="linkish" data-keepdrop="${esc(a.id)}">Remove</button></div>`).join('')}</div>
      <button class="bubble ghost small" data-keepdrop="*">Remove all</button>`
      : '<p class="muted set-note">Nothing yet. Right-click an album (or press and hold) and choose Keep on this device; it then plays here with no connection.</p>';
    box.onclick = (e) => { const b = e.target.closest('[data-keepdrop]'); if (!b) return; b.dataset.keepdrop === '*' ? this.dropAll() : this.drop(b.dataset.keepdrop); };
  },
  // ---- with no computer to reach
  offerBtn() { return this.count ? `<button class="bubble ghost" data-ws="offline">Play what's on this device (${this.count})</button>` : ''; },
  /** The kept list loads a moment after the page does: put the button in if it wasn't there yet. */
  offerLater() {
    if (this.count || !this.ok) return;
    this.load().then(() => { const acts = document.querySelector('#webScreen .ws-acts'); if (this.count && acts && !acts.querySelector('[data-ws=offline]')) acts.insertAdjacentHTML('afterbegin', this.offerBtn()); });
  },
  answer(req, port) {
    const send = (s, body, type = 'application/json') => { const b = new TextEncoder().encode(body).buffer; port.postMessage({ t: 'head', s, h: { 'content-type': type, 'content-length': String(b.byteLength) } }); port.postMessage({ t: 'data', b }, [b]); port.postMessage({ t: 'end' }); };
    const path = req.u.split('?')[0];
    if (path === '/api/library') return send(200, JSON.stringify({ tracks: this.meta.tracks, albums: Object.values(this.meta.albums), ratings: {}, plays: {}, skips: {}, last_played: {}, playlists: [], roots: [], thumbs3d: [] }));
    port.postMessage({ t: 'err', e: 'Offline: only what’s kept on this device', s: 503 });
  },
  watchBack() {
    this.pill('Offline · what’s on this device');
    const look = async () => {
      try { const r = await fetch('/api/acct/devices', { credentials: 'same-origin' }); const { devices = [] } = await r.json(); if (devices.some((d) => d.online)) { const p = document.getElementById('keepPill'); if (p) { p.innerHTML = 'Your computer is back · <button class="linkish" type="button">Reconnect</button>'; p.querySelector('button').onclick = () => location.reload(); } return; } } catch { /* still offline */ }
      setTimeout(look, 20000);
    };
    setTimeout(look, 20000);
  },
};
const keepBytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
Keep.load();
WebLink.init();
if (WEB) WebLink.banner();
/* (v36) A phone's way around, along the bottom: your music, search, what's playing, friends. */
{
  const nav = document.createElement('nav'); nav.className = 'phone-nav'; nav.setAttribute('aria-label', 'Go to');
  const it = (k, ic, l) => `<button data-pn="${k}"><svg class="i"><use href="#i-${ic}"/></svg><span>${l}</span></button>`;
  nav.innerHTML = it('music', 'library', 'Music') + it('search', 'search', 'Search') + it('playing', 'lyrics', 'Playing') + it('friends', 'social', 'Friends');
  document.body.append(nav);
  nav.addEventListener('click', (e) => {
    const k = e.target.closest('[data-pn]')?.dataset.pn; if (!k) return;
    for (const b of nav.querySelectorAll('button')) b.setAttribute('aria-current', String(b.dataset.pn === k));
    if (Stage.open) Stage.hide(); if (Fsl.open && k !== 'playing') Fsl.toggle(false); if (Social.open && k !== 'friends') Social.toggle(false);
    if (k === 'music') Tabs.go({ source: { kind: 'library' }, view: 'grid' });
    else if (k === 'search') { const s = document.getElementById('search'); s.focus(); s.select(); }
    else if (k === 'playing') openLyrics();
    else if (k === 'friends') Social.toggle(true);
  });
}
/* (v37) Meowzter as an app on this phone (or computer): "Install" when the browser offers it (Android,
   Chrome, Edge), and the steps for an iPhone (Share → Add to Home Screen). Once it's installed it opens
   full screen from its own icon, and the lock screen shows what's playing with its controls. */
const Install = {
  ev: null,
  get done() { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; },
  get ios() { return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); },
  get can() { return WEB && !this.done && (!!this.ev || this.ios); },
  async go() {
    if (this.ev) { this.ev.prompt(); const r = await this.ev.userChoice.catch(() => null); if (r?.outcome === 'accepted') this.ev = null; return; }
    if (this.ios) Dlg.open(`${Dlg.head('Put Meowzter on your home screen')}<ol class="steps"><li>Tap <b>Share</b> (the square with the arrow) at the bottom of Safari.</li><li>Choose <b>Add to Home Screen</b>, then <b>Add</b>.</li><li>Open Meowzter from its icon: full screen, with its controls on the lock screen.</li></ol>`, { width: 420, label: 'Install' });
  },
  /** On a phone, once: a quiet offer at the top. */
  hint() {
    if (!this.can || localStorage.getItem('mz.noInstallHint') || !document.documentElement.classList.contains('phone')) return;
    const b = document.createElement('div'); b.className = 'get-app inst'; b.id = 'instHint';
    b.innerHTML = `<span>Meowzter can live on your home screen.</span><button class="ga-dl" data-inst>Install</button><button class="ga-x" aria-label="Close">✕</button>`;
    b.querySelector('[data-inst]').onclick = () => { this.go(); close(); };
    const close = () => { localStorage.setItem('mz.noInstallHint', '1'); b.classList.add('gone'); document.documentElement.classList.remove('has-banner'); setTimeout(() => b.remove(), 300); };
    b.querySelector('.ga-x').onclick = close;
    document.body.prepend(b); document.documentElement.classList.add('has-banner');
  },
};
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); Install.ev = e; Install.hint(); });
addEventListener('appinstalled', () => { Install.ev = null; document.getElementById('instHint')?.remove(); });
if (WEB) setTimeout(() => Install.hint(), 4000);
