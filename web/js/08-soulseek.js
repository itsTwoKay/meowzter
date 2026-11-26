// =====================================================================
// SETTINGS (folders, theme, missing-cover finder, shortcuts)
// =====================================================================
// =====================================================================
// SOULSEEK — search the network (through slskd), browse what people share as albums, download
// =====================================================================
const fmtSize = (n) => { n = +n || 0; if (n < 1024) return `${n} B`; const u = ['KB', 'MB', 'GB', 'TB']; let i = -1; do { n /= 1024; i++; } while (n >= 1024 && i < 3); return `${n >= 100 ? Math.round(n) : n.toFixed(1)} ${u[i]}`; };
const fmtSpeed = (b) => (b > 0 ? `${fmtSize(b)}/s` : '');
/** What a shared folder probably is: Soulseek only gives paths, so the artist, album and year are read
    from the folder names ("Artist - Album (2002) [FLAC]", or "Artist\Album", or "Album\CD1"). */
function slParse(r) {
  const junk = /\b(flac|mp3|aac|m4a|ogg|opus|alac|wav|320|256|192|v0|v2|vbr|cbr|web|cd|vinyl|lossless|24bit|16bit|24-bit|16-bit|hi-?res|kbps|khz|\d{2,3}khz|remaster(ed)?|deluxe|edition)\b/gi;
  const tech = /^[\s\d\-/.,+]*(?:(?:bit|khz|hz|flac|mp3|aac|alac|web|cd|vinyl|lossless|hi-?res|deluxe|remaster(?:ed)?|edition|expanded|v0|v2|vbr|cbr|kbps|24|16|96|48|44\.1|192|320)[\s\d\-/.,+]*)+$/i;
  const clean = (x) => String(x || '').replace(/[_]+/g, ' ').replace(/[[{][^\]}]*[\]}]/g, ' ').replace(/\(([^)]*)\)/g, (m, inner) => (tech.test(inner) ? ' ' : m)).replace(/\((?![^)]*\b(19|20)\d{2}\b)[^)]*\b(flac|mp3|320|web|cd|vinyl|kbps|bit)\b[^)]*\)/gi, ' ').replace(/\s{2,}/g, ' ').trim();
  const yearOf = (x) => (String(x || '').match(/\b(19[4-9]\d|20[0-3]\d)\b/) || [])[1] || '';
  let name = r.name, parent = r.parent;
  if (/^(cd|disc|disk)\s*\d+\b/i.test(name)) { name = parent; parent = ''; }
  const generic = /^(@@\w+|music|musique|musik|mp3s?|flacs?|albums?|downloads?|complete|shared?|share|incoming|media|audio|my music|[a-z]:)$/i;
  const year = yearOf(name) || yearOf(parent);
  let t = clean(name).replace(/\(\s*\)|\s-\s*$/g, '').replace(/\(\s*(19|20)\d{2}\s*\)/, '').trim();
  let artist = '', album = t;
  const m = t.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (m) {
    if (/^(19|20)\d{2}$/.test(m[1].trim())) album = m[2]; // "2002 - Album"
    else { artist = m[1]; album = m[2]; }
  }
  album = album.replace(/\(\s*\)/g, ' ').replace(junk, ' ').replace(/\s{2,}/g, ' ').trim().replace(/^(19|20)\d{2}\s*[-–.]\s*/, '').replace(/\s*[-–]?\s*(19|20)\d{2}$/, '').replace(/[\s\-–.]+$/, '').trim() || t;
  if (!artist && parent && !generic.test(parent)) artist = clean(parent).replace(/\s*[-–]\s*discography.*$/i, '').trim();
  return { artist, album, year };
}
const slQuality = (r) => {
  if (r.lossless) return `${r.format}${r.bit_depth && r.sample_rate ? ` ${r.bit_depth}/${+(r.sample_rate / 1000).toFixed(1)}` : ''}`;
  return `${r.format}${r.bitrate ? ` ${r.bitrate}${r.vbr ? ' VBR' : ''}` : ''}`;
};
const slTier = (r) => (r.lossless ? ((r.bit_depth || 16) > 16 || (r.sample_rate || 44100) > 48000 ? 4 : 3) : r.bitrate >= 300 ? 2 : r.bitrate >= 190 ? 1 : 0);

/* Soulseek searches. Each search gets its own tab (like Nicotine+), so finding several albums doesn't
   throw the last results away. One search goes out per query, and the server side keeps them spaced
   out — searching too fast gets an account banned for half an hour. */
const SL_FIELDS = ['q', 'id', 'items', 'complete', 'responses', 'error', 'started', 'hidden', 'cached', 'stopping', 'elapsed', 'key', 'tor', 'skipped'];
const Slsk = {
  id: null, q: '', items: [], complete: true, responses: 0, timer: 0, error: '', key: null,
  filt: { fmt: LS.get('slFmt', 'any'), qual: LS.get('slQual', 'any'), sort: LS.get('slSort', 'match'), user: '' },
  hidden: 0, cached: false, stopping: false, elapsed: 0, tor: null, skipped: false,
  tabs: [],
  recent() { return LS.get('slRecent', []); },
  forget(q) { LS.set('slRecent', this.recent().filter((x) => x.toLowerCase() !== String(q).toLowerCase())); },
  snap() { const t = this.tabs.find((x) => x.key === this.key); if (t) for (const f of SL_FIELDS) t[f] = this[f]; return t; },
  load(t) { for (const f of SL_FIELDS) this[f] = t ? t[f] : { q: '', id: null, items: [], complete: true, responses: 0, error: '', hidden: 0, cached: false, stopping: false, elapsed: 0, key: null, started: 0, tor: null, skipped: false }[f]; },
  /** A fresh tab for a search (the current one is reused while it's empty). */
  newTab() {
    this.snap();
    const t = { key: 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), q: '', id: null, items: [], complete: true, responses: 0, error: '', hidden: 0 };
    this.tabs.push(t);
    // keep a handful: the oldest finished ones go
    while (this.tabs.length > 10) { const old = this.tabs.find((x) => x.complete && x.key !== t.key) || this.tabs[0]; this.drop(old.key, true); }
    this.load(t); this.key = t.key;
    return t;
  },
  switchTo(key) {
    if (key === this.key) return;
    this.snap(); const t = this.tabs.find((x) => x.key === key); if (!t) return;
    this.load(t); this.filt.user = '';
    SlskLink.cur = null; SlskLink.hero = null;
    SlskTab.closeDetail(); SlskTab.render(true); SlskTab.renderTabs();
    $('#slQ').value = this.q; Search.show(this.q);
    if (!this.complete) this.poll();
  },
  drop(key, quiet) {
    const i = this.tabs.findIndex((x) => x.key === key); if (i < 0) return;
    const t = key === this.key ? this.snap() : this.tabs[i];
    if (t.id && !t.complete) this.forget(t.id);
    this.tabs.splice(i, 1);
    if (key === this.key && !quiet) {
      const n = this.tabs[Math.min(i, this.tabs.length - 1)];
      this.load(n); if (n) this.key = n.key;
      $('#slQ').value = this.q; Search.show(this.q); SlskTab.closeDetail(); SlskTab.render(true);
      if (n && !n.complete) this.poll();
    }
    SlskTab.renderTabs();
  },
  /** The torrent sources, asked alongside (or when you switch to Torrents). */
  torSearch(key, q) {
    this.tor = { busy: true, results: [], errors: [] };
    const tab = () => (key === this.key ? this : this.tabs.find((x) => x.key === key));
    Torr.search(q).then((d) => { const t = tab(); if (t) t.tor = { busy: false, results: d.results || [], errors: d.errors || [] }; if (this.key === key) SlskTab.render(true); SlskTab.renderTabs(); })
      .catch((e) => { const t = tab(); if (t) t.tor = { busy: false, results: [], errors: [e.message] }; if (this.key === key) SlskTab.render(true); });
  },
  async search(q, fromLink, fresh) {
    q = q.trim().replace(/\s+/g, ' ');
    if (isLink(q)) return SlskLink.go(/^https?:/i.test(q) ? q : 'https://' + q);
    if (!fromLink) SlskLink.cur = null;
    SlskLink.hero = null; SlskLink.url = '';
    if (q.length < 3) { toast('Type at least three letters'); return; }
    // the same words as a tab that's open: go to it
    const same = this.tabs.find((t) => t.key !== this.key && norm(t.q) === norm(q));
    if (same && !fresh && !same.skipped) { this.switchTo(same.key); return; }
    const again = this.key && norm(this.q) === norm(q), tor = again ? this.tor : null;
    if (!this.key || (this.q && !again)) this.newTab();
    else if (this.id && !this.complete) this.forget(this.id);
    clearTimeout(this.timer);
    Object.assign(this, { q, items: [], complete: false, responses: 0, error: '', id: null, started: Date.now(), hidden: 0, cached: false, stopping: false, elapsed: 0, tor: tor && !tor.busy && tor.results.length ? tor : null, skipped: false });
    this.filt.user = '';
    LS.set('slRecent', [q, ...this.recent().filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 8));
    this.snap(); SlskTab.renderTabs();
    SlskTab.closeDetail(); SlskTab.render(true);
    const key = this.key;
    // the torrent sources are searched alongside
    if (Search.wantTor() && !this.tor) this.torSearch(key, q);
    // Soulseek only when it's one of the chips (or for a link)
    if (!Search.wantSl() && !fromLink) { this.complete = true; this.skipped = true; this.snap(); SlskTab.renderTabs(); return SlskTab.render(true); }
    if (!SlskTab.ready()) { this.complete = true; this.skipped = true; this.snap(); return SlskTab.render(true); }
    try {
      const id = (await api('/api/slsk/search', { body: { q, fresh: !!fresh } })).id;
      const t = this.tabs.find((x) => x.key === key); if (t) t.id = id;
      if (this.key === key) this.id = id;
      this.poll(id);
    } catch (e) {
      const t = key === this.key ? this : this.tabs.find((x) => x.key === key);
      if (t) { t.error = e.message; t.complete = true; }
      if (this.key === key) { SlskTab.render(true); SlskTab.renderTabs(); }
    }
  },
  /** Show what's in now (ends the search there). */
  now() { if (this.id && !this.complete) api(`/api/slsk/search/${this.id}?now=1`).then(() => this.poll()).catch(() => {}); },
  async poll(id = this.id) {
    if (!id) return;
    let d;
    const tgt = () => (id === this.id ? this : this.tabs.find((x) => x.id === id));
    try { d = await api(`/api/slsk/search/${id}`); } catch (e) { const t = tgt(); if (t) { t.error = e.message; t.complete = true; if (t === this) SlskTab.render(); SlskTab.renderTabs(); } return; }
    const t = tgt(); if (!t) return;
    const toks = norm(t.q).split(' ').filter(Boolean);
    t.items = d.albums.map((r) => {
      const p = slParse(r), hay = norm(r.dir);
      const hit = toks.filter((t) => hay.includes(t)).length / Math.max(1, toks.length);
      r.score = hit * 100 + (r.free_slot ? 18 : 0) + slTier(r) * 4 + Math.min(10, r.speed / 400000) - Math.min(12, r.queue / 4) + (r.tracks >= 4 ? 6 : 0) + (r.has_image ? 2 : 0) + (r.buddy ? 15 : 0);
      return Object.assign(r, p);
    });
    Object.assign(t, { complete: d.complete, responses: d.responses || 0, hidden: d.hidden || 0, cached: !!d.cached, stopping: !!d.stopping, elapsed: d.elapsed || 0 });
    if (t === this) SlskTab.render(); else this.snap();
    SlskTab.renderTabs();
    // the server ends each search once enough have answered, so polling stops by itself
    if (!d.complete) setTimeout(() => this.poll(id), t === this && SlskTab.on ? 600 : 1500);
  },
  stop() { this.now(); },
  forget(id) { api(`/api/slsk/search/${id}`, { method: 'DELETE' }).catch(() => {}); },
  /** Formats and qualities that can't both be true of a folder (an MP3 is never lossless). */
  clash(fmt, qual) { return (fmt === 'mp3' && (qual === 'lossless' || qual === 'hires')) },
  /** Picking one side of a clash lets go of the other. */
  fixFilt(changed) {
    const f = this.filt; if (!this.clash(f.fmt, f.qual)) return;
    if (changed === 'fmt') { f.qual = 'any'; LS.set('slQual', 'any'); } else { f.fmt = 'any'; LS.set('slFmt', 'any'); }
  },
  visible() {
    const f = this.filt;
    let list = this.items.filter((r) => {
      if (f.fmt === 'flac' && r.format !== 'FLAC') return false;
      if (f.fmt === 'mp3' && r.format !== 'MP3') return false;
      if (f.fmt === 'other' && (r.format === 'FLAC' || r.format === 'MP3')) return false;
      if (f.qual === '320' && !(r.lossless || r.bitrate >= 300)) return false;
      if (f.qual === 'lossless' && !r.lossless) return false;
      if (f.qual === 'hires' && slTier(r) < 4) return false;
      if (f.user && r.user !== f.user) return false;
      return true;
    });
    const by = { match: (a, b) => b.score - a.score, quality: (a, b) => slTier(b) - slTier(a) || (b.bitrate || 0) - (a.bitrate || 0) || b.score - a.score,
      speed: (a, b) => (b.free_slot - a.free_slot) || b.speed - a.speed, tracks: (a, b) => b.tracks - a.tracks || b.score - a.score, size: (a, b) => b.size - a.size }[f.sort] || ((a, b) => b.score - a.score);
    return list.sort(by);
  },
};

