import { CaseStage, CaseThumbs, CrateScene, webglOK, THUMB_VER } from '/web/case3d.js';
/* =====================================================================
   MEOWZTER — front end
   Sections: utils · state · colours · views (albums/songs) ·
   jewel-case stage · player + EQ · drawers · visualizer · menus ·
   tag studio · settings · boot
   ===================================================================== */

// ---------------------------------------------------------------- utils
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC_MAP[c]);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
/* (v33) Meowzter's own "Less motion" setting (the system's is ignored: Windows' "Animation effects" off froze everything) */
const lessMotion = () => document.documentElement.classList.contains('less-motion');
try { if (localStorage.getItem('cdshelf.lessMotion') === 'true') document.documentElement.classList.add('less-motion'); } catch {}

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : String(k));
  return el;
}
const icon = (id) => `<svg class="i"><use href="#i-${id}"/></svg>`;
/** Filled transport glyphs in the Foo Alduin blue. */
const glyph = (id) => `<svg class="i"><use href="#i-${id}"/></svg>`;
/** Moving "now playing" bars. They freeze when playback pauses (see app.css). */
const WAVE = '<span class="wave" aria-hidden="true"><i></i><i></i><i></i><i></i></span>';

function fmt(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const hh = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = String(sec % 60).padStart(2, '0');
  return hh ? `${hh}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
function fmtLong(sec) {
  if (sec < 60) return `${Math.round(sec)} sec`;
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)} hr ${m % 60} min` : `${m} min`;
}
async function api(path, opts = {}) {
  const init = { method: opts.method || (opts.body ? 'POST' : 'GET'), headers: {} };
  if (opts.body !== undefined) { init.body = JSON.stringify(opts.body); init.headers['content-type'] = 'application/json'; }
  const r = await fetch(path, init);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `${r.status} ${r.statusText}`);
  return j;
}
let toastTimer;
/** A short message: in the top bar, beside the scan status (in a separate window, over the bottom). */
/* No toasts. What happened goes into History (the clock at the top right pings); only something that
   went wrong is said out loud, as plain words in the top bar (or over the page when the bar is covered). */
function toast(msg, problem) {
  if (!msg) return;
  if (!problem) { try { Hist.add('note', String(msg), ''); } catch { /* before the history exists */ } return; }
  const bar = !POP && document.getElementById('tbStatus');
  const covered = document.body.matches('.stage-open, .fsl-open') || !!document.querySelector('#modalRoot .modal');
  if (bar && !covered) {
    let m = document.getElementById('tbMsg');
    if (!m) { m = document.createElement('span'); m.className = 'tb-msg'; m.id = 'tbMsg'; m.setAttribute('role', 'status'); bar.append(m); }
    m.textContent = msg; m.hidden = false;
    m.classList.remove('show'); void m.offsetWidth; m.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { m.classList.remove('show'); setTimeout(() => { if (!m.classList.contains('show')) m.hidden = true; }, 400); }, 4200);
    return;
  }
  document.getElementById('tbMsg')?.classList.remove('show');
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}
toast.err = (msg) => toast(msg, true);
function hashNum(s) { let x = 2166136261; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619); } return x >>> 0; }
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
/* Settings live with the app's data (settings.json in %APPDATA%\CDShelf), not in the browser, so they
   survive a reinstall, are shared by the browser and desktop versions, and go into backups.
   Anything already in this browser's storage is carried over the first time. Caches stay local. */
const LOCAL_ONLY = new Set(['colors']);
const SETTINGS = await fetch('/api/settings').then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
/* Only changed keys are sent (PATCH), so the main window and any separate windows (tag editor,
   lyrics…) can each save their own settings without overwriting one another's. */
const POP = new URLSearchParams(location.search).get('pop'); // set in a separate window
const dirtyKeys = new Set();
const putSettings = (keepalive) => {
  if (!dirtyKeys.size) return Promise.resolve();
  const body = {}; for (const k of dirtyKeys) body[k] = SETTINGS[k] ?? null; dirtyKeys.clear();
  return fetch('/api/settings', { method: 'PATCH', keepalive, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
};
const pushSettingsSoon = debounce(() => putSettings(false), 700);
const pushSettings = (k) => { if (k) dirtyKeys.add(k); pushSettingsSoon(); };
addEventListener('pagehide', () => { putSettings(true); if (P.saveT) { clearTimeout(P.saveT); LS.set('queue', P.queue.slice(0, 5000)); LS.set('qidx', P.idx); Stream.save(); } });
const LS = {
  get(k, d) {
    if (!LOCAL_ONLY.has(k) && Object.hasOwn(SETTINGS, k)) return SETTINGS[k];
    try {
      const v = localStorage.getItem('cdshelf.' + k);
      if (v == null) return d;
      const x = JSON.parse(v);
      if (!LOCAL_ONLY.has(k)) { SETTINGS[k] = x; pushSettings(k); }
      return x;
    } catch { return d; }
  },
  set(k, v) {
    if (LOCAL_ONLY.has(k)) { try { localStorage.setItem('cdshelf.' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } return; }
    SETTINGS[k] = v; pushSettings(k);
  },
};
/** Album art style: flat covers (default) or 3D jewel cases (Settings → Appearance). */
const FLAT = LS.get('caseStyle', 'flat') !== 'case';
document.documentElement.classList.toggle('flat', FLAT);
const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

// ---------------------------------------------------------------- state
const S = {
  albums: [], albumById: new Map(), tracks: {}, ratings: {}, plays: {}, skips: {}, last: {}, playlists: [], roots: [], defaultRoot: null,
  // per-tab (see Tabs): view, source, q, sort, group, songSort, crateIdx
  view: 'grid', sort: 'artist', group: 'none', q: '', source: { kind: 'library' }, songSort: { key: null, dir: 1 }, crateIdx: 0, crateRow: 0,
  colors: LS.get('colors', {}), list: [], songs: [], thumbKeys: new Set(),
  selected: new Set(), anchor: -1, side: LS.get('side', true), booklet: LS.get('booklet', false),
};

/** An album's cover: `true` or 'thumb' for the small one (grid, lists), 'large' for the open album
    (1400 px, plenty for a sharp cover on a big screen and far quicker to decode than a full scan). */
/* A cover you've just picked shows everywhere at once — the library, the crate, the open album, the queue —
   while the files are still being written; the real one takes over when they're done. */
/* The cover in the player bar. It's loaded first and only then shown, and when it can't be had (no
   picture with the files, a service that's down) the album's cover is looked up instead — so the
   corner is never left as an empty square. */
const DockArt = {
  n: 0,
  set(t, a) {
    const el = $('#npDisc'), n = ++this.n;
    if (!t) { el.style.setProperty('--art', 'var(--fill)'); return; }
    a = a || { id: t.album_id || t.id, has_art: false };
    const m = t.meta || {};
    const ctx = P.ctxArt?.get(norm(t.title || m.title || ''));
    const prox = (u) => (u.startsWith('/') ? u : `/api/spotify/img?u=${encodeURIComponent(u)}`);
    const tries = [ctx ? prox(ctx) : null, a.has_art ? coverUrl(a, true) : null, (m.image || m.thumb) ? prox(m.image || m.thumb) : ArtNow.m.get(a.id) || null,
      (t.album || m.album) ? `/api/slsk/art?artist=${encodeURIComponent(firstArtist(t.artist))}&album=${encodeURIComponent(t.album || m.album)}` : null].filter(Boolean);
    const next = (i) => {
      if (n !== this.n) return;
      if (i >= tries.length) { el.style.setProperty('--art', fallbackArt(a)); return; }
      const im = new Image(); im.decoding = 'async';
      im.onload = () => { if (n === this.n) el.style.setProperty('--art', `url("${tries[i]}")`); };
      im.onerror = () => next(i + 1);
      im.src = tries[i];
    };
    next(0);
  },
};
const ArtNow = {
  m: new Map(), v: new Map(),
  set(ids, url) {
    if (POP) { Remote.post({ type: 'artnow', ids, url }); return; }
    const albums = new Set(ids.map((id) => S.tracks[id]?.album_id).filter(Boolean));
    for (const id of albums) { this.m.set(id, url); this.v.set(id, (this.v.get(id) || 0) + 1); const a = S.albumById.get(id); if (a) a.has_art = true; }
    renderMain();
    // (v29) the open album: the new cover cross-fades in where the old one was, the backdrop and the
    // app's colours follow it (the moment its colours are worked out)
    if (Stage.open && albums.has(Stage.album?.id)) Stage.coverChanged(Stage.album);
    const cur = P.current?.(); if (cur && albums.has(cur.album_id)) { DockArt.set(cur, S.albumById.get(cur.album_id)); Tint.apply(); }
    if (Q.open || Q.peek) Q.render();
  },
  clear() { this.m.clear(); },
};
/** Where a song plays from: your file, or (for one being streamed from Soulseek) the download as it arrives. */
/** "A, B & C feat. D" → each name a link to their page (a name that's one act in your library stays whole). */
function artistLinks(str) {
  const s = String(str || '').trim(); if (!s) return '';
  const whole = (x) => `<a class="ar-link" data-artist="${esc(x)}">${esc(x)}</a>`;
  if (artistLinks.known?.has(norm(s)) || !/,|&| feat\.? | ft\.? | x | \/ /i.test(s)) return whole(s);
  return s.split(/(\s*(?:,|&|\bfeat\.?|\bft\.?|\sx\s|\s\/\s)\s*)/i).map((p, i) => (i % 2 ? esc(p) : p.trim() ? whole(p.trim()) : '')).join('');
}
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a.ar-link[data-artist]'); if (!a || e.button) return;
  e.preventDefault(); e.stopPropagation();
  if (a.closest('#dock, #fsl')) return goArtist(P.current(), a.dataset.artist);
  ArtistPage.open(a.dataset.artist);
}, true);
/** "Go to artist" for a song: a SoundCloud song goes to whoever posted it on SoundCloud. */
function goArtist(t, name) {
  const m = t?.meta || t || {}, sc = (m.src || t?.webSrc) === 'sc';
  ArtistPage.open(name || firstArtist(t?.artist), true, sc ? 'sc' : '', sc ? (m.url || t?.webPage || '') : '');
}
const srcOf = (t) => (t && t.url ? t.url : `/api/stream/${t?.id}`);
/** The biggest picture a service has at the same address (they all size by a part of the link), so a
    big cover isn't a small one stretched. */
function bigImg(u) {
  if (!u || u.startsWith('data:')) return u;
  if (u.startsWith('/')) {
    // (v29) one of your covers at grid size: the large one (shown big, it would look soft)
    if (u.startsWith('/api/cover/')) return u.replace(/([?&])size=thumb\b/, '$1size=large');
    // a picture fetched through the app: the one inside, bigger
    const m = u.match(/^\/api\/spotify\/img\?u=([^&]+)(.*)$/);
    if (m) { try { return `/api/spotify/img?u=${encodeURIComponent(bigImg(decodeURIComponent(m[1])))}${m[2]}`; } catch { return u; } }
    return u;
  }
  return u
    .replace(/(dzcdn\.net\/images\/[a-z]+\/[0-9a-f]+\/)\d+x\d+-/, '$11000x1000-')
    .replace(/=w\d+-h\d+(-[a-z0-9-]+)?$/i, '=w1200-h1200$1')
    .replace(/=s\d+(-[a-z0-9-]+)?$/i, '=s1200$1')
    .replace(/-(large|t300x300|t200x200|t120x120)\.(jpg|png)/, '-t500x500.$2')
    .replace(/\/(\d{2,3})x\1(bb|cc|sr)?\.(jpg|png|webp)$/, '/1000x1000$2.$3')
    .replace(/(lastfm\.freetls\.fastly\.net\/i\/u\/)\d+s?x?\d*s?\//, '$1770x0/')
    .replace(/(i\.ytimg\.com\/vi\/[^/]+\/)(default|mqdefault)\.jpg/, '$1hqdefault.jpg');
}
function coverUrl(a, size) {
  const o = a && ArtNow.m.get(a.id); if (o) return o;
  const sz = size === true ? 'thumb' : size || null;
  if (a?.remote === 'spotify') return a.has_art ? `/api/spotify/cover/${a.spId}${sz === 'thumb' ? '?size=thumb' : ''}` : null;
  return a && a.has_art ? `/api/cover/${a.id}?v=${a.art_v}${sz ? '&size=' + sz : ''}` : null;
}
/* (v29) A missing cover is a plain record: a grey disc on black (the same picture everywhere — grid,
   lists, queue, player bar, the open album). */
const VINYL = `url("data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 740 740'><rect width='740' height='740' fill='#000'/><circle cx='370' cy='370' r='196.5' fill='#4b4b4b'/><circle cx='370' cy='370' r='71.5' fill='#000'/><circle cx='370' cy='370' r='7.5' fill='#4b4b4b'/></svg>")}")`;
function fallbackArt() { return VINYL; }
const artCss = (a, thumb) => (a && a.has_art ? `url("${coverUrl(a, thumb)}")` : fallbackArt(a));
const albumOf = (tid) => S.albumById.get(S.tracks[tid]?.album_id);

// ---------------------------------------------------------------- album colours (sampled from cover art)
const colorQ = []; let colorBusy = 0; const colorWaiters = new Map();
const saveColors = debounce(() => LS.set('colors', S.colors), 800);
/** Which picture an album's colours (and blurred backdrop) were made from: changes when its cover does —
    a new file, or (v29) a cover you've just picked, before the file has been rewritten. */
function colorKey(a) { const n = ArtNow.v.get(a.id); return a.id + ':' + a.art_v + (n ? ':p' + n : ''); }
function knownColor(a) {
  // no cover: the same made-up colour the placeholder art uses, with a background tone to match
  // (v29) a missing cover is the grey record picture: grey colours (the plain theme), no made-up hue
  if (!a.has_art) return { v: 2, c: '#4b4b4b', t: '#ffffff', hue: 0, sat: 0, lum: .3, bh: 0, bs: 0, bl: .3 };
  const c = S.colors[colorKey(a)];
  return c && c.v === 2 ? c : null; // older entries lack the dominant colour — sample again
}
function wantColor(a, cb) {
  const k = colorKey(a);
  if (!colorWaiters.has(k)) { colorWaiters.set(k, []); colorQ.push(a); }
  if (cb) colorWaiters.get(k).push(cb);
  pumpColors();
}
const idle = window.requestIdleCallback ? (f) => requestIdleCallback(f, { timeout: 600 }) : (f) => setTimeout(f, 16);
const cancelIdle = (h) => { if (h == null) return; if (window.cancelIdleCallback && window.requestIdleCallback) cancelIdleCallback(h); else clearTimeout(h); };
function pumpColors() {
  if (colorBusy < 2 && colorQ.length && !pumpColors.q) { pumpColors.q = true; idle(() => { pumpColors.q = false; pumpColorsNow(); }); }
}
/* (v30) Covers in the library get their colours from the server (worked out there from the grid
   cover, side by side, and kept), a batch at a time — nothing to fetch, decode or read back here.
   Only a picture that isn't the library's (one you're trying out, a streamed album) is sampled here. */
const serverColor = (a) => a.has_art && !ArtNow.m.get(a.id) && !a.remote && !a._sampleHere;
function colorsDone(k, res) {
  S.colors[k] = res; saveColors();
  (colorWaiters.get(k) || []).forEach((f) => f(res)); colorWaiters.delete(k);
}
function pumpColorsNow() {
  const batch = [];
  for (let i = 0; i < colorQ.length && batch.length < 48;) { if (serverColor(colorQ[i])) batch.push(colorQ.splice(i, 1)[0]); else i++; }
  if (batch.length) {
    colorBusy++;
    const keys = new Map(batch.map((a) => [colorKey(a), a]));
    fetch('/api/colors?ids=' + batch.map((a) => encodeURIComponent(a.id)).join(',')).then((r) => r.ok ? r.json() : {}).catch(() => ({})).then((got) => {
      for (const [k, a] of keys) {
        if (got[k]) colorsDone(k, got[k]);
        else { a._sampleHere = 1; colorQ.push(a); } // the server couldn't: try here instead
      }
      colorBusy--; pumpColors();
    });
  }
  while (colorBusy < 2 && colorQ.length) {
    if (serverColor(colorQ[0])) break;
    const a = colorQ.shift(); colorBusy++;
    const k = colorKey(a); // (the picture being sampled now, even if the cover changes meanwhile)
    const done = (src) => {
      let res = { v: 2, c: '#c9cfe6', t: '#1b1640', hue: 230, sat: .2, lum: .8, bh: 230, bs: .1, bl: .5 };
      try { if (src && (src.width || src.naturalWidth)) res = sampleColor(src); } catch { /* tainted or broken */ }
      src?.close?.();
      colorsDone(k, res);
      colorBusy--; pumpColors();
    };
    tinyBitmap(coverUrl(a, true), 24).then(done, () => done(null));
  }
}
/** A cover shrunk to n×n, decoded and scaled off the main thread (drawing a big <img> into a canvas
    decodes it right there, which is what made clicks stall). Falls back to an <img> for covers from
    other sites. */
async function tinyBitmap(url, n) {
  if (!url) return null;
  if (window.createImageBitmap) {
    try {
      const r = await fetch(url, { mode: url.startsWith('/') ? 'same-origin' : 'cors' });
      if (r.ok) return await createImageBitmap(await r.blob(), { resizeWidth: n, resizeHeight: n, resizeQuality: 'medium' });
    } catch { /* fall through */ }
  }
  return new Promise((res) => {
    const img = new Image(); img.crossOrigin = 'anonymous'; img.decoding = 'async';
    img.onload = () => img.decode().catch(() => {}).then(() => res(img)); img.onerror = () => res(null); img.src = url;
  });
}
const sampleCanvas = document.createElement('canvas'); sampleCanvas.width = sampleCanvas.height = 24;
/** Two colours from a cover: the one that covers the most of it (for backgrounds — what the cover
    "is", like the deep black-purple of a dark sleeve) and its most vivid one (for buttons and highlights). */
function sampleColor(img) {
  const N = 24, ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, N, N);
  const d = ctx.getImageData(0, 0, N, N).data;
  let r = 0, g = 0, b = 0, w = 0;
  const bins = new Map();
  for (let i = 0; i < d.length; i += 4) {
    const R = d[i], G = d[i + 1], B = d[i + 2], mx = Math.max(R, G, B), mn = Math.min(R, G, B);
    const sat = mx ? (mx - mn) / mx : 0, wt = sat * sat * (mx / 255) + 0.02;
    r += R * wt; g += G * wt; b += B * wt; w += wt;
    // coarse colour bins by area; the outer ring counts a little extra (sleeves are framed by their background)
    const px = (i / 4) % N, py = Math.floor(i / 4 / N), edge = px < 3 || py < 3 || px > N - 4 || py > N - 4 ? 1.4 : 1;
    const key = (R >> 5) << 6 | (G >> 5) << 3 | (B >> 5);
    const e = bins.get(key) || { n: 0, r: 0, g: 0, b: 0 };
    e.n += edge; e.r += R * edge; e.g += G * edge; e.b += B * edge; bins.set(key, e);
  }
  r /= w; g /= w; b /= w;
  let top = null;
  for (const e of bins.values()) if (!top || e.n > top.n) top = e;
  const [hue, sat, lum] = rgbToHsl(r, g, b);
  const [bh, bs, bl] = rgbToHsl(top.r / top.n, top.g / top.n, top.b / top.n);
  const L = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return { v: 2, c: `rgb(${r | 0},${g | 0},${b | 0})`, t: L > 0.6 ? '#1b1640' : '#ffffff', hue, sat, lum, bh, bs, bl };
}
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  let hh = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [hh * 60, s, l];
}
const colorIO = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    const el = e.target; colorIO.unobserve(el);
    const a = S.albumById.get(el.dataset.a);
    if (!a) continue;
    if (el.dataset.lazy) delete el.dataset.lazy;
  }
}, { rootMargin: '300px' });

// ---------------------------------------------------------------- library loading
async function loadLibrary() {
  const d = await api('/api/library');
  // songs that stream (not files) live only here: they survive a reload of the library
  const live = Object.values(S.tracks || {}).filter((t) => t?.live), liveAlbums = [...(S.albumById?.values() || [])].filter((a) => a.remote === 'stream');
  S.tracks = d.tracks; S.libGen = (S.libGen || 0) + 1;
  for (const t of live) if (!S.tracks[t.id]) S.tracks[t.id] = t; S.ratings = d.ratings || {}; S.plays = d.plays || {}; S.skips = d.skips || {};
  S.last = d.last_played || {}; S.playlists = d.playlists || []; S.roots = d.roots || []; S.defaultRoot = d.default_root;
  S.thumbKeys = new Set(d.thumbs3d || []);
  // songs you removed from the library (the files stay) and albums you hid don't show anywhere
  const gone = new Set(LS.get('removedTracks', [])), hid = new Set(LS.get('hiddenAlbums', []));
  S.removed = [...gone].map((id) => S.tracks[id]).filter(Boolean);
  for (const id of gone) delete S.tracks[id];
  S.hiddenAlbums = [];
  S.albums = [];
  for (const a of d.albums) {
    if (gone.size) a.tracks = a.tracks.filter((id) => !gone.has(id));
    if (!a.tracks.length) continue;
    if (hid.has(a.id)) S.hiddenAlbums.push(a); else S.albums.push(a);
  }
  // albums that only exist while their songs stream (made as they're played) survive a reload of the library
  const keep = [...(S.albumById?.values() || [])].filter((x) => x && /^(va|vx|w):/.test(String(x.id)));
  S.albumById = new Map(S.albums.map((a) => [a.id, a]));
  for (const x of keep) if (!S.albumById.has(x.id)) S.albumById.set(x.id, x);
  for (const a of liveAlbums) if (!S.albumById.has(a.id)) S.albumById.set(a.id, a);
  artistLinks.known = new Set(S.albums.map((a) => norm(a.artist)));
  for (const a of S.albums) {
    const ts = a.tracks.map((id) => S.tracks[id]).filter(Boolean);
    a.hay = norm([a.title, a.artist, a.genre, a.year, a.format, ...ts.map((t) => t.title + ' ' + t.artist)].join(' '));
    a.discs = Math.max(1, ...ts.map((t) => t.disc_total || t.disc || 1));
  }
  S.localCount = S.albums.length;
  Spot.merge();
  // what you're looking at follows a change at once: the open album's cover, name and songs, the player's cover
  if (Stage.open && Stage.album && !Stage.album.remote) {
    const old = Stage.album, fresh = S.albumById.get(old.id) || S.albums.find((x) => norm(x.title) === norm(old.title) && norm(x.album_artist || x.artist) === norm(old.album_artist || old.artist));
    const sig = (x) => [x.title, x.artist, x.year, x.art_v, x.has_art, x.tracks.join(), x.tracks.map((id) => S.tracks[id]?.title).join()].join('|');
    if (fresh && fresh !== old && sig(fresh) !== (old._sig || '')) {
      const artChanged = fresh.art_v !== old.art_v || fresh.has_art !== old.has_art;
      fresh._sig = sig(fresh); Stage.album = fresh;
      if (!Stage.lyrics) { const sc = $('.tracklist', Stage.info)?.scrollTop || 0; Stage.renderInfo(); Stage.syncPlaying?.(); const tl = $('.tracklist', Stage.info); if (tl) tl.scrollTop = sc; }
      if (artChanged) Stage.coverChanged(fresh);
    } else if (fresh === old || fresh) (fresh || old)._sig = sig(fresh || old);
  }
  const cur = P.current?.(); if (cur) DockArt.set(cur, S.albumById.get(cur.album_id));
}

/* ---------------------------------------------------------------- your Spotify library
   Imported albums sit in the library beside your own, marked with a badge and a soft green glow. They
   aren't on this computer, so they open in Spotify instead of playing here. An album you also have as
   files only shows once — your copy. */
