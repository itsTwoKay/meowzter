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
    try { if (localStorage.getItem('mz.forceRelay')) throw new Error('relay asked for'); await this.direct(d); this.mode = 'direct'; } catch (e) { console.warn('Meowzter: no direct line, going through the website', e); this.mode = 'relay'; }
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
  retry(msg) { this.screen(msg, '<div class="ws-acts"><button class="bubble pink" data-ws="retry">Try again</button></div>'); this.wire(); },
  offline(had) {
    const os = /Mac/.test(navigator.platform) ? 'cdshelf-macos-arm64.zip' : /Linux/.test(navigator.platform) ? 'cdshelf-linux-x64.zip' : 'meowzter-setup-windows-x64.exe';
    this.screen(had ? 'Open Meowzter on your computer' : 'Your music lives on your computer', `<p class="ws-sub">${had ? 'It plays from there, so it needs to be on. This page connects by itself as soon as it is.' : 'Get Meowzter there and sign in with this account; then this page plays from it, wherever you are.'}</p>
      <div class="ws-acts">${had ? '' : `<a class="bubble pink" href="${WEB_DL + os}">Download Meowzter</a>`}<a class="bubble ghost" href="/account">Your account</a></div>`);
    clearTimeout(this._t); this._t = setTimeout(() => this.pick(), 6000);
  },
  wire() { document.getElementById('webScreen')?.addEventListener('click', (e) => { if (e.target.closest('[data-ws=retry]')) this.pick(); }); },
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