const SlskTab = {
  on: false, mounted: false, status: null, nodes: new Map(), order: [],
  show() {
    // (v29) from an open album (or the full-screen lyrics): it's put away, so you land on the Search page
    // itself — even when Search was the tab underneath
    if (Stage.open) Stage.hide();
    if (Fsl.open) Fsl.toggle(false);
    if (this.on) return;
    if (!POP) Tabs.save();
    TagTab.hide();
    this.on = true;
    document.body.classList.add('slsk-mode');
    $('#slskPage').hidden = false;
    this.mount(); Tabs.render();
    Search.chipsHtml(); if (Search.q) { $('#slQ').value = Search.q; Search.after(); }
    this.watchStatus();
    requestAnimationFrame(() => $('#slQ')?.focus());
    if (Slsk.id && !Slsk.complete) Slsk.poll();
  },
  /** Keep an eye on the connection (and the engine while it's being fetched or started). */
  async watchStatus() {
    clearTimeout(this.stT);
    const st = await api('/api/slsk/status').catch(() => null);
    if (!st) { this.stT = setTimeout(() => this.watchStatus(), 4000); return; }
    const was = this.ready();
    this.status = st; SlskDl.dir = st.dir || '';
    this.renderHead();
    if (!this.ready() || !was) this.render(); else if ($('#srSlBox .sl-engine')) this.render(true);
    if (this.ready() && !was) SlskDl.watch();
    if (this.ready()) SlskChat.badge();
    const busy = st.managed && (st.engine?.phase === 'download' || st.engine?.phase === 'start' || !st.logged_in);
    if (this.on) this.stT = setTimeout(() => this.watchStatus(), busy ? 900 : 8000);
  },
  /** Ready to search: set up, and (for the built-in engine) running and signed in. */
  ready() { const st = this.status; return !!st && st.configured && (!st.managed || (st.engine?.phase === 'running' && st.logged_in)); },
  suggest: null,
  setupHtml() {
    const rnd = (n, abc) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => abc[b % abc.length]).join('');
    this.suggest ||= { user: 'shelf_' + rnd(6, 'abcdefghjkmnpqrstuvwxyz23456789'), pass: rnd(14, 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789') };
    return `<div class="sl-hero sl-setup">${icon('peers')}<h2>Get on Soulseek</h2>
      <form class="sl-setup-form" id="slSetup">
        <label><span>Soulseek name</span><input class="field" id="suUser" value="${esc(this.suggest.user)}" maxlength="30" spellcheck="false" autocomplete="off"></label>
        <label><span>Password</span><input class="field" id="suPass" value="${esc(this.suggest.pass)}" spellcheck="false" autocomplete="off"></label>
        <label class="check"><input type="checkbox" id="suShare" checked> Share my music folders, as Soulseek expects</label>
        <button class="bubble pink" type="submit">${icon('peers')} Start Soulseek</button>
        
        <p class="err" id="suErr"></p>
      </form>
      <button class="linkish sl-own" data-sl-settings>I run slskd myself — use that instead</button></div>`;
  },
  engineHtml() {
    const st = this.status, e = st.engine || {};
    const bar = (pct) => `<div class="dl-bar sl-ebar"><i style="width:${pct.toFixed(1)}%"></i></div>`;
    let body;
    if (e.phase === 'download') {
      const pct = e.total ? (e.done / e.total) * 100 : 0;
      body = `<h2>Getting the Soulseek engine…</h2>${bar(pct)}<p>${e.total ? `${fmtSize(e.done)} of ${fmtSize(e.total)}` : 'Starting the download…'} · this happens once</p>`;
    } else if (e.phase === 'start') body = `<h2>Starting the Soulseek engine…</h2>${bar(100)}<p>Almost there.</p>`;
    else if (e.phase === 'error') body = `<h2>The Soulseek engine stopped</h2><p>${esc(e.error || 'Something went wrong.')}</p><div class="btn-row center"><button class="bubble pink" data-sle="restart">Try again</button><button class="bubble" data-sle="log">Show details</button></div><pre class="sl-log" id="slLog" hidden></pre>`;
    else if (e.problem && !/username|password|same username/i.test(e.problem)) body = `<h2>Waiting for the Soulseek network</h2>${'<div class="dl-bar sl-ebar"><i style="width:100%"></i></div>'}<p>${esc(e.problem)}</p>`;
    else if (e.problem) body = `<h2>Not signed in to Soulseek</h2><p>${esc(e.problem)}</p>
      <form class="sl-setup-form" id="slSetup"><label><span>Soulseek name</span><input class="field" id="suUser" value="${esc(st.user || '')}" maxlength="30" spellcheck="false"></label>
      <label><span>Password</span><input class="field" id="suPass" type="password" placeholder="Password" autocomplete="off"></label><input type="checkbox" id="suShare" hidden ${st.share ? 'checked' : ''}>
      <button class="bubble pink" type="submit">Sign in</button><p class="err" id="suErr"></p></form>`;
    else body = `<h2>Signing in to Soulseek${st.user ? ` as ${esc(st.user)}` : ''}…</h2>${bar(100)}<p>Connecting to the Soulseek network.</p>`;
    return `<div class="sl-hero sl-engine">${icon('peers')}${body}</div>`;
  },
  async onSetup(e) {
    e.preventDefault();
    const user = $('#suUser').value.trim(), pass = $('#suPass').value, share = $('#suShare')?.checked ?? true;
    try {
      await api('/api/slsk/setup', { body: { user, pass, share } });
      this.suggest = null; document.activeElement?.blur(); this.engineShown = null; $('#srSlBox').innerHTML = '';
      this.watchStatus();
    }
    catch (er) { const el = $('#suErr'); if (el) el.textContent = er.message; }
  },
  hide() {
    if (!this.on) return;
    this.on = false;
    document.body.classList.remove('slsk-mode');
    $('#slskPage').hidden = true;
    Tabs.render();
  },
  mount() {
    if (this.mounted) return;
    this.mounted = true;
    Slsk.fixFilt('fmt');
    const f = Slsk.filt;
    const seg = (key, opts) => `<div class="seg" role="group" data-f="${key}">${opts.map(([v, l]) => `<button data-v="${v}" aria-pressed="${f[key] === v}">${l}</button>`).join('')}</div>`;
    $('#slskPage').innerHTML = `
      <header class="sl-head">
        <form class="sl-search" id="slForm" role="search">${icon('search')}<input id="slQ" placeholder="Search" autocomplete="off" spellcheck="false" aria-label="Search"></form>
        <div class="sl-dlbtn"><button class="bubble" id="slChats">${icon('user')} Messages <span class="sl-n" id="slChatN"></span></button><button class="bubble" id="slDlToggle">${icon('dl')} Downloads <span class="sl-n" id="slDlN"></span></button></div>
      </header>
      <nav class="sr-chips" id="srChips"></nav>
      <div class="sl-bar">
        <span class="sl-state" id="slState"></span>
        ${seg('fmt', [['any', 'Any format'], ['flac', 'FLAC'], ['mp3', 'MP3'], ['other', 'Other']])}
        ${seg('qual', [['any', 'Any quality'], ['320', '320 kbps +'], ['lossless', 'Lossless'], ['hires', 'Hi-res']])}
        <label class="pick">Sort <select id="slSort">${[['match', 'Best match'], ['quality', 'Quality'], ['speed', 'Speed'], ['tracks', 'Most tracks'], ['size', 'Size']].map(([v, l]) => `<option value="${v}" ${f.sort === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <span class="sl-only" id="slOnly" hidden></span><span class="sl-only sl-link" id="slLink" hidden></span>
        <span class="spacer"></span><span class="sl-count" id="slCount"></span><button class="bubble" id="slStop" hidden>Show now</button>
      </div>
      <nav class="sl-tabs" id="slTabs" hidden></nav>
      <div class="sl-progress" id="slProg" hidden><i></i></div>
      <div class="sl-body">
        <div class="sl-results" id="slResults"><div class="sr-cat" id="srCat"></div><section class="sr-sec" id="slSec"><h3 class="sr-h" id="slH">Soulseek</h3><div id="srSlBox"></div></section><section class="sr-sec" id="torSec" hidden><h3 class="sr-h">Torrents</h3><div id="torBox"></div></section></div>
        <aside class="sl-side" id="slSide">
          <div class="sl-pane sl-dls" id="slDls"><div class="sl-pane-head"><b>Downloads</b><span class="spacer"></span><button class="bubble small" id="slClear">Clear finished</button></div><div class="sl-dl-list" id="slDlList"></div></div>
          <div class="sl-pane sl-detail" id="slDetail" hidden></div>
        </aside>
      </div>`;
    const root = $('#slskPage');
    $('#slForm').addEventListener('submit', (e) => { e.preventDefault(); Search.run($('#slQ').value); });
    Search.mount(); SlskDl.render(); this.syncSeg(); Suggest.mount($('#slQ'), 'web');
    $('#slResults').addEventListener('submit', (e) => { if (e.target.id === 'slSetup') this.onSetup(e); });
    root.addEventListener('click', (e) => this.onClick(e));
    root.addEventListener('keydown', (e) => { const t = e.target.closest('.sl-tile'); if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); this.openDetail(t.dataset.k); } });
    root.addEventListener('contextmenu', (e) => {
      if (e.target.closest('input, textarea')) return;
      const dg = e.target.closest('#slDlList .dl-g[data-dlk]'); if (dg) { e.preventDefault(); return SlskDl.menu(dg.dataset.dlk, e.clientX, e.clientY); }
      const tg = e.target.closest('#slDlList .dl-g[data-tor]'); if (tg) { e.preventDefault(); const t = Torr.list.find((x) => x.hash === tg.dataset.tor); return t && Torr.menu(t, e.clientX, e.clientY); }
      const tr = e.target.closest('.tor-r[data-tr]'); if (tr) { e.preventDefault(); const r = Slsk.tor.results[+tr.dataset.tr], m = Torr.parse(r.title);
        return Menu.show(e.clientX, e.clientY, [{ label: 'Download', act: () => Torr.add(r) }, { label: 'Download to…', act: () => FolderPicker.pick('Download the torrent to…').then((to) => to && Torr.add(r, to)) }, '-',
          r.magnet ? { label: 'Copy magnet link', act: () => copyText(r.magnet, 'Copied') } : null, r.link && !r.link.startsWith('magnet:') ? { label: 'Copy torrent link', act: () => copyText(r.link, 'Copied') } : null,
          { label: 'Copy name', act: () => copyText(r.title, 'Copied') }, '-', m.artist ? { label: `More from ${m.artist}`, act: () => ArtistPage.open(m.artist) } : null].filter(Boolean)); }
      const row = e.target.closest('#slDetail .sld-f[data-fi]'), tile = e.target.closest('.sl-tile');
      if (row && this.current) {
        e.preventDefault();
        const i = +row.dataset.fi;
        if (!this.fsel.has(i)) { this.fsel = new Set([i]); this.fanchor = i; this.syncFileSel(); }
        return SlskMenu.files(this.current, [...this.fsel].sort((a, b) => a - b).map((k) => this.current.files[k]), e.clientX, e.clientY);
      }
      if (tile) { e.preventDefault(); const r = Slsk.items.find((x) => x.key === tile.dataset.k); if (r) SlskMenu.files(r, r.files, e.clientX, e.clientY, true); }
    });
    root.addEventListener('mousedown', (e) => { if (e.shiftKey && e.target.closest('.sld-f[data-fi]')) e.preventDefault(); });
    root.addEventListener('change', (e) => {
      if (e.target.id === 'slSort') { Slsk.filt.sort = e.target.value; LS.set('slSort', e.target.value); this.render(true); }
      if (e.target.id === 'sldAll') $$('#slDetail .sld-f input').forEach((c) => (c.checked = e.target.checked));
      if (e.target.closest('#slDetail')) this.syncDetailBtn();
    });
    // covers come from an online lookup; when there isn't one, the folder gets a generated cover instead
    root.addEventListener('error', (e) => {
      const im = e.target; if (im.tagName !== 'IMG' || !im.closest('.sl-art')) return;
      const box = im.closest('.sl-art'); im.remove(); box.classList.add('noart');
    }, true);
    this.renderHead();
    SlskLists.load();
  },
  renderHead() {
    const el = $('#slState'); if (!el) return;
    const st = this.status;
    el.className = '';
    if (!st) { el.textContent = 'Checking…'; return; }
    if (!st.configured) { el.innerHTML = '<i class="dot off"></i>Not set up'; return; }
    const ph = st.managed ? st.engine?.phase : 'running';
    if (ph === 'download') { el.innerHTML = '<i class="dot warn"></i>Getting the Soulseek engine…'; return; }
    if (ph === 'start') { el.innerHTML = '<i class="dot warn"></i>Starting…'; return; }
    if (ph === 'error') { el.innerHTML = '<i class="dot off"></i>The engine stopped'; return; }
    if (st.managed && !st.logged_in) { el.innerHTML = `<i class="dot ${st.engine?.problem ? 'off' : 'warn'}"></i>${st.engine?.problem ? 'Not signed in' : 'Signing in…'}`; return; }
    if (st.ban_left) { el.innerHTML = `<i class="dot off"></i>Paused by the server · back in ${Math.ceil(st.ban_left / 60)} min`; el.title = st.ban_msg || ''; return; }
    if (st.logged_in) el.innerHTML = `<i class="dot on"></i>Online${st.username ? ` as ${esc(st.username)}` : ''}`;
    else if (st.reachable) el.innerHTML = `<i class="dot warn"></i>slskd isn't logged in`;
    else el.innerHTML = `<i class="dot off"></i>slskd not running`;
  },
  onClick(e) {
    const sg = e.target.closest('.sl-bar .seg[data-f] button');
    if (sg) { const k = sg.parentElement.dataset.f; Slsk.filt[k] = sg.dataset.v; LS.set(k === 'fmt' ? 'slFmt' : 'slQual', sg.dataset.v); Slsk.fixFilt(k); this.syncSeg(); this.render(true); return; }
    if (e.target.closest('#slStop')) return Slsk.now();
    const chip = e.target.closest('[data-srchip]'); if (chip) return Search.toggle(chip.dataset.srchip);
    if (e.target.closest('[data-torsetup]')) return TorSetup.open(() => Search.after());
    const ta = e.target.closest('[data-tadd]'); if (ta) { const r = Slsk.tor?.results[+ta.dataset.tadd]; if (r) { if (ta.dataset.to) FolderPicker.pick('Download the torrent to…').then((to) => to && Torr.add(r, to)); else Torr.add(r); } return; }
    const ytx = e.target.closest('[data-ytx]'); if (ytx) { const j = Ytdl.jobs.find((x) => x.id === ytx.dataset.ytx); if (j && j.state !== 'active') { Ytdl.jobs = Ytdl.jobs.filter((x) => x !== j); Ytdl.hidden.add(j.id); return SlskDl.render(); } return api(`/api/ytdl/${ytx.dataset.ytx}`, { method: 'DELETE' }).then(() => Ytdl.watch()); }
    const tx = e.target.closest('[data-torx]'); if (tx) { const t = Torr.list.find((x) => x.hash === tx.dataset.torx); if (!t) return; if (t.state === 'done') return api(`/api/torrents/${t.hash}/remove`, { body: { files: false } }).then(() => Torr.watch()); return Ask.confirm('Stop this download?', 'What came of it is deleted.', 'Stop', true).then((ok) => ok && api(`/api/torrents/${t.hash}/remove`, { body: { files: true } }).then(() => Torr.watch())); }
    const jx = e.target.closest('[data-jobx]'); if (jx) { jx.closest('.dl-g')?.remove(); return Downloads.act(jx.dataset.jobx, 'cancel'); }
    const jk = e.target.closest('[data-jobkeep]'); if (jk) return Downloads.act(jk.dataset.jobkeep, 'keep');
    const ttag = e.target.closest('[data-tortag]'); if (ttag) { const t = Torr.list.find((x) => x.hash === ttag.dataset.tortag); const ids = t ? Torr.idsOf(t) : []; return ids.length ? AutoTagger.launch(ids) : toast('Not in the library yet — give it a moment'); }
    const stx = e.target.closest('[data-sltabx]'); if (stx) { e.stopPropagation(); return Slsk.drop(stx.dataset.sltabx); }
    const stb = e.target.closest('[data-sltab]'); if (stb) return Slsk.switchTo(stb.dataset.sltab);
    if (e.target.closest('#slChats')) return SlskChat.list();
    if (e.target.closest('[data-slonly]')) { Slsk.filt.user = ''; this.render(true); return; }
    const alt = e.target.closest('[data-slalt]'); if (alt) return SlskLink.alt(alt.dataset.slalt);
    const sll = e.target.closest('[data-sllink]'); if (sll) return SlskLink.act(sll.dataset.sllink);
    const frow = e.target.closest('#slDetail .sld-f[data-fi]');
    if (frow && !e.target.closest('input')) {
      const i = +frow.dataset.fi;
      if (e.shiftKey && this.fanchor != null) { if (!(e.ctrlKey || e.metaKey)) this.fsel.clear(); for (let k = Math.min(i, this.fanchor); k <= Math.max(i, this.fanchor); k++) this.fsel.add(k); }
      else if (e.ctrlKey || e.metaKey) { if (this.fsel.has(i)) this.fsel.delete(i); else this.fsel.add(i); this.fanchor = i; }
      else { this.fsel = new Set([i]); this.fanchor = i; }
      this.syncFileSel(); return;
    }
    const ub = e.target.closest('[data-sluser]'); if (ub) { const r = ub.getBoundingClientRect(); return SlskMenu.user(ub.dataset.sluser, r.left, r.bottom + 4); }
    if (e.target.closest('#slDlToggle')) { this.closeDetail(); const pg = $('#slskPage'); if (pg.classList.contains('dl-empty') && !pg.classList.contains('side-off')) pg.classList.add('dl-shown'); else pg.classList.toggle('side-off'); return; }
    if (e.target.closest('#slClear')) return SlskDl.clear();
    if (e.target.closest('[data-sl-settings]')) return Settings.open('slsk');
    const se = e.target.closest('[data-sle]')?.dataset.sle;
    if (se === 'restart') return api('/api/slsk/engine', { body: { action: 'restart' } }).then(() => this.watchStatus()).catch((er) => toast.err(er.message));
    if (se === 'log') return api('/api/slsk/engine', { body: { action: 'log' } }).then((d) => { const el = $('#slLog'); if (el) { el.hidden = false; el.textContent = d.log.join('\n'); } });
    if (e.target.closest('[data-recentclear]')) { LS.set('slRecent', []); e.target.closest('.sl-recent')?.remove(); return; }
    const rq = e.target.closest('[data-recent]'); if (rq) { $('#slQ').value = rq.dataset.recent; return Search.run(rq.dataset.recent); }
    const tile = e.target.closest('.sl-tile'); if (tile) return this.openDetail(tile.dataset.k);
    if (e.target.closest('[data-sld="back"]')) return this.closeDetail();
    const dl = e.target.closest('[data-sld="dl"]'); if (dl) return this.download();
    if (e.target.closest('[data-sld="dlto"]')) return this.download(true);
    const more = e.target.closest('[data-sld="more"]'); if (more && this.current) { const b = more.getBoundingClientRect(); const fs = this.fsel.size ? [...this.fsel].sort((a, b2) => a - b2).map((k) => this.current.files[k]) : this.current.files; return SlskMenu.files(this.current, fs, b.left, b.bottom + 4, !this.fsel.size); }
    const dg = e.target.closest('[data-dlx]'); if (dg) return SlskDl.remove(dg.dataset.dlx);
    const dk = e.target.closest('[data-dlkeep]'); if (dk) return SlskDl.keep(dk.dataset.dlkeep);
    const rt = e.target.closest('[data-dlretry]'); if (rt) return SlskDl.retry(rt.dataset.dlretry);
  },
  /** The results: kept as one node per folder, so live updates move tiles instead of redrawing them
      (no flicker, covers don't reload). While you're scrolled down, new results go at the end. */
  render(reorder) {
    if (!this.mounted) return;
    const res = $('#slResults'), box = $('#srSlBox'), sec = $('#slSec'), st = this.status;
    const count = $('#slCount'), stop = $('#slStop');
    const showSl = Search.wantSl() || Search.link, only = Search.chips.has('slsk') || Search.link;
    $('#slskPage').classList.toggle('sr-sl', only);
    $('#slH').hidden = !(Search.wantCat() && Search.q);
    this.renderTor();
    stop.hidden = Slsk.complete || !Slsk.id || !Slsk.responses;
    const off = () => { if (box.innerHTML) this.empty(box, ''); sec.hidden = true; count.textContent = ''; $('#slProg').hidden = true; stop.hidden = true; };
    if (!showSl) return off();
    sec.hidden = false;
    // not set up, or still starting: only shown when Soulseek is what you asked for
    if (st && !st.configured) { if (!only) return off(); if (!$('#slSetup', box)) this.empty(box, this.setupHtml()); count.textContent = ''; return; }
    if (st && !this.ready()) {
      if (!only) return off();
      // redraw only when something changed, and never under someone typing in the sign-in form
      const html = this.engineHtml(), typing = $('#slSetup', box) && box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT';
      if ((html !== this.engineShown || !$('.sl-engine', box)) && !typing) { this.empty(box, html); this.engineShown = html; }
      count.textContent = ''; return;
    }
    this.engineShown = null;
    SlskLink.chip();
    if (SlskLink.hero) {
      if (box.dataset.hero !== SlskLink.hero) { this.empty(box, SlskLink.hero); box.dataset.hero = SlskLink.hero; }
      count.textContent = ''; $('#slProg').hidden = true; stop.hidden = true; return;
    }
    delete box.dataset.hero;
    if (!Slsk.q || Slsk.skipped) { this.empty(box, ''); sec.hidden = true; count.textContent = ''; $('#slProg').hidden = true; return; }
    if (Slsk.error && !Slsk.items.length) { this.empty(box, `<div class="sl-hero">${icon('x')}<h2>The search didn't go through</h2><p>${esc(Slsk.error)}</p><button class="bubble" data-sl-settings>Soulseek settings…</button></div>`); count.textContent = ''; return; }
    const list = Slsk.visible().slice(0, 400);
    const users = new Set(Slsk.items.map((r) => r.user)).size;
    const onlyEl = $('#slOnly'); onlyEl.hidden = !Slsk.filt.user; onlyEl.innerHTML = Slsk.filt.user ? `${icon('user')} Only ${esc(Slsk.filt.user)} <button class="icon-btn" data-slonly title="Show everyone's results" aria-label="Show everyone's results">${icon('x')}</button>` : '';
    const prog = $('#slProg'); prog.hidden = Slsk.complete; if (!Slsk.complete) prog.firstChild.style.width = `${Math.min(96, Math.max(6, (Slsk.elapsed / 14000) * 100, Slsk.responses / 1.25))}%`;
    count.innerHTML = Slsk.complete ? `${list.length} folder${list.length === 1 ? '' : 's'} from ${users} user${users === 1 ? '' : 's'}${list.length < Slsk.items.length ? ` <span class="muted">· ${Slsk.items.length - list.length} hidden by filters</span>` : ''}`
      : `<span class="spin-dot"></span> Searching… ${Slsk.responses} answered${Slsk.items.length ? ` · ${Slsk.items.length} folders so far` : ''}`;
    if (!list.length) {
      this.empty(box, Slsk.complete ? `<div class="sl-hero small"><h2>Nothing found</h2><p>${Slsk.items.length ? 'Nothing matches the filters — try “Any format” or “Any quality”.' : `No one online is sharing anything matching “${esc(Slsk.q)}”. Try fewer or different words.`}</p></div>`
        : `<div class="sl-hero small"><span class="sl-pulse">${icon('peers')}</span><h2>Asking the network…</h2><p>Searching for “${esc(Slsk.q)}”${Slsk.responses ? ` — ${Slsk.responses} people have answered; their albums show up in a moment` : ''}</p></div>`);
      return;
    }
    let grid = $('.sl-grid', box);
    if (!grid) { box.innerHTML = '<div class="sl-grid" id="slGrid"></div>'; grid = $('.sl-grid', box); this.nodes.clear(); this.order = []; }
    const keep = !reorder && !Slsk.complete && res.scrollTop > 40;
    const wanted = new Set(list.map((r) => r.key));
    for (const [k, n] of this.nodes) if (!wanted.has(k)) { n.remove(); this.nodes.delete(k); }
    let order = list.map((r) => r.key);
    if (keep) { const had = this.order.filter((k) => wanted.has(k)), seen = new Set(had); order = had.concat(order.filter((k) => !seen.has(k))); }
    const byKey = new Map(list.map((r) => [r.key, r]));
    let prev = null;
    for (const k of order) {
      let n = this.nodes.get(k);
      if (!n) { n = this.tile(byKey.get(k)); this.nodes.set(k, n); if (this.order.length) n.classList.add('fresh'); }
      else this.refreshTile(n, byKey.get(k));
      const want = prev ? prev.nextSibling : grid.firstChild;
      if (want !== n) grid.insertBefore(n, want);
      prev = n;
    }
    this.order = order;
  },
  empty(box, html) { this.nodes.clear(); this.order = []; box.innerHTML = html; },
  /** The format and quality buttons as they are now (a choice that can't go with the other is greyed). */
  syncSeg() {
    const f = Slsk.filt;
    for (const g of $$('.sl-bar .seg[data-f]')) for (const b of $$('button', g)) {
      b.setAttribute('aria-pressed', f[g.dataset.f] === b.dataset.v);
      b.classList.toggle('clash', Slsk.clash(g.dataset.f === 'fmt' ? b.dataset.v : f.fmt, g.dataset.f === 'qual' ? b.dataset.v : f.qual));
    }
  },
  /** Torrent results for this search: name, what it looks like it is (from the catalogue), size, seeders. */
  renderTor() {
    const sec = $('#torSec'), box = $('#torBox'); if (!sec) return;
    if (Search.chips.has('torrents') && !Torr.has()) {
      sec.hidden = false;
      box.innerHTML = `<div class="sl-hero small">${icon('magnet')}<h2>Torrents</h2><div class="btn-row center"><button class="bubble pink" data-torsetup>Set up torrents</button></div></div>`;
      return;
    }
    const on = Search.wantTor() && !!Slsk.q && !Search.link;
    sec.hidden = !on;
    if (!on) { box.innerHTML = ''; return; }
    this.renderTorrents(box, Search.chips.has('torrents') ? 300 : 6);
  },
  renderTorrents(box, max = 300) {
    const t = Slsk.tor;
    if (!t || t.busy) { box.innerHTML = Skel.list(4); return; }
    if (!t.results.length) { box.innerHTML = `<p class="muted sr-none">No torrents found${t.errors.length ? ` · ${t.errors.map(esc).join(' · ')}` : ''}</p>`; return; }
    const p = (x) => Torr.parse(x.title);
    box.innerHTML = `${t.errors.length ? `<p class="muted tor-errs">${t.errors.map(esc).join(' · ')}</p>` : ''}<div class="tor-list">${t.results.slice(0, max).map((r, i) => { const m = p(r), q = Torr.quality(r.title);
      return `<div class="tor-r" data-tr="${i}"><div class="tor-art"><img src="/api/slsk/art?artist=${encodeURIComponent(m.artist)}&album=${encodeURIComponent(m.album)}" alt="" loading="lazy" onerror="this.remove()"></div>
        <div class="tor-t"><b>${esc(r.title)}</b><small>${m.artist ? `${esc(m.album)} · ${esc(m.artist)}${m.year ? ` · ${m.year}` : ''}` : ''}${q ? ` <span class="sl-q">${q}</span>` : ''}</small></div>
        <span class="tor-n tor-seed${r.seeders >= 10 ? ' good' : r.seeders ? '' : ' dead'}"><b>${r.seeders}</b> ${r.seeders === 1 ? 'seed' : 'seeds'}</span><span class="tor-n">${fmtSize(r.size || 0)}</span><span class="tor-src">${esc(r.indexer || r.source)}</span>
        <span class="tor-acts"><button class="bubble small pink" data-tadd="${i}">${icon('dl')} Get</button></span></div>`; }).join('')}</div>${t.results.length > max ? `<button class="bubble small sr-more" data-srchip="torrents">All ${t.results.length}</button>` : ''}`;
  },
  /** One tab per search, under the filters. */
  renderTabs() {
    const nav = $('#slTabs'); if (!nav) return;
    Slsk.snap();
    const tabs = Slsk.tabs.filter((t) => t.q && !t.skipped);
    nav.hidden = tabs.length < 2;
    nav.innerHTML = tabs.map((t) => `<button class="sl-tab${t.key === Slsk.key ? ' on' : ''}" data-sltab="${t.key}" title="${esc(t.q)}">${t.complete ? '' : '<span class="spin-dot"></span>'}<span>${esc(t.q)}</span>${t.complete && t.items?.length ? `<small>${t.items.length}</small>` : ''}<i data-sltabx="${t.key}" aria-label="Close">${icon('x')}</i></button>`).join('');
  },
  tile(r) {
    const d = document.createElement('div');
    d.className = 'tile sl-tile'; d.dataset.k = r.key; d.tabIndex = 0; d.setAttribute('role', 'button');
    d.setAttribute('aria-label', `${r.album}${r.artist ? ' by ' + r.artist : ''}, shared by ${r.user}, ${slQuality(r)}`);
    const art = `/api/slsk/art?artist=${encodeURIComponent(r.artist)}&album=${encodeURIComponent(r.album)}`;
    d.innerHTML = `<div class="tile-art flat sl-art" style="--fa:${esc(fallbackArt({ id: r.artist + r.album }))}"><img class="tile-img ready cover" alt="" src="${art}" loading="lazy" decoding="async" draggable="false">
        <b class="sl-fallback">${esc(r.album)}</b><span class="sl-q q${slTier(r)}">${esc(slQuality(r))}</span></div>
      <span class="tile-title">${esc(r.album)}${r.year ? ` <span class="sl-y">${r.year}</span>` : ''}</span>
      <span class="tile-sub">${esc(r.artist || '—')}</span>
      <span class="sl-user">${icon('user')}<span>${esc(r.user)}</span>${r.buddy ? '<b class="sl-buddy" title="On your buddy list">★</b>' : ''}<i class="sl-slot"></i></span>
      <span class="sl-meta"></span>`;
    this.refreshTile(d, r);
    return d;
  },
  refreshTile(d, r) {
    const star = $('.sl-buddy', d);
    if (r.buddy && !star) $('.sl-slot', d).insertAdjacentHTML('beforebegin', '<b class="sl-buddy" title="On your buddy list">★</b>');
    else if (!r.buddy && star) star.remove();
    const slot = $('.sl-slot', d);
    slot.className = 'sl-slot ' + (r.free_slot ? 'free' : 'busy');
    slot.title = r.free_slot ? 'Has a free upload slot — starts right away' : `Busy — ${r.queue} in their queue`;
    const rate = r.lossless ? (r.bitrate ? `~${r.bitrate.toLocaleString()} kbps` : 'lossless') : r.bitrate ? `${r.bitrate} kbps${r.vbr ? ' VBR' : ''}` : '';
    $('.sl-meta', d).textContent = [rate, r.format, `${r.tracks} track${r.tracks === 1 ? '' : 's'}`, fmtSize(r.size)].filter(Boolean).join(' · ');
  },
  current: null,
  openDetail(key) {
    const r = Slsk.items.find((x) => x.key === key); if (!r) return;
    this.current = r; this.fsel = new Set(); this.fanchor = null;
    $('#slskPage').classList.remove('side-off');
    $$('.sl-tile.sel').forEach((t) => t.classList.remove('sel')); this.nodes.get(key)?.classList.add('sel');
    const art = `/api/slsk/art?artist=${encodeURIComponent(r.artist)}&album=${encodeURIComponent(r.album)}`;
    const path = r.dir.split(/[\\/]/).slice(-3).join(' › ');
    const where = SlskDl.dir ? `Saves to <code>${esc(SlskDl.dir.replace(/[\\/]+$/, ''))}${SlskDl.dir.includes('\\') ? '\\' : '/'}${esc(r.name)}</code>${inLibrary(SlskDl.dir) ? ' and joins your library when it finishes.' : '.'}` : 'Saves to slskd\'s downloads folder. <button class="linkish" data-sl-settings>Tell Meowzter where that is</button> to have downloads join your library.';
    const el = $('#slDetail'); el.hidden = false; $('#slDls').hidden = true;
    el.innerHTML = `<div class="sl-pane-head"><button class="bubble small" data-sld="back">${icon('left')} Downloads</button></div>
      <div class="sld-scroll">
        <div class="sld-top"><div class="sl-art sld-art" style="--fa:${esc(fallbackArt({ id: r.artist + r.album }))}"><img alt="" src="${art}"><b class="sl-fallback">${esc(r.album)}</b></div>
          <div class="sld-id"><h3>${esc(r.album)}</h3><p>${esc(r.artist || 'Unknown artist')}${r.year ? ` · ${r.year}` : ''}</p>
          <p class="sld-user"><button class="sl-ubtn" data-sluser="${esc(r.user)}" title="Options for ${esc(r.user)}">${icon('user')} ${esc(r.user)}${r.buddy ? ' ★' : ''}</button> <i class="sl-slot ${r.free_slot ? 'free' : 'busy'}"></i> <span class="muted">${r.free_slot ? 'free slot' : `${r.queue} queued`}${r.speed ? ` · ${fmtSpeed(r.speed)}` : ''}</span></p></div></div>
        <div class="sld-facts"><span class="sl-q q${slTier(r)}">${esc(slQuality(r))}</span><span>${r.bitrate ? `${r.lossless ? '~' : ''}${r.bitrate.toLocaleString()} kbps` : ''}</span><span>${r.tracks} tracks</span><span>${fmtSize(r.size)}</span>${r.length ? `<span>${fmtLong(r.length)}</span>` : ''}</div>
        <p class="sld-path" title="${esc(r.dir)}">${esc(path)}</p>
        <div class="stage-actions"><button class="bubble pink" data-sld="dl">${icon('dl')} <span id="sldBtn">Download album</span></button><button class="bubble" data-sld="dlto">Download to…</button><button class="bubble" data-sld="more" aria-label="More">•••</button></div>
        <div class="sld-files" role="listbox" aria-multiselectable="true"><label class="sld-f head"><input type="checkbox" id="sldAll" checked><span>Song</span><span>Length</span><span>Size</span></label>
          ${r.files.map((f, i) => `<div class="sld-f" data-fi="${i}" role="option" aria-selected="false"><input type="checkbox" data-fi="${i}" checked aria-label="Include ${esc(f.name)}"><span class="sld-n" title="${esc(f.name)}">${esc(f.name.replace(/\.[^.]+$/, ''))}<small>${esc([f.ext.toUpperCase(), f.bitrate ? `${f.bitrate} kbps` : '', f.bit_depth && f.sample_rate ? `${f.bit_depth}/${+(f.sample_rate / 1000).toFixed(1)}` : ''].filter(Boolean).join(' · '))}</small></span><span>${f.length ? fmt(f.length) : ''}</span><span>${fmtSize(f.size)}</span></div>`).join('')}</div>
        
        <p class="muted sld-where">${where}</p>
      </div>`;
  },
  fsel: new Set(), fanchor: null,
  syncFileSel() {
    $$('#slDetail .sld-f[data-fi]').forEach((r) => { const on = this.fsel.has(+r.dataset.fi); r.classList.toggle('sel', on); r.setAttribute('aria-selected', on); });
  },
  syncDetailBtn() {
    const r = this.current; if (!r) return;
    const n = $$('#slDetail .sld-f input[data-fi]:checked').length, b = $('#sldBtn');
    if (b) b.textContent = n === r.files.length ? 'Download album' : n ? `Download ${n} song${n === 1 ? '' : 's'}` : 'Pick songs to download';
  },
  closeDetail() {
    this.current = null;
    const el = $('#slDetail'); if (el) { el.hidden = true; el.innerHTML = ''; }
    if ($('#slDls')) $('#slDls').hidden = false;
    $$('.sl-tile.sel').forEach((t) => t.classList.remove('sel'));
  },
  async download(to) {
    const r = this.current; if (!r) return;
    const files = $$('#slDetail .sld-f input[data-fi]:checked').map((c) => r.files[+c.dataset.fi]);
    if (!files.length) return toast('Pick at least one song');
    if (to === true) { to = await FolderPicker.pick(`Download ${files.length === r.files.length ? `“${r.album}”` : `${files.length} songs`} to…`); if (!to) return; }
    if (await SlskMenu.get(r, files, to || null)) this.closeDetail();
  },
};

/* Downloads: what slskd is fetching, grouped by album folder, with progress. A finished album that
   lands in one of your music folders is picked up by a rescan, so it appears in the library. */
const SlskDl = {
  groups: [], timer: 0, seen: null, dir: '', off: false, rescanT: 0,
  watch(boot) {
    if (boot) { api('/api/slsk/status').then((st) => { this.dir = st.dir || ''; if (st.configured) this.poll(); }).catch(() => {}); return; }
    if (SlskTab.status && !SlskTab.status.configured) return;
    this.off = false; this.poll();
  },
  poll() { return Downloads.poll(); },
  ingest(d) {
    this.err = '';
    this.groups = d.groups.map((g) => this.summarize(g));
    if (d.freed) Get.rescan(); // a held album was let go (finished, or kept as it is): into the library
    QuickGet.update(this.groups);
    const doneNow = new Set(this.groups.filter((g) => g.state === 'done' && !g.held).map((g) => g.key));
    if (this.seen) { const fresh = [...doneNow].filter((k) => !this.seen.has(k)); if (fresh.length) this.finished(fresh); }
    this.seen = doneNow;
    const failNow = new Set(this.groups.filter((g) => g.state === 'failed' && !g.cache).map((g) => g.key));
    if (this.failSeen) for (const k of failNow) if (!this.failSeen.has(k)) { const g = this.groups.find((x) => x.key === k); Hist.add('fail', g.name || g.dir, `${g.bad.length} song${g.bad.length === 1 ? '' : 's'} didn’t come through · ${g.user}`); }
    this.failSeen = failNow;
  },
  summarize(g) {
    const fs = g.files, n = fs.length;
    const st = (f) => String(f.state || '');
    const ok = fs.filter((f) => st(f).includes('Succeeded')).length;
    const bad = fs.filter((f) => /Errored|Rejected|TimedOut|Aborted|Failed/.test(st(f)));
    const cancelled = fs.filter((f) => st(f).includes('Cancelled')).length;
    const going = fs.filter((f) => st(f).includes('InProgress') || st(f).includes('Initializing'));
    const queued = fs.filter((f) => st(f).includes('Queued') || st(f).includes('Requested'));
    const size = fs.reduce((s, f) => s + (f.size || 0), 0), got = fs.reduce((s, f) => s + (st(f).includes('Succeeded') ? f.size || 0 : f.bytes || 0), 0);
    const speed = going.reduce((s, f) => s + (f.speed || 0), 0);
    const place = queued.map((f) => f.place).filter((p) => p != null).sort((a, b) => a - b)[0];
    const state = ok === n ? 'done' : going.length ? 'active' : queued.length ? 'queued' : bad.length ? 'failed' : cancelled === n ? 'cancelled' : ok ? 'done' : 'queued';
    return { ...g, key: g.user + '\u0001' + g.dir, tried: this.tried?.get(g.user + '\u0001' + g.dir), n, ok, bad, going: going.length, queued: queued.length, size, got, speed, place, state, pct: size ? Math.min(100, (got / size) * 100) : 0 };
  },
  render() {
    const n = this.groups.filter((g) => g.state === 'active' || g.state === 'queued').length;
    const badge = $('#slDlN'); if (badge) badge.textContent = n || '';
    const tn = $('#slTabN'); if (tn) tn.textContent = n || '';
    const list = $('#slDlList'); if (!list) return;
    const gs = this.groups.filter((g) => !g.cache);
    const extra = Fill.rowsHtml() + WebDl.rowsHtml() + Ytdl.rowsHtml() + Torr.rowsHtml();
    // the downloads column only takes room when there's something in it (or you asked for it)
    $('#slskPage').classList.toggle('dl-empty', !gs.length && !extra && !$('#slDetail')?.matches(':not([hidden])'));
    if (this.err && !gs.length && !extra) { list.innerHTML = `<p class="muted sl-dl-empty">${esc(this.err)}</p>`; return; }
    if (!gs.length && !extra) { list.innerHTML = `<p class="muted sl-dl-empty">Nothing downloading.</p>`; return; }
    const order = { active: 0, queued: 1, failed: 2, done: 3, cancelled: 4 };
    list.innerHTML = extra + gs.slice().sort((a, b) => order[a.state] - order[b.state]).map((g) => {
      const what = g.state === 'done' && g.held ? `${g.ok} of ${g.n} in` : g.state === 'done' ? ((g.to ? inLibrary(g.to) : this.dir && inLibrary(this.dir)) ? 'Done — in your library' : g.to ? `Done — in ${esc(baseName(g.to) || g.to)}` : 'Done')
        : g.state === 'active' ? `Downloading ${g.ok + g.going} of ${g.n}${g.speed ? ` · ${fmtSpeed(g.speed)}` : ''}`
        : g.state === 'queued' ? `Waiting for ${esc(g.user)}${g.place != null ? ` — ${ordinal(g.place)} in line` : ''}`
        : g.state === 'failed' ? `${g.bad.length} song${g.bad.length === 1 ? '' : 's'} didn't come through` : 'Cancelled';
      if (this.hunt.has(g.key)) return `<div class="dl-g hunting"><div class="dl-top"><b>${esc(g.name || g.dir)}</b></div><div class="dl-sub"><span class="spin-dot"></span> ${esc(this.hunt.get(g.key))}</div></div>`;
      return `<div class="dl-g ${g.state}${g.hunting ? ' hunting' : ''}" data-dlk="${esc(g.key)}"><div class="dl-top"><b title="${esc(g.dir)}">${esc(g.name || g.dir)}</b><button class="icon-btn dl-x" data-dlx="${esc(g.key)}" aria-label="${g.state === 'done' && !g.held ? 'Take off the list' : 'Stop and remove'}">${icon('x')}</button></div>
        <div class="dl-sub">${icon('user')} ${esc(g.user)} · ${fmtSize(g.got)} of ${fmtSize(g.size)}${g.to ? ` · to <span title="${esc(g.to)}">${esc(baseName(g.to) || g.to)}</span>` : ''}</div>
        <div class="dl-bar"><i style="width:${g.pct.toFixed(1)}%"></i></div>
        <div class="dl-state">${what}${g.state === 'failed' ? ` <button class="linkish" data-dlretry="${esc(g.key)}">Try again</button>` : ''}</div>
        ${g.held && g.ok ? `<div class="dl-held">${g.state === 'active' || g.state === 'queued' ? 'Goes in your library when every song is in' : 'Not in your library until the rest come'} · <button class="linkish" data-dlkeep="${esc(g.key)}">Keep the ${g.ok} that came</button></div>` : ''}</div>`;
    }).join('');
  },
  finished(keys) {
    const gs = keys.map((k) => this.groups.find((g) => g.key === k)).filter(Boolean), names = gs.map((g) => g.name);
    const shown = gs.filter((g) => !g.cache);
    if (shown.length) toast(shown.length === 1 ? `Downloaded ${shown[0].name}` : `Downloaded ${shown.length} albums`);
    for (const g of shown) Hist.add('dl', g.name || g.dir, `${g.n} song${g.n === 1 ? '' : 's'} · from ${g.user}`);
    void names;
    if ((this.dir && inLibrary(this.dir)) || gs.some((g) => g.to && inLibrary(g.to))) {
      clearTimeout(this.rescanT);
      this.rescanT = setTimeout(async () => { await api('/api/rescan', { method: 'POST' }).catch(() => {}); pollScan(); }, 2500);
    }
  },
  async cancel(key) {
    const g = this.groups.find((x) => x.key === key); if (!g) return;
    for (const f of g.files) if (!String(f.state).includes('Completed')) await api(`/api/slsk/download/${encodeURIComponent(g.user)}/${f.id}`, { method: 'DELETE' }).catch(() => {});
    this.poll();
  },
  /** ×: a finished download just leaves the list; one still going (or held back) is stopped, and what
      came of it is thrown away — it never reached your library. */
  async remove(key) {
    const g = this.groups.find((x) => x.key === key); if (!g) return;
    this.groups = this.groups.filter((x) => x !== g); this.render();
    if (g.state === 'done' && !g.held) { for (const f of g.files) await api(`/api/slsk/download/${encodeURIComponent(g.user)}/${f.id}`, { method: 'DELETE' }).catch(() => {}); }
    else await Downloads.act('slsk:' + g.user + '\u0001' + g.dir, 'cancel');
    this.poll();
  },
  /** Stop waiting: the songs that came go into the library as they are. */
  async keep(key) {
    const g = this.groups.find((x) => x.key === key); if (!g) return;
    await Downloads.act('slsk:' + g.user + '\u0001' + g.dir, 'keep');
  },
  async retry(key) {
    const g = this.groups.find((x) => x.key === key); if (!g) return;
    try { await api('/api/slsk/download', { body: { user: g.user, files: g.bad.map((f) => ({ filename: f.filename, size: f.size })) } }); toast('Asked again'); } catch (e) { toast.err(e.message); }
    this.poll();
  },
  async clear() { await api('/api/slsk/downloads/completed', { method: 'DELETE' }).catch((e) => toast.err(e.message)); this.poll(); },
  hunt: new Map(),
  /** Where a download's files land on this computer: its folder's own name, inside the download folder. */
  localDir(g) {
    const base = g.to || this.dir; if (!base) return '';
    const sep = base.includes('\\') ? '\\' : '/';
    return base.replace(/[\\/]+$/, '') + sep + baseName(String(g.dir).replace(/\\/g, '/'));
  },
  /** The album in your library that a download became (by its folder, else by artist and title). */
  album(g) {
    const d = this.localDir(g).replace(/\\/g, '/').toLowerCase();
    const byDir = d && S.albums.find((a) => !a.remote && String(a.folder || '').replace(/\\/g, '/').toLowerCase().startsWith(d));
    if (byDir) return byDir;
    const p = slParse({ dir: g.dir, files: [] });
    return p.album ? Have.album(p.artist || '', p.album) : null;
  },
  menu(key, x, y) {
    const g = this.groups.find((k) => k.key === key); if (!g) return;
    const live = g.state === 'active' || g.state === 'queued';
    const a = this.album(g), fr = Buddies.bySlsk(g.user);
    Menu.show(x, y, [
      a ? { label: 'Play', icon: 'play', act: () => P.playList(a.tracks, 0) } : null,
      a ? { label: 'Open the album', act: () => Stage.show(a) } : { label: 'Find in library', act: () => { const p = slParse({ dir: g.dir, files: [] }); Tabs.home({ source: { kind: 'library' }, view: S.view === 'songs' ? 'grid' : S.view, q: p.album || g.name || '' }); }, disabled: g.state !== 'done' },
      a ? { label: `Go to ${firstArtist(a.artist)}`, act: () => ArtistPage.open(firstArtist(a.artist)) } : null,
      { label: 'Show in folder', act: () => api('/api/fs/reveal', { body: { path: this.localDir(g) } }).catch((e) => toast.err(e.message)), disabled: !this.localDir(g) },
      '-',
      { label: 'Find another source', act: () => this.another(key), disabled: g.state === 'done' },
      g.state === 'failed' ? { label: 'Try again', act: () => this.retry(key) } : null,
      live ? { label: 'Cancel', act: () => this.cancel(key) } : null,
      '-',
      fr ? { label: `${fr.name}’s profile`, icon: 'user', act: () => Buddies.openProfile(fr.id) } : { label: `${g.user}’s profile`, icon: 'user', act: () => SlskUser.open(g.user) },
      { label: `Browse ${g.user}'s files`, act: () => SlskBrowse.open(g.user, g.dir) },
      { label: `Message ${g.user}`, act: () => SlskChat.open(g.user) },
      { label: 'Copy', sub: [
        { label: 'Folder name', act: () => copyText(g.name || g.dir, 'Copied') },
        { label: 'Folder on this computer', act: () => copyText(this.localDir(g), 'Copied'), disabled: !this.localDir(g) },
        { label: 'Username', act: () => copyText(g.user, 'Copied') },
      ] },
    ].filter(Boolean));
  },
  /** Drop this source (its half-done files too) and get the same album from someone else. */
  async another(key, auto) {
    const g = this.groups.find((k) => k.key === key); if (!g || this.hunt.has(key)) return false;
    const p = slParse({ dir: g.dir, files: g.files.map((f) => ({ name: baseName(String(f.filename).replace(/\\/g, '/')) })) });
    // what it is: the folder's own name when it says, else what was asked for (QuickGet), else the folder's last parts
    const job = QuickGet.jobs.find((j) => j.user === g.user && j.dir === g.dir);
    const segs = String(g.dir).split(/[\\/]/).filter(Boolean);
    let artist = p.artist || job?.artist || '', album = p.album || job?.w?.album || job?.title || '';
    if (`${artist} ${album}`.replace(/[^\p{L}\p{N}]/gu, '').length < 3) { album = segs.slice(-1)[0] || g.name || ''; artist = artist || segs.slice(-2, -1)[0] || ''; }
    const w = { kind: 'album', artist, album, minTracks: Math.max(1, Math.floor(g.n * 0.8)) };
    this.hunt.set(key, 'Looking for another source…'); this.render();
    try {
      await api('/api/slsk/scrap', { body: { user: g.user, dir: g.dir } }).catch(() => {});
      const exclude = new Set([g.user, ...(g.tried || [])]);
      const fmt = /flac/i.test(g.files[0]?.filename || '') ? 'flac' : 'any';
      const c = await SlAuto.find(w, { exclude, fmt, qual: 'any', settle: true });
      if (!c.best) { toast(`No one else has ${p.album || g.name} right now`); return false; }
      await api('/api/slsk/download', { body: { user: c.best.r.user, files: c.best.files.map((f) => ({ filename: f.filename, size: f.size })), to: g.to || null } });
      this.tried.set(c.best.r.user + '\u0001' + c.best.r.dir, [...exclude]);
      if (!auto) toast(`Getting ${p.album || g.name} from ${c.best.r.user}`);
      return true;
    } catch (e) { toast.err(e.message); return false; }
    finally { this.hunt.delete(key); this.poll(); }
  },
  tried: new Map(),
};
/* A stackable dialog (above the page and above other dialogs): used by the Soulseek tools and the
   folder picker, which can open on top of each other. Esc closes the top one. */
const Dlg = {
  stack: [],
  open(html, { cls = '', label = '', width = 560, onClose } = {}) {
    const wrap = h('div', { class: 'modal-wrap dlg' });
    wrap.innerHTML = `<div class="modal ${cls}" role="dialog" aria-modal="true" aria-label="${esc(label)}" style="width:min(${width}px,100%)">${html}</div>`;
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) wrap._down = true; });
    wrap.addEventListener('click', (e) => { if (e.target === wrap && wrap._down) this.close(wrap); wrap._down = false; if (e.target.closest('[data-dlg-x]')) this.close(wrap); });
    wrap._onClose = onClose;
    document.body.append(wrap); this.stack.push(wrap);
    requestAnimationFrame(() => (wrap.querySelector('[autofocus]') || wrap.querySelector('input, button:not([data-dlg-x])'))?.focus());
    return wrap;
  },
  close(wrap = this.stack.at(-1)) {
    if (!wrap) return;
    this.stack = this.stack.filter((w) => w !== wrap);
    wrap.remove(); wrap._onClose?.();
  },
  head(title, sub = '') { return `<header><h2>${title}</h2>${sub}<button class="icon-btn" data-dlg-x aria-label="Close">${icon('x')}</button></header>`; },
};