const Spot = {
  raw: null, status: null,
  show() { return LS.get('spotifyShow', true); },
  playlists: [],
  async load() {
    try { const d = await api('/api/spotify/library'); this.raw = d.albums || []; this.playlists = d.playlists || []; this.liked = d.liked || []; } catch { this.raw = []; this.playlists = []; this.liked = []; }
    this.idx = null;
    this.status = await api('/api/spotify/status').catch(() => null);
    this.merge();
  },
  key(artist, title) {
    const strip = (x) => norm(String(x || '').replace(/[([{][^)\]}]*[)\]}]/g, ' ').replace(/\s-\s.*(remaster|edition|version|deluxe).*$/i, ''));
    return strip(String(artist || '').split(/,|&| feat\.? | ft\.? | x | and /i)[0]) + '\u0000' + strip(title);
  },
  album(x) {
    const ts = x.tracks || [];
    return {
      id: 'sp:' + x.id, spId: x.id, remote: 'spotify', sp: x, url: x.url,
      title: x.title || 'Untitled', artist: x.artist || 'Unknown artist', year: x.year || null, genre: (x.genres || [])[0] || '',
      tracks: [], duration: ts.reduce((n, t) => n + (t.ms || 0), 0) / 1000, added: x.added_at || 0, folder: '', format: 'Spotify',
      has_art: !!(x.image || x.thumb), art_v: 0, discs: Math.max(1, ...ts.map((t) => t.disc || 1)),
      hay: norm([x.title, x.artist, x.year, 'spotify', ...ts.map((t) => t.title + ' ' + t.artist)].join(' ')),
    };
  },
  merge() {
    if (!S.albums) return;
    S.albums = S.albums.filter((a) => !a.remote);
    this.count = 0;
    if (this.raw && this.show()) {
      const mine = new Set(S.albums.map((a) => this.key(a.artist, a.title)));
      for (const x of this.raw) { if (mine.has(this.key(x.artist, x.title))) continue; S.albums.push(this.album(x)); this.count++; }
    }
    const keep = [...(S.albumById?.values() || [])].filter((x) => x && /^(va|vx|w):/.test(String(x.id)));
    S.albumById = new Map(S.albums.map((a) => [a.id, a]));
    for (const x of keep) if (!S.albumById.has(x.id)) S.albumById.set(x.id, x);
  },
  /** Your own copy of a song from a Spotify playlist, if you have one: same artist and title. */
  // (v33) versions stay apart: "Ahora Quien - Salsa Version" isn't your "Ahora Quien" (only remaster,
  // explicit, feat. and other notes about the copy are left out)
  tkey(artist, title) {
    return norm(String(artist || '').split(/,|&| feat\.? | ft\.? | x /i)[0]) + '\u0000' + recWords(title).join(' ');
  },
  localIndex() {
    // built once per library load (songs that stream are added to S.tracks all the time and never count)
    if (this.idx && this.idxN === S.libGen) return this.idx;
    this.idx = new Map(); this.idxN = S.libGen;
    this.byArtist = new Map();
    for (const t of Object.values(S.tracks)) {
      if (t.lazy || t.live) continue; const k = this.tkey(t.artist, t.title); if (!this.idx.has(k)) this.idx.set(k, t.id);
      const ak = norm(firstArtist(t.artist)); if (!this.byArtist.has(ak)) this.byArtist.set(ak, []); this.byArtist.get(ak).push(t);
    }
    return this.idx;
  },
  img(u) { return u ? `/api/spotify/img?u=${encodeURIComponent(u)}` : ''; },
  setShow(on) { LS.set('spotifyShow', on); this.merge(); renderSide(); renderMain(); },
  /** The badge: Spotify's own icon if you've added it in Settings, else a plain cloud. */
  badge() { return this.status?.badge ? `<img src="/api/spotify/badge?v=${this.badgeV || 0}" alt="" draggable="false">` : icon('cloud'); },
  open(a) { if (a?.url) window.open(a.url, '_blank', 'noopener'); },
  menu(a, x, y) {
    Menu.show(x, y, [
      ...Want.album({ artist: a.artist, album: a.title, image: a.sp?.image }),
      '-', { label: 'Open in Spotify', act: () => this.open(a) },
      '-', { label: 'Hide Spotify albums', act: () => this.setShow(false) },
      { label: 'Spotify settings…', act: () => Settings.open('spotify') },
    ]);
  },
};
function albumStats(a) {
  let plays = 0, last = 0, rsum = 0, rn = 0;
  for (const id of a.tracks) {
    plays += S.plays[id] || 0; last = Math.max(last, S.last[id] || 0);
    if (S.ratings[id]) { rsum += S.ratings[id]; rn++; }
  }
  return { plays, last, rating: rn ? rsum / rn + rn * 0.01 : 0 };
}

// ---------------------------------------------------------------- filtering, sorting, grouping
function visibleAlbums() {
  const list = sortedAlbums();
  // albums on their way (quick download) sit first, half-faded, filling in as they arrive
  const toks = norm(S.q).split(' ').filter(Boolean);
  const g = S.source.kind === 'library' && S.source.id !== 'spotify' && S.view === 'grid' ? QuickGet.ghosts().filter((j) => toks.every((t) => norm(`${j.title} ${j.artist}`).includes(t))) : [];
  return g.length ? [...g, ...list] : list;
}
function sortedAlbums() {
  const toks = norm(S.q).split(' ').filter(Boolean);
  const pool = S.source.id === 'spotify' ? S.albums.filter((a) => a.remote) : S.albums;
  let list = toks.length ? pool.filter((a) => toks.every((t) => a.hay.includes(t))) : pool.slice();
  const by = (f, dir = 1) => (x, y) => { const a = f(x), b = f(y); return (a < b ? -1 : a > b ? 1 : 0) * dir; };
  const artistKey = (a) => a.artist.toLowerCase().replace(/^the /, '') + '\u0000' + (a.year || 0) + a.title.toLowerCase();
  const stat = new Map(list.map((a) => [a.id, albumStats(a)]));
  switch (S.sort) {
    case 'title': list.sort(by((a) => a.title.toLowerCase())); break;
    case 'year-desc': list.sort((a, b) => (b.year || 0) - (a.year || 0) || artistKey(a).localeCompare(artistKey(b))); break;
    case 'year-asc': list.sort((a, b) => (a.year || 9999) - (b.year || 9999) || artistKey(a).localeCompare(artistKey(b))); break;
    case 'added': list.sort((a, b) => b.added - a.added); break;
    case 'played': list.sort((a, b) => stat.get(b.id).last - stat.get(a.id).last); break;
    case 'plays': list.sort((a, b) => stat.get(b.id).plays - stat.get(a.id).plays || artistKey(a).localeCompare(artistKey(b))); break;
    case 'rating': list.sort((a, b) => stat.get(b.id).rating - stat.get(a.id).rating || stat.get(b.id).plays - stat.get(a.id).plays); break;
    case 'genre': list.sort((a, b) => (a.genre || '~').localeCompare(b.genre || '~') || artistKey(a).localeCompare(artistKey(b))); break;
    case 'length': list.sort((a, b) => b.duration - a.duration); break;
    case 'color': {
      const missing = list.filter((a) => !knownColor(a));
      if (missing.length) { let left = missing.length; missing.forEach((a) => wantColor(a, () => { if (--left === 0) renderMain(); })); }
      const key = (a) => { const c = knownColor(a); if (!c) return 999; return c.sat < 0.18 ? 400 + (1 - c.lum) * 50 : ((c.hue + 345) % 360); };
      list.sort((a, b) => key(a) - key(b));
      break;
    }
    case 'random': {
      const seed = S.shuffleSeed || (S.shuffleSeed = Math.random() * 1e9 | 0);
      list.sort((a, b) => (hashNum(a.id + seed) - hashNum(b.id + seed)));
      break;
    }
    default: list.sort((a, b) => artistKey(a).localeCompare(artistKey(b)));
  }
  return list;
}
function groupAlbums(list) {
  if (S.group === 'none') return [{ label: null, items: list }];
  const keyFn = {
    letter: (a) => { const c = a.artist.replace(/^the /i, '').charAt(0).toUpperCase(); return /[A-Z]/.test(c) ? c : '#'; },
    genre: (a) => a.genre || 'No genre',
    decade: (a) => (a.year ? `${Math.floor(a.year / 10) * 10}s` : 'Unknown year'),
    format: (a) => a.format || 'Other',
    'added-month': (a) => new Date(a.added * 1000).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }),
  }[S.group];
  const m = new Map();
  for (const a of list) { const k = keyFn(a); if (!m.has(k)) m.set(k, []); m.get(k).push(a); }
  let groups = [...m.entries()].map(([label, items]) => ({ label, items }));
  if (S.group === 'added-month') groups.sort((x, y) => y.items[0].added - x.items[0].added);
  else groups.sort((x, y) => {
    const unk = (l) => /^(No genre|Unknown year|#|Other)$/.test(l);
    return unk(x.label) - unk(y.label) || x.label.localeCompare(y.label, undefined, { numeric: true });
  });
  return groups;
}

// ---------------------------------------------------------------- sidebar
const SMART = [
  { id: 'recent', name: 'Recently added' },
  { id: 'most', name: 'Most played' },
  { id: 'top', name: 'Top rated' },
  { id: 'lastplayed', name: 'Recently played' },
  { id: 'never', name: 'Never played' },
  { id: 'rediscover', name: 'Rediscover' }, // (v38) loved once, not played in half a year
];
/* The playlist lists in the sidebar (yours, Spotify's, the imported ones): each sorts its own way
   (right-click its heading), can be dragged into any order, has pinned ones on top (unaffected by
   sorting), and each playlist can wear an icon or a picture of your choosing. */
const PL_ICONS = ['queue', 'disc', 'heart', 'flame', 'bolt', 'cloud', 'user', 'peers', 'lyrics', 'shuffle', 'globe', 'library', 'book', 'timer', 'swatch', 'tag'];
/* Pictures for playlist rows that have none: looked up (where the song is found to play it anyway),
   put in place as they arrive, and saved with an imported playlist so it's asked once. */