/* Questions, asked in the app's own look (never the browser's grey boxes). Enter = the main choice,
   Esc / clicking outside = no. */
const Ask = {
  choose({ title, text = '', options, cancel = 'Cancel', width = 440 }) {
    return new Promise((res) => {
      let done = false;
      const fin = (v) => { if (done) return; done = true; res(v); };
      const w = Dlg.open(`<div class="ask"><h2>${esc(title)}</h2>${text ? `<p>${text}</p>` : ''}
        <div class="ask-btns">${cancel ? `<button class="bubble ghost" data-ask="">${esc(cancel)}</button>` : ''}${options.map((o, i) => `<button class="bubble${o.danger ? ' danger' : i === options.length - 1 ? ' pink' : ''}" data-ask="${esc(o.v)}" ${i === options.length - 1 ? 'autofocus' : ''}>${esc(o.label)}</button>`).join('')}</div></div>`,
      { label: title, width, cls: 'ask-modal', onClose: () => fin(null) });
      w.addEventListener('click', (e) => { const b = e.target.closest('[data-ask]'); if (!b) return; const v = b.dataset.ask; fin(v === '' ? null : v); Dlg.close(w); });
    });
  },
  async confirm(title, text = '', ok = 'OK', danger = false) { return (await this.choose({ title, text, options: [{ v: 'y', label: ok, danger }] })) === 'y'; },
  prompt(title, value = '', { ok = 'OK', placeholder = '' } = {}) {
    return new Promise((res) => {
      let done = false;
      const fin = (v) => { if (done) return; done = true; res(v); };
      const w = Dlg.open(`<form class="ask"><h2>${esc(title)}</h2><input class="field" value="${esc(value)}" placeholder="${esc(placeholder)}" spellcheck="false" autofocus>
        <div class="ask-btns"><button class="bubble ghost" type="button" data-ask-x>Cancel</button><button class="bubble pink" type="submit">${esc(ok)}</button></div></form>`,
      { label: title, width: 420, cls: 'ask-modal', onClose: () => fin(null) });
      const inp = $('input', w); requestAnimationFrame(() => { inp.focus(); inp.select(); });
      $('form', w).onsubmit = (e) => { e.preventDefault(); fin(inp.value.trim()); Dlg.close(w); };
      $('[data-ask-x]', w).onclick = () => Dlg.close(w);
    });
  },
};