const RowArt = {
  busy: new Set(),
  async fill(p, rows, imported, img) {
    const want = rows.map((r, i) => ({ r, i })).filter(({ r }) => !r.id && !r.t.thumb && !r.t.image && r.t.title).slice(0, 120);
    if (!want.length || this.busy.has(p.id)) return;
    this.busy.add(p.id);
    try {
      for (let k = 0; k < want.length; k += 20) {
        const part = want.slice(k, k + 20);
        const d = await api('/api/web/art', { body: part.map(({ r }) => ({ artist: r.t.artist, title: r.t.title, ms: r.t.ms || 0 })) }).catch(() => null);
        if (!d) break;
        let got = 0;
        part.forEach(({ r, i }, j) => {
          const u = d.thumbs[j]; if (!u) return;
          r.t.thumb = u; got++;
          const box = document.querySelector(`#splList .art-row[data-i="${i}"] .thumb`);
          if (box && !box.querySelector('img')) box.insertAdjacentHTML('afterbegin', `<img src="${img(u)}" alt="" decoding="async">`);
        });
        if (got && imported === true) { const im = Imports.get(p.id); if (im) api(`/api/import/playlist/${encodeURIComponent(p.id)}`, { method: 'PUT', body: { tracks: im.tracks } }).catch(() => {}); }
        if (got && imported === 'web') { const w = WebPl.get(p.id); if (w) WebPl.put(w); }
        if (got && imported === 'radio') LS.set('radios', Radio.list);
        if (S.source.id !== p.id) break;
      }
    } finally { this.busy.delete(p.id); }
  },
};
/** Your order for the entries of the Library and Smart lists sections. */
const NavOrder = {
  apply(sec, items) {
    const o = LS.get('navOrder', {})[sec]; if (!o?.length) return items;
    const pos = new Map(o.map((k, i) => [k, i]));
    return items.map((x, i) => [x, pos.has(x[0]) ? pos.get(x[0]) : 1000 + i]).sort((a, b) => a[1] - b[1]).map((x) => x[0]);
  },
  set(sec, keys) { LS.set('navOrder', { ...LS.get('navOrder', {}), [sec]: keys }); },
};
const PlSide = {
  secOrder() {
    const all = ['lib', 'smart', 'local', 'shared', 'spotify', 'imported'];
    const o = (LS.get('plSecOrder', []) || []).filter((k) => all.includes(k));
    // sections new since you last arranged them go where they'd be by default
    const out = [...o];
    all.forEach((k, i) => { if (!out.includes(k)) out.splice(i < 2 ? i : out.length, 0, k); });
    return out;
  },
  fold(k) { const f = new Set(LS.get('plSecFold', [])); if (f.has(k)) f.delete(k); else f.add(k); LS.set('plSecFold', [...f]); renderSide(); },
  moveSec(k, before) { const o = this.secOrder().filter((x) => x !== k); const i = before ? o.indexOf(before) : -1; o.splice(i < 0 ? o.length : i, 0, k); LS.set('plSecOrder', o); renderSide(); },
  sorts: [['custom', 'Your order (drag to arrange)'], ['name', 'Name'], ['recent', 'Recently added'], ['size', 'Most songs'], ['played', 'Recently played']],
  sort(sec) { return LS.get('plSort', {})[sec] || 'custom'; },
  setSort(sec, v) { LS.set('plSort', { ...LS.get('plSort', {}), [sec]: v }); renderSide(); },
  pins() { return new Set(LS.get('plPins', [])); },
  pin(key, on) { const p = this.pins(); if (on) p.add(key); else p.delete(key); LS.set('plPins', [...p]); renderSide(); },
  /** Pinned first (in your order), then the rest by the section's sort. */
  arrange(sec, items) {
    const pins = this.pins(), order = LS.get('plOrder', {})[sec] || [];
    const pos = (k) => { const i = order.indexOf(k); return i < 0 ? 1e9 : i; };
    const by = {
      custom: (a, b) => pos(a.key) - pos(b.key),
      name: (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
      recent: (a, b) => (b.added || 0) - (a.added || 0),
      size: (a, b) => (b.n || 0) - (a.n || 0),
      played: (a, b) => (LS.get('plPlayed', {})[b.key] || 0) - (LS.get('plPlayed', {})[a.key] || 0),
    }[this.sort(sec)] || ((a, b) => pos(a.key) - pos(b.key));
    const pinned = items.filter((x) => pins.has(x.key)).sort((a, b) => pos(a.key) - pos(b.key));
    return [...pinned, ...items.filter((x) => !pins.has(x.key)).sort(by)];
  },
  /** Drop a playlist before another one (dragging switches the section to "your order"). */
  move(sec, key, beforeKey, keys) {
    let order = keys.filter((k) => k !== key);
    const i = beforeKey ? order.indexOf(beforeKey) : -1;
    order.splice(i < 0 ? order.length : i, 0, key);
    LS.set('plOrder', { ...LS.get('plOrder', {}), [sec]: order });
    const pins = this.pins();
    if (!pins.has(key)) LS.set('plSort', { ...LS.get('plSort', {}), [sec]: 'custom' });
    renderSide();
  },
  icon(key, fallback = 'queue') {
    const ic = LS.get('plIcons', {})[key];
    if (ic?.img) return `<span class="pl-img" style="background-image:url('${ic.img}')"></span>`;
    return icon(ic?.icon || fallback);
  },
  item(sec, x, cur) {
    const pinned = this.pins().has(x.key);
    return `<button class="nav-item ${x.cls}" data-src="${x.src}" data-id="${esc(x.id)}" data-plsec="${sec}" data-plkey="${esc(x.key)}" draggable="true" aria-current="${cur}" title="${esc(x.title || x.name)}">${this.icon(x.key, x.icon)} <span>${esc(x.name)}</span>${x.extra || ''}${pinned ? `<i class="pl-pin">${icon('pin')}</i>` : ''}<span class="count">${x.n ?? ''}</span></button>`;
  },
  headMenu(sec, x, y) {
    const cur = this.sort(sec);
    Menu.show(x, y, [{ label: 'Sort by', head: true }, ...this.sorts.map(([k, l]) => ({ label: l, checked: cur === k, act: () => this.setSort(sec, k) })),
      '-', { label: 'Unpin all', act: () => { const keys = new Set($$(`[data-plsec="${sec}"]`).map((b) => b.dataset.plkey)); LS.set('plPins', [...this.pins()].filter((k) => !keys.has(k))); renderSide(); } }]);
  },
  /** Choose an icon, or a picture (for your own Spotify playlists the picture goes to Spotify too). */
  chooseIcon(key, sp) {
    const w = Dlg.open(`${Dlg.head('Playlist icon')}<div class="icpick"><div class="icpick-grid">${PL_ICONS.map((n) => `<button class="icon-btn" data-ic="${n}" aria-label="${n}">${icon(n)}</button>`).join('')}</div>
      <div class="btn-row"><label class="bubble">Choose a picture…<input type="file" accept="image/*" id="icFile" hidden></label><button class="bubble ghost" data-ic="">Back to normal</button></div>
      ${sp ? `<p class="muted set-note">${sp.mine ? (Spot.status?.playlist_edit ? 'A picture is also set on Spotify.' : 'To change the picture on Spotify too, connect Spotify again (Settings → Spotify).') : 'This playlist isn’t yours on Spotify, so the picture stays here.'}</p>` : ''}</div>`, { label: 'Playlist icon', width: 400 });
    const set = (v) => { const all = LS.get('plIcons', {}); if (v) all[key] = v; else delete all[key]; LS.set('plIcons', all); renderSide(); };
    w.addEventListener('click', (e) => { const b = e.target.closest('[data-ic]'); if (!b) return; set(b.dataset.ic ? { icon: b.dataset.ic } : null); Dlg.close(w); });
    $('#icFile', w).onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      const full = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); });
      const small = await new Promise((r) => { const im = new Image(); im.onload = () => { const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'); const k = Math.max(64 / im.width, 64 / im.height); g.drawImage(im, (64 - im.width * k) / 2, (64 - im.height * k) / 2, im.width * k, im.height * k); r(c.toDataURL('image/jpeg', 0.85)); }; im.onerror = () => r(null); im.src = full; });
      if (!small) return toast.err('That picture couldn’t be read');
      set({ img: small }); Dlg.close(w);
      if (sp?.mine && Spot.status?.playlist_edit) api(`/api/spotify/playlist/${sp.id}/image`, { body: { data_b64: full } }).then(() => toast('Picture set on Spotify too')).catch((er) => toast.err(er.message));
    };
  },
};
function renderSide() {
  const side = $('#side');
  const cur = (k, id) => (S.source.kind === k && (id == null || S.source.id === id) ? 'true' : 'false');
  const local = PlSide.arrange('local', S.playlists.map((p) => ({ key: 'pl:' + p.id, id: p.id, name: p.name, n: p.tracks.length, added: p.created || 0, src: 'playlist', cls: 'pl' })));
  const sp = PlSide.arrange('spotify', Spot.playlists.map((p, i) => ({ key: 'sp:' + p.id, id: p.id, name: p.name, n: p.tracks.length || p.total, added: -i, src: 'spplaylist', cls: 'sp-pl', title: `${p.name}${p.owner ? ' · by ' + p.owner : ''}` })));
  const im = PlSide.arrange('imported', Imports.list.map((p) => ({ key: 'im:' + p.id, id: p.id, name: p.name, n: p.tracks.length, added: p.imported_at || 0, src: 'implaylist', cls: 'im-pl', title: `${p.name} · ${svcName(p.service)}${p.owner ? ' · by ' + p.owner : ''}`, extra: `<span class="svc svc-${esc(p.service)}" title="${esc(svcName(p.service))}">${esc((SVC[p.service] || SVC.other).abbr)}</span>` })));
  const liked = Spot.liked?.length;
  // the playlist sections, in the order you've dragged them, each one folding away
  const fold = new Set(LS.get('plSecFold', []));
  const sec = (k, cls, head, body) => `<section class="pl-sec${fold.has(k) ? ' folded' : ''}" data-sec="${k}"><h3 class="pl-h ${cls}" data-plhead="${k}" draggable="true"><button class="pl-fold" data-plfold="${k}" aria-label="${fold.has(k) ? 'Show' : 'Hide'}" aria-expanded="${!fold.has(k)}">${icon('down')}</button>${head}</h3><div class="pl-body">${body}</div></section>`;
  const secs = {
    local: sec('local', '', `<span>Playlists</span> <button id="newPl" aria-label="New playlist">+</button>`, local.map((x) => PlSide.item('local', x, cur('playlist', x.id))).join('') || '<p class="hint">Drag songs here.</p>'),
    spotify: sp.length ? sec('spotify', 'h-sp', `${icon('cloud')} <span>Spotify playlists</span>`, sp.map((x) => PlSide.item('spotify', x, cur('spplaylist', x.id))).join(''))
      : Spot.status?.connected && !Spot.status.playlist_access ? sec('spotify', 'h-sp', `${icon('cloud')} <span>Spotify playlists</span>`, '<p class="hint">Connect Spotify again for your playlists. <button class="linkish" data-sp-reconnect>Settings…</button></p>') : '',
    imported: sec('imported', 'h-sp h-im', `${icon('popout')} <span>Streaming playlists</span> <button id="impPl" aria-label="Import a playlist">+</button>`, im.map((x) => PlSide.item('imported', x, cur('implaylist', x.id))).join('')),
    shared: typeof Buddies !== 'undefined' ? Buddies.sideHtml(sec, cur) : '',
  };
  // Library and Smart lists are sections like the rest: drag their headings, fold them, and drag
  // their entries into the order you like
  const libItems = [
    ['all', `<button class="nav-item" data-src="library" aria-current="${S.source.kind === 'library' && !S.source.id}">${icon('disc')} All music <span class="count">${S.albums.length}</span></button>`],
    Spot.count ? ['spotify', `<button class="nav-item nav-sp" data-src="library" data-id="spotify" aria-current="${S.source.kind === 'library' && S.source.id === 'spotify'}">${icon('cloud')} Spotify <span class="count">${Spot.count}</span></button>`] : null,
    ['nowplaying', `<button class="nav-item" data-src="nowplaying" aria-current="${cur('nowplaying')}">${icon('queue')} Now playing <span class="count">${Math.max(0, P.queue.length)}</span></button>`],
    ['discover', `<button class="nav-item nav-disc" data-src="discover" aria-current="${cur('discover')}">${icon('flame')} Discover</button>`],
    ['releases', `<button class="nav-item" data-src="releases" aria-current="${cur('releases')}">${icon('bolt')} New releases${Releases.fresh ? ` <span class="count">${Releases.fresh}</span>` : ''}</button>`],
    ['year', `<button class="nav-item" data-src="year" aria-current="${cur('year')}">${icon('timer')} Year in review</button>`],
    ['tidy', `<button class="nav-item" data-src="tidy" aria-current="${cur('tidy')}">${icon('library')} Tidy up</button>`],
    liked ? ['liked', `<button class="nav-item nav-liked" data-src="liked" aria-current="${cur('liked')}">${icon('heart')} Liked Songs <span class="count">${liked}</span></button>`] : null,
  ].filter(Boolean);
  const smartItems = SMART.map((s) => [s.id, `<button class="nav-item" data-src="smart" data-id="${s.id}" aria-current="${cur('smart', s.id)}"><svg class="dot"><use href="#g-sparkle"/></svg>${s.name}</button>`]);
  const ordered = (k, items) => NavOrder.apply(k, items).map(([key, html]) => html.replace('<button class="nav-item', `<button draggable="true" data-navkey="${key}" class="nav-item`)).join('');
  secs.lib = sec('lib', 'h-lib', '<span>Library</span>', ordered('lib', libItems));
  secs.smart = sec('smart', 'h-lib', '<span>Smart lists</span>', ordered('smart', smartItems));
  side.innerHTML = PlSide.secOrder().map((k) => secs[k] || '').join('');
}
$('#side').addEventListener('click', (e) => {
  const fb = e.target.closest('[data-plfold]'); if (fb) return PlSide.fold(fb.dataset.plfold);
  if (e.target.closest('.pl-h') && !e.target.closest('button')) return PlSide.fold(e.target.closest('.pl-h').dataset.plhead);
  if (e.target.closest('#newPl')) return newPlaylist();
  if (e.target.closest('#addFriend, #addFriend2')) return Social.addFriend();
  if (e.target.closest('#impPl, #impPl2')) return Imports.dialog();
  if (e.target.closest('[data-sp-reconnect]')) return Settings.open('spotify');
  const b = e.target.closest('.nav-item'); if (!b) return;
  const kind = b.dataset.src;
  if (b.dataset.plkey) LS.set('plPlayed', { ...LS.get('plPlayed', {}), [b.dataset.plkey]: Date.now() });
  if (kind === 'discover') { if (S.source.kind === 'library') Tabs.cur.libView = S.view; return Discover.open(); }
  if (kind === 'friend') { if (SlskTab.on) SlskTab.hide(); if (TagTab.on) TagTab.hide(); return Tabs.open({ source: { kind: 'friend', id: b.dataset.id }, view: 'grid' }); }
  if (kind === 'shared') return Buddies.open(b.dataset.id);
  if (kind === 'liked') { if (S.source.kind === 'library') Tabs.cur.libView = S.view; return Tabs.go({ source: { kind: 'liked' }, view: 'songs' }); }
  if (kind === 'tidy') Tidy.walk = null; // (v29) Tidy up opens on its overview
  if (['releases', 'year', 'tidy'].includes(kind)) { if (SlskTab.on) SlskTab.hide(); if (TagTab.on) TagTab.hide(); if (Stage.open) Stage.hide(); if (S.source.kind === 'library') Tabs.cur.libView = S.view; return Tabs.go({ source: { kind }, view: 'songs' }); }
  if (kind === 'library') {
    let view = S.source.kind === 'library' ? S.view : (Tabs.cur.libView || 'grid');
    if (b.dataset.id === 'spotify' && view === 'songs') view = 'grid'; // Spotify albums aren't songs you can play here
    Tabs.go({ source: b.dataset.id ? { kind: 'library', id: b.dataset.id } : { kind: 'library' }, view });
  }
  else { if (S.source.kind === 'library') Tabs.cur.libView = S.view; Tabs.go({ source: kind === 'nowplaying' ? { kind } : { kind, id: b.dataset.id }, view: 'songs' }); }
});
$('#side').addEventListener('contextmenu', (e) => {
  const head = e.target.closest('[data-plhead]');
  if (head) { e.preventDefault(); return PlSide.headMenu(head.dataset.plhead, e.clientX, e.clientY); }
  const b = e.target.closest('.nav-item[data-plkey]'); if (!b) return;
  e.preventDefault();
  const key = b.dataset.plkey, pinned = PlSide.pins().has(key);
  const common = ['-', { label: pinned ? 'Unpin' : 'Pin to the top', act: () => PlSide.pin(key, !pinned) }];
  if (b.classList.contains('im-pl')) {
    const p = Imports.get(b.dataset.id); if (!p) return;
    return Menu.show(e.clientX, e.clientY, [
      { label: 'Play', act: () => Stream.play(p.tracks, 0) },
      { label: 'Shuffle', act: () => Stream.play(p.tracks, 0, true) },
      { label: 'Get missing songs from Soulseek…', act: () => SlskBatch.open(p) },
      { label: 'Update from ' + svcName(p.service), act: () => Imports.refresh(p), disabled: !p.url },
      p.url ? { label: (SVC[p.service] || SVC.other).open, act: () => window.open(p.url, '_blank', 'noopener') } : null,
      { label: 'Copy the song list', act: () => copyText(p.tracks.map((t) => `${t.artist} - ${t.title}`).join('\n'), 'Copied the songs') },
      { label: 'Icon…', act: () => PlSide.chooseIcon(key) },
      ...common, '-', { label: 'Remove playlist', act: () => Imports.remove(p) },
    ].filter(Boolean));
  }
  if (b.classList.contains('sp-pl')) {
    const sp = Spot.playlists.find((x) => x.id === b.dataset.id); if (!sp) return;
    return Menu.show(e.clientX, e.clientY, [
      { label: 'Play', act: () => Stream.play(sp.tracks, 0), disabled: !sp.tracks.length },
      { label: 'Shuffle', act: () => Stream.play(sp.tracks, 0, true), disabled: !sp.tracks.length },
      { label: 'Get missing songs from Soulseek…', act: () => SlskBatch.open({ ...sp, id: 'sp:' + sp.id, service: 'spotify' }) },
      { label: 'Open in Spotify', act: () => window.open(sp.url, '_blank', 'noopener'), disabled: !sp.url },
      { label: 'Copy the song list', act: () => copyText(sp.tracks.map((t) => `${t.artist} - ${t.title}`).join('\n'), 'Copied the songs') },
      { label: 'Icon or picture…', act: () => PlSide.chooseIcon(key, sp) },
      ...common,
    ]);
  }
  const p = S.playlists.find((x) => x.id === b.dataset.id); if (!p) return;
  Menu.show(e.clientX, e.clientY, [
    { label: 'Play', act: () => P.playList(p.tracks.filter((t) => S.tracks[t]), 0) },
    { label: 'Shuffle', act: () => P.playList(p.tracks.filter((t) => S.tracks[t]), 0, true) },
    { label: 'Rename…', act: () => renamePlaylist(p) },
    { label: 'Icon…', act: () => PlSide.chooseIcon(key) },
    { label: 'Export .m3u8', act: () => { location.href = `/api/playlists/${p.id}/m3u`; } },
    ...common,
    '-',
    { label: 'Delete playlist', act: async () => { if (!(await Ask.confirm(`Delete “${p.name}”?`, '', 'Delete', true))) return; await api(`/api/playlists/${p.id}`, { method: 'DELETE' }); S.playlists = S.playlists.filter((x) => x !== p); if (S.source.id === p.id) S.source = { kind: 'library' }; renderSide(); renderMain(); } },
  ]);
});
// drag songs onto playlists (yours, or your own Spotify ones); drag playlists to put them in order
let plDrag = null, secDrag = null, navDrag = null;
$('#side').addEventListener('dragstart', (e) => {
  const nv = e.target.closest?.('.nav-item[data-navkey]');
  if (nv) { navDrag = { key: nv.dataset.navkey, sec: nv.closest('.pl-sec').dataset.sec }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('application/x-cdshelf-nav', navDrag.key); nv.classList.add('dragging'); return; }
  const hd = e.target.closest('.pl-h[data-plhead]');
  if (hd) { secDrag = hd.dataset.plhead; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('application/x-cdshelf-sec', secDrag); hd.closest('.pl-sec').classList.add('dragging'); return; }
  const b = e.target.closest('.nav-item[data-plkey]'); if (!b) return;
  plDrag = { sec: b.dataset.plsec, key: b.dataset.plkey };
  e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('application/x-cdshelf-pl', b.dataset.plkey);
  b.classList.add('dragging');
});
$('#side').addEventListener('dragover', (e) => {
  if (navDrag) {
    const it = e.target.closest('.nav-item[data-navkey]');
    $$('#side .nav-before, #side .nav-after').forEach((x) => x.classList.remove('nav-before', 'nav-after'));
    if (!it || it.closest('.pl-sec').dataset.sec !== navDrag.sec) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const r = it.getBoundingClientRect(); it.classList.add(e.clientY < r.top + r.height / 2 ? 'nav-before' : 'nav-after');
    return;
  }
  if (!secDrag) return;
  const s2 = e.target.closest('.pl-sec'); e.preventDefault();
  $$('#side .sec-before, #side .sec-after').forEach((x) => x.classList.remove('sec-before', 'sec-after'));
  if (s2 && s2.dataset.sec !== secDrag) { const r = s2.getBoundingClientRect(); s2.classList.add(e.clientY < r.top + Math.min(r.height / 2, 40) ? 'sec-before' : 'sec-after'); }
}, true);
$('#side').addEventListener('drop', (e) => {
  if (navDrag) {
    e.preventDefault(); e.stopImmediatePropagation();
    const at = $('#side .nav-before, #side .nav-after'), d = navDrag; navDrag = null;
    if (!at) return renderSide();
    const box = at.closest('.pl-body'), keys = $$('.nav-item[data-navkey]', box).map((x) => x.dataset.navkey).filter((k) => k !== d.key);
    let i = keys.indexOf(at.dataset.navkey); if (at.classList.contains('nav-after')) i++;
    keys.splice(i, 0, d.key); NavOrder.set(d.sec, keys); renderSide(); return;
  }
  if (!secDrag) return;
  e.preventDefault(); e.stopImmediatePropagation();
  const s2 = $('#side .sec-before, #side .sec-after'), k = secDrag; secDrag = null;
  if (!s2) return renderSide();
  const order = PlSide.secOrder(), i = order.indexOf(s2.dataset.sec);
  PlSide.moveSec(k, s2.classList.contains('sec-before') ? s2.dataset.sec : order[i + 1] === k ? order[i + 2] : order[i + 1]);
}, true);
$('#side').addEventListener('dragend', () => { plDrag = null; secDrag = null; navDrag = null; $$('#side .nav-before, #side .nav-after, #side .drop-before, #side .drop-after, #side .nav-item.dragging').forEach((x) => x.classList.remove('nav-before', 'nav-after', 'drop-before', 'drop-after', 'dragging')); $$('#side .sec-before, #side .sec-after, #side .pl-sec.dragging').forEach((x) => x.classList.remove('sec-before', 'sec-after', 'dragging')); $$('#side .dragging, #side .drop-before, #side .drop-target').forEach((x) => x.classList.remove('dragging', 'drop-before', 'drop-target')); });
$('#side').addEventListener('dragover', (e) => {
  const sh = !plDrag && !secDrag && e.target.closest('.nav-item.sh-pl');
  if (sh && (e.dataTransfer.types.includes('text/x-tracks') || e.dataTransfer.types.includes('text/x-sptracks'))) { e.preventDefault(); sh.classList.add('drop-target'); return; }
  const b = e.target.closest('.nav-item[data-plkey]');
  if (plDrag) {
    if (!b || b.dataset.plsec !== plDrag.sec) return;
    e.preventDefault(); $$('#side .drop-before, #side .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
    const r = b.getBoundingClientRect(); b.classList.add(e.clientY > r.top + r.height / 2 ? 'drop-after' : 'drop-before'); return;
  }
  const spMine = b?.classList.contains('sp-pl') && Spot.playlists.find((x) => x.id === b.dataset.id)?.mine;
  if (b && (b.classList.contains('pl') || spMine) && e.dataTransfer.types.includes('text/x-tracks')) { e.preventDefault(); b.classList.add('drop-target'); }
  if (b && spMine && e.dataTransfer.types.includes('text/x-sptracks')) { e.preventDefault(); b.classList.add('drop-target'); }
});
$('#side').addEventListener('dragleave', (e) => { e.target.closest('.nav-item')?.classList.remove('drop-target', 'drop-before', 'drop-after'); });
$('#side').addEventListener('drop', async (e) => {
  const sh = !plDrag && e.target.closest('.nav-item.sh-pl');
  if (sh) {
    e.preventDefault(); sh.classList.remove('drop-target');
    let ids = [], sp = [];
    try { ids = JSON.parse(e.dataTransfer.getData('text/x-tracks') || '[]'); sp = JSON.parse(e.dataTransfer.getData('text/x-sptracks') || '[]'); } catch {}
    return Buddies.addShared(sh.dataset.id, ids, sp);
  }
  const b = e.target.closest('.nav-item[data-plkey]'); if (!b) return;
  e.preventDefault(); b.classList.remove('drop-target', 'drop-before', 'drop-after');
  if (plDrag) {
    const keys = $$(`#side [data-plsec="${plDrag.sec}"]`).map((x) => x.dataset.plkey);
    const r = b.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
    const before = after ? keys[keys.indexOf(b.dataset.plkey) + 1] : b.dataset.plkey;
    PlSide.move(plDrag.sec, plDrag.key, before === plDrag.key ? null : before, keys);
    plDrag = null; return;
  }
  const ids = JSON.parse(e.dataTransfer.getData('text/x-tracks') || '[]');
  if (b.classList.contains('pl')) return ids.length && addToPlaylist(b.dataset.id, ids);
  if (b.classList.contains('sp-pl')) {
    const tracks = [...ids.map((id) => S.tracks[id]).filter(Boolean).map((t) => ({ artist: t.artist, title: t.title, uri: t.sp_uri || null })), ...JSON.parse(e.dataTransfer.getData('text/x-sptracks') || '[]')];
    if (!tracks.length) return;
    toast(`Adding ${tracks.length} song${tracks.length === 1 ? '' : 's'} on Spotify…`);
    try { const r = await api(`/api/spotify/playlist/${b.dataset.id}/add`, { body: { tracks } }); toast(`Added ${r.added} to the Spotify playlist${r.missed.length ? ` — ${r.missed.length} not on Spotify` : ''}`); setTimeout(() => Spot.load().then(() => { renderSide(); if (S.source.kind === 'spplaylist') renderMain(); }), 4000); }
    catch (er) { toast.err(er.message); }
  }
});

async function newPlaylist(tracks = []) {
  const name = await Ask.prompt('New playlist', 'New playlist', { ok: 'Create' }); if (!name) return null;
  const p = await api('/api/playlists', { body: { name, tracks } });
  S.playlists.push(p); renderSide(); toast(tracks.length ? `Added ${tracks.length} to “${p.name}”` : `Created “${p.name}”`);
  return p;
}
async function renamePlaylist(p) {
  const name = await Ask.prompt('Rename playlist', p.name, { ok: 'Rename' }); if (!name) return;
  Object.assign(p, await api(`/api/playlists/${p.id}`, { method: 'PUT', body: { name } })); renderSide(); if (S.source.id === p.id) renderMain();
}
async function addToPlaylist(pid, ids) {
  const p = S.playlists.find((x) => x.id === pid); if (!p) return;
  const tracks = [...p.tracks, ...ids];
  Object.assign(p, await api(`/api/playlists/${p.id}`, { method: 'PUT', body: { tracks } }));
  renderSide(); toast(`Added ${ids.length} to “${p.name}”`); if (S.source.id === p.id) renderMain();
}
async function savePlaylistTracks(p, tracks) {
  Object.assign(p, await api(`/api/playlists/${p.id}`, { method: 'PUT', body: { tracks } })); renderSide(); renderMain();
}

// ---------------------------------------------------------------- TABS (MusicBee-style)
const TAB_KEYS = ['view', 'source', 'q', 'sort', 'group', 'songSort', 'crateIdx', 'crateRow'];
const persistTabs = debounce(() => {
  LS.set('tabs', Tabs.list.map((t) => ({ ...t, back: t.back.slice(-20), fwd: [] })));
  LS.set('tabActive', Tabs.active);
}, 300);
const Tabs = {
  list: [], active: 0,
  init() {
    const saved = LS.get('tabs', null);
    this.list = Array.isArray(saved) && saved.length ? saved : [
      this.blank(), this.blank({ view: 'songs', source: { kind: 'smart', id: 'recent' } }), this.blank({ view: 'songs', source: { kind: 'nowplaying' } }),
    ];
    this.list.forEach((t) => { t.back ||= []; t.fwd ||= []; if (!['grid', 'crate', 'songs'].includes(t.view)) t.view = 'grid'; });
    this.active = clamp(LS.get('tabActive', 0), 0, this.list.length - 1);
    // the first tab is Music, your library: it always stays (and stays first)
    const act = this.list[this.active];
    let h = this.list.findIndex((t) => t.source?.kind === 'library' && !t.source.id);
    if (h < 0) { this.list.unshift(this.blank()); h = 0; }
    if (h > 0) this.list.unshift(...this.list.splice(h, 1));
    this.active = Math.max(0, this.list.indexOf(act));
    this.load(this.cur, true);
  },
  blank(o = {}) {
    return { id: Math.random().toString(36).slice(2, 9), title: null, view: 'grid', source: { kind: 'library' }, q: '', sort: 'artist', group: 'none', songSort: { key: null, dir: 1 }, crateIdx: 0, crateRow: 0, scroll: 0, back: [], fwd: [], ...o };
  },
  get cur() { return this.list[this.active]; },
  save() { const t = this.cur; if (!t) return; for (const k of TAB_KEYS) t[k] = structuredClone(S[k]); if (!TagTab.on && !SlskTab.on) t.scroll = $('#main').scrollTop; persistTabs(); },
  load(t, first) {
    for (const k of TAB_KEYS) S[k] = structuredClone(t[k]);
    S.selected.clear(); S.shuffleSeed = 0;
    $('#search').value = S.q;
    this.render();
    if (first) return;
    renderSide(); renderMain(); Motion.enter($('#main'));
    requestAnimationFrame(() => { $('#main').scrollTop = t.scroll || 0; if ($('#songsBody')) drawSongRows(true); });
  },
  label(t) {
    if (t.title) return t.title;
    const s = t.source;
    if (s.kind === 'smart') return SMART.find((x) => x.id === s.id)?.name || 'Smart list';
    if (s.kind === 'playlist') return S.playlists.find((p) => p.id === s.id)?.name || 'Playlist';
    if (s.kind === 'spplaylist') return Spot.playlists.find((p) => p.id === s.id)?.name || 'Spotify playlist';
    if (s.kind === 'implaylist') return Imports.get(s.id)?.name || 'Playlist';
    if (s.kind === 'radio') return Radio.get(s.id)?.name || 'Radio';
    if (s.kind === 'webpl') return WebPl.get(s.id)?.name || 'Playlist';
    if (s.kind === 'nowplaying') return 'Now Playing';
    if (s.kind === 'discover') return 'Discover';
    if (s.kind === 'releases') return 'New releases';
    if (s.kind === 'year') return 'Year in review';
    if (s.kind === 'tidy') return 'Tidy up';
    if (s.kind === 'artist') return s.id || 'Artist';
    if (s.kind === 'friend') return s.id === 'me' ? 'Your profile' : Buddies.friend(s.id)?.name || 'Friend';
    if (s.kind === 'shared') return Buddies.shared().find((x) => x.id === s.id)?.name || 'Shared playlist';
    if (s.kind === 'liked') return 'Liked Songs';
    if (t.q) return `“${t.q}”`;
    if (s.kind === 'library' && s.id === 'spotify') return 'Spotify';
    return t.view === 'songs' ? 'Songs' : 'Music';
  },
  /** The tab strip: Music, Tags and Search stay put at the left; every other tab follows, in the
      order you've dragged them, and a new one always goes at the far right. */
  // (v33) Tags is a button by History now, not a tab
  seq() { return ['t:' + this.list[0].id, 'slsk', ...this.list.slice(1).map((t) => 't:' + t.id)]; },
  fixed: 2,
  /** Put the tabs in a new order (from dragging one along the strip). */
  reorder(seq) {
    const cur = this.cur, byId = new Map(this.list.map((t) => ['t:' + t.id, t]));
    const rest = seq.slice(this.fixed).filter((k) => byId.has(k)).map((k) => byId.get(k));
    this.list = [this.list[0], ...rest];
    this.active = Math.max(0, this.list.indexOf(cur));
    persistTabs(); this.render();
  },
  /** Artists, playlists and radios each get a tab of their own (the one already showing it, if
      there is one): they never take over Music. */
  own(src) { return src && !['library', 'smart', 'nowplaying'].includes(src.kind); },
  find(src) {
    const same = (t, i) => i > 0 && t.source?.kind === src.kind && String(t.source.id ?? '') === String(src.id ?? '');
    const exact = this.list.findIndex((t, i) => same(t, i) && (t.source.plat || '') === (src.plat || ''));
    // an artist's tab switched to another service still counts, unless a service was asked for
    return exact >= 0 || src.plat ? exact : this.list.findIndex(same);
  },
  open(o) {
    const i = this.find(o.source);
    if (i < 0) return this.add(o);
    TagTab.hide(); SlskTab.hide();
    if (i === this.active) return;
    this.save(); this.active = i; this.load(this.cur); persistTabs();
  },
  render() {
    const tags = typeof TagTab !== 'undefined' && TagTab.on, slsk = typeof SlskTab !== 'undefined' && SlskTab.on;
    const html = { tags: `<div class="tab tab-tags" role="tab" tabindex="0" data-tagstab data-k="tags" aria-selected="${tags}" title="Tag editor (Ctrl+E)">${icon('tag')}<span>Tags</span></div>`,
      slsk: POP ? '' : `<div class="tab tab-slsk" role="tab" tabindex="0" data-slsktab data-k="slsk" aria-selected="${slsk}" >${icon('search')}<span>Search</span><span class="tab-n" id="slTabN"></span></div>` };
    const at = new Map(this.list.map((t, i) => ['t:' + t.id, i]));
    const one = (k) => {
      if (!at.has(k)) return html[k] || '';
      const i = at.get(k), t = this.list[i];
      return `<div class="tab${i ? '' : ' tab-home'}" role="tab" tabindex="0" data-tab="${i}" data-k="${k}" aria-selected="${!tags && !slsk && i === this.active}"><span>${esc(this.label(t))}</span>${i > 0 ? `<button class="tab-x" data-tabx="${i}" aria-label="Close tab" tabindex="-1">×</button>` : ''}</div>`;
    };
    // Music, Tags and Search sit in their own box at the left; only the rest scroll
    const seq = this.seq();
    $('#tabsFixed').innerHTML = seq.slice(0, this.fixed).map(one).join('');
    $('#tabsBar').innerHTML = seq.slice(this.fixed).map(one).join('');
    $('#navBack').disabled = !this.cur.back.length; $('#navFwd').disabled = !this.cur.fwd.length;
    $('#tagsBtn')?.setAttribute('aria-pressed', String(!!tags));
    if (!$('#tabsBar').classList.contains('frozen')) $('#tabsBar [aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    TabScroll.sync();
  },
  switch(i) {
    if (SlskTab.on) { SlskTab.hide(); if (i === this.active) { renderMain(); requestAnimationFrame(() => { $('#main').scrollTop = this.cur.scroll || 0; }); return; } }
    if (TagTab.on) { TagTab.hide(); if (i === this.active) { renderMain(); requestAnimationFrame(() => { $('#main').scrollTop = this.cur.scroll || 0; }); return; } }
    if (i === this.active || !this.list[i]) return; this.save(); this.active = i; this.load(this.cur); persistTabs();
  },
  add(o) { TagTab.hide(); SlskTab.hide(); this.save(); this.list.push(this.blank(o)); this.active = this.list.length - 1; this.load(this.cur); persistTabs(); },
  close(i) {
    if (i < 1 || this.list.length < 2) return;
    this.save(); this.list.splice(i, 1);
    if (i < this.active || this.active >= this.list.length) this.active = Math.max(0, this.active - 1);
    this.load(this.cur); persistTabs();
  },
  rename(i) {
    const t = this.list[i];
    Ask.prompt('Rename tab', this.label(t), { ok: 'Rename', placeholder: 'Empty: named automatically' }).then((name) => { if (name == null) return; t.title = name || null; this.render(); persistTabs(); });
  },
  snap() { return { view: S.view, source: structuredClone(S.source), q: S.q }; },
  /** Back to Music (the first tab), with a change there (a search, a view). */
  home(change = {}) {
    TagTab.hide(); SlskTab.hide();
    if (this.active !== 0) { this.save(); this.active = 0; this.load(this.cur); persistTabs(); }
    if (Object.keys(change).length) this.go(change, true);
  },
  /** Navigate inside the current tab, remembering where we came from. */
  go(change, here) {
    if (!here && this.active > 0 && change.source?.kind === 'library' && !change.source.id && this.own(S.source)) return this.home(change);
    if (!here && change.source && this.own(change.source) && !(S.source.kind === change.source.kind && String(S.source.id) === String(change.source.id) && this.active > 0)) return this.open({ view: S.view, ...change });
    const t = this.cur; t.back.push(this.snap()); if (t.back.length > 30) t.back.shift(); t.fwd = [];
    Object.assign(S, change); S.selected.clear();
    if ('q' in change) $('#search').value = S.q;
    this.save(); this.render(); renderSide(); renderMain(true);
    Motion.enter($('#main'));
  },
  step(dir) {
    const t = this.cur, from = dir < 0 ? t.back : t.fwd, to = dir < 0 ? t.fwd : t.back;
    if (!from.length) return;
    to.push(this.snap()); Object.assign(S, from.pop()); S.selected.clear(); $('#search').value = S.q;
    this.save(); this.render(); renderSide(); renderMain(true);
    Motion.enter($('#main'));
  },
};
/* Drag a tab along the strip to move it: the others slide aside to make room. */
const TabDrag = {
  start(e) {
    const el = e.target.closest('#tabsBar .tab'); if (!el || e.button !== 0 || e.target.closest('.tab-x')) return;
    const x0 = e.clientX, tabs = $$('#tabsBar .tab'), from = tabs.indexOf(el), F = 0;
    const rects = tabs.map((t) => t.getBoundingClientRect());
    let moving = false, to = from;
    const move = (ev) => {
      const dx = ev.clientX - x0;
      if (!moving) { if (Math.abs(dx) < 6) return; moving = true; el.classList.add('dragging'); document.body.classList.add('tab-dragging'); el.setPointerCapture?.(e.pointerId); }
      const r = rects[from], mid = r.left + r.width / 2 + dx;
      to = from;
      for (let i = F; i < rects.length; i++) { if (i < from && mid < rects[i].left + rects[i].width / 2) { to = i; break; } }
      for (let i = rects.length - 1; i > from; i--) { if (mid > rects[i].left + rects[i].width / 2) { to = i; break; } }
      const gap = r.width + 2;
      tabs.forEach((t, i) => { if (i === from) return; t.style.transform = (i >= to && i < from) ? `translateX(${gap}px)` : (i <= to && i > from) ? `translateX(${-gap}px)` : ''; });
      el.style.transform = `translateX(${clamp(dx, rects[F].left - r.left, rects.at(-1).right - r.right)}px)`;
    };
    const up = () => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
      document.body.classList.remove('tab-dragging');
      if (!moving) return;
      addEventListener('click', (c) => { c.stopPropagation(); c.preventDefault(); }, { capture: true, once: true }); // the drop isn't a click
      const seq = tabs.map((t) => t.dataset.k), [k] = seq.splice(from, 1); seq.splice(to, 0, k);
      tabs.forEach((t) => { t.style.transform = ''; }); el.classList.remove('dragging');
      if (to !== from) Tabs.reorder([...Tabs.seq().slice(0, Tabs.fixed), ...seq]);
    };
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
  },
};
$('#tabsBar').addEventListener('pointerdown', (e) => TabDrag.start(e));
/* Like Brave: tabs shrink to share the strip as there get to be more of them, and while you're closing
   them one after another they keep their width — so the next × slides under your mouse — until the
   mouse leaves the strip, when they spread out again. */
const TabFreeze = {
  pad: 0,
  on() {
    const b = $('#tabsBar'), t = $('#tabsBar .tab'); if (!t || b.classList.contains('frozen')) return;
    b.style.setProperty('--tab-w', `${t.getBoundingClientRect().width}px`); b.classList.add('frozen');
    this.pad = 0; b.style.setProperty('--tab-pad', '0px');
  },
  /** Close a tab without moving the others: the strip keeps its length (an empty space at the end
      takes the closed tab's place), so the tab to its right slides under the mouse, × and all. */
  close(i) {
    this.on();
    const b = $('#tabsBar'), t = b.querySelector(`[data-tab="${i}"]`);
    // space is only held at the end while the strip is scrolled (so it doesn't jump back); otherwise
    // the tabs simply close up and + stays right after the last one
    const over = b.scrollWidth > b.clientWidth + 1 && b.scrollLeft > 0;
    if (t && over) { const r = t.getBoundingClientRect(), nx = t.nextElementSibling?.getBoundingClientRect(); this.pad += nx ? nx.left - r.left : r.width; }
    b.style.setProperty('--tab-pad', `${this.pad}px`);
    const sl = b.scrollLeft; Tabs.close(i); b.scrollLeft = sl; TabScroll.sync();
    if (!b.querySelector('.tab')) this.off();
  },
  off() { const b = $('#tabsBar'); if (!b.classList.contains('frozen')) return; b.classList.remove('frozen'); this.pad = 0; b.style.setProperty('--tab-pad', '0px'); TabScroll.sync(); },
};
/* (v29) The tabs keep their sizes after a close until the mouse really leaves the tab headers: anywhere
   along the top bar (and a little below it, for a hand that drifts) still counts as on them, so the next
   tab's × stays under the mouse however it moves there. Further down the page, out of the window, or
   the window losing focus, and they close up. */
document.addEventListener('pointermove', (e) => {
  if (!$('#tabsBar').classList.contains('frozen')) return;
  const bar = $('.topbar').getBoundingClientRect();
  if (e.clientY > bar.bottom + 30) TabFreeze.off();
}, { passive: true });
document.documentElement.addEventListener('mouseleave', () => TabFreeze.off());
addEventListener('blur', () => TabFreeze.off());
/* A full tab strip scrolls sideways: the wheel over any tab moves it, and fades at the ends show
   there's more. The + stays outside the strip, always in reach. */
const TabScroll = {
  sync() {
    const b = $('#tabsBar'); if (!b) return;
    const wrap = b.parentElement;

    wrap.classList.toggle('tabs-more-l', b.scrollLeft > 2);
    wrap.classList.toggle('tabs-more-r', b.scrollLeft + b.clientWidth < b.scrollWidth - 2);
  },
};
$('#tabsBar').addEventListener('wheel', (e) => {
  const b = $('#tabsBar'); if (b.scrollWidth <= b.clientWidth) return;
  e.preventDefault();
  b.scrollLeft += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
}, { passive: false });
$('#tabsBar').addEventListener('scroll', () => TabScroll.sync(), { passive: true });
addEventListener('resize', () => TabScroll.sync());
$('#tabAdd').onclick = () => { TagTab.hide(); SlskTab.hide(); Tabs.add(); requestAnimationFrame(() => { const b = $('#tabsBar'); b.scrollLeft = b.scrollWidth; }); };
$('.tabs-wrap').addEventListener('click', (e) => {
  const x = e.target.closest('[data-tabx]'); if (x) { e.stopPropagation(); return TabFreeze.close(+x.dataset.tabx); }
  if (e.target.closest('[data-tagstab]')) return TagTab.show();
  if (e.target.closest('[data-slsktab]')) return SlskTab.show();
  const t = e.target.closest('[data-tab]'); if (t) Tabs.switch(+t.dataset.tab);
});
$('.tabs-wrap').addEventListener('auxclick', (e) => { const t = e.target.closest('[data-tab]'); if (t && e.button === 1) { e.preventDefault(); TabFreeze.close(+t.dataset.tab); } });
$('.tabs-wrap').addEventListener('dblclick', (e) => { const t = e.target.closest('[data-tab]'); if (t) Tabs.rename(+t.dataset.tab); else if (e.target === $('#tabsBar')) Tabs.add(); });
$('.tabs-wrap').addEventListener('contextmenu', (e) => {
  const t = e.target.closest('[data-tab]'); if (!t) return; e.preventDefault(); const i = +t.dataset.tab;
  Menu.show(e.clientX, e.clientY, [
    { label: 'New tab', act: () => Tabs.add() },
    { label: 'Duplicate tab', act: () => { Tabs.save(); const c = structuredClone(Tabs.list[i]); c.id = Math.random().toString(36).slice(2, 9); Tabs.list.push(c); Tabs.active = Tabs.list.length - 1; Tabs.load(c); } },
    { label: 'Rename…', act: () => Tabs.rename(i) },
    '-', { label: 'Close tab', act: () => Tabs.close(i), disabled: i === 0 },
  ]);
});
$('#navBack').onclick = () => Tabs.step(-1);
$('#navFwd').onclick = () => Tabs.step(1);

// ---------------------------------------------------------------- view header controls (per tab)
const SORTS = [['artist', 'Artist'], ['title', 'Album title'], ['year-desc', 'Newest release'], ['year-asc', 'Oldest release'], ['added', 'Recently added'], ['played', 'Recently played'], ['plays', 'Most played'], ['rating', 'Top rated'], ['genre', 'Genre'], ['length', 'Longest'], ['color', 'Rainbow'], ['random', 'Shuffled']];
const GROUPS = [['none', 'None'], ['letter', 'Artist A–Z'], ['genre', 'Genre'], ['decade', 'Decade'], ['format', 'Format'], ['added-month', 'Month added']];
function headerHtml(title, sub, extra = '') {
  const opt = (arr, v) => arr.map(([k, l]) => `<option value="${k}"${k === v ? ' selected' : ''}>${l}</option>`).join('');
  const lib = S.source.kind === 'library';
  return `<div class="view-title"><h1>${title}</h1><span class="sub">${sub}</span>${lib && S.view === 'grid' ? '<span class="sel-count" id="selCount" hidden></span>' : ''}<span class="spacer"></span>${extra}
    ${lib ? `<div class="seg" role="group" aria-label="View">${[['grid', 'Albums'], ['crate', 'Crate'], ['songs', 'Songs']].map(([v, l]) => `<button data-view="${v}" aria-pressed="${S.view === v}">${l}</button>`).join('')}</div>
    <label class="pick">Sort <select id="sortSel">${opt(SORTS, S.sort)}</select></label>` : ''}
    ${lib && S.view === 'crate' ? `<span class="pick gdim"><span class="gd">Zoom<button data-cz="-1" aria-label="Zoom out: more rows and columns">−</button><b id="cz-v">${CrateZoom.label()}</b><button data-cz="1" aria-label="Zoom in">+</button></span></span>` : ''}
    ${lib && S.view === 'grid' ? `<label class="pick">Group <select id="groupSel">${opt(GROUPS, S.group)}</select></label>
    <span class="pick gdim" title="Albums across and rows down: they stay put when the window or the queue changes size — the albums scale instead">${['cols', 'rows'].map((k) => `<span class="gd" data-gdk="${k}">${k === 'cols' ? 'Columns' : 'Rows'}<button data-gd="${k}" data-d="-1" aria-label="Fewer ${k === 'cols' ? 'columns' : 'rows'}">−</button><b id="gd-${k}">${Grid[k] || ''}</b><button data-gd="${k}" data-d="1" aria-label="More ${k === 'cols' ? 'columns' : 'rows'}">+</button></span>`).join('')}</span>` : ''}
  </div>`;
}
function syncViewSeg() { $$('.view-title [data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === S.view))); }
function setView(v) { if (v !== S.view) Tabs.go({ view: v }); }
$('#main').addEventListener('click', (e) => { const b = e.target.closest('.view-title [data-view]'); if (b) { e.stopPropagation(); setView(b.dataset.view); } }, true);
$('#main').addEventListener('click', (e) => { const b = e.target.closest('[data-gd]'); if (b) { e.stopPropagation(); Grid.bump(b.dataset.gd, +b.dataset.d); } }, true);
/** (v29) The crate's zoom: zoomed out, the camera pulls back to show more albums across and more of the
    rows before the one you're on. Kept between visits. */
const CrateZoom = {
  levels: [0.45, 0.6, 0.78, 1],
  get i() { return clamp(+LS.get('crateZoom', 3), 0, this.levels.length - 1); },
  get v() { return this.levels[this.i]; },
  label() { return `${Math.round(this.v * 100)}%`; },
  step(d) { LS.set('crateZoom', clamp(this.i + d, 0, this.levels.length - 1)); Crate?.setZoom(this.v); const b = $('#cz-v'); if (b) b.textContent = this.label(); },
};
$('#main').addEventListener('click', (e) => { const b = e.target.closest('[data-cz]'); if (b) { e.stopPropagation(); CrateZoom.step(+b.dataset.cz); } }, true);
$('#main').addEventListener('change', (e) => {
  if (e.target.id === 'sortSel' || e.target.id === 'groupSel') {
    const was = Place.get(); Place.remember();
    if (e.target.id === 'sortSel') { S.sort = e.target.value; S.shuffleSeed = 0; } else S.group = e.target.value;
    const back = Place.bySort.get(Place.key());
    if (S.view === 'crate') {
      // the crate: the remembered row and CD for this sort, or the same album found in the new order
      if (back) { S.crateRow = back.row; S.crateIdx = back.idx; }
      else if (was.id) { const rows = crateGroups(visibleAlbums()); rows.some((row, ri) => { const ii = row.items.findIndex((a) => a.id === was.id); if (ii >= 0) { S.crateRow = ri; S.crateIdx = ii; return true; } return false; }); }
    }
    Tabs.save(); renderMain(true);
    if (S.view === 'grid') Place.restore(back || { id: was.id, off: 0 });
  }
});
/* In a playlist (streaming, Spotify, shared, a radio…) the box filters its rows where they are —
   nothing is redrawn, so typing doesn't flash the page. */
const LIST_KINDS = new Set(['spplaylist', 'implaylist', 'shared', 'radio', 'webpl', 'liked']);
function filterRows(q) {
  const list = $('#splList'); if (!list) return false;
  const k = norm(q || '');
  let shown = 0;
  for (const r of list.querySelectorAll('.art-row')) { const hit = !k || norm(r.textContent).includes(k); r.hidden = !hit; if (hit) shown++; }
  let none = $('#splNone');
  if (!shown && k) { if (!none) { none = h('p', { id: 'splNone', class: 'muted sr-none' }); list.after(none); } none.textContent = `Nothing here matches “${q}”`; } else none?.remove();
  return true;
}
$('#search').addEventListener('input', debounce((e) => {
  S.q = e.target.value;
  if (LIST_KINDS.has(S.source.kind) && filterRows(S.q)) { Tabs.save(); return; }
  if (['friend', 'artist', 'discover', 'releases', 'year', 'tidy'].includes(S.source.kind)) { Tabs.save(); return; }
  Tabs.save(); Tabs.render(); renderMain(true);
}, 140));
$('#search').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault(); S.q = e.target.value;
  if (LIST_KINDS.has(S.source.kind) && filterRows(S.q)) { Tabs.save(); return; }
  Tabs.save(); Tabs.render(); renderMain(true);
});

// ---------------------------------------------------------------- theme (light / dark / follow the system)
const Theme = {
  pref: LS.get('theme2', 'system'), mq: matchMedia('(prefers-color-scheme: dark)'),
  get dark() { return this.pref === 'dark' || (this.pref === 'system' && this.mq.matches); },
  apply() {
    const dark = this.dark;
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    try { if (window.ipc && window.__cdshelfDesktop && !POP) window.ipc.postMessage(dark ? 'theme:dark' : 'theme:light'); } catch {}
    const b = $('#themeBtn');
    if (b) { b.innerHTML = icon(dark ? 'moon' : 'sun'); b.title = `Theme: ${this.pref === 'system' ? 'follow the system' : this.pref} (click to switch)`; }
    if (S.view === 'crate') requestAnimationFrame(placeCrateFade);
    Crate?.setTheme(dark);
    Tint.key = '?'; Tint.apply();
    if (typeof Remote !== 'undefined') Remote.look();
  },
  set(p) { this.pref = p; LS.set('theme2', p); this.apply(); $$('[data-themeset]').forEach((x) => x.setAttribute('aria-pressed', x.dataset.themeset === p)); },
  toggle() { this.set(this.dark ? 'light' : 'dark'); },
};

/* The whole app takes its colour from the album that's playing — the page, the bars, the buttons.
   Every pair is checked against WCAG contrast (text ≥ 7:1, secondary ≥ 4.5:1, hints ≥ 3:1, buttons ≥ 4.5:1)
   and nudged lighter or darker until it passes, so text stays readable on any cover. */
const Tint = {
  on: LS.get('tint', true), key: null,
  /* The whole app wears the colours of the album that's playing (or the one open): the panels take a
     dark tone of the cover's main colour, the buttons, bars and highlights its most vivid one. Every
     text colour is checked against WCAG contrast and nudged until it passes, so nothing gets hard to
     read. The colours are registered CSS properties (see app.css), so a change glides from one
     palette to the next instead of jumping. Grey and black-and-white covers keep the steel-and-blue. */
  VARS: ['--bg', '--side', '--panel', '--fill', '--fill-2', '--hover', '--well', '--line', '--text', '--text-2', '--text-3',
    '--accent', '--on-accent', '--acc-2', '--acc-hi', '--acc-pale', '--live', '--st-live', '--st-accent'],
  get FLOOR() { return Theme.dark ? '#070708' : '#ffffff'; },
  rgb(h, s, l) {
    h = ((h % 360) + 360) % 360 / 360;
    const f = (n) => { const k = (n + h * 12) % 12, a = s * Math.min(l, 1 - l); return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
    return [f(0), f(8), f(4)];
  },
  lum([r, g, b]) { const c = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)); return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b); },
  contrast(a, b) { const x = this.lum(a), y = this.lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); },
  css([r, g, b]) { return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`; },
  /** Move a colour's lightness away from the background until it reaches the target contrast. */
  fit(h, s, l, bg, min, dark = true) {
    for (let i = 0; i < 100; i++) {
      const c = this.rgb(h, s, l);
      if (this.contrast(c, bg) >= min) return c;
      l = dark ? Math.min(1, l + 0.01) : Math.max(0, l - 0.01);
    }
    return dark ? [1, 1, 1] : [0, 0, 0];
  },
  /** The album whose colours we wear: the open CD while you're looking at one, else what's playing. */
  album() {
    if (Stage.open && Stage.album) return Stage.album;
    const t = P.current?.(); return t ? S.albumById.get(t.album_id) : null;
  },
  /** Dark theme: near-black surfaces with a breath of the cover's main colour. Light theme: white
      with a faint wash of it. Either way the buttons and the playing song take its most vivid colour,
      and every text colour is checked against WCAG contrast (text 12:1, secondary 7:1, hints 4.6:1). */
  palette(k, dark) {
    const h = k.bh, vivid = k.sat >= 0.2, ah = vivid ? k.hue : h, as = Math.max(0.5, Math.min(0.8, (vivid ? k.sat : k.bs) * 0.95));
    const v = {};
    if (dark) {
      const s = Math.min(0.32, 0.1 + k.bs * 0.4), tone = (l, f = 1) => this.rgb(h, s * f, l), bg = tone(0.06);
      Object.assign(v, {
        '--bg': bg, '--side': bg, '--panel': tone(0.09, 0.95), '--fill': tone(0.11, 0.9), '--fill-2': tone(0.16, 0.85),
        '--hover': tone(0.12), '--well': tone(0.085), '--line': tone(0.17, 0.6),
        '--text': this.fit(h, s * 0.2, 0.94, bg, 13), '--text-2': this.fit(h, s * 0.25, 0.66, bg, 7), '--text-3': this.fit(h, s * 0.25, 0.5, bg, 4.6),
      });
      const acc = this.fit(ah, as, 0.66, bg, 6);
      Object.assign(v, { '--accent': acc, '--on-accent': this.contrast(acc, [0, 0, 0]) >= this.contrast(acc, [1, 1, 1]) ? [0.04, 0.04, 0.05] : [1, 1, 1],
        '--acc-2': this.rgb(ah, as, 0.4), '--acc-hi': this.fit(ah, as * 0.9, 0.76, bg, 8), '--acc-pale': this.fit(ah, as * 0.7, 0.84, bg, 10), '--live': this.fit(ah, as, 0.7, bg, 7) });
    } else {
      const s = Math.min(0.55, 0.2 + k.bs * 0.5), tone = (l, f = 1) => this.rgb(h, s * f, l), bg = tone(0.975);
      Object.assign(v, {
        '--bg': bg, '--side': bg, '--panel': tone(0.99), '--fill': tone(0.94, 0.8), '--fill-2': tone(0.9, 0.7),
        '--hover': tone(0.945, 0.8), '--well': tone(0.955, 0.7), '--line': tone(0.9, 0.5),
        '--text': this.fit(h, s * 0.3, 0.1, bg, 14, false), '--text-2': this.fit(h, s * 0.25, 0.42, bg, 5.5, false), '--text-3': this.fit(h, s * 0.2, 0.55, bg, 3.4, false),
      });
      const acc = this.fit(ah, as, 0.42, bg, 4.8, false);
      Object.assign(v, { '--accent': acc, '--on-accent': [1, 1, 1], '--acc-2': this.rgb(ah, as, 0.3), '--acc-hi': this.fit(ah, as, 0.45, bg, 4.5, false),
        '--acc-pale': this.fit(ah, as * 0.8, 0.35, bg, 6, false), '--live': this.fit(ah, as, 0.45, bg, 4.6, false) });
    }
    // the open album sits on its dark backdrop in either theme: it gets its own light accents
    const sbg = [0.06, 0.06, 0.07];
    v['--st-live'] = this.fit(ah, as, 0.7, sbg, 7); v['--st-accent'] = this.fit(ah, as, 0.66, sbg, 6);
    return v;
  },
  /* (v33) A profile's own colour: while a profile is open the page wears it, whatever's playing (an
     album opened from there still wears the album's, and closing it glides back). */
  pf: null,
  profile(hex) {
    hex = /^#[0-9a-f]{6}$/i.test(hex || '') ? hex.toLowerCase() : '';
    if ((this.pf?.c || '') === hex) return;
    if (!hex) { this.pf = null; return this.apply(); }
    const n = parseInt(hex.slice(1), 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
    const s2 = d ? (l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn)) : 0;
    const h2 = !d ? 0 : mx === r ? ((g - b) / d + (g < b ? 6 : 0)) * 60 : mx === g ? ((b - r) / d + 2) * 60 : ((r - g) / d + 4) * 60;
    this.pf = { c: hex, v: 2, hue: h2, sat: s2, lum: l, bh: h2, bs: Math.max(s2, 0.12), bl: l };
    this.apply();
  },
  apply() {
    // (v29) a separate window wears the main window's colours (sent with every change), not its own
    if (POP) return this.adopt(this.target, true);
    const html = document.documentElement, root = html.style;
    const usePf = this.pf && !(Stage.open && Stage.album);
    const a = usePf ? null : this.on ? this.album() : null;
    const k = usePf ? this.pf : a && knownColor(a);
    if (a && !k) { wantColor(a, () => this.apply()); return; } // keep the current colours until the new ones are known
    const grey = !usePf && k && (k.bs < 0.1 || (k.bl < 0.06 && k.bs < 0.3));
    const key = usePf ? 'pf:' + this.pf.c : !k || grey ? null : colorKey(a); // (a new cover is a new palette)
    const tk = key && key + (Theme.dark ? ':d' : ':l');
    if (tk === this.key) return;
    this.key = tk;
    this.target = key ? this.palette(k, Theme.dark) : null;
    if (typeof Remote !== 'undefined') Remote.look();
    if (!key) {
      // back to the plain theme: glide to its colours, then hand them back to the stylesheet
      const from = this.now(); cancelAnimationFrame(this.raf); this.shown = null; this.VARS.forEach((n) => root.removeProperty(n));
      const to = this.now(); html.classList.remove('tinted'); this.floor = this.FLOOR; Crate?.setFloor(this.floor);
      return this.glide(from, to, () => this.VARS.forEach((n) => root.removeProperty(n)));
    }
    const v = this.target;
    html.classList.add('tinted');
    this.floor = this.css(v['--bg']); Crate?.setFloor(this.floor);
    this.glide(this.now(), v);
  },
  /** The colours as they are on screen right now. */
  now() {
    if (this.shown) return { ...this.shown };
    const cs = getComputedStyle(document.documentElement), out = {};
    for (const n of this.VARS) { const m = cs.getPropertyValue(n).match(/[\d.]+/g); if (m && m.length >= 3) out[n] = m.slice(0, 3).map((x) => +x / 255); }
    return out;
  },
  /* One palette into the next, smoothly: every colour travels through OKLab (so a red going to a blue
     doesn't pass through mud), eased, in about 0.9 s — all of them in one step per frame. */
  lab([r, g, b]) {
    const L = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const [R, G, B] = [L(r), L(g), L(b)];
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B), m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B), s2 = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s2, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s2, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s2];
  },
  unlab([L, A, B]) {
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, s2 = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
    const g = (c) => { c = Math.max(0, Math.min(1, c)); return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055; };
    return [g(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s2), g(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s2), g(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s2)];
  },
  /* (v29) The colour change front-loads: about 80% of the way in a quick burst (~150 ms, so a click
     answers at once), then a slow fade over the last 20% into the new colour (~1.1 s). Two ways to
     draw it: stepping the colours directly (default: nothing is snapshotted, scrolling and clicking
     carry on untouched, and a new album retargets from wherever the colours are), or a whole-page
     cross-fade on the graphics card (View Transitions) with the same curve. */
  mode: 'step',
  QUICK: 150, D: 1300,
  /** How far along (0–1) the colour is, t ms after the change started. */
  curve(t) {
    const Q = this.QUICK, D = this.D;
    if (t <= 0) return 0;
    if (t < Q) { const x = t / Q; return 0.8 * (1 - (1 - x) ** 3); }
    if (t >= D) return 1;
    const k = 4, x = (t - Q) / (D - Q);
    return 0.8 + 0.2 * (1 - Math.exp(-k * x)) / (1 - Math.exp(-k));
  },
  glide(from, to, done) {
    cancelAnimationFrame(this.raf);
    const root = document.documentElement.style;
    if (this.mode === 'vt' && document.startViewTransition && !lessMotion() && !document.hidden) {
      const set = () => { for (const [n, c] of Object.entries(to)) root.setProperty(n, this.css(c)); this.shown = done ? null : { ...to }; done?.(); };
      try { this.vt?.skipTransition?.(); } catch {}
      document.documentElement.classList.add('vt-tint');
      try {
        const vt = (this.vt = document.startViewTransition(set));
        vt.ready.catch(() => {}); vt.updateCallbackDone?.catch(() => {});
        vt.finished.catch(() => {}).finally(() => { if (this.vt === vt) { document.documentElement.classList.remove('vt-tint'); this.vt = null; } });
        return;
      } catch { document.documentElement.classList.remove('vt-tint'); }
    }
    if (lessMotion() || document.hidden) {
      for (const [n, c] of Object.entries(to)) root.setProperty(n, this.css(c));
      this.shown = done ? null : { ...to }; done?.(); return;
    }
    return this.step(from, to, done);
  },
  step(from, to, done) {
    const root = document.documentElement.style, names = Object.keys(to);
    const a = {}, b = {};
    for (const n of names) { b[n] = this.lab(to[n]); a[n] = this.lab(from[n] || to[n]); }
    const t0 = performance.now();
    this.heavy = document.getElementsByTagName('*').length > 4000;
    // every colour change restyles the page, so: every frame during the quick burst, then the slow
    // tail (where each step is a sliver of a change) about 14 times a second
    let lastT = 0;
    const step = (t) => {
      const dt = t - t0, e = this.curve(dt), fin = dt >= this.D;
      // (v33) a long page (a big playlist) restyles slowly: there, ~30 steps a second in the burst too
      if (!fin && t - lastT < (dt > this.QUICK ? 80 : this.heavy ? 30 : 0)) { this.raf = requestAnimationFrame(step); return; }
      lastT = t;
      const shown = {};
      for (const n of names) { const x = a[n], y = b[n]; const c = fin ? to[n] : this.unlab([x[0] + (y[0] - x[0]) * e, x[1] + (y[1] - x[1]) * e, x[2] + (y[2] - x[2]) * e]); shown[n] = c; root.setProperty(n, this.css(c)); }
      this.shown = shown;
      if (!fin) this.raf = requestAnimationFrame(step); else if (done) { this.shown = null; done(); }
    };
    this.raf = requestAnimationFrame(step);
  },
  set(on) { this.on = on; LS.set('tint', on); this.key = '?'; this.apply(); },
  /** (v29) A separate window: take the palette the main window is wearing (null: the plain theme). */
  adopt(to, again) {
    const html = document.documentElement, root = html.style;
    const k = to ? JSON.stringify(to) : null;
    if (!again && k === this.adopted) return;
    this.adopted = k; this.target = to || null;
    if (!to) {
      const from = this.now(); cancelAnimationFrame(this.raf); this.shown = null; this.VARS.forEach((n) => root.removeProperty(n));
      const plain = this.now(); html.classList.remove('tinted');
      return this.glide(from, plain, () => this.VARS.forEach((n) => root.removeProperty(n)));
    }
    html.classList.add('tinted');
    this.glide(this.now(), to);
  },
  /** Change colours a little later (or now, for 0): used while an album fades in or out. */
  later(ms) { clearTimeout(this.lt); if (!ms) return this.apply(); this.lt = setTimeout(() => this.apply(), ms); },
};
Theme.mq.addEventListener('change', () => Theme.apply());

/* Where you are in the albums is kept through everything that redraws them (a rescan, new tags, covers
   arriving, Spotify updating): the album at the top of the screen stays at the top. Each sort also
   remembers its own place, so switching sorts and back returns you where you were. */
const Place = {
  get() {
    const main = $('#main');
    if (S.view === 'crate' && S.source.kind === 'library') return { crate: true, row: S.crateRow, idx: S.crateIdx, id: crateAlbum()?.id };
    const id = VGrid.host?.isConnected ? VGrid.firstVisible() : null;
    const r = id && VGrid.rows[VGrid.rowAt(main.scrollTop - VGrid.top0 + headH() + 2)];
    return { id, off: r ? main.scrollTop - (VGrid.top0 + r.y - headH()) : 0, top: main.scrollTop };
  },
  key() { return `${S.view}|${S.sort}|${S.group}|${S.q}|${S.source.kind}:${S.source.id || ''}`; },
  bySort: new Map(),
  remember() { if (S.source.kind === 'library' && (S.view === 'grid' || S.view === 'crate')) this.bySort.set(this.key(), this.get()); },
  /** After a redraw: put the anchor album back where it was (or the plain scroll position). */
  restore(p) {
    if (!p) return;
    const main = $('#main');
    if (p.crate) return;
    if (p.id && VGrid.host?.isConnected) {
      const k = VGrid.rows.findIndex((r) => r.items?.some((a) => a.id === p.id));
      if (k >= 0) { main.scrollTop = Math.max(0, VGrid.top0 + VGrid.rows[k].y - headH() + (p.off || 0)); VGrid.draw(); return; }
    }
    main.scrollTop = p.top || 0; VGrid.draw?.();
  },
};
function renderMain(resetScroll) {
  const main = $('#main');
  const keep = resetScroll ? null : Place.get();
  main.classList.remove('gridview'); VGrid.host = null;
  main.classList.toggle('crateview', S.view === 'crate' && S.source.kind === 'library');
  if (resetScroll) main.scrollTop = 0;
  try { renderMainInner(main); } finally { if (keep) Place.restore(keep); }
}
function renderMainInner(main) {
  Thumbs.reset();
  if (S.source.kind !== 'friend') { Tint.profile(''); Buddies.pfRefresh = null; } // (v33) a profile's colour stays on its page
  if (S.source.kind === 'spplaylist') return renderSpPlaylist(main);
  if (S.source.kind === 'implaylist') return renderStreamPlaylist(main, Imports.get(S.source.id), true);
  if (S.source.kind === 'friend') return Buddies.renderFriend(main);
  if (S.source.kind === 'shared') { renderStreamPlaylist(main, Buddies.sharedPl(S.source.id), 'shared'); Buddies.hereLine(); return; }
  if (S.source.kind === 'radio') return renderStreamPlaylist(main, Radio.get(S.source.id), 'radio');
  if (S.source.kind === 'webpl') return renderStreamPlaylist(main, WebPl.get(S.source.id), 'web');
  if (S.source.kind === 'liked') return renderStreamPlaylist(main, { id: 'liked', bid: 'sp:liked', name: 'Liked Songs', service: 'spotify', kind: 'playlist', tracks: Spot.liked || [], heart: true, url: 'https://open.spotify.com/collection/tracks' }, false);
  if (S.source.kind === 'discover') return Discover.render(main);
  if (S.source.kind === 'releases') return Releases.render(main);
  if (S.source.kind === 'year') return YearView.render(main);
  if (S.source.kind === 'tidy') return Tidy.render(main);
  if (S.source.kind === 'artist') return ArtistPage.render(main);
  main.onclick = null; main.oncontextmenu = null;
  if (!S.albums.length) return renderEmpty(main);
  if (S.view === 'songs' || S.source.kind !== 'library') { renderSongs(main); main.style.setProperty('--head-h', headH() + 'px'); return; }
  S.list = visibleAlbums();
  const sp = S.source.id === 'spotify';
  const title = S.q ? `Results for “${esc(S.q)}”` : sp ? 'From Spotify' : 'All music';
  const head = headerHtml(title, `${S.list.length} albums · ${S.list.reduce((n, a) => n + (a.ghost ? 0 : a.remote ? a.sp?.tracks?.length || 0 : a.tracks?.length || 0), 0)} songs${sp ? ' · in your Spotify library' : ''}`);
  if (!S.list.length) { main.innerHTML = head + `<p class="muted">No albums match. Try fewer words.</p>`; return; }
  if (S.view === 'crate' && GL) renderCrate(main, head);
  else renderGrid(main, head);
  if (S.view === 'grid') AlbumSel.sync();
}

// ---------------------------------------------------------------- GRID of CDs
// Each tile shows a rendered 3D case. Renders happen in the browser, nearest-to-the-viewport first,
// and are uploaded to the server so the next launch can show them straight away.
const thumbKey = (a) => `${a.id}_${a.art_v}_${THUMB_VER}`;
/** Draws a grid case picture. Normally in a worker (thumbworker.js) so the GPU read-back and image
    encoding never block the page; if the worker can't run here, the page draws it itself. */
const ThumbRender = {
  worker: null, failed: false, n: 0, waits: new Map(), local: null,
  start() {
    if (this.worker || this.failed) return;
    if (typeof OffscreenCanvas === 'undefined' || !('convertToBlob' in OffscreenCanvas.prototype)) { this.failed = true; return; }
    try {
      this.worker = new Worker('/web/thumbworker.js', { type: 'module' });
      this.worker.onmessage = (e) => {
        const w = this.waits.get(e.data.id); if (!w) return;
        this.waits.delete(e.data.id); clearTimeout(w.t);
        e.data.blob ? w.res(e.data.blob) : w.rej(new Error(e.data.error));
      };
      this.worker.onerror = () => this.fail();
    } catch { this.fail(); }
  },
  fail() {
    this.failed = true; this.worker?.terminate(); this.worker = null;
    for (const w of this.waits.values()) { clearTimeout(w.t); w.rej(new Error('worker stopped')); }
    this.waits.clear();
  },
  async render(a, url) {
    this.start();
    if (this.worker) {
      try {
        return await new Promise((res, rej) => {
          const id = ++this.n, t = setTimeout(() => rej(new Error('worker timed out')), 20000);
          this.waits.set(id, { res, rej, t }); this.worker.postMessage({ id, a, artUrl: url });
        });
      } catch { this.fail(); }
    }
    this.local ||= new CaseThumbs();
    return this.local.render(a, url);
  },
};
const Thumbs = {
  urls: new Map(), pending: new Map(), busy: false, renderer: null,
  io: new IntersectionObserver((entries) => {
    for (const e of entries) {
      const el = e.target, a = S.albumById.get(el.dataset.a);
      if (!a) continue;
      if (e.isIntersecting) Thumbs.want(el, a); else Thumbs.pending.delete(el);
    }
    Thumbs.pump();
  }, { root: null, rootMargin: '500px 0px' }),
  reset() { this.io.disconnect(); this.pending.clear(); },
  observe(root) { $$('.tile[data-lazy]', root).forEach((el) => this.io.observe(el)); },
  show(el, url) {
    const img = el.querySelector('.tile-img');
    el.querySelector('.tile-art').style.setProperty('--m', `url("${url}")`);
    img.onload = () => { img.classList.add('ready'); el.removeAttribute('data-lazy'); if (!el.classList.contains('in')) { el.classList.add('in', 'fade'); el.addEventListener('animationend', () => el.classList.remove('fade'), { once: true }); } };
    img.src = url; this.io.unobserve(el);
  },
  want(el, a) {
    if (!el.hasAttribute('data-lazy')) return;
    const k = thumbKey(a);
    if (!GL) { el.querySelector('.tile-img').classList.add('flat'); el.querySelector('.tile-img').style.setProperty('--art', artCss(a, true)); el.removeAttribute('data-lazy'); return; }
    if (this.urls.has(k)) return this.show(el, this.urls.get(k));
    if (S.thumbKeys.has(k)) return this.show(el, `/api/thumb3d/${k}`);
    this.pending.set(el, a);
  },
  /** Render whichever waiting tile is closest to the middle of the screen, one at a time. */
  async pump() {
    if (this.busy || !this.pending.size) return;
    this.busy = true;
    try {
      while (this.pending.size) {
        const mid = innerHeight / 2;
        let best = null, bestD = Infinity;
        for (const [el, a] of this.pending) {
          if (!el.isConnected) { this.pending.delete(el); continue; }
          const r = el.getBoundingClientRect(), d = Math.abs(r.top + r.height / 2 - mid) + (r.bottom < 0 || r.top > innerHeight ? 5000 : 0);
          if (d < bestD) { bestD = d; best = [el, a]; }
        }
        if (!best) break;
        const [el, a] = best; this.pending.delete(el);
        const k = thumbKey(a);
        if (!this.urls.has(k)) {
          // never render while the page is moving — scrolling stays smooth, renders catch up a beat later
          while (performance.now() - lastScrollT < 160) await new Promise((r) => setTimeout(r, 70));
          const blob = await ThumbRender.render(Stage.caseData(a), a.has_art ? coverUrl(a, true) : null).catch(() => null);
          if (!blob) continue;
          this.urls.set(k, URL.createObjectURL(blob));
          fetch(`/api/thumb3d/${k}`, { method: 'PUT', body: blob }).then((r) => { if (r.ok) S.thumbKeys.add(k); }).catch(() => {});
        }
        for (const t of $$(`.tile[data-a="${a.id}"][data-lazy]`)) this.show(t, this.urls.get(k));
        await new Promise((r) => setTimeout(r, 0)); // let scrolling and input breathe between renders
      }
    } finally { this.busy = false; }
  },
};
/** A Spotify album in the library: the cover with the badge over it and a soft glow; opens, doesn't play. */
function remoteTileHtml(a, art) {
  if (!art) art = a.has_art ? `<img class="tile-img ready cover" alt="" src="${coverUrl(a, true)}" loading="lazy" decoding="async" draggable="false">`
    : `<div class="tile-img ready cover noart" style="--fa:${esc(fallbackArt(a))}"><b>${esc(a.title)}</b></div>`;
  return `<div class="tile remote" data-a="${a.id}" tabindex="0" role="button" aria-label="${esc(a.title)} by ${esc(a.artist)}, in your Spotify library">
    <div class="tile-art flat">${art}<span class="sp-badge" title="In your Spotify library">${Spot.badge()}</span></div>
    <span class="tile-title">${esc(a.title)}</span><span class="tile-sub">${artistLinks(a.artist)}${a.year ? ' · ' + a.year : ''}${S.sort === 'genre' && a.genre ? ' · ' + esc(a.genre) : ''}</span></div>`;
}
function tileHtml(a, cur, spinning) {
  if (a.ghost) return ghostTileHtml(a);
  const now = a.id === cur;
  if (FLAT) { // the cover itself, square, with a soft shadow
    const art = a.has_art ? `<img class="tile-img ready cover" alt="" src="${coverUrl(a, true)}" decoding="async" draggable="false">`
      : `<div class="tile-img ready cover noart" style="--fa:${esc(fallbackArt(a))}"><b>${esc(a.title)}</b></div>`;
    if (a.remote) return remoteTileHtml(a, art);
    return `<div class="tile${now ? ' playing' + (spinning ? ' spinning' : '') : ''}${a.off ? ' off' : ''}${a.off && OffDrive.streaming(a.id) ? ' streaming' : ''}" data-a="${a.id}" tabindex="0" role="button" draggable="true" aria-label="${esc(a.title)} by ${esc(a.artist)}${a.off ? ', not on this computer' : ''}">
    <div class="tile-art flat">${art}${a.off ? `<i class="miss-mark">${icon('file')}${icon('cloud')}</i>` : ''}
      <button class="tile-play" data-play="${a.id}" tabindex="-1" aria-label="Play ${esc(a.title)}">${icon('play')}</button>
      <span class="tile-badge">${WAVE} Playing</span></div>
    <span class="tile-title">${esc(a.title)}</span><span class="tile-sub">${artistLinks(a.artist)}${a.year ? ' · ' + a.year : ''}${S.sort === 'genre' && a.genre ? ' · ' + esc(a.genre) : ''}</span></div>`;
  }
  if (a.remote) return remoteTileHtml(a);
  const url = Thumbs.urls.get(thumbKey(a)) || null;
  return `<div class="tile${now ? ' playing' + (spinning ? ' spinning' : '') : ''}${a.off ? ' off' : ''}${a.off && OffDrive.streaming(a.id) ? ' streaming' : ''}" data-a="${a.id}" ${url ? '' : 'data-lazy="1"'} tabindex="0" role="button" draggable="true" aria-label="${esc(a.title)} by ${esc(a.artist)}${a.off ? ', not on this computer' : ''}">
    <div class="tile-art"${url ? ` style="--m:url('${url}')"` : ''}><img class="tile-img${url ? ' ready' : ''}" alt="" ${url ? `src="${url}"` : ''} decoding="async" draggable="false">${a.off ? `<i class="miss-mark">${icon('file')}${icon('cloud')}</i>` : ''}
      <button class="tile-play" data-play="${a.id}" tabindex="-1" aria-label="Play ${esc(a.title)}">${icon('play')}</button>
      <span class="tile-badge">${WAVE} Playing</span></div>
    <span class="tile-title">${esc(a.title)}</span><span class="tile-sub">${artistLinks(a.artist)}${a.year ? ' · ' + a.year : ''}${S.sort === 'genre' && a.genre ? ' · ' + esc(a.genre) : ''}</span></div>`;
}
/* (v38) Albums never show half-loaded: each appears, whole, once its picture is ready (at once if it
   was already), the first screen appears together, and the pictures a couple of screens ahead are
   fetched while you look, so scrolling finds them ready. */
const Appear = {
  warm: new Set(),
  img(t) { return t.querySelector('img.tile-img'); },
  tile(t) {
    const img = this.img(t);
    if (!img || !img.getAttribute('src')) { if (!t.hasAttribute('data-lazy')) t.classList.add('in'); else setTimeout(() => t.classList.add('in'), 4000); return; }
    if (img.complete) { t.classList.add('in'); return; }
    const done = () => { if (t.classList.contains('in')) return; t.classList.add('in', 'fade'); t.addEventListener('animationend', () => t.classList.remove('fade'), { once: true }); };
    setTimeout(done, 2500); // never left hidden, whatever happens to its picture
    img.addEventListener('load', () => (img.decode ? img.decode().catch(() => {}) : Promise.resolve()).then(done), { once: true });
    img.addEventListener('error', done, { once: true });
  },
  /** The first screen of albums: shown together when their pictures are in (or after a moment anyway). */
  firstScreen(host) {
    const imgs = [...host.querySelectorAll('.tile img.tile-img[src]')].slice(0, 60);
    const all = Promise.all(imgs.map((i) => (i.complete ? Promise.resolve() : new Promise((r) => { i.addEventListener('load', r, { once: true }); i.addEventListener('error', r, { once: true }); }))));
    Promise.race([all, new Promise((r) => setTimeout(r, 450))]).then(() => requestAnimationFrame(() => host.classList.remove('warm')));
  },
  /** Fetch the pictures of the rows just past what's built, quietly, so they're ready. */
  ahead(from, until) {
    if (!VGrid.lay) return;
    clearTimeout(this._t);
    this._t = setTimeout(() => {
      const H = $('#main').clientHeight, rows = VGrid.rows, urls = [];
      for (let i = Math.max(0, from - 6); i < rows.length && rows[i].y < until + H * 2.5; i++) {
        for (const a of rows[i].items || []) {
          const u = FLAT ? (a.has_art ? coverUrl(a, true) : null) : (Thumbs.urls.get(thumbKey(a)) || (S.thumbKeys.has(thumbKey(a)) ? `/api/thumb3d/${thumbKey(a)}` : null));
          if (u && !this.warm.has(u)) urls.push(u);
        }
      }
      for (const u of urls.slice(0, 80)) { this.warm.add(u); const im = new Image(); im.decoding = 'async'; im.src = u; }
      if (this.warm.size > 3000) this.warm.clear();
    }, 120);
  },
};
/* The album grid is virtual: only the rows near the screen exist (a few dozen tiles, however big the
   library), absolutely placed in one tall box. The page scrolls natively — on the compositor, so it stays
   smooth even while the page is busy — and every row is a scroll-snap point, so a wheel notch moves one
   whole row and no album is ever left cut in half at the bottom. Rows that scroll away are kept for a
   while (images already decoded), so scrolling back never flashes. */
const VGrid = {
  host: null, rows: [], order: [], index: new Map(), live: new Map(), spare: new Map(), lay: null, top0: 0,
  build(main, head) {
    const groups = groupAlbums(S.list);
    this.groups = groups;
    this.order = groups.flatMap((g) => g.items);
    this.index = new Map(this.order.map((a, i) => [a.id, i]));
    main.innerHTML = head + '<div class="vgrid" id="vgrid" role="list"></div>';
    main.classList.add('gridview');
    this.host = $('#vgrid', main); this.live.clear(); this.spare.clear(); this.lay = null;
    AlbumSel.prune();
    this.host.classList.add('warm');
    this.layout();
    Appear.firstScreen(this.host);
  },
  /** Work out columns, tile size and row spacing, so a whole number of rows fills the visible area. */
  layout(keep) {
    const main = $('#main'), host = this.host;
    if (!host?.isConnected) return;
    const anchor = keep ? this.firstVisible() : null;
    const hh = headH(); main.style.setProperty('--head-h', hh + 'px');
    const gw = host.clientWidth; if (gw < 50) return;
    const avail = main.clientHeight - hh, textH = 46;
    const onPhone = document.documentElement.classList.contains('phone');
    if (onPhone) { Grid.cols = 2; Grid.rows = Math.max(1, Math.round(avail / ((gw - 20) / 2 + textH + 30))); } // (v36) two across on a phone, as many rows as fit
    else if (!Grid.cols || !Grid.rows) Grid.fit(gw, avail, textH);
    const c = Grid.cols, cg = c > 8 ? 12 : 20, colW = (gw - (c - 1) * cg) / c, aspect = FLAT ? 1 : 400 / 440;
    // each row gets an equal share of the height; the cover is as big as the column and that share allow
    const slot = avail / Grid.rows, small = colW < 130;
    const tH = small ? 40 : textH;
    const aw = Math.max(48, Math.min(colW, (slot - tH - 16) / aspect));
    const tileH = Math.round(aw * aspect + tH);
    // too few rows for albums this narrow would leave tall empty bands: fit whole rows of them instead
    let gap = Math.max(16, slot - tileH);
    // (v36) the rows asked for are the rows shown: columns too many for albums that big (an older
    // setting) are brought down to fit, instead of extra rows squeezing in

    const rowH = tileH + gap, HEAD = 52, rows = [];
    let y = 0;
    for (const g of this.groups) {
      if (g.label) { rows.push({ head: g.label, n: g.items.length, y, h: HEAD }); y += HEAD; }
      for (let i = 0; i < g.items.length; i += c) { rows.push({ items: g.items.slice(i, i + c), y, h: rowH }); y += rowH; }
    }
    this.rows = rows;
    this.lay = { c, colW, tileH, rowH, gap, cg, aw };
    host.style.height = Math.max(0, y) + 'px';
    // every row's snap point exists all the time (empty markers), even where the row itself isn't built,
    // so jumping far (Home, the scrollbar, a restored position) still lands on a row
    const marks = document.createDocumentFragment();
    for (const r of rows) { const m = document.createElement('i'); m.className = 'vsnap'; m.style.top = r.y + 'px'; marks.append(m); }
    host.querySelector('.vsnaps')?.remove();
    const box = document.createElement('div'); box.className = 'vsnaps'; box.append(marks); host.prepend(box);
    host.style.setProperty('--cols', c); host.style.setProperty('--cgap', cg + 'px'); host.style.setProperty('--tile-h', tileH + 'px'); host.style.setProperty('--row-pad', Math.round(Math.min(16, gap / 2)) + 'px'); host.style.setProperty('--tile-w', Math.floor(aw) + 'px'); host.classList.toggle('small', small);
    // (v38.1) albums narrower than their columns (more rows asked for than the width needs): one block in the middle, not spread apart
    host.style.setProperty('--gside', Math.max(0, Math.floor((gw - (c * aw + (c - 1) * cg)) / 2) - 1) + 'px');
    this.top0 = host.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
    for (const el of this.live.values()) el.remove();
    this.live.clear(); this.spare.clear();
    if (anchor) this.reveal(anchor, 'start', true);
    this.draw();
  },
  /** Which row starts at or after the top of the visible area. */
  rowAt(y) {
    const r = this.rows; let lo = 0, hi = r.length - 1, ans = r.length;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (r[m].y + r[m].h > y) { ans = m; hi = m - 1; } else lo = m + 1; }
    return ans;
  },
  firstVisible() {
    const main = $('#main'); if (!this.rows.length) return null;
    const r = this.rows[this.rowAt(main.scrollTop - this.top0 + headH() + 2)];
    return r?.items?.[0]?.id || null;
  },
  draw(fast) {
    const main = $('#main'), host = this.host;
    if (!this.lay || !host?.isConnected) return;
    const top = main.scrollTop - this.top0, H = main.clientHeight;
    const above = fast ? 0 : H * 0.6, below = fast ? H : H * 1.6;
    const from = this.rowAt(top - above), want = new Set();
    for (let i = from; i < this.rows.length && this.rows[i].y < top + below; i++) {
      want.add(i);
      if (this.live.has(i)) continue;
      let el = this.spare.get(i);
      if (el) { this.spare.delete(i); this.refresh(el); } else el = this.rowEl(i);
      host.append(el); this.live.set(i, el);
      if (!FLAT) Thumbs.observe(el);
    }
    // (flinging: rows that just went by are kept a moment, not taken out and put back)
    if (!fast) for (const [i, el] of this.live) {
      if (want.has(i)) continue;
      el.remove(); this.live.delete(i); this.spare.set(i, el);
    }
    for (const k of this.spare.keys()) { if (this.spare.size <= 40) break; this.spare.delete(k); }
    if (!FLAT) Thumbs.pump();
    Appear.ahead(from, top + below);
  },
  rowEl(i) {
    const r = this.rows[i], el = document.createElement(r.head ? 'h2' : 'div');
    el.style.top = r.y + 'px'; el.style.height = r.h + 'px';
    if (r.head) { el.className = 'group-head vhead'; el.innerHTML = `${esc(r.head)} <span>${r.n}</span>`; return el; }
    el.className = 'vrow'; el.setAttribute('role', 'presentation');
    const cur = P.current()?.album_id, spinning = !P.audio.paused;
    el.innerHTML = r.items.map((a) => tileHtml(a, cur, spinning)).join('');
    if (AlbumSel.ids.size) this.refresh(el);
    for (const t of el.children) Appear.tile(t);
    return el;
  },
  /** A kept row may be out of date: which album plays, what's selected. */
  refresh(el) {
    const cur = P.current()?.album_id, spinning = !P.audio.paused;
    for (const t of el.children) {
      if (!t.dataset.a) continue;
      const now = t.dataset.a === cur;
      t.classList.toggle('playing', now); t.classList.toggle('spinning', now && spinning);
      t.classList.toggle('sel', AlbumSel.ids.has(t.dataset.a));
    }
  },
  /** Scroll so this album's row is on screen. */
  reveal(id, where = 'nearest', instant = false) {
    const main = $('#main'), k = this.rows.findIndex((r) => r.items?.some((a) => a.id === id));
    if (k < 0) return;
    const r = this.rows[k], hh = headH(), y = this.top0 + r.y - hh;
    const vis = main.scrollTop, H = main.clientHeight - hh;
    let to = null;
    if (where === 'start') to = y;
    else if (y < vis) to = y; else if (y + r.h > vis + H) to = y + r.h - H;
    if (to != null) main.scrollTo({ top: to, behavior: instant ? 'instant' : 'smooth' });
    this.draw();
  },
  tile(id) { return this.host?.querySelector(`.tile[data-a="${id}"]`) || null; },
  /** Where the page has to be scrolled for row i to sit just under the header. */
  snapOf(i) { const m = $('#main'); return clamp(this.top0 + this.rows[i].y - headH(), 0, m.scrollHeight - m.clientHeight); },
  /** A mouse-wheel notch: n whole rows, as one native smooth scroll (it runs on the compositor, and
      a quick spin just moves the target further along). */
  step(n) {
    const main = $('#main'); if (!this.rows.length) return;
    const from = this.target ?? main.scrollTop;
    let cur = 0, best = Infinity;
    for (let i = 0; i < this.rows.length; i++) { const d = Math.abs(this.snapOf(i) - from); if (d < best) { best = d; cur = i; } else if (this.snapOf(i) > from) break; }
    let k = clamp(cur + n, 0, this.rows.length - 1);
    while (this.rows[k]?.head && k + Math.sign(n) >= 0 && k + Math.sign(n) < this.rows.length && k !== 0) k += Math.sign(n); // land on albums, not on a heading
    const to = this.snapOf(k);
    if (to === from) return;
    this.target = to;
    Smooth.to(main, to, () => { this.target = null; });
  },
};
/* The album grid moves a row per wheel notch, gliding: each notch moves the destination and the page
   eases towards it frame by frame (a quick spin just moves the destination further, so there's no
   restart-stutter). Everywhere else the wheel scrolls natively (already smooth, and off the main thread). */
const Smooth = {
  el: null, target: null, pos: 0, set: 0, raf: 0, last: 0, done: null,
  to(el, y, done) {
    y = clamp(y, 0, el.scrollHeight - el.clientHeight);
    if (this.el !== el || !this.raf) { this.el = el; this.pos = el.scrollTop; this.set = el.scrollTop; }
    this.target = y; this.done = done || null;
    if (!this.raf) { this.last = performance.now(); this.raf = requestAnimationFrame((t) => this.tick(t)); }
  },
  by(el, dy) { this.to(el, (this.el === el && this.raf ? this.target : el.scrollTop) + dy); },
  stop() { cancelAnimationFrame(this.raf); this.raf = 0; const d = this.done; this.done = null; this.target = null; d?.(); },
  tick(now) {
    const el = this.el; if (!el?.isConnected) return this.stop();
    // the scrollbar was dragged (or something else scrolled it): let that win
    if (Math.abs(el.scrollTop - this.set) > 3) return this.stop();
    const dt = Math.min(50, now - this.last); this.last = now;
    const d = this.target - this.pos;
    if (Math.abs(d) < 0.6) { el.scrollTop = this.set = this.target; return this.stop(); }
    this.pos += d * (1 - Math.exp(-dt / 85));
    el.scrollTop = this.pos; this.set = el.scrollTop;
    this.raf = requestAnimationFrame((t) => this.tick(t));
  },
};

$('#main').addEventListener('wheel', (e) => {
  if (e.ctrlKey || S.view !== 'grid' || S.source.kind !== 'library' || !VGrid.lay || !VGrid.host?.isConnected) return;
  const d = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
  if (Math.abs(d) < 50 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return; // trackpads scroll natively and settle on a row when they stop
  e.preventDefault();
  VGrid.step(Math.sign(d) * notchSteps(d));
}, { passive: false });
$('#main').addEventListener('keydown', (e) => {
  if (S.view !== 'grid' || S.source.kind !== 'library' || !VGrid.lay || e.target.closest('input, select, textarea') || e.ctrlKey || e.altKey || e.metaKey) return;
  const n = { PageDown: 1, PageUp: -1 }[e.key];
  if (n) { e.preventDefault(); const rows = Math.max(1, Math.round(($('#main').clientHeight - headH()) / VGrid.lay.rowH)); VGrid.step(n * rows); }
});
function renderGrid(main, head) { VGrid.build(main, head); }
/* How many albums across and how many rows down. They're kept as you set them: when the window or the
   queue changes size, the albums scale to fit instead of columns dropping out of view. Set them with the
   Columns / Rows buttons in the header; Ctrl + and Ctrl − (or Ctrl + wheel) make albums bigger or
   smaller (fewer or more of them); Ctrl 0 goes back to a comfortable default for the window. */
/* (v29) Bigger or smaller albums glide to their new size and place instead of jumping: each album on
   screen is measured before and after, then eased from where it was (ease-out, so it answers at once).
   It measures where they are mid-glide, so quick steps (Ctrl + wheel) chain smoothly. */
function flipTiles(change) {
  const main = $('#main');
  if (!(S.view === 'grid' && VGrid.host?.isConnected) || lessMotion()) return change();
  const before = new Map();
  for (const t of $$('.tile[data-a]', main)) { const r = t.getBoundingClientRect(); if (r.width && r.bottom > -40 && r.top < innerHeight + 40) before.set(t.dataset.a, r); }
  change();
  const ease = 'cubic-bezier(.16, 1, .3, 1)';
  for (const t of $$('.tile[data-a]', main)) {
    t.getAnimations().forEach((x) => { if (x.id === 'zoom') x.cancel(); });
    const b = t.getBoundingClientRect(); if (!b.width || b.bottom < -40 || b.top > innerHeight + 40) continue;
    const a = before.get(t.dataset.a);
    if (!a) { t.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: ease, id: 'zoom' }); continue; }
    const dx = a.left - b.left, dy = a.top - b.top, sc = a.width / b.width;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(sc - 1) < 0.005) continue;
    t.animate([{ transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${sc})` }, { transformOrigin: '0 0', transform: 'none' }], { duration: 280, easing: ease, id: 'zoom' });
  }
}
const Grid = {
  cols: +LS.get('gridCols', 0) || 0, rows: +LS.get('gridRows', 0) || 0,
  save() { LS.set('gridCols', this.cols); LS.set('gridRows', this.rows); for (const k of ['cols', 'rows']) { const b = $(`#gd-${k}`); if (b) b.textContent = this[k]; } },
  /** A sensible starting point for this window: albums about 190 px wide. */
  fit(gw, avail, textH) {
    const cg = 20; this.cols = document.documentElement.classList.contains('phone') ? 2 : clamp(Math.floor((gw + cg) / (190 + cg)), 1, 24); // (v36) two across on a phone
    const colW = (gw - (this.cols - 1) * cg) / this.cols;
    this.rows = clamp(Math.round(avail / (colW * (FLAT ? 1 : 400 / 440) + textH + 30)), 1, 12);
    this.save();
  },
  bump(k, d) {
    // (v38) each counter changes only itself: columns across, rows down; the albums are as big as both allow
    this[k] = clamp((this[k] || 1) + d, 1, k === 'cols' ? 24 : 12);
    this.save(); flipTiles(() => { if (S.view === 'grid' && VGrid.host?.isConnected) VGrid.layout(true); });
  },
  /** (v36) Columns and rows go together: asking for 2 rows makes the albums big enough that exactly 2
      rows fill the window (so fewer across), and asking for more columns brings as many rows as fit. */
  link(k) {
    const main = $('#main'), host = VGrid.host; if (!host?.isConnected) return;
    const gw = host.clientWidth, avail = main.clientHeight - headH(), aspect = FLAT ? 1 : 400 / 440;
    if (gw < 50 || avail < 50) return;
    const across = (aw) => { let c = clamp(Math.floor((gw + 20) / (aw + 20)), 1, 24); if (c > 8) c = clamp(Math.floor((gw + 12) / (aw + 12)), 1, 24); return c; };
    if (k === 'rows') {
      const aw = Math.max(48, (avail / this.rows - 46 - 16) / aspect);
      this.cols = across(aw);
    } else {
      const cg = this.cols > 8 ? 12 : 20, colW = (gw - (this.cols - 1) * cg) / this.cols, tH = colW < 130 ? 40 : 46;
      this.rows = clamp(Math.floor(avail / (colW * aspect + tH + 16)), 1, 12);
    }
  },
};
const Density = {
  get w() { return 190; },
  /** Bigger albums = fewer across (and down); smaller = more. */
  step(dir) {
    if (dir === 0) { Grid.cols = 0; Grid.rows = 0; } else {
      const c0 = Grid.cols || 5, r0 = Grid.rows || 3, c = clamp(c0 - dir, 1, 24);
      Grid.cols = c; Grid.rows = clamp(Math.round(r0 * c / c0), 1, 12);
    }
    Grid.save();
    flipTiles(() => { if (S.view === 'grid' && VGrid.host?.isConnected) VGrid.layout(true); });
    toast(`${Grid.cols} × ${Grid.rows} albums`);
  },
};
const headH = () => $('#main > .view-title')?.offsetHeight || 0;
function fitGrid() { if (S.view === 'grid' && VGrid.host?.isConnected) VGrid.layout(true); }
/* (v36) While the sidebar or queue slides open, or you drag an edge, the albums don't get rebuilt every
   frame (that's what made it stutter with a big library): the grid is held at the width it had and
   scaled as one picture, on the graphics card, and laid out for real once the size settles. */