/* Choosing a folder on this computer (for "Download to…"): the places you'd expect, drives, and the
   folders in each, with a way to make a new one. Remembers where you last saved. */
const FolderPicker = {
  /** The last folder used for "Download to…" — where the next one starts. */
  last() { return SlskTab.status?.last_to || LS.get('dlToRecent', [])[0] || ''; },
  /** The system's own chooser when there is one (Windows), opened at the last folder; otherwise ours. */
  async pick(title = 'Choose a folder', start = this.last()) {
    if (this.native !== false) {
      try {
        const r = await api(`/api/fs/pick?title=${encodeURIComponent(title)}&start=${encodeURIComponent(start || '')}`);
        if (r.native) { if (r.path) this.remember(r.path); return r.path || null; }
        this.native = false;
      } catch { this.native = false; }
    }
    const p = await this.ours(title, start);
    if (p) this.remember(p);
    return p;
  },
  remember(p) { LS.set('dlToRecent', [p, ...LS.get('dlToRecent', []).filter((x) => x !== p)].slice(0, 5)); if (SlskTab.status) SlskTab.status.last_to = p; },
  ours(title, start) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (done) return; done = true; Dlg.close(w); resolve(v); };
      const recent = LS.get('dlToRecent', []);
      const w = Dlg.open(`${Dlg.head(esc(title))}
        <div class="fp"><div class="fp-side" id="fpSide"></div><div class="fp-main"><div class="fp-path"><button class="icon-btn" data-fp="up" title="Up one folder" aria-label="Up one folder">${icon('left')}</button><input class="field" id="fpPath" spellcheck="false" aria-label="Folder"></div><div class="fp-list" id="fpList" role="listbox"></div></div></div>
        <footer><button class="bubble ghost" data-fp="new">New folder…</button><span class="spacer"></span><button class="bubble" data-fp="cancel">Cancel</button><button class="bubble pink" data-fp="ok">Choose this folder</button></footer>`,
      { cls: 'fp-modal', label: title, width: 760, onClose: () => { if (!done) { done = true; resolve(null); } } });
      let cur = '';
      const go = async (path) => {
        const list = $('#fpList', w);
        try {
          const d = await api(`/api/fs/dirs?path=${encodeURIComponent(path || '')}`);
          if (!path) {
            const side = [...recent.map((p) => ({ label: baseName(p) || p, path: p, recent: true })), ...d.places, ...d.drives];
            $('#fpSide', w).innerHTML = side.map((x) => `<button class="nav-item" data-fpgo="${esc(x.path)}" title="${esc(x.path)}">${icon(x.recent ? 'timer' : 'library')}<span>${esc(x.label)}</span></button>`).join('')
              + (S.roots.length ? `<h4>Music folders</h4>${S.roots.map((r) => `<button class="nav-item" data-fpgo="${esc(r)}" title="${esc(r)}">${icon('disc')}<span>${esc(baseName(r) || r)}</span></button>`).join('')}` : '');
            return go(start || recent[0] || d.places.find((p) => p.label === 'Music')?.path || d.places[0]?.path || d.drives[0]?.path || '/');
          }
          cur = d.path; $('#fpPath', w).value = cur; w._parent = d.parent;
          list.innerHTML = d.dirs.length ? d.dirs.map((n) => `<button class="fp-dir" data-fpdir="${esc(n)}">${icon('library')}<span>${esc(n)}</span></button>`).join('') : '<p class="muted fp-empty">No folders in here.</p>';
          $$('[data-fpgo]', w).forEach((b) => b.setAttribute('aria-current', b.dataset.fpgo === cur));
        } catch (e) { list.innerHTML = `<p class="err fp-empty">${esc(e.message)}</p>`; }
      };
      const join = (a, b) => a + (a.endsWith('/') || a.endsWith('\\') ? '' : a.includes('\\') ? '\\' : '/') + b;
      w.addEventListener('click', async (e) => {
        const g = e.target.closest('[data-fpgo]'); if (g) return go(g.dataset.fpgo);
        const d = e.target.closest('[data-fpdir]'); if (d) { if (e.detail >= 2) return; return go(join(cur, d.dataset.fpdir)); }
        const a = e.target.closest('[data-fp]')?.dataset.fp;
        if (a === 'up' && w._parent) go(w._parent);
        else if (a === 'cancel') finish(null);
        else if (a === 'ok') { if (!cur) return; LS.set('dlToRecent', [cur, ...recent.filter((x) => x !== cur)].slice(0, 5)); finish(cur); }
        else if (a === 'new') {
          const name = await Ask.prompt('New folder', '', { ok: 'Create', placeholder: 'Folder name' }); if (!name) return;
          try { const r = await api('/api/fs/mkdir', { body: { path: cur, name } }); go(r.path); } catch (er) { toast.err(er.message); }
        }
      });
      $('#fpPath', w).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(e.target.value.trim()); } });
      go('');
    });
  },
};

/* Buddies, bans and ignores, as Soulseek has them. Bans and blocked addresses also go to the Soulseek
   engine itself (they can't download from you); ignoring only hides people's results and messages here. */
const SlskLists = {
  l: { buddies: [], banned: [], ignored: [], blocked_ips: [], ignored_ips: [] },
  async load() { try { this.l = await api('/api/slsk/lists'); } catch {} return this.l; },
  has(list, user) { const v = this.l[list] || []; return v.some((x) => (x.user ?? x).toLowerCase() === user.toLowerCase()); },
  async set(list, user, on) {
    try {
      const r = await api('/api/slsk/lists', { body: { list, user, on } });
      this.l = r.lists;
      const what = { buddies: on ? `${user} is on your buddy list` : `${user} is off your buddy list`, banned: on ? `Banned ${user} — they can't download from you, and their results are hidden` : `Unbanned ${user}`,
        ignored: on ? `Ignoring ${user}` : `Not ignoring ${user} any more`, blocked_ips: on ? `Blocked ${r.ip}${user ? ` (${user})` : ''}` : `Unblocked ${user}'s address`, ignored_ips: on ? `Ignoring ${r.ip}` : `Not ignoring ${user}'s address any more` }[list];
      toast(what);
      if (Slsk.id) Slsk.poll(); else SlskTab.render(true);
    } catch (e) { toast.err(e.message); }
  },
};