/* (v38) The library sidebar and the queue open and close without the page being laid out again on
   every frame (what made it stutter): the new layout is made once, and then everything glides from
   where it was to where it is now, on the graphics card. Panels slide in and out; albums move and
   resize to their new places. */
const Glide = {
  busy: 0,
  run(change) {
    if (lessMotion() || document.documentElement.classList.contains('phone')) { change(); fitGrid(); return; }
    const body = $('#body'), bl = body.getBoundingClientRect();
    const panels = [$('#side'), $('#qPanel')].filter(Boolean);
    const shown = (el) => { const cs = getComputedStyle(el); return cs.visibility !== 'hidden' && el.getBoundingClientRect().width > 4; };
    const was = new Map(panels.map((el) => [el, { r: el.getBoundingClientRect(), on: shown(el) }]));
    const main = $('#main'), m0 = main.getBoundingClientRect(), title = $('#main > .view-title');
    // (v38.1) each part of the title bar moves on its own (the name from the left, the buttons stay at the right) — never the whole bar, which pushed its far end off the screen
    const parts = title ? [...title.children].filter((x) => x.offsetWidth) : [], p0 = new Map(parts.map((x) => [x, x.getBoundingClientRect()]));
    const grid = S.view === 'grid' && VGrid.host?.isConnected;
    clearTimeout(this.busy); this.busy = setTimeout(() => { this.busy = 0; }, 120);
    flipTiles(() => { change(); if (grid) VGrid.layout(true); });
    const ease = 'cubic-bezier(.16, 1, .3, 1)', D = 380;
    const m1 = main.getBoundingClientRect();
    main.classList.add('gliding'); clearTimeout(this._g); this._g = setTimeout(() => main.classList.remove('gliding'), D + 40);
    for (const [x, r0] of p0) { if (!x.isConnected) continue; const r1 = x.getBoundingClientRect(), dx = r0.left - r1.left; if (Math.abs(dx) > 1) x.animate([{ transform: `translateX(${Math.sign(dx) * Math.min(Math.abs(dx), 22)}px)`, opacity: 0.25 }, { transform: 'none', opacity: 1 }], { duration: D, easing: ease }); }
    // lists and other pages (the albums move by themselves): what's below the title settles in, without sliding off the edge
    if (!grid && Math.abs(m0.left - m1.left) > 1) for (const x of [...main.children].filter((c) => c !== title)) x.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: D * 0.7, easing: ease });
    for (const el of panels) {
      const a = was.get(el), on = shown(el), r = el.getBoundingClientRect();
      const fromLeft = r.left - bl.left < bl.width / 2 || a.r.left - bl.left < bl.width / 2;
      // (v38.1) whatever comes in from the edge (or leaves by it) passes over the rest, never under
      const lift = (z, ms) => { const st = el.style, was = [st.zIndex, st.position]; st.zIndex = z; if (getComputedStyle(el).position === 'static') st.position = 'relative'; setTimeout(() => { st.zIndex = was[0]; st.position = was[1]; }, ms); };
      if (!a.on && on) {
        lift('45', D + 30);
        // (v38.1) unfolds within its own space (never sliding across the panel beside it)
        const hid = fromLeft ? 'inset(0 100% 0 0)' : 'inset(0 0 0 100%)';
        el.animate([{ clipPath: hid, transform: `translateX(${fromLeft ? -18 : 18}px)`, opacity: 0.4 }, { clipPath: 'inset(0)', transform: 'none', opacity: 1 }], { duration: D, easing: ease });
      } else if (a.on && !on) {
        // gone from the layout already: shown where it was for as long as it takes to slide away
        const st = el.style, keep = st.cssText;
        Object.assign(st, { position: 'absolute', left: `${a.r.left - bl.left}px`, top: `${a.r.top - bl.top}px`, width: `${a.r.width}px`, height: `${a.r.height}px`, visibility: 'visible', opacity: '1', zIndex: '45', pointerEvents: 'none', transition: 'none' });
        const gone = fromLeft ? 'inset(0 100% 0 0)' : 'inset(0 0 0 100%)';
        el.animate([{ clipPath: 'inset(0)', transform: 'none', opacity: 1 }, { clipPath: gone, transform: `translateX(${fromLeft ? -18 : 18}px)`, opacity: 0.3 }], { duration: D * 0.8, easing: ease }).finished.finally(() => { st.cssText = keep; });
      } else if (on && Math.abs(a.r.left - r.left) > 1) {
        lift('2', D + 30);
        el.animate([{ transform: `translateX(${a.r.left - r.left}px)` }, { transform: 'none' }], { duration: D, easing: ease });
      }
    }
    if (Stage.open) setTimeout(() => Stage.gl?.resize(), 30);
  },
};
{ let fitRaf = 0, lastW = 0, lastH = 0, base = 0, settle = 0;
  const live = () => S.view === 'grid' && S.source.kind === 'library' && VGrid.host?.isConnected;
  // (v38) letting go after dragging an edge: the albums glide to their places instead of jumping
  const thaw = () => { const h = VGrid.host; base = 0; flipTiles(() => { if (h) { h.style.width = ''; h.style.transform = ''; h.style.transformOrigin = ''; } if (live()) VGrid.layout(true); }); };
  new ResizeObserver(() => {
    cancelAnimationFrame(fitRaf);
    fitRaf = requestAnimationFrame(() => {
      const m = $('#main'), w = m.clientWidth, hgt = m.clientHeight; if (w === lastW && hgt === lastH) return;
      if (Glide.busy) { lastW = w; lastH = hgt; return; } // laid out already, and gliding
      const glide = w !== lastW && hgt === lastH && lastW > 0 && live();
      const was = lastW; lastW = w; lastH = hgt;
      clearTimeout(settle);
      if (!glide) { if (base) thaw(); else if (live()) VGrid.layout(true); return; }
      const h = VGrid.host;
      if (!base) { base = was; h._w0 = h.clientWidth; h.style.width = h._w0 + 'px'; h.style.transformOrigin = '0 0'; }
      h.style.transform = `scale(${(h._w0 + (w - base)) / h._w0})`;
      settle = setTimeout(thaw, $('#body').classList.contains('resizing') ? 400 : 120);
    });
  }).observe($('#main'));
  Grid.thaw = thaw;
}

/* Selecting albums: Ctrl+click adds or removes one, Shift+click takes everything between it and the
   last one you picked, Ctrl+A takes them all, Esc or a click on empty space lets go. Right-click acts
   on the whole selection; dragging a selected album drags them all. */
const AlbumSel = {
  ids: new Set(), anchor: null,
  click(a, e) {
    const add = e.ctrlKey || e.metaKey;
    if (e.shiftKey && this.anchor != null && VGrid.index.has(this.anchor) && VGrid.index.has(a.id)) {
      const i = VGrid.index.get(this.anchor), j = VGrid.index.get(a.id);
      if (!add) this.ids.clear();
      for (let k = Math.min(i, j); k <= Math.max(i, j); k++) this.ids.add(VGrid.order[k].id);
    } else {
      if (this.ids.has(a.id)) this.ids.delete(a.id); else this.ids.add(a.id);
      this.anchor = a.id;
    }
    this.sync();
  },
  clear() { if (!this.ids.size) return; this.ids.clear(); this.sync(); },
  all() { for (const a of VGrid.order) this.ids.add(a.id); this.sync(); },
  albums() { return VGrid.order.filter((a) => this.ids.has(a.id)); },
  prune() { for (const id of [...this.ids]) if (!VGrid.index.has(id)) this.ids.delete(id); },
  sync() {
    for (const el of VGrid.live.values()) VGrid.refresh(el);
    for (const el of VGrid.spare.values()) VGrid.refresh(el);
    const n = this.ids.size, c = $('#selCount');
    if (c) { c.hidden = !n; c.innerHTML = n ? `${n} selected <button class="linkish" data-selclear>Clear</button>` : ''; }
  },
};
function syncTiles() {
  for (const el of VGrid.live.values()) VGrid.refresh(el);
  if (S.view === 'crate' && Crate) crateChanged(Crate.rowIndex, Crate.index);
}
let lastScrollT = 0, scrollRaf = 0;
/* One redraw per frame however many scroll events come; while you fling through the library, only the
   rows actually on screen are made (no rows above and below), and the rest follow when it slows. */