/* The right-click menu for Soulseek results — files in the open folder, or a whole folder — laid out
   the way Soulseek clients do it. */
const SlskMenu = {
  /** Ask the user for these files (optionally "to" a folder they chose). */
  async get(r, files, to) {
    try {
      await api('/api/slsk/download', { body: { user: r.user, files: files.map((f) => ({ filename: f.filename, size: f.size })), to } });
      const all = r.files && files.length === r.files.length;
      toast(`Asked ${r.user} for ${all ? r.album || r.name : `${files.length} file${files.length === 1 ? '' : 's'}`}${to ? ` — going to ${baseName(to) || to}` : ''}`);
      SlskDl.watch(); SlskDl.poll(); return true;
    } catch (e) { toast.err(e.message); return false; }
  },
  /** The whole folder, as the user has it now (the search only showed the files that matched). */
  async getFolder(r, to) {
    toast(`Asking ${r.user} for the whole folder…`);
    try {
      const d = await api(`/api/slsk/user/${encodeURIComponent(r.user)}/dir`, { body: { dir: r.dir } });
      const files = d.dirs.flatMap((x) => x.files);
      if (!files.length) return toast(`${r.user} didn't send that folder`);
      return this.get({ ...r, files }, files, to);
    } catch (e) { toast.err(e.message); }
  },
  /** The right-click menu's items, in the order and with the ones ticked in Settings → Soulseek. */
  ITEMS: [
    ['quick', 'Quick download & play', 'get'], ['dlfiles', 'Download File(s)', 'get'], ['dlfilesto', 'Download File(s) To…', 'get'], ['dlfolder', 'Download Folder(s)', 'get'], ['dlfolderto', 'Download Folder(s) To…', 'get'],
    ['browse', 'Browse Folder(s)', 'look'], ['props', 'File Properties', 'look'], ['copy', 'Copy ▸', 'more'], ['users', 'User(s) ▸', 'more'],
  ],
  layout() {
    const saved = LS.get('slMenu', null);
    const all = this.ITEMS.map((x) => x[0]);
    if (!saved) return this.ITEMS.map(([k]) => ({ k, on: k !== 'quick' }));
    const seen = new Set(saved.map((x) => x.k));
    return [...saved.filter((x) => all.includes(x.k)), ...all.filter((k) => !seen.has(k)).map((k) => ({ k, on: true }))];
  },
  files(r, files, x, y, folder = false) {
    const n = files.length;
    const slink = (p) => `slsk://${r.user}/${String(p).replace(/\\/g, '/')}`;
    const make = {
      quick: () => ({ label: 'Quick download & play', act: () => QuickGet.fromResult(r, files) }),
      dlfiles: () => ({ label: 'Download File(s)', act: () => this.get(r, files) }),
      dlfilesto: () => ({ label: 'Download File(s) To…', act: async () => { const to = await FolderPicker.pick(`Download ${n} file${n === 1 ? '' : 's'} to…`); if (to) this.get(r, files, to); } }),
      dlfolder: () => ({ label: 'Download Folder(s)', act: () => this.getFolder(r) }),
      dlfolderto: () => ({ label: 'Download Folder(s) To…', act: async () => { const to = await FolderPicker.pick(`Download the folder “${r.name}” to…`); if (to) this.getFolder(r, to); } }),
      browse: () => ({ label: 'Browse Folder(s)', act: () => SlskBrowse.open(r.user, r.dir) }),
      props: () => ({ label: 'File Properties', act: () => this.props(r, files) }),
      copy: () => ({ label: 'Copy', sub: [
        { label: n > 1 ? 'File Paths' : 'File Path', act: () => copyText(files.map((f) => f.filename).join('\n'), 'Copied') },
        { label: n > 1 ? 'File Names' : 'File Name', act: () => copyText(files.map((f) => f.name).join('\n'), 'Copied') },
        { label: 'Folder Path', act: () => copyText(r.dir, 'Copied') },
        { label: n > 1 ? 'File Links (slsk://)' : 'File Link (slsk://)', act: () => copyText(files.map((f) => slink(f.filename)).join('\n'), 'Copied') },
        { label: 'Folder Link (slsk://)', act: () => copyText(slink(r.dir) + '/', 'Copied') },
        '-', { label: 'Username', act: () => copyText(r.user, 'Copied') },
        { label: 'Artist and Album', act: () => copyText([r.artist, r.album].filter(Boolean).join(' - '), 'Copied') },
      ] }),
      users: () => ({ label: 'User(s)', sub: this.userItems(r.user) }),
    };
    const group = Object.fromEntries(this.ITEMS.map(([k, , g]) => [k, g]));
    const items = [{ label: folder ? `${r.album || r.name} · ${n}` : `${n} file${n === 1 ? '' : 's'}` }];
    let last = null;
    for (const { k, on } of this.layout()) {
      if (!on || !make[k]) continue;
      if (last && group[k] !== last) items.push('-');
      items.push(make[k]()); last = group[k];
    }
    Menu.show(x, y, items, { minWidth: 230 });
  },
  userItems(user) {
    const L = SlskLists;
    return [
      { label: user },
      { label: 'Send Message', act: () => SlskChat.open(user) },
      { label: 'Show User Info', act: () => SlskUser.open(user) },
      { label: 'Browse Files', act: () => SlskBrowse.open(user) },
      { label: 'Show IP Address', act: () => SlskUser.ip(user) },
      { label: 'Gift Privileges…', disabled: true, act: () => {} },
      '-',
      { label: 'Add to Buddy List', check: L.has('buddies', user), act: () => L.set('buddies', user, !L.has('buddies', user)) },
      { label: 'Ban User', check: L.has('banned', user), act: () => L.set('banned', user, !L.has('banned', user)) },
      { label: 'Ignore User', check: L.has('ignored', user), act: () => L.set('ignored', user, !L.has('ignored', user)) },
      { label: "Block User's IP Address", check: L.has('blocked_ips', user), act: () => L.set('blocked_ips', user, !L.has('blocked_ips', user)) },
      { label: "Ignore User's IP Address", check: L.has('ignored_ips', user), act: () => L.set('ignored_ips', user, !L.has('ignored_ips', user)) },
      '-',
      { label: "Select User's Results", act: () => { Slsk.filt.user = user; SlskTab.closeDetail(); SlskTab.render(true); toast(`Showing only ${user}'s folders`); } },
    ];
  },
  user(user, x, y) { Menu.show(x, y, this.userItems(user), { minWidth: 230 }); },
  props(r, files) {
    const row = (k, v) => (v || v === 0 ? `<tr><th>${k}</th><td>${v}</td></tr>` : '');
    const one = (f) => `<table class="slp-t">
      ${row('File', esc(f.name))}${row('Folder', `<span class="slp-path">${esc(r.dir)}</span>`)}${row('Size', `${fmtSize(f.size)} <span class="muted">(${(+f.size || 0).toLocaleString()} bytes)</span>`)}
      ${row('Format', esc((f.ext || '').toUpperCase()))}${row('Bitrate', f.bitrate ? `${f.bitrate} kbps` : '')}${row('Sample rate', f.sample_rate ? `${+(f.sample_rate / 1000).toFixed(1)} kHz` : '')}
      ${row('Bit depth', f.bit_depth ? `${f.bit_depth}-bit` : '')}${row('Length', f.length ? fmt(f.length) : '')}</table>`;
    const tot = files.reduce((s, f) => s + (+f.size || 0), 0), len = files.reduce((s, f) => s + (+f.length || 0), 0);
    Dlg.open(`${Dlg.head(files.length === 1 ? 'File Properties' : `${files.length} Files`)}
      <div class="pane slp">
        <table class="slp-t slp-who">${row('User', `<button class="linkish" data-slpuser="${esc(r.user)}">${esc(r.user)}</button>`)}${row('Upload slot', r.free_slot ? 'Free — would start right away' : r.queue != null ? `Busy — ${r.queue} in their queue` : '')}${row('Speed', r.speed ? fmtSpeed(r.speed) : '')}
        ${files.length > 1 ? row('Total', `${fmtSize(tot)}${len ? ` · ${fmtLong(len)}` : ''}`) : ''}</table>
        ${files.slice(0, 60).map(one).join('<hr>')}${files.length > 60 ? `<p class="muted">…and ${files.length - 60} more.</p>` : ''}
      </div>
      <footer><span class="spacer"></span><button class="bubble" data-dlg-x>Close</button><button class="bubble pink" data-slpdl>${icon('dl')} Download</button></footer>`, { label: 'File Properties', width: 560 })
      .addEventListener('click', (e) => {
        if (e.target.closest('[data-slpdl]')) { Dlg.close(); this.get(r, files); }
        const u = e.target.closest('[data-slpuser]'); if (u) { const b = u.getBoundingClientRect(); this.user(u.dataset.slpuser, b.left, b.bottom + 4); }
      });
  },
};