$('#main').addEventListener('scroll', () => {
  lastScrollT = performance.now();
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    if (S.view === 'songs' || S.source.kind !== 'library') drawSongRows();
    else if (S.view === 'grid') {
      const st = $('#main').scrollTop, fast = Math.abs(st - (VGrid.lastTop ?? st)) > $('#main').clientHeight * 0.75;
      VGrid.lastTop = st; VGrid.draw(fast);
      clearTimeout(VGrid.settleT); if (fast) VGrid.settleT = setTimeout(() => VGrid.draw(), 110);
    }
  });
}, { passive: true });

// album clicks + context menu
$('#main').addEventListener('pointerover', (e) => { if (performance.now() - lastScrollT < 250) return; const t = e.target.closest?.('.tile'); if (t) Stage.prefetch(S.albumById.get(t.dataset.a)); }, { passive: true });
$('#main').addEventListener('mousedown', (e) => { if (e.shiftKey && e.target.closest('.tile')) e.preventDefault(); }); // no text selection on Shift+click
$('#main').addEventListener('click', (e) => {
  if (e.target.closest('[data-selclear]')) { AlbumSel.clear(); return; }
  const play = e.target.closest('[data-play]');
  if (play) { e.stopPropagation(); const a = S.albumById.get(play.dataset.play); if (a) { if (a.remote) Stage.show(a, play.closest('.tile')); else P.playList(a.tracks, 0); } return; }
  const el = e.target.closest('.tile');
  if (!el) { if (e.target.closest('.vgrid') && !e.ctrlKey && !e.shiftKey && !e.metaKey) AlbumSel.clear(); return; }
  if (el.classList.contains('ghost')) { const j = QuickGet.jobs.find((x) => x.id === el.dataset.a); if (j) QuickGet.menu(j, e.clientX, e.clientY); return; }
  const a = S.albumById.get(el.dataset.a); if (!a) return;
  if (e.shiftKey || e.ctrlKey || e.metaKey) { AlbumSel.click(a, e); el.focus({ preventScroll: true }); return; }
  AlbumSel.clear(); AlbumSel.anchor = a.id;
  Stage.show(a, el);
});
$('#main').addEventListener('keydown', (e) => {
  if (S.view === 'grid' && S.source.kind === 'library' && !e.target.closest('input, select, textarea')) {
    if (e.key === 'Delete' && AlbumSel.ids.size > 1) { e.preventDefault(); e.stopPropagation(); deleteAlbums(AlbumSel.albums().filter((a) => !a.remote)); return; }
  }
  const el = e.target.closest('.tile'); if (!el || (e.key !== 'Enter' && e.key !== ' ') || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault(); e.stopPropagation(); Stage.show(S.albumById.get(el.dataset.a), el);
});
$('#main').addEventListener('contextmenu', (e) => {
  const el = e.target.closest('.tile'); if (!el) return;
  e.preventDefault();
  if (el.classList.contains('ghost')) { const j = QuickGet.jobs.find((x) => x.id === el.dataset.a); if (j) QuickGet.menu(j, e.clientX, e.clientY); return; }
  const a = S.albumById.get(el.dataset.a); if (!a) return;
  if (AlbumSel.ids.size > 1 && AlbumSel.ids.has(a.id)) return albumsMenu(AlbumSel.albums(), e.clientX, e.clientY);
  if (AlbumSel.ids.size && !AlbumSel.ids.has(a.id)) AlbumSel.clear();
  albumMenu(a, e.clientX, e.clientY);
});

// ---------------------------------------------------------------- CRATE: rows of 3D cases
// Rows follow the sort: A–Z by artist (the default) or title, decades for release year, genres for genre.
let Crate = null, crateEl = null, crateRows = [];
function crateGroups(list) {
  const letter = (s) => { const c = String(s || '').replace(/^the /i, '').normalize('NFKD').charAt(0).toUpperCase(); return /[A-Z]/.test(c) ? c : '#'; };
  const key = {
    artist: (a) => letter(a.artist), title: (a) => letter(a.title),
    'year-desc': (a) => (a.year ? `${Math.floor(a.year / 10) * 10}s` : 'Unknown'), 'year-asc': (a) => (a.year ? `${Math.floor(a.year / 10) * 10}s` : 'Unknown'),
    genre: (a) => String(a.genre || '').trim() || 'No genre',
  }[S.sort];
  if (!key) return [{ label: SORTS.find((x) => x[0] === S.sort)?.[1] || 'All', items: list }];
  const rows = [], idx = new Map();
  // (v29) "Hip-Hop", "hip hop" and "Hip Hop " are one row (named the way it's first written)
  const fold = S.sort === 'genre' ? (k) => k.toLowerCase().replace(/[\s_\-–/]+/g, ' ').trim() : (k) => k;
  for (const a of list) {
    const k = key(a), f = fold(k);
    if (!idx.has(f)) { idx.set(f, rows.length); rows.push({ label: k, items: [] }); }
    const row = rows[idx.get(f)];
    if (/^[a-z]/.test(row.label) && /^[A-Z]/.test(k)) row.label = k; // the capitalised spelling names it
    row.items.push(a);
  }
  if (S.sort === 'artist' || S.sort === 'title') rows.sort((x, y) => (x.label === '#') - (y.label === '#') || x.label.localeCompare(y.label));
  return rows;
}
const crateAlbum = () => crateRows[Crate?.rowIndex]?.items[Crate?.index];
function renderCrate(main, head) {
  if (!crateEl) {
    crateEl = h('div', { class: 'crate' },
      h('div', { class: 'crate-caption', id: 'crateCap' }),
      h('canvas', { class: 'crate-canvas', 'aria-label': 'Album crate. Scroll over the middle album to change rows, anywhere else to flip through albums; click the front album to open it.' }),
      h('div', { class: 'crate-fade' }),
      h('nav', { class: 'crate-rail', id: 'crateRail', 'aria-label': 'Rows' }),
      h('input', { class: 'crate-range', type: 'range', min: '0', value: '0', 'aria-label': 'Flip through albums' }));
    crateEl.querySelector('.crate-range').addEventListener('input', (e) => Crate?.go(+e.target.value));
    Rail.bind(crateEl.querySelector('.crate-rail'));
    crateEl.addEventListener('contextmenu', (e) => { e.preventDefault(); const hit = Crate?.pick(e); if (hit) albumMenu(crateRows[hit[0]].items[hit[1]], e.clientX, e.clientY); });
  }
  main.innerHTML = head; main.append(crateEl);
  if (!Crate) {
    Crate = new CrateScene(crateEl.querySelector('canvas'), { flat: FLAT, onLayout: () => requestAnimationFrame(placeCrateFade), wheelStep: quickStepper(), onChange: crateChanged, onOpen: (r, i, rect) => Stage.show(crateRows[r].items[i], null, rect) });
    Crate.setTheme(Theme.dark);
    if (Tint.floor) Crate.setFloor(Tint.floor);
    Crate.setZoom(CrateZoom.v, true);
  }
  Crate.sens = scrollSens();
  crateRows = crateGroups(S.list);
  const r = clamp(S.crateRow || 0, 0, crateRows.length - 1);
  // (v29) genres and decades go by their whole names (three letters made "Alt" of every kind of
  // alternative); a rail too long for the window scrolls, instead of running off the bottom
  const words = crateRows.some((row) => row.label.length > 3), rail = crateEl.querySelector('#crateRail');
  rail.classList.toggle('words', words);
  rail.innerHTML = crateRows.length > 1 ? crateRows.map((row, i) => `<button data-row="${i}" aria-label="${esc(row.label)}, ${row.items.length} albums"><span>${esc(words ? row.label : row.label.slice(0, 3))}</span></button>`).join('') : '';
  requestAnimationFrame(() => Rail.fit());
  const ci = clamp(S.crateIdx || 0, 0, crateRows[r].items.length - 1);
  Crate.setRows(crateRows.map((row) => ({ label: row.label, items: row.items.map((a) => ({ id: a.id, title: a.title, artist: a.artist, off: !!a.off, art: a.has_art ? coverUrl(a, true) : null, color: knownColor(a)?.c })) })), r, ci);
  Crate.resize();
  crateChanged(r, ci); // the caption follows the new rows even when the position number stays the same
  requestAnimationFrame(placeCrateFade);
}
/** The soft fade under the reflections starts at the floor line. Measured whenever the crate's canvas
    changes size; a reading taken before it's laid out is ignored (it used to cover the whole crate). */
function placeCrateFade() {
  if (!Crate || !crateEl?.isConnected) return;
  const cv = crateEl.querySelector('.crate-canvas'), hgt = cv.clientHeight, y = Crate.floorY();
  if (!hgt || !isFinite(y) || y < hgt * 0.25 || y > hgt) return;
  crateEl.querySelector('.crate-fade').style.top = y + 'px';
}
/* Many steps can land in one frame while you spin the wheel: the caption and the rest follow once per
   frame, never forcing the page to lay itself out in between. */
function crateChanged(r, i) {
  if (!crateEl) return;
  S.crateRow = r; S.crateIdx = i;
  crateChanged.want = [r, i];
  if (crateChanged.raf) return;
  crateChanged.raf = requestAnimationFrame(() => { crateChanged.raf = 0; crateCaption(...crateChanged.want); });
  clearTimeout(crateChanged.save); crateChanged.save = setTimeout(() => Tabs.save(), 400);
}
function crateCaption(r, i) {
  if (!crateEl) return;
  const row = crateRows[r], a = row?.items[i]; if (!a) return;
  const now = P.current()?.album_id === a.id;
  const cap = $('#crateCap'); if (!cap) return;
  const n = a.remote ? a.sp?.tracks?.length || 0 : a.tracks?.length || 0;
  cap.innerHTML = `<b>${now ? WAVE : ''}${esc(a.title)}</b><span>${a.remote ? `<i class="sp-badge inline">${Spot.badge()}</i>` : ''}${esc(a.artist)}${a.year ? ' · ' + a.year : ''}${S.sort === 'genre' && a.genre ? ' · ' + esc(a.genre) : ''} · ${n} song${n === 1 ? '' : 's'}${a.remote ? ' · on Spotify' : ''}</span>`;
  cap.getAnimations?.().forEach((x) => x.cancel());
  cap.animate?.([{ opacity: 0.35, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: 'ease-out' });
  const range = crateEl.querySelector('.crate-range'); if (!range) return; range.max = String(row.items.length - 1); range.value = String(i);
  $$('#crateRail [data-row]').forEach((b) => b.setAttribute('aria-current', String(+b.dataset.row === r)));
  Rail.ripple(r);
  Rail.reveal(r);
}

/* The A–Z rail, Niagara Launcher style: a fisheye wave follows the pointer, the letter under it
   pops out in a bubble, press-and-drag scrubs rows, and row changes ripple down the rail. */
const Rail = {
  el: null, raf: 0, y: 0, active: false, scrub: false, lastRow: -1,
  bind(el) {
    this.el = el;
    el.addEventListener('pointerenter', () => { this.active = true; el.classList.add('hot'); });
    el.addEventListener('pointermove', (e) => { this.y = e.clientY; this.active = true; this.queue(); if (this.scrub) this.pick(e.clientY); });
    el.addEventListener('pointerdown', (e) => { this.scrub = true; el.setPointerCapture(e.pointerId); this.y = e.clientY; this.pick(e.clientY); this.queue(); });
    const end = () => { this.scrub = false; };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    el.addEventListener('pointerleave', () => { if (this.scrub) return; this.active = false; el.classList.remove('hot'); this.queue(); });
    el.addEventListener('lostpointercapture', () => { this.scrub = false; if (!el.matches(':hover')) { this.active = false; el.classList.remove('hot'); this.queue(); } });
    // a rail that fits: the wheel steps through the rows; one that scrolls: the wheel scrolls it
    el.addEventListener('wheel', (e) => { if (el.classList.contains('many')) { e.stopPropagation(); return; } e.preventDefault(); const n = Math.sign(e.deltaY); if (n && Crate) Crate.goRow(Crate.rowIndex + n, n * 0.6); }, { passive: false });
    addEventListener('resize', () => this.fit());
  },
  /** (v29) Too many rows to fit (genres, usually): the rail becomes a list that scrolls. */
  fit() {
    const el = this.el; if (!el?.isConnected) return;
    const n = this.buttons().length, room = el.clientHeight || el.getBoundingClientRect().height;
    el.classList.toggle('many', n * 20 > room);
    this.cKey = null; this.reveal(Crate?.rowIndex ?? 0);
  },
  /** Keep the row you're on in sight on a rail that scrolls. */
  reveal(r) {
    const el = this.el; if (!el?.classList.contains('many') || this.active) return;
    const b = el.querySelector(`[data-row="${r}"]`); if (!b) return;
    const top = b.offsetTop, bot = top + b.offsetHeight;
    if (top < el.scrollTop + 24) el.scrollTop = Math.max(0, top - 24);
    else if (bot > el.scrollTop + el.clientHeight - 24) el.scrollTop = bot - el.clientHeight + 24;
  },
  buttons() { return $$('[data-row]', this.el); },
  /** Each letter's resting centre (layout only — ignores the wave's transforms), read once, not per move. */
  centers() {
    const bs = this.buttons(), top = this.el.getBoundingClientRect().top - this.el.scrollTop;
    const key = `${bs.length}|${top}|${this.el.clientHeight}`;
    if (this.cKey !== key) { this.cKey = key; this.cs = bs.map((b) => top + b.offsetTop + b.offsetHeight / 2); }
    return this.cs;
  },
  /** The letter under a screen y. */
  at(y) {
    const bs = this.buttons(), cs = this.centers();
    let best = null, bd = Infinity;
    cs.forEach((c, i) => { const d = Math.abs(c - y); if (d < bd) { bd = d; best = bs[i]; } });
    return best;
  },
  pick(y) { const b = this.at(y); if (b && Crate && +b.dataset.row !== Crate.rowIndex) Crate.goRow(+b.dataset.row, 0.4); },
  queue() { cancelAnimationFrame(this.raf); this.raf = requestAnimationFrame(() => this.wave()); },
  wave() {
    const bubble = $('#railBubble'), bs = this.buttons();
    if (!this.active) {
      bs.forEach((b) => { b.style.transform = ''; b.classList.remove('near'); });
      bubble?.classList.remove('on');
      return;
    }
    let under = null, ud = Infinity, underC = 0;
    const cs = this.centers(), crTop = crateEl.getBoundingClientRect().top; // read everything first, then write
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i], d = (cs[i] - this.y) / 34;
      const k = Math.exp(-d * d * 0.9);              // fisheye: 1 under the pointer, fading over ~2 letters
      b.style.transform = `translateX(${(k * 30).toFixed(1)}px) scale(${(1 + k * 0.85).toFixed(3)})`;
      b.classList.toggle('near', k > 0.35);
      if (Math.abs(d) < ud) { ud = Math.abs(d); under = b; underC = cs[i]; }
    }
    if (bubble && under) {
      const cr = crTop;
      bubble.textContent = crateRows[+under.dataset.row]?.label.slice(0, 3) || under.textContent;
      bubble.style.top = (underC - cr) + 'px';
      bubble.classList.add('on');
    }
  },
  /** A little wave runs out from the new letter whenever the row changes. */
  ripple(r) {
    if (!this.el || r === this.lastRow) return;
    const first = this.lastRow < 0; this.lastRow = r;
    if (first || this.active) return;
    const bs = this.buttons();
    for (const b of bs) {
      const d = Math.abs(+b.dataset.row - r);
      b.style.setProperty('--d', d); b.style.setProperty('--amp', Math.max(0, 1 - d / 5).toFixed(2));
      b.classList.remove('ripple');
    }
    void this.el.offsetWidth; // one reflow restarts every letter's animation (not one per letter)
    for (const b of bs) b.classList.add('ripple');
  },
};

// ---------------------------------------------------------------- the crate's wheel: one CD per notch
const scrollSens = () => clamp(LS.get('scrollSens', 1), 0.25, 2);
/** How many steps one wheel notch is. A notch is measured as the smallest one seen (Windows reports
    125 or 150 per notch with display scaling, not 100, which made every notch jump two albums). */
function notchSteps(d) {
  const a = Math.abs(d);
  notchSteps.unit = Math.min(notchSteps.unit || a, a);
  return Math.max(1, Math.min(4, Math.round((a / notchSteps.unit) * scrollSens())));
}
/** For flipping CDs and rows: every wheel notch is a step, straight away (no cool-down), and fast
    spins give several. Trackpads step once per short stroke of travel. */
function quickStepper() {
  let acc = 0, accT = 0;
  return (e, delta) => {
    const now = performance.now(), sens = scrollSens();
    const d = e.deltaMode === 1 ? delta * 33 : e.deltaMode === 2 ? delta * 400 : delta;
    if (now - accT > 220 || Math.sign(d) !== Math.sign(acc)) acc = 0;
    accT = now;
    if (Math.abs(d) >= 50) return Math.sign(d) * notchSteps(d); // a mouse notch
    acc += d;
    const need = 34 / sens, n = Math.trunc(acc / need);
    if (!n) return 0;
    acc -= n * need;
    return Math.max(-4, Math.min(4, n));
  };
}
// Ctrl + wheel anywhere: album size, not page zoom (over the lyrics: their text size)
addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  if (e.target.closest?.('#lyricsView, #fslBody')) { const now = performance.now(); if (now - (Lyr.wt || 0) > 70) { Lyr.wt = now; Lyr.zoom(e.deltaY < 0 ? 1 : -1); } return; }
  if (S.view === 'grid' && e.target.closest?.('#main')) { const now = performance.now(); if (now - (Density.wt || 0) > 90) { Density.wt = now; Density.step(e.deltaY < 0 ? 1 : -1); } }
}, { passive: false });

// ---------------------------------------------------------------- SONGS (virtualised table)
const ROW_H = 26; // dense, iTunes-style rows
/** The songs list comes in two looks: with a small cover on every row (the default), or plain and dense. */
const songArt = () => LS.get('songArt', true);
const rowH = () => (songArt() ? 44 : ROW_H);
const COLS = [
  ['', null], ['#', 'track'], ['Title', 'title'], ['Artist', 'artist'], ['Album', 'album', 'c-album'], ['Year', 'year', 'c-year'],
  ['Genre', 'genre', 'c-genre'], ['Time', 'duration'], ['Rating', 'rating', 'c-rating'], ['Plays', 'plays', 'c-plays'], ['Type', 'format', 'c-fmt'],
];
function sourceSongs() {
  const all = Object.values(S.tracks);
  const src = S.source;
  let list, title, sortable = true;
  if (src.kind === 'smart') {
    title = SMART.find((s) => s.id === src.id)?.name;
    if (src.id === 'recent') list = all.sort((a, b) => b.added - a.added).slice(0, 300);
    else if (src.id === 'most') list = all.filter((t) => S.plays[t.id]).sort((a, b) => S.plays[b.id] - S.plays[a.id]).slice(0, 200);
    else if (src.id === 'top') list = all.filter((t) => (S.ratings[t.id] || 0) >= 4).sort((a, b) => S.ratings[b.id] - S.ratings[a.id] || (S.plays[b.id] || 0) - (S.plays[a.id] || 0));
    else if (src.id === 'lastplayed') list = all.filter((t) => S.last[t.id]).sort((a, b) => S.last[b.id] - S.last[a.id]).slice(0, 200);
    else if (src.id === 'rediscover') {
      const old = Date.now() / 1000 - 182 * 86400, last = (t) => S.last[t.id] || 0;
      const fond = (t) => (S.ratings[t.id] || 0) * 2 + Math.log2(1 + (S.plays[t.id] || 0)) * 3 - (S.skips[t.id] || 0);
      list = all.filter((t) => ((S.plays[t.id] || 0) >= 3 || (S.ratings[t.id] || 0) >= 4) && last(t) && last(t) < old).sort((a, b) => fond(b) - fond(a)).slice(0, 200);
    }
    else list = all.filter((t) => !S.plays[t.id]);
  } else if (src.kind === 'nowplaying') {
    title = 'Now playing';
    list = P.queue.map((id, i) => S.tracks[id] && { ...S.tracks[id], _pos: i }).filter(Boolean);
    sortable = false;
  } else if (src.kind === 'playlist') {
    const p = S.playlists.find((x) => x.id === src.id);
    title = p ? p.name : 'Playlist';
    list = p ? p.tracks.map((id, i) => S.tracks[id] && { ...S.tracks[id], _pos: i }).filter(Boolean) : [];
  } else {
    title = 'All songs';
    const order = new Map(visibleAlbums().map((a, i) => [a.id, i]));
    list = all.filter((t) => order.has(t.album_id));
    const albumIdx = new Map(S.albums.map((a) => [a.id, a.tracks]));
    list.sort((a, b) => order.get(a.album_id) - order.get(b.album_id) || albumIdx.get(a.album_id).indexOf(a.id) - albumIdx.get(b.album_id).indexOf(b.id));
    sortable = true;
  }
  const toks = norm(S.q).split(' ').filter(Boolean);
  if (toks.length && src.kind !== 'library') list = list.filter((t) => { const hay = norm(`${t.title} ${t.artist} ${t.album} ${t.genre}`); return toks.every((x) => hay.includes(x)); });
  const k = S.songSort.key;
  if (k && sortable && src.kind !== 'nowplaying') {
    const val = (t) => k === 'rating' ? S.ratings[t.id] || 0 : k === 'plays' ? S.plays[t.id] || 0 : (t[k] ?? '');
    list = list.slice().sort((a, b) => { const x = val(a), y = val(b); return (typeof x === 'string' ? x.localeCompare(y) : x - y) * S.songSort.dir; });
  }
  return { list, title };
}
function renderSongs(main) {
  const { list, title } = sourceSongs();
  S.songs = list;
  const total = list.reduce((n, t) => n + t.duration, 0);
  const isPl = S.source.kind === 'playlist';
  main.innerHTML = headerHtml(esc(title), `${list.length} songs · ${fmtLong(total)}`,
      (list.length && S.source.kind !== 'nowplaying' ? `<button class="bubble pink" id="songsPlay">${icon('play')} Play</button><button class="bubble" id="songsShuffle">${icon('shuffle')} Shuffle</button>` : '')
      + `<div class="seg song-mode" role="group" aria-label="Song list look"><button data-sm="art" aria-pressed="${songArt()}" title="Rows with the album cover">${icon('image')} Covers</button><button data-sm="list" aria-pressed="${!songArt()}" title="Plain, dense rows">${icon('list')} List</button></div>`)
    + `
    ${list.length ? `<div class="songs${songArt() ? ' art' : ''}" id="songs">
      <div class="songs-head">${COLS.map(([l, k, cls]) => {
        const btn = (lab, key, c = '') => `<button class="${c}" data-k="${key || ''}"${S.songSort.key && S.songSort.key === key ? ` aria-sort="${S.songSort.dir > 0 ? 'ascending' : 'descending'}"` : ''}>${lab}${S.songSort.key === key && key ? (S.songSort.dir > 0 ? ' ▲' : ' ▼') : ''}</button>`;
        if (songArt() && k === 'title') return `<span class="dual">${btn('Title', 'title')}<i>/</i>${btn('Artist', 'artist')}</span>`;
        return btn(l, k, cls || '');
      }).join('')}</div>
      <div class="songs-body" id="songsBody" style="height:${list.length * rowH()}px"></div></div>`
      : `<p class="muted">${S.source.kind === 'nowplaying' ? 'Nothing is queued. Play an album, or drag songs into the queue.' : isPl ? 'This playlist is empty. Right-click songs or albums and choose “Add to playlist”, or drag songs onto it.' : S.source.kind === 'smart' ? 'Nothing here yet — it fills up as you play and rate music.' : 'No songs match.'}</p>`}`;
  if (!list.length) return;
  if (isPl) {
    const body = $('#songsBody');
    ListSort.attach(body, {
      sel: '.song', rows: () => $$('.song', body), index: (r) => +r.dataset.i,
      ok: () => !S.songSort.key && S.source.kind === 'playlist',
      picked: (i) => (S.selected.has(i) ? [...S.selected].sort((a, b) => a - b) : [i]),
      slot: (e) => clamp(Math.round((e.clientY - body.getBoundingClientRect().top) / rowH()), 0, S.songs.length),
      y: (k) => k * rowH() - 1,
      move: (from, at) => {
        const p = S.playlists.find((x) => x.id === S.source.id); if (!p) return;
        const songs = ListSort.moved(S.songs, from, at);
        const gone = p.tracks.filter((id) => !S.tracks[id]);
        S.selected.clear();
        savePlaylistTracks(p, [...songs.map((t) => t.id), ...gone]).catch((e) => toast.err(e.message));
      },
    });
  }
  $$('[data-sm]', main).forEach((b) => (b.onclick = () => { LS.set('songArt', b.dataset.sm === 'art'); renderSongs(main); }));
  if ($('#songsPlay')) {
    $('#songsPlay').onclick = () => P.playList(list.map((t) => t.id), 0);
    $('#songsShuffle').onclick = () => P.playList(list.map((t) => t.id), 0, true);
  }
  $('.songs-head').onclick = (e) => {
    const k = e.target.closest('button')?.dataset.k; if (!k) return;
    S.songSort = S.songSort.key === k ? (S.songSort.dir > 0 ? { key: k, dir: -1 } : { key: null, dir: 1 }) : { key: k, dir: 1 };
    renderSongs(main);
  };
  drawSongRows(true);
}
/* A playlist from Spotify, YouTube Music, Apple Music, Deezer… : its songs with their covers. The ones
   you have on this computer play here (the "Play" button plays those, in playlist order); the rest are
   greyed, open on the service, and can be found on Soulseek — the song, or the album it's on. */