/** Someone's details, as their Soulseek client describes them. */
const SlskUser = {
  async open(user) {
    const w = Dlg.open(`${Dlg.head(`${icon('user')} ${esc(user)}`)}<div class="pane slu" id="sluBody"><div class="slu-top"><div class="slu-pic sk-b"></div><div style="flex:1"><i class="sk-b sk-l"></i><i class="sk-b sk-s" style="margin-top:8px"></i></div></div><p class="muted" hidden><span class="spin-dot"></span> Asking ${esc(user)}…</p></div>
      <footer><button class="bubble" data-slu="msg">Send message</button><button class="bubble" data-slu="browse">Browse files</button><span class="spacer"></span><button class="bubble" data-slu="more">More ›</button></footer>`, { label: `User ${user}`, width: 520 });
    w.addEventListener('click', (e) => {
      const a = e.target.closest('[data-slu]')?.dataset.slu;
      if (a === 'msg') { Dlg.close(w); SlskChat.open(user); }
      if (a === 'browse') { Dlg.close(w); SlskBrowse.open(user); }
      if (a === 'more') { const b = e.target.closest('button').getBoundingClientRect(); SlskMenu.user(user, b.left, b.top - 8); }
    });
    try {
      const d = await api(`/api/slsk/user/${encodeURIComponent(user)}`);
      const i = d.info || {}, st = d.status || {};
      const row = (k, v) => (v || v === 0 ? `<tr><th>${k}</th><td>${v}</td></tr>` : '');
      const pres = st.presence || (st.error ? 'Offline' : '');
      const fr = Buddies.bySlsk(user), code = (String(i.description || '').match(/cdshelf-[A-Za-z0-9_-]{20,}/) || [])[0];
      const extra = fr ? `<div class="slu-cd">${icon('peers')} <span><b>${esc(fr.name)}</b> on Meowzter — your friend</span><button class="bubble small pink" data-slu="cd">Their profile</button></div>`
        : code ? `<div class="slu-cd">${icon('peers')} <span>Uses Meowzter</span><button class="bubble small pink" data-slu="add">Add as friend</button></div>` : '';
      w.addEventListener('click', async (e) => {
        const a2 = e.target.closest('[data-slu]')?.dataset.slu;
        if (a2 === 'cd') { Dlg.close(w); Buddies.openProfile(fr.id); }
        if (a2 === 'add') { const b2 = e.target.closest('button'); b2.disabled = true; const f2 = await api('/api/buddy/accept', { body: { code } }).catch((er) => (toast.err(er.message), null)); if (f2) { toast(`${f2.name} is your friend now`); await Buddies.load(); Buddies.profilesSoon(); } else b2.disabled = false; }
      });
      $('#sluBody', w).innerHTML = `<div class="slu-top"><div class="slu-pic"><img src="/api/slsk/user/${encodeURIComponent(user)}/picture" alt="" onerror="this.remove()"><span>${esc(user.slice(0, 1).toUpperCase())}</span></div>${extra}</div><table class="slp-t">
        ${row('Status', `<i class="dot ${pres === 'Online' ? 'on' : pres === 'Away' ? 'warn' : 'off'}"></i> ${esc(pres || 'Unknown')}${st.isPrivileged ? ' · <b>privileged</b>' : ''}`)}
        ${row('Upload slots', i.error ? '' : `${i.uploadSlots ?? '?'}${i.hasFreeUploadSlot ? ' — one is free now' : ' — all busy'}`)}
        ${row('Queue', i.error ? '' : `${i.queueLength ?? 0} waiting`)}
        ${row('Address', d.ip ? `${esc(d.ip)}${d.port ? `:${d.port}` : ''}` : '')}
        ${row('Your lists', ['buddies', 'banned', 'ignored'].filter((l) => SlskLists.has(l, user)).map((l) => ({ buddies: 'buddy', banned: 'banned', ignored: 'ignored' }[l])).join(', ') || '')}</table>
        ${i.description ? `<h4>About them</h4><p class="slu-desc">${esc(i.description)}</p>` : i.error ? `<p class="muted">${esc(i.error)}</p>` : '<p class="muted">They haven’t written anything about themselves.</p>'}`;
    } catch (e) { $('#sluBody', w).innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  },
  async ip(user) {
    try {
      const d = await api(`/api/slsk/user/${encodeURIComponent(user)}`);
      if (!d.ip) return toast.err(`Couldn't get ${user}'s address — they may be offline`);
      const w = Dlg.open(`${Dlg.head(`${esc(user)}'s address`)}<div class="pane"><p class="slu-ip">${esc(d.ip)}${d.port ? `<span class="muted">:${d.port}</span>` : ''}</p></div>
        <footer><span class="spacer"></span><button class="bubble" data-dlg-x>Close</button><button class="bubble pink" data-ipc>${icon('copy')} Copy</button></footer>`, { label: 'IP address', width: 380 });
      w.addEventListener('click', (e) => { if (e.target.closest('[data-ipc]')) copyText(d.ip, 'Address copied'); });
    } catch (e) { toast.err(e.message); }
  },
};

/* Everything a user shares: folders on the left (with a filter), the open folder's files on the right.
   Downloads work just like they do from a search. */
const SlskBrowse = {
  async open(user, focus) {
    const w = Dlg.open(`${Dlg.head(`Files shared by ${esc(user)}`, '<span class="slb-n" id="slbN"></span>')}
      <div class="slb"><div class="slb-left"><input class="field" id="slbQ" placeholder="Filter folders" spellcheck="false" aria-label="Filter folders"><div class="slb-dirs" id="slbDirs"><p class="muted slb-wait"><span class="spin-dot"></span> ${focus ? 'Opening the folder…' : `Asking ${esc(user)} for their list of files…`}</p></div></div>
      <div class="slb-right" id="slbFiles"><p class="muted slb-wait">Pick a folder.</p></div></div>`, { cls: 'slb-modal', label: `Files shared by ${user}`, width: 1060 });
    let dirs = [], cur = null, full = false;
    const short = (d) => d.replace(/^@@[^\\/]+[\\/]/, '');
    const drawDirs = () => {
      const q = norm($('#slbQ', w).value || ''), list = q ? dirs.filter((d) => norm(d.name).includes(q)) : dirs;
      $('#slbN', w).textContent = dirs.length ? `${dirs.length} folder${dirs.length === 1 ? '' : 's'}${full ? '' : ' so far'}` : '';
      $('#slbDirs', w).innerHTML = list.slice(0, 800).map((d) => `<button class="slb-dir" data-slbd="${esc(d.name)}" aria-current="${cur && cur.name === d.name}" title="${esc(d.name)}"><span>${esc(short(d.name))}</span><small>${d.files.length}</small></button>`).join('')
        + (list.length > 800 ? `<p class="muted slb-wait">${list.length - 800} more — narrow it down with the filter.</p>` : '')
        + (!full ? `<button class="bubble small slb-all" data-slb="all">${icon('peers')} Browse everything they share</button>` : '');
    };
    const drawFiles = (d) => {
      cur = d;
      const audio = d.files.filter((f) => /^(flac|mp3|m4a|aac|ogg|oga|opus|wav|aif|aiff|alac|ape|wv|wma|dsf|dff|mpc)$/i.test(f.ext)).length;
      $('#slbFiles', w).innerHTML = `<div class="slb-head"><b title="${esc(d.name)}">${esc(baseName(d.name.replace(/\\/g, '/')) || d.name)}</b><span class="muted">${d.files.length} files · ${audio} songs · ${fmtSize(d.files.reduce((s, f) => s + (+f.size || 0), 0))}</span>
          <span class="spacer"></span><button class="bubble pink" data-slb="dl">${icon('dl')} Download folder</button><button class="bubble" data-slb="dlto">To…</button></div>
        <div class="sld-files slb-files">${d.files.map((f, i) => `<div class="sld-f" data-bi="${i}"><span></span><span class="sld-n" title="${esc(f.name)}">${esc(f.name)}<small>${esc([String(f.ext || '').toUpperCase(), f.bitrate ? `${f.bitrate} kbps` : '', f.bit_depth && f.sample_rate ? `${f.bit_depth}/${+(f.sample_rate / 1000).toFixed(1)}` : ''].filter(Boolean).join(' · '))}</small></span><span>${f.length ? fmt(f.length) : ''}</span><span>${fmtSize(f.size)}</span></div>`).join('')}</div>`;
      $$('[data-slbd]', w).forEach((b) => b.setAttribute('aria-current', b.dataset.slbd === d.name));
    };
    const asR = (d, files) => ({ user, dir: d.name, name: baseName(d.name.replace(/\\/g, '/')), album: baseName(d.name.replace(/\\/g, '/')), files: files || d.files });
    const all = async () => {
      $('#slbDirs', w).innerHTML = `<p class="muted slb-wait"><span class="spin-dot"></span> Asking ${esc(user)} for their list of files… (big collections take a while)</p>`;
      try { const d = await api(`/api/slsk/user/${encodeURIComponent(user)}/browse`); dirs = d.dirs.filter((x) => x.files.length); full = true; drawDirs(); if (!cur && dirs[0]) drawFiles(dirs[0]); }
      catch (e) { $('#slbDirs', w).innerHTML = `<p class="err slb-wait">${esc(e.message)}</p>`; }
    };
    w.addEventListener('input', (e) => { if (e.target.id === 'slbQ') drawDirs(); });
    w.addEventListener('click', async (e) => {
      const d = e.target.closest('[data-slbd]'); if (d) return drawFiles(dirs.find((x) => x.name === d.dataset.slbd));
      const a = e.target.closest('[data-slb]')?.dataset.slb;
      if (a === 'all') return all();
      if (a === 'dl' && cur) return SlskMenu.get(asR(cur), cur.files);
      if (a === 'dlto' && cur) { const to = await FolderPicker.pick(`Download “${baseName(cur.name.replace(/\\/g, '/'))}” to…`); if (to) SlskMenu.get(asR(cur), cur.files, to); }
    });
    w.addEventListener('contextmenu', (e) => {
      const f = e.target.closest('[data-bi]'), dd = e.target.closest('[data-slbd]');
      if (f && cur) { e.preventDefault(); return SlskMenu.files(asR(cur), [cur.files[+f.dataset.bi]], e.clientX, e.clientY); }
      if (dd) { e.preventDefault(); const x = dirs.find((z) => z.name === dd.dataset.slbd); if (x) SlskMenu.files(asR(x), x.files, e.clientX, e.clientY, true); }
    });
    if (focus) {
      try { const d = await api(`/api/slsk/user/${encodeURIComponent(user)}/dir`, { body: { dir: focus } }); dirs = d.dirs.filter((x) => x.files.length); drawDirs(); if (dirs[0]) drawFiles(dirs[0]); }
      catch (e) { $('#slbDirs', w).innerHTML = `<p class="err slb-wait">${esc(e.message)}</p>`; }
    } else all();
  },
};

/* Private messages: a conversation with one person, kept up to date while it's open. */
const SlskChat = {
  t: 0,
  async list() {
    let chats = [];
    try { chats = (await api('/api/slsk/chat')).chats || []; } catch (e) { return toast.err(e.message); }
    const w = Dlg.open(`${Dlg.head('Messages')}<div class="pane slc-list">${chats.length ? chats.map((c) => `<button class="nav-item" data-slcu="${esc(c.username)}">${icon('user')}<span>${esc(c.username)}</span>${c.unAcknowledgedMessageCount ? `<b class="sl-n">${c.unAcknowledgedMessageCount}</b>` : ''}</button>`).join('') : '<p class="muted">No conversations yet</p>'}</div>`, { label: 'Messages', width: 420 });
    w.addEventListener('click', (e) => { const u = e.target.closest('[data-slcu]'); if (u) { Dlg.close(w); this.open(u.dataset.slcu); } });
  },
  open(user) {
    clearTimeout(this.t);
    const w = Dlg.open(`${Dlg.head(`${icon('user')} ${esc(user)}`)}<div class="slc" id="slcLog"><p class="muted">Loading…</p></div>
      <form class="slc-form" id="slcForm"><input class="field" id="slcIn" placeholder="Write a message" autocomplete="off" autofocus aria-label="Message"><button class="bubble pink" type="submit">Send</button></form>`,
    { cls: 'slc-modal', label: `Messages with ${user}`, width: 520, onClose: () => clearTimeout(this.t) });
    let last = '';
    const load = async () => {
      if (!w.isConnected) return;
      try {
        const d = await api(`/api/slsk/chat/${encodeURIComponent(user)}`);
        const html = d.messages.length ? d.messages.map((m) => `<div class="slc-m ${m.direction === 'Out' ? 'out' : 'in'}"><p>${esc(m.message)}</p><small>${esc(new Date(m.timestamp).toLocaleString([], { hour: '2-digit', minute: '2-digit', month: 'short', day: 'numeric' }))}</small></div>`).join('')
          : `<p class="muted">Say hello — ask before taking a lot, and say thanks.</p>`;
        if (html !== last) { last = html; const log = $('#slcLog', w); log.innerHTML = html; log.scrollTop = log.scrollHeight; }
      } catch (e) { $('#slcLog', w).innerHTML = `<p class="err">${esc(e.message)}</p>`; }
      this.t = setTimeout(load, 3000);
    };
    $('#slcForm', w).addEventListener('submit', async (e) => {
      e.preventDefault(); const inp = $('#slcIn', w), text = inp.value.trim(); if (!text) return;
      inp.value = '';
      try { await api(`/api/slsk/chat/${encodeURIComponent(user)}`, { body: { text } }); clearTimeout(this.t); load(); } catch (er) { toast.err(er.message); inp.value = text; }
    });
    load();
  },
  /** The unread count on the Messages button. */
  async badge() {
    try { const c = (await api('/api/slsk/chat')).chats || []; const n = c.reduce((s, x) => s + (x.unAcknowledgedMessageCount || 0), 0); const b = $('#slChatN'); if (b) b.textContent = n || ''; } catch {}
  },
};

/** Search Soulseek for something (from a Spotify album or song). Words that only get in the way of a
    folder-name search — "(Remastered 2011)", "- Deluxe Edition", "feat. …" — are left out. */