$('#main').addEventListener('error', (e) => { const im = e.target; if (im.tagName === 'IMG' && im.closest('.spl-art, #splList .thumb')) { const box = im.parentElement; im.remove(); if (box.classList.contains('spl-art') && !box.firstElementChild) box.innerHTML = icon('queue'); } }, true);
function renderSpPlaylist(main) {
  const p = Spot.playlists.find((x) => x.id === S.source.id);
  renderStreamPlaylist(main, p && { ...p, service: 'spotify', bid: 'sp:' + p.id }, false);
}
function renderStreamPlaylist(main, p, imported) {
  // (v29) an album still being looked up: its page is already here, the songs as boxes until they come
  if (p?.pending) {
    const u = p.image ? bigImg(p.image) : '', src = u && (u.startsWith('/') ? u : `/api/spotify/img?u=${encodeURIComponent(u)}`);
    main.innerHTML = `<div class="spl-head"><div class="spl-art">${src ? `<img src="${src}" alt="" decoding="async">` : ''}</div>
      <div class="spl-id"><small>Album</small><h1>${esc(p.name)}</h1><p class="spl-meta">${p.pending === 'none' ? 'Couldn’t find its songs.' : p.owner ? artistLinks(p.owner) : ''}</p></div></div>
      <div class="art-list">${p.pending === true ? Skel.rows(10) : ''}</div>`;
    return;
  }
  if (!p) { main.innerHTML = headerHtml('Playlist', '') + `<p class="muted">This playlist isn’t here any more. ${imported ? 'Import it again from the + next to “Streaming playlists”.' : 'Update it in Settings → Spotify.'}</p>`; return; }
  const radio = imported === 'radio', web = imported === 'web', shared = imported === 'shared';
  const overlay = !radio && !web && !shared && imported !== true; // Spotify playlists and Liked Songs keep our order on top of theirs
  if (overlay) p = { ...p, tracks: TrackOrder.apply(p.bid || p.id, p.tracks) };
  const svc = SVC[p.service] || SVC.other, img = (u) => (u ? (u.startsWith('/') ? u : `/api/spotify/img?u=${encodeURIComponent(u)}`) : '');
  const idx = Spot.localIndex();
  const rows = p.tracks.map((t) => ({ t, id: idx.get(Spot.tkey(t.artist, t.title)) }));
  const mine = rows.filter((r) => r.id).map((r) => r.id), ms = p.tracks.reduce((n, t) => n + (t.ms || 0), 0);
  const missing = rows.length - mine.length;
  const desc = unent(String(p.description || '').replace(/<[^>]+>/g, ''));
  const cur = P.current()?.id;
  // every song, as the queue holds it: yours, or one that streams
  const qids = () => rows.map((r) => r.id || (r.t.peer ? Buddies.track({ ...r.t, image: r.t.thumb }) : Stream.track({ ...r.t, image: r.t.thumb })));
  const batch = { ...p, id: p.bid || p.id };
  // the first song you don't have is found while you look at the list, so Play starts at once
  setTimeout(() => { const r = rows.find((x) => !x.id && !x.t.peer); if (r && S.source.id === p.id) Stream.warm(Stream.track({ ...r.t, image: r.t.thumb })); }, 400);
  // and which YouTube Music song each of the rest is gets looked up quietly, so any click starts fast
  Stream.findAhead(rows.filter((r) => !r.id && !r.t.peer && !(r.t.src && r.t.id)).slice(0, 60).map((r) => r.t));
  main.innerHTML = `<div class="spl-head">
      <div class="spl-art${p.heart ? ' liked' : ''}${radio ? ' radio' : ''}">${p.heart ? icon('heart') : p.image ? `<img src="${img(bigImg(p.image))}" alt="" decoding="async">` : icon(radio ? 'radio' : 'queue')}${radio ? `<span class="radio-badge">${icon('radio')}</span>` : ''}</div>
      <div class="spl-id">${radio ? `<small class="radio-lbl">${icon('radio')} ${p.seed?.album && !p.seed?.title ? 'Album' : 'Song'} radio</small>` : `<small>${icon(p.service === 'spotify' ? 'cloud' : 'popout')} ${esc(svc.name)} ${p.kind === 'album' ? 'album' : 'playlist'}</small>`}<h1>${esc(p.name)}</h1>${desc ? `<p class="spl-desc">${esc(desc)}</p>` : ''}
        <p class="spl-meta">${[p.owner ? `by ${p.kind === 'album' || p.service === 'deezer' ? artistLinks(p.owner) : esc(p.owner)}` : '', `${p.tracks.length || p.total} songs`, ms ? fmtLong(ms / 1000) : '', `<b>${mine.length}</b> on this computer`].filter(Boolean).join(' · ')}</p>
        <div class="stage-actions"><button class="bubble pink" data-spl="play" ${rows.length ? '' : 'disabled'}>${icon('play')} Play</button><button class="bubble" data-spl="shuffle" ${rows.length ? '' : 'disabled'}>${icon('shuffle')} Shuffle</button>${missing && !(web && p.kind === 'album') ? `<button class="bubble" data-spl="getall">${icon('dl')} Download</button>` : ''}${p.url ? `<button class="bubble" data-spl="open">${icon('popout')} ${esc(svc.open)}</button>` : ''}${imported === true ? `<button class="bubble" data-spl="more" aria-label="More">•••</button>` : ''}${radio ? `<button class="bubble" data-spl="keep">${icon('plus')} Save as playlist</button>` : ''}${shared ? `${Buddies.me().on && P.current() ? `<button class="bubble" data-spl="host">${icon('peers')} Play together</button>` : ''}<button class="bubble" data-spl="mirror">${icon('cloud')} ${p.sp ? 'Update Spotify' : 'Keep on Spotify'}</button><button class="bubble" data-spl="shmore" aria-label="More">•••</button>` : ''}${web && p.kind !== 'album' ? `<button class="bubble" data-spl="save">${icon('plus')} Save to library</button>` : ''}${web && p.kind === 'album' ? `<button class="bubble" data-spl="getal">${icon('dl')} Download</button><button class="bubble" data-spl="almore" aria-label="More">•••</button>` : ''}</div></div></div>
    ${p.error ? `<p class="muted spl-note">${esc(p.error)}. It still opens in ${esc(svc.name)}.</p>` : ''}${p.note ? `<p class="muted spl-note">${esc(p.note)}</p>` : ''}${shared ? '<p class="spl-here" id="splHere"></p>' : ''}
    ${rows.length ? `<div class="art-row art-head" aria-hidden="true"><span class="n">#</span><span></span><span class="tt2">Title</span><span class="al">Album</span><span class="where"></span><span class="d">${icon('clock')}</span></div>` : ''}
    <div class="art-list" id="splList">${rows.map((r, i) => {
      const t = r.t, lt = r.id && S.tracks[r.id], al = lt && S.albumById.get(lt.album_id);
      const th = al && al.has_art ? coverUrl(al, true) : img(t.thumb);
      const wid = r.id ? '' : Stream.id(t), wt = wid && S.tracks[wid], st = Stream.state(wt), now = (r.id || wid) === cur;
      return `<div class="art-row${t.fresh ? ' fresh' : ''}${r.id ? '' : ' remote'}${st === 'ready' ? ' streamed' : st === 'find' ? ' finding' : ''}${now ? ' now' : ''}" data-i="${i}"${wid ? ` data-w="${wid}"` : ` data-tid="${r.id}"`} role="button" tabindex="0" draggable="true">
        <span class="n">${i + 1}</span><span class="thumb">${th ? `<img src="${th}" alt="" loading="lazy" decoding="async">` : ''}${now ? WAVE : ''}</span>
        <span class="tt2"><b>${esc(t.title)}${t.explicit ? ' <span class="tl-e">E</span>' : ''}</b><small>${artistLinks(t.artist)}${t.by ? ` <span class="by">· ${esc(t.by)}</span>` : ''}</small></span>
        <span class="al">${t.album ? `<a class="al-link" data-rowal="${i}">${esc(t.album)}</a>` : ''}</span><span class="where">${r.id ? '' : icon('cloud')}</span><span class="d">${t.ms ? fmt(t.ms / 1000) : ''}</span></div>`;
    }).join('')}</div>`;
  main.querySelector('.spl-head').onclick = (e) => {
    const b = e.target.closest('[data-spl]'), a = b?.dataset.spl;
    // (v33) a radio whose first song is the one playing: it plays on, and the rest queues after it
    if (a === 'play' && radio && P.current() && !P.audio.paused && sameRec(S.tracks[qids()[0]], P.current())) P.enqueueSoft(qids().slice(1), p.name);
    else if (a === 'play') P.playList(qids(), 0); else if (a === 'shuffle') P.playList(qids(), 0, true); else if (a === 'open' && p.url) window.open(p.url, '_blank', 'noopener');
    else if (a === 'slsk') SlskBatch.open(batch);
    else if (a === 'getall') { rows.filter((r) => !r.id).forEach((r) => Get.it({ kind: 'song', ...r.t })); b.disabled = true; toast(`Getting ${rows.filter((r) => !r.id).length} songs`); }
    else if (a === 'keep') api('/api/import/text', { body: { name: p.name, text: p.tracks.map((t) => `${t.artist} - ${t.title}`).join('\n') } }).then((x) => { Imports.put(x); toast(`Saved “${x.name}”`), Hist.add('pl', `Saved “${x.name}”`, 'Playlist'); }).catch((er) => toast.err(er.message));
    else if (a === 'more') { const r = b.getBoundingClientRect(); Imports.menu(p, r.left, r.bottom + 4); }
    else if (a === 'save') WebPl.save(p.src || p.url, p.id);
    else if (a === 'mirror') Buddies.mirror(p.id);
    else if (a === 'host') { P.playList(qids(), 0); toast('Friends who listen along hear this with you'); }
    else if (a === 'shmore') { const r = b.getBoundingClientRect(); Menu.show(r.left, r.bottom + 4, [p.mine ? { label: 'Who it’s shared with…', act: () => Buddies.members(p.id) } : null, p.sp ? { label: 'Open on Spotify', act: () => window.open(`https://open.spotify.com/playlist/${p.sp}`, '_blank', 'noopener') } : null, '-', { label: p.mine ? 'Delete' : 'Leave', act: () => Buddies.removeShared(p.id) }].filter(Boolean)); }
    else if (a === 'getal') { Get.it({ kind: 'album', artist: p.owner, album: p.name, image: p.image }); b.disabled = true; }
    else if (a === 'almore') { const r = b.getBoundingClientRect(); Menu.show(r.left, r.bottom + 4, Want.album({ artist: p.owner, album: p.name, image: p.image })); }
  };
  SlskBatch.badge();
  const songQ = (t) => `${slWords(firstArtist(t.artist))} ${slWords(t.title)}`;
  const findAlbum = async (t) => {
    let al = String(t.album || '').trim();
    if (!al) { toast('Finding which album that song is on…'); al = (await api('/api/import/album-of', { body: { tracks: [{ artist: t.artist, title: t.title }] } }).catch(() => ({ albums: [''] }))).albums[0]; }
    if (!al) return toast.err('Couldn’t tell which album that’s on — searching for the song instead'), slskFind(songQ(t));
    slskFind(`${slWords(firstArtist(t.artist))} ${slWords(al)}`);
  };
  const one = (t) => ({ id: `${batch.id}#${t.artist}|${t.title}`, name: t.title, service: p.service, tracks: [t] });
  const list = $('#splList');
  if (S.q) filterRows(S.q);
  // songs that came without a picture (a pasted list, a CSV, some services) get one, and keep it
  RowArt.fill(p, rows, imported, img);
  ListSort.attach(list, {
    sel: '.art-row', rows: () => $$('.art-row', list), index: (r) => +r.dataset.i,
    move: (from, at) => {
      const tracks = ListSort.moved(p.tracks, from, at);
      if (shared) {
        // (v37) by song: which ones moved, and which song they now come before
        const ks = from.map((i) => p.tracks[i]?.k).filter(Boolean), end = tracks.findIndex((t) => t.k === ks.at(-1));
        if (ks.length === from.length) { Buddies.editShared(p.id, [{ op: 'move', k: ks, before: tracks[end + 1]?.k || null }]); return; }
        Buddies.saveShared(p.id, tracks);
      }
      else if (radio) { const r = Radio.get(p.id); if (r) { r.tracks = tracks; LS.set('radios', Radio.list); } }
      else if (web) { const w = WebPl.get(p.id); if (w) { w.tracks = tracks; WebPl.put(w); } }
      else if (imported === true) { const im = Imports.get(p.id); if (im) { im.tracks = tracks; api(`/api/import/playlist/${encodeURIComponent(p.id)}`, { method: 'PUT', body: { tracks } }).catch((e) => toast.err(e.message)); } }
      else TrackOrder.set(p.bid || p.id, tracks);
      const y = $('#main').scrollTop; renderMain(); $('#main').scrollTop = y;
    },
  });
  const act = (row) => { const i = +row.dataset.i; if (!rows[i]) return; P.playList(qids(), i); };
  list.onclick = (e) => {
    // a song's album, in the album view
    const al = e.target.closest('[data-rowal]'); if (al) { e.stopPropagation(); const t = rows[+al.dataset.rowal]?.t; if (t) WebPl.stage({ title: t.album, artist: firstArtist(t.artist), cover: t.thumb || t.image }); return; }
    if (e.target.closest('a.ar-link')) return;
    const row = e.target.closest('.art-row'); if (row) act(row);
  };
  list.ondragstart = (e) => {
    const row = e.target.closest('.art-row'); if (!row) return;
    const r = rows[+row.dataset.i];
    if (r.id) { DnD.start(e, [r.id], r.t.title); return; }
    e.dataTransfer.setData('text/x-sptracks', JSON.stringify([{ artist: r.t.artist, title: r.t.title, uri: p.service === 'spotify' && r.t.id ? `spotify:track:${r.t.id}` : null }]));
    e.dataTransfer.effectAllowed = 'copyMove';
    DnD.ghost(e, r.t.title);
  };
  list.onkeydown = (e) => { const row = e.target.closest('.art-row'); if (row && (e.key === 'Enter' || e.key === ' ') && !e.target.closest('button')) { e.preventDefault(); act(row); } };
  list.oncontextmenu = (e) => {
    const row = e.target.closest('.art-row'); if (!row) return; e.preventDefault();
    const r = rows[+row.dataset.i];
    // (v37) a shared playlist's songs can be taken out by anyone it's shared with
    const takeOut = shared && r.t.k ? { label: 'Remove from this playlist', act: () => Buddies.editShared(p.id, [{ op: 'remove', k: [r.t.k] }]) } : null;
    if (r.id) return trackMenu([r.id], e.clientX, e.clientY, takeOut ? { extra: [takeOut] } : {});
    const t = r.t, al = String(t.album || '').trim();
    Menu.show(e.clientX, e.clientY, [
      ...Want.song({ ...t, image: t.thumb, play: () => act(row) }, [
        { label: 'Find the whole album on Soulseek', act: () => findAlbum(t), hidden: !!al },
        { label: 'Get this song from Soulseek…', act: () => SlskBatch.open(one(t), 'song') },
        { label: 'Get the whole album from Soulseek…', act: () => SlskBatch.open(one(t), 'album') },
      ].filter((x) => !x.hidden)),
      '-',
      t.url ? { label: svc.open, act: () => window.open(t.url, '_blank', 'noopener') } : null,
      { label: 'Copy artist and album title', act: () => copyText(`${t.artist} - ${al || t.title}`, 'Copied'), disabled: !al },
      { label: `Choose how to get all ${missing}…`, act: () => SlskBatch.open(batch) },
      takeOut ? '-' : null, takeOut,
    ].filter(Boolean));
  };
}
/** "10&#x2F;3&#x2F;26" → "10/3/26": text that arrives with HTML escapes in it. */
function unent(s) { const d = document.createElement('textarea'); d.innerHTML = String(s || ''); return d.value; }
function starsHtml(id) {
  const r = S.ratings[id] || 0;
  return `<span class="stars" data-rate="${id}">${[1, 2, 3, 4, 5].map((n) => `<button data-n="${n}" class="${n <= r ? 'on' : ''}" aria-label="Rate ${n}" tabindex="-1">♥</button>`).join('')}</span>`;
}
function drawSongRows(force) {
  const body = $('#songsBody'); if (!body) return;
  const main = $('#main');
  const top = main.scrollTop - body.offsetTop;
  const RH = rowH(), art = songArt();
  const first = Math.max(0, Math.floor(top / RH) - 8), last = Math.min(S.songs.length, Math.ceil((top + main.clientHeight) / RH) + 8);
  if (!force && body._range === `${first}-${last}`) return;
  body._range = `${first}-${last}`;
  const cur = P.current()?.id, np = S.source.kind === 'nowplaying';
  let html = '';
  for (let i = first; i < last; i++) {
    const t = S.songs[i];
    const now = np ? t._pos === P.idx : t.id === cur;
    const al = art ? S.albumById.get(t.album_id) : null, cu = al && coverUrl(al, true);
    html += `<div class="song${i % 2 ? ' odd' : ''}${S.selected.has(i) ? ' sel' : ''}${now ? ' now' : ''}${t.off ? ' off' : ''}${t.off && t.url ? ' streamed' : ''}" data-i="${i}" data-tid="${t.id}" draggable="true" style="top:${i * RH}px">
      ${art ? `<span class="thumb"${cu ? '' : ` style="background:${esc(fallbackArt(al))}"`}>${cu ? `<img src="${cu}" alt="" loading="lazy" decoding="async" draggable="false">` : ''}${now ? WAVE : ''}</span>` : `<span>${now ? WAVE : ''}</span>`}
      <span class="num">${S.source.kind === 'playlist' || np ? i + 1 : t.track ?? ''}</span>
      ${art ? `<span class="tt2"><b>${esc(t.title)}${OffDrive.mark(t)}</b><small>${artistLinks(t.artist)}</small></span><span></span>` : `<span>${esc(t.title)}${OffDrive.mark(t)}</span><span>${artistLinks(t.artist)}</span>`}<span class="c-album">${esc(t.album)}</span>
      <span class="c-year">${t.year ?? ''}</span><span class="c-genre">${esc(t.genre)}</span><span class="time">${fmt(t.duration)}</span>
      <span class="c-rating">${starsHtml(t.id)}</span><span class="plays c-plays">${S.plays[t.id] || ''}</span><span class="c-fmt muted">${esc(t.format)}</span></div>`;
  }
  body.innerHTML = html;
}
// songs: selection, play, rating, drag
document.addEventListener('click', (e) => {
  const st = e.target.closest('.stars button');
  if (st) { e.stopPropagation(); const id = st.parentElement.dataset.rate; rateTrack(id, (S.ratings[id] || 0) === +st.dataset.n ? 0 : +st.dataset.n); return; }
}, true);
$('#main').addEventListener('mousedown', (e) => {
  const row = e.target.closest('.song'); if (!row || e.button !== 0) return;
  const i = +row.dataset.i;
  if (e.shiftKey && S.anchor >= 0) { S.selected.clear(); for (let k = Math.min(S.anchor, i); k <= Math.max(S.anchor, i); k++) S.selected.add(k); }
  else if (e.ctrlKey || e.metaKey) { S.selected.has(i) ? S.selected.delete(i) : S.selected.add(i); S.anchor = i; }
  else if (!S.selected.has(i)) { S.selected.clear(); S.selected.add(i); S.anchor = i; }
  drawSongRows(true);
});
$('#main').addEventListener('dblclick', (e) => {
  const row = e.target.closest('.song'); if (!row) return;
  if (S.source.kind === 'nowplaying') return P.load(S.songs[+row.dataset.i]._pos, true);
  P.playList(S.songs.map((t) => t.id), +row.dataset.i);
});
$('#main').addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.song'); if (!row) return;
  e.preventDefault();
  const i = +row.dataset.i;
  if (!S.selected.has(i)) { S.selected.clear(); S.selected.add(i); S.anchor = i; drawSongRows(true); }
  const idxs = [...S.selected].sort((a, b) => a - b);
  trackMenu(idxs.map((k) => S.songs[k].id), e.clientX, e.clientY, { listIdx: idxs });
});
$('#main').addEventListener('dragstart', (e) => {
  const tile = e.target.closest('.tile');
  if (tile) {
    const a = S.albumById.get(tile.dataset.a);
    if (AlbumSel.ids.size > 1 && AlbumSel.ids.has(a.id)) { const list = AlbumSel.albums().filter((x) => !x.remote); return DnD.start(e, list.flatMap((x) => x.tracks), `${list.length} albums`); }
    return DnD.start(e, a.tracks.slice(), a.title);
  }
  const row = e.target.closest('.song'); if (!row) return;
  const i = +row.dataset.i;
  if (!S.selected.has(i)) { S.selected.clear(); S.selected.add(i); drawSongRows(true); }
  const ids = [...S.selected].sort((a, b) => a - b).map((k) => S.songs[k].id);
  DnD.start(e, ids, ids.length === 1 ? S.tracks[ids[0]].title : `${ids.length} songs`);
});

async function rateTrack(id, n) {
  if (n) S.ratings[id] = n; else delete S.ratings[id];
  $$(`.stars[data-rate="${id}"] button`).forEach((b) => b.classList.toggle('on', +b.dataset.n <= n));
  await api(`/api/rate/${id}`, { body: { rating: n } }).catch((e) => toast.err(e.message));
}

// ---------------------------------------------------------------- EMPTY / first run
function renderEmpty(main) {
  const scanning = S.scanning;
  if (WEB && Local.on) { // (v39) the browser version on its own: your music, from this device
    main.innerHTML = `<div class="empty local-empty">
      <div class="empty-art"><div class="disc-face"></div></div>
      <h2>${scanning ? 'Reading your music…' : 'Your music, right here'}</h2>
      ${scanning ? '' : `<p class="muted">Choose a folder or some songs, or drop them here. They play from this device; nothing is uploaded.</p>
      <div class="btn-row"><button class="bubble pink" data-ladd="dir">Choose a folder</button><button class="bubble ghost" data-ladd="files">Choose songs</button></div>
      ${WebLink.guest ? '<p class="muted small"><a href="/login?next=%2Fapp%2F">Sign in</a> to play the library on your computer instead.</p>' : ''}`}
    </div>`;
    main.onclick = (e) => { const k = e.target.closest('[data-ladd]')?.dataset.ladd; if (k === 'dir') Local.pickFolder(); else if (k === 'files') Local.pickFiles(false); };
    return;
  }
  main.innerHTML = `<div class="empty">
    <div class="empty-art"><div class="disc-face"></div></div>
    <h2>${scanning ? 'Reading your library…' : 'Music folder'}</h2>
    ${scanning ? '' : `<form id="rootForm"><input class="field" id="rootIn" placeholder="e.g. C:\\Users\\you\\Music" value="${esc(S.roots[0] || S.defaultRoot || '')}" aria-label="Music folder"><button class="bubble pink">Scan this folder</button></form><p class="err" id="rootErr"></p>`}
  </div>`;
  const f = $('#rootForm');
  if (f) f.onsubmit = async (e) => {
    e.preventDefault();
    try { await api('/api/roots', { body: { roots: [$('#rootIn').value] } }); pollScan(); }
    catch (er) { $('#rootErr').textContent = er.message; }
  };
}

// ---------------------------------------------------------------- scan polling
async function pollScan() {
  const st = await api('/api/status').catch(() => null);
  if (!st) return;
  const pill = $('#scanPill');
  if (st.scanning) {
    S.scanning = true; pill.hidden = false;
    pill.textContent = st.found ? `Scanning ${st.done.toLocaleString()} / ${st.found.toLocaleString()}` : 'Looking for music…';
    if (!S.albums.length) renderMain();
    setTimeout(pollScan, 600);
  } else {
    pill.hidden = true;
    const was = S.scanning; S.scanning = false;
    const changed = S.libGen != null && st.gen !== S.libGen; S.libGen = st.gen;
    if (was || changed || S.localCount !== st.albums) { await loadLibrary(); renderSide(); renderMain(); }
  }
}


/* (v30) Middle-click scrolling, as in a browser: middle-click (or hold it) on a page and move the mouse
   up or down — the further from the mark, the faster it scrolls. A quick click leaves it on until the
   next click, Esc or a turn of the wheel; holding it ends it on letting go. Rows don't snap while it's
   on (they settle on the nearest row after). */
const AutoScroll = {
  on: false,
  start(e, el) {
    this.end();
    Object.assign(this, { on: true, el, x: e.clientX, y: e.clientY, cy: e.clientY, t0: performance.now(), held: true, last: performance.now() });
    el.classList.add('autoscroll');
    this.mark = h('div', { class: 'autoscroll-mark', style: `left:${e.clientX}px;top:${e.clientY}px` });
    document.body.append(this.mark); document.body.classList.add('autoscrolling');
    const step = (t) => {
      if (!this.on) return;
      const dt = Math.min(50, t - this.last); this.last = t;
      const d = this.cy - this.y, a = Math.max(0, Math.abs(d) - 12);
      if (a) this.el.scrollTop += Math.sign(d) * Math.pow(a, 1.35) * 0.09 * (dt / 16);
      this.mark.classList.toggle('up', d < -12); this.mark.classList.toggle('down', d > 12);
      this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  },
  end() {
    if (!this.on) return;
    this.on = false; cancelAnimationFrame(this.raf);
    this.mark?.remove(); document.body.classList.remove('autoscrolling');
    const el = this.el; requestAnimationFrame(() => el.classList.remove('autoscroll'));
  },
};
$('#main').addEventListener('mousedown', (e) => {
  if (e.button !== 1 || S.view === 'crate' || e.target.closest('a, input, textarea, [contenteditable]')) return;
  e.preventDefault();
  if (AutoScroll.on) return AutoScroll.end();
  AutoScroll.start(e, $('#main'));
});
addEventListener('mousemove', (e) => { if (AutoScroll.on) AutoScroll.cy = e.clientY; }, { passive: true });
addEventListener('mouseup', (e) => {
  if (!AutoScroll.on || !AutoScroll.held) return;
  AutoScroll.held = false;
  // held and moved: let go to stop; a quick click: it stays on
  if (performance.now() - AutoScroll.t0 > 300 || Math.abs(e.clientY - AutoScroll.y) > 12) AutoScroll.end();
});
addEventListener('mousedown', (e) => {
  if (!AutoScroll.on || AutoScroll.held || e.button === 1) return;
  e.preventDefault(); e.stopPropagation(); AutoScroll.end();
  // the click that stops it does nothing else
  const eat = (x) => { x.preventDefault(); x.stopPropagation(); };
  addEventListener('click', eat, { capture: true, once: true }); addEventListener('contextmenu', eat, { capture: true, once: true });
  setTimeout(() => { removeEventListener('click', eat, true); removeEventListener('contextmenu', eat, true); }, 600);
}, true);
addEventListener('wheel', () => AutoScroll.end(), { passive: true });
addEventListener('keydown', (e) => { if (AutoScroll.on && e.key === 'Escape') { e.stopImmediatePropagation(); AutoScroll.end(); } }, true);
addEventListener('blur', () => AutoScroll.end());
