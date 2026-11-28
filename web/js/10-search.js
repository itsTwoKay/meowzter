// =====================================================================
// HISTORY — what's happened: downloads that finished (or didn't), tags written, covers changed,
// playlists saved, albums removed. The clock at the top right.
// =====================================================================
const Hist = {
  list: LS.get('history', []) || [],
  ICON: { dl: 'dl', fail: 'x', tag: 'tag', art: 'image', pl: 'queue', del: 'trash', yt: 'dl', tor: 'magnet', norm: 'vol', note: 'info' },
  add(kind, text, sub = '', ref = null) {
    const top = this.list[0];
    if (top && top.k === kind && top.t === text && top.s === sub && Date.now() - top.at < 60_000) { top.at = Date.now(); LS.set('history', this.list); if (this.pop) this.draw(); return; }
    this.list = [{ k: kind, t: text, s: sub, r: ref, at: Date.now() }, ...this.list].slice(0, 300);
    LS.set('history', this.list);
    const b = $('#histBtn'); if (b && !this.pop) { b.classList.remove('ping'); void b.offsetWidth; b.classList.add('ping'); }
    if (this.pop) this.draw();
  },
  toggle() { if (this.pop) return this.close(); this.open(); },
  close() { this.pop?.remove(); this.pop = null; $('#histBtn')?.setAttribute('aria-pressed', 'false'); },
  open() {
    const b = $('#histBtn'); b.setAttribute('aria-pressed', 'true'); b.classList.remove('ping');
    this.pop = h('div', { class: 'hist-pop', role: 'dialog', 'aria-label': 'History' });
    document.body.append(this.pop);
    const r = b.getBoundingClientRect();
    this.pop.style.top = `${r.bottom + 6}px`; this.pop.style.right = `${Math.max(8, innerWidth - r.right)}px`;
    this.draw();
    this.pop.addEventListener('click', (e) => {
      if (e.target.closest('[data-hclear]')) { this.list = []; LS.set('history', []); return this.draw(); }
      const f = e.target.closest('[data-hf]'); if (f) { this.f = f.dataset.hf; return this.draw(); }
      const it = e.target.closest('[data-hi]'); if (!it) return;
      const x = this.list[+it.dataset.hi], a = x?.r && (S.albumById.get(x.r) || S.albums.find((al) => norm(`${al.artist} ${al.title}`) === norm(x.r)));
      if (a) { this.close(); Stage.show(a); }
    });
    setTimeout(() => addEventListener('pointerdown', this.away = (e) => { if (!this.pop?.contains(e.target) && !e.target.closest('#histBtn')) { this.close(); removeEventListener('pointerdown', this.away); } }), 0);
  },
  ago(t) {
    const s = (Date.now() - t) / 1000;
    if (s < 60) return 'just now'; if (s < 3600) return `${Math.floor(s / 60)} min ago`; if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  },
  draw() {
    if (!this.pop) return;
    const f = this.f || 'all';
    const kinds = [['all', 'All'], ['dl', 'Downloads'], ['tag', 'Updates'], ['other', 'Other']];
    const pick = (x) => f === 'all' || (f === 'dl' ? ['dl', 'fail', 'yt', 'tor'].includes(x.k) : f === 'tag' ? ['tag', 'art', 'norm'].includes(x.k) : ['pl', 'del', 'note'].includes(x.k));
    const rows = this.list.map((x, i) => ({ x, i })).filter(({ x }) => pick(x));
    this.pop.innerHTML = `<header><b>History</b><span class="spacer"></span>${this.list.length ? '<button class="linkish" data-hclear>Clear</button>' : ''}</header>
      <nav class="sr-chips">${kinds.map(([k, l]) => `<button class="sr-chip" data-hf="${k}" aria-pressed="${f === k}">${l}</button>`).join('')}</nav>
      <div class="hist-list">${rows.length ? rows.map(({ x, i }) => `<div class="hist-it k-${x.k}${x.r ? ' link' : ''}" data-hi="${i}">${icon(this.ICON[x.k] || 'disc')}<span><b>${esc(x.t)}</b>${x.s ? `<small>${esc(x.s)}</small>` : ''}</span><time>${this.ago(x.at)}</time></div>`).join('') : '<p class="muted hist-none">Nothing yet</p>'}</div>`;
  },
};
$('#histBtn').onclick = () => Hist.toggle();
// (v33) the tag editor, from its button by History
$('#tagsBtn').onclick = () => { if (TagTab.on) { TagTab.hide(); renderMain(); } else TagTab.show(); };
// the top bar's height, for things that sit just under it
new ResizeObserver(([e]) => document.documentElement.style.setProperty('--tb-h', Math.round(e.target.getBoundingClientRect().height) + 'px')).observe($('.topbar'));

// =====================================================================
// SEARCH — one box for everything: the catalogue (songs, albums, artists, playlists), your library,
// Soulseek and your torrent sources. Chips choose what shows; several can be on at once.
// =====================================================================
const Search = {
  q: '', link: false, cat: new Map(), items: [],
  chips: new Set(LS.get('srChips', ['all'])),
  KINDS: [['all', 'All'], ['songs', 'Songs'], ['albums', 'Albums'], ['artists', 'Artists'], ['playlists', 'Playlists'], ['youtube', 'YouTube'], ['soundcloud', 'SoundCloud'], ['bandcamp', 'Bandcamp'], ['slsk', 'Soulseek'], ['torrents', 'Torrents']],
  WEB: [['youtube', 'ytm', 'YouTube Music'], ['soundcloud', 'sc', 'SoundCloud'], ['bandcamp', 'bc', 'Bandcamp']],
  webs: new Map(),
  wantWeb() { return this.WEB.filter(([k]) => this.chips.has(k)); },
  async fetchWeb(src, q) {
    const k = `${src}|${norm(q)}`; if (this.webs.has(k)) return;
    this.webs.set(k, null);
    const d = await api(`/api/web/search?src=${src}&q=${encodeURIComponent(q)}`).catch((e) => ({ items: [], error: e.message }));
    this.webs.set(k, d); if (norm(this.q) === norm(q)) this.render();
  },
  has(k) { return this.chips.has(k) || (this.chips.has('all') && !['torrents', 'youtube', 'soundcloud', 'bandcamp'].includes(k)); },
  wantCat() { return ['songs', 'albums', 'artists', 'playlists'].some((k) => this.has(k)); },
  wantSl() { return this.has('slsk'); },
  wantTor() { return Torr.has() && (this.chips.has('torrents') || this.chips.has('all')); },
  mount() {
    const box = $('#srCat');
    box.addEventListener('click', (e) => this.click(e));
    box.addEventListener('contextmenu', (e) => this.menu(e));
    box.addEventListener('keydown', (e) => { const c = e.target.closest('[data-sri]'); if (c && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); this.open(+c.dataset.sri, e); } });
    box.addEventListener('dragstart', (e) => {
      const r = e.target.closest('[data-sri]'), x = r && this.items[+r.dataset.sri]; if (!x) return;
      if (x.kind === 'album') {
        // an album: into the queue, a playlist, a chat…
        if (x.local) return DnD.start(e, x.local.tracks, x.title);
        DnD.start(e, [], x.title); DnD.later = async () => { const p = await WebPl.albumData({ id: x.id, yt: x.yt, title: x.title, artist: x.artist, cover: x.cover }); return p ? p.tracks.map((t) => Stream.track({ ...t, image: t.thumb })) : []; };
        DnD.laterAlbum = { kind: 'album', artist: x.artist, album: x.title, title: x.title, img: x.cover || '' };
        return;
      }
      if (x.kind !== 'song') return;
      if (x.id) return DnD.start(e, [x.id], x.t.title);
      // a song you don't have: it goes in as one that streams (and stays a Spotify-able song for the sidebar)
      DnD.start(e, [Stream.track({ ...x.t, image: x.t.thumb || x.t.image })], x.t.title);
      e.dataTransfer.setData('text/x-sptracks', JSON.stringify([{ artist: x.t.artist, title: x.t.title, album: x.t.album || '' }]));
    });
    this.chipsHtml(); this.render();
  },
  chipsHtml() {
    const el = $('#srChips'); if (!el) return;
    el.innerHTML = this.KINDS.map(([k, l]) => `<button class="sr-chip" data-srchip="${k}" aria-pressed="${this.chips.has(k)}">${l}</button>`).join('');
  },
  /** Click: the chip on its own, or added to the others when one besides All is already on. */
  toggle(k) {
    if (k === 'all') this.chips = new Set(['all']);
    else if (this.chips.has('all')) this.chips = new Set([k]);
    else if (this.chips.has(k)) { this.chips.delete(k); if (!this.chips.size) this.chips.add('all'); }
    else this.chips.add(k);
    LS.set('srChips', [...this.chips]);
    this.chipsHtml(); this.after();
  },
  only(k) { this.chips = new Set([k]); LS.set('srChips', [...this.chips]); this.chipsHtml(); },
  /** Something changed in what's shown: ask for whatever isn't in yet. */
  after() {
    const q = this.q;
    if (q && this.wantCat() && !this.cat.has(norm(q))) this.fetchCat(q);
    if (q && q.length >= 3 && (this.wantSl() || this.wantTor())) {
      if (norm(Slsk.q) !== norm(q) || (this.wantSl() && Slsk.skipped && SlskTab.ready())) Slsk.search(q);
      else if (this.wantTor() && !Slsk.tor) Slsk.torSearch(Slsk.key, q);
    }
    this.render(); SlskTab.render(true);
  },
  async run(q, direct) {
    q = String(q || '').trim().replace(/\s+/g, ' ');
    if (!q) return;
    if (isLink(q)) { this.q = ''; this.link = true; this.render(); return Slsk.search(q); }
    this.link = false; SlskLink.hero = null; SlskLink.cur = null;
    this.q = q;
    LS.set('slRecent', [q, ...Slsk.recent().filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 8));
    const k = norm(q); if (this.cat.get(k)?.error) this.cat.delete(k);
    this.render(); $('#slResults').scrollTop = 0; Suggest.hide();
    if (this.wantCat()) this.fetchCat(q);
    if (q.length >= 3 && (this.wantSl() || this.wantTor())) Slsk.search(q);
    else SlskTab.render(true);
  },
  /** Show another search's results (switching between the search tabs): everything follows, not only Soulseek's. */
  show(q) {
    q = String(q || '').trim(); if (norm(q) === norm(this.q) && !this.link) return;
    this.link = false; this.q = q; $('#slResults').scrollTop = 0;
    if (q && this.wantCat()) this.fetchCat(q);
    this.render();
  },
  async fetchCat(q) {
    const k = norm(q);
    if (this.cat.has(k)) return this.cat.get(k);
    if (this.pending?.k === k) return this.pending.p;
    const p = api('/api/search/catalog?q=' + encodeURIComponent(q)).catch((e) => ({ error: e.message, tracks: [], albums: [], artists: [], playlists: [] }));
    this.pending = { k, p };
    const d = await p;
    this.cat.set(k, d); if (this.pending?.k === k) this.pending = null;
    if (norm(this.q) === k) this.render();
    return d;
  },
  /** What's in your library that matches: songs, albums, artists. */
  local(q) {
    const toks = norm(q).split(' ').filter(Boolean);
    const hit = (s) => { const h = norm(s); return toks.every((t) => h.includes(t)); };
    const songs = [], albums = [], artists = new Map();
    for (const a of S.albums) {
      if (a.remote || a.ghost) continue;
      if (hit(`${a.artist} ${a.title}`) && albums.length < 40) albums.push(a);
      if (hit(a.artist) && !artists.has(norm(a.artist))) artists.set(norm(a.artist), a);
    }
    for (const id in S.tracks) {
      const t = S.tracks[id]; if (t.live || t.lazy) continue;
      if (hit(`${t.title} ${t.artist} ${t.album}`)) { songs.push(t); if (songs.length >= 60) break; }
    }
    const k = norm(q);
    songs.sort((a, b) => (norm(b.title) === k) - (norm(a.title) === k));
    return { songs, albums, artists: [...artists.values()] };
  },
  img(u) { return u ? (u.startsWith('/') ? u : `/api/spotify/img?u=${encodeURIComponent(u)}`) : ''; },
  homeHtml() {
    const rec = Slsk.recent();
    // your recent searches: click to search again, right-click one to forget it, or Clear to forget them all
    return rec.length ? `<div class="sl-recent sr-recent">${rec.map((q) => `<button class="bubble small" data-recent="${esc(q)}">${esc(q)}</button>`).join('')}<button class="linkish sr-clear" data-recentclear>Clear</button></div>` : '';
  },
  render() {
    const box = $('#srCat'); if (!box) return;
    this.items = [];
    if (!this.q) { box.innerHTML = this.link ? '' : this.homeHtml(); return; }
    const webs = this.wantWeb();
    if (!this.wantCat() && !webs.length) { box.innerHTML = ''; return; }
    for (const [, src] of webs) this.fetchWeb(src, this.q);
    const k = norm(this.q), loc = this.local(this.q), all = this.chips.has('all');
    const d = this.wantCat() ? this.cat.get(k) : { tracks: [], albums: [], artists: [], playlists: [] };
    if (this.wantCat() && !d) this.fetchCat(this.q);
    const cur = P.current()?.id;
    // songs: yours first, then the catalogue's (without the ones you have)
    const songs = [];
    if (this.wantCat()) for (const t of loc.songs) { const al = S.albumById.get(t.album_id); songs.push({ kind: 'song', id: t.id, t: { title: t.title, artist: t.artist, album: t.album, ms: (t.duration || 0) * 1000, thumb: al && al.has_art ? coverUrl(al, true) : '' } }); }
    for (const t of d?.tracks || []) { const id = Have.song(t); if (id && songs.some((x) => x.id === id)) continue; songs.push({ kind: 'song', id, t }); }
    const albums = (this.wantCat() ? loc.albums : []).map((a) => ({ kind: 'album', local: a, title: a.title, artist: a.artist, year: a.year }));
    for (const a of d?.albums || []) { const have = Have.album(a.artist, a.title); if (have && albums.some((x) => x.local === have)) continue; albums.push({ kind: 'album', local: have, ...a }); }
    const artists = (this.wantCat() ? loc.artists : []).map((a) => ({ kind: 'artist', name: a.artist, local: a }));
    for (const a of d?.artists || []) if (!artists.some((x) => norm(x.name) === norm(a.name))) artists.push({ kind: 'artist', ...a });
    const pls = (d?.playlists || []).map((p) => ({ kind: 'playlist', ...p }));
    const add = (x) => this.items.push(x) - 1;
    const song = (x, i, list) => {
      x.list = list; x.i = i;
      const n = add(x), t = x.t, wid = x.id ? '' : Stream.id(t), wt = wid && S.tracks[wid], st = Stream.state(wt), now = (x.id || wid) === cur;
      const th = this.img(t.thumb);
      return `<div class="art-row sr-song${x.id ? '' : ' remote'}${st === 'ready' ? ' streamed' : st === 'find' ? ' finding' : ''}${now ? ' now' : ''}" data-sri="${n}"${wid ? ` data-w="${wid}"` : ` data-tid="${x.id}"`} role="button" tabindex="0" draggable="true">
        <span class="thumb">${th ? `<img src="${th}" alt="" loading="lazy" decoding="async">` : ''}${now ? WAVE : ''}</span>
        <span class="tt2"><b>${esc(t.title)}${t.explicit ? ' <span class="tl-e">E</span>' : ''}</b><small>${artistLinks(t.artist)}</small></span>
        <span class="al">${esc(t.album || '')}</span><span class="where">${x.id ? icon('check') : ''}</span><span class="d">${t.ms ? fmt(t.ms / 1000) : ''}</span></div>`;
    };
    const card = (x) => {
      const n = add(x);
      if (x.kind === 'artist') {
        const pic = x.picture ? `<img src="${this.img(x.picture)}" alt="" loading="lazy">` : x.local && x.local.has_art ? `<img src="${coverUrl(x.local, true)}" alt="" loading="lazy">` : icon('user');
        return `<div class="sr-card artist" data-sri="${n}" tabindex="0" role="button"><div class="sr-pic">${pic}</div><b>${esc(x.name)}</b><small>${x.local ? 'In your library' : 'Artist'}</small></div>`;
      }
      if (x.kind === 'album') {
        const a = x.local, pic = a ? (a.has_art ? `<img src="${coverUrl(a, true)}" alt="" loading="lazy">` : `<i class="sr-fa" style="background:${esc(fallbackArt(a))}"></i>`) : `${icon('disc')}<img src="${x.cover ? this.img(x.cover) : `/api/slsk/art?artist=${encodeURIComponent(x.artist)}&album=${encodeURIComponent(x.title)}`}" alt="" loading="lazy" onerror="this.remove()">`;
        return `<div class="sr-card${a ? ' have' : ''}" data-sri="${n}" tabindex="0" role="button" draggable="true"><div class="sr-pic">${pic}${a ? `<span class="sr-have">${icon('check')}</span>` : ''}${this.corner(n, !a)}</div><b>${esc(x.title)}</b><small>${[x.year, x.artist].filter(Boolean).map(esc).join(' · ')}</small></div>`;
      }
      const saved = Imports.list.some((p) => p.url && p.url.includes(`/playlist/${x.id}`));
      return `<div class="sr-card${saved ? ' have' : ''}" data-sri="${n}" tabindex="0" role="button"><div class="sr-pic">${x.cover ? `<img src="${this.img(x.cover)}" alt="" loading="lazy">` : icon('queue')}${saved ? `<span class="sr-have">${icon('check')}</span>` : ''}${this.corner(n, true)}</div><b>${esc(x.name)}</b><small>${[x.owner, x.tracks ? `${x.tracks} songs` : ''].filter(Boolean).map(esc).join(' · ')}</small></div>`;
    };
    const sec = (title, inner, kind, total, shown) => inner ? `<section class="sr-part"><h3 class="sr-h">${title}${all && total > shown ? `<button class="linkish" data-srchip="${kind}">All ${total}</button>` : ''}</h3>${inner}</section>` : '';
    let html = '';
    if (all) {
      const top = artists.find((a) => norm(a.name) === k) || albums.find((a) => norm(a.title) === k) || songs.find((s) => norm(s.t.title) === k)
        || artists.find((a) => norm(a.name).startsWith(k)) || songs[0] || albums[0] || artists[0];
      const s4 = songs.slice(0, 8);
      if (top) {
        let best;
        const n = add(top);
        if (top.kind === 'song') best = `<div class="sr-best" data-sri="${n}" tabindex="0" role="button"><div class="sr-pic">${top.t.thumb ? `<img src="${this.img(top.t.thumb)}" alt="">` : icon('disc')}</div><b>${esc(top.t.title)}</b><small>Song · ${esc(top.t.artist)}</small><button class="sr-play" data-srplay="${n}" aria-label="Play">${icon('play')}</button></div>`;
        else { const c = card(top).replace(/<span class="sr-corner">[\s\S]*?<\/span>/, ''); this.items.pop(); best = c.replace('class="sr-card', 'class="sr-best').replace(/data-sri="\d+"/, `data-sri="${n}"`).replace('</small></div>', `</small><button class="sr-play" data-srplay="${n}" aria-label="Play">${icon('play')}</button></div>`); }
        if (top.kind === 'song') { top.list = songs; top.i = songs.indexOf(top); }
        html += `<div class="sr-top"><section><h3 class="sr-h">Top result</h3>${best}</section>${s4.length ? `<section><h3 class="sr-h">Songs${songs.length > s4.length ? `<button class="linkish" data-srchip="songs">All ${songs.length}</button>` : ''}</h3><div class="art-list sr-list sr-cols">${s4.map((x, i) => song(x, i, songs)).join('')}</div></section>` : ''}</div>`;
      }
      html += sec('Artists', artists.length ? `<div class="sr-row">${artists.slice(0, 7).map(card).join('')}</div>` : '', 'artists', artists.length, 7);
      html += sec('Albums', albums.length ? `<div class="sr-row">${albums.slice(0, 7).map(card).join('')}</div>` : '', 'albums', albums.length, 7);
      html += sec('Playlists', pls.length ? `<div class="sr-row">${pls.slice(0, 7).map(card).join('')}</div>` : '', 'playlists', pls.length, 7);
    } else {
      if (this.has('songs') && songs.length) html += sec('Songs', `<div class="art-list sr-list">${songs.map((x, i) => song(x, i, songs)).join('')}</div>`);
      if (this.has('artists') && artists.length) html += sec('Artists', `<div class="sr-grid">${artists.map(card).join('')}</div>`);
      if (this.has('albums') && albums.length) html += sec('Albums', `<div class="sr-grid">${albums.map(card).join('')}</div>`);
      if (this.has('playlists') && pls.length) html += sec('Playlists', `<div class="sr-grid">${pls.map(card).join('')}</div>`);
    }
    for (const [, src, label] of webs) {
      const w = this.webs.get(`${src}|${k}`);
      if (!w) { html += `<section class="sr-part"><h3 class="sr-h">${label}</h3>${Skel.list(4)}</section>`; continue; }
      const list = (w.items || []).map((t) => ({ kind: 'song', id: Have.song(t), t: { ...t, thumb: t.thumb } }));
      html += sec(label, list.length ? `<div class="art-list sr-list${webs.length > 1 || this.wantCat() ? ' sr-cols' : ''}">${list.slice(0, webs.length > 1 || this.wantCat() ? 10 : 50).map((x, i) => song(x, i, list)).join('')}</div>` : `<p class="muted sr-none">${esc(w.error || 'Nothing there')}</p>`);
    }
    if (this.wantCat() && !this.cat.get(k)) html += `<section class="sr-part">${Skel.list(5)}</section><section class="sr-part"><div class="sk-grid">${Skel.cards(6)}</div></section>`;
    else if (d.error && !html) html = `<p class="muted sr-none">${esc(d.error)}</p>`;
    else if (!html) html = `<p class="muted sr-none">Nothing for “${esc(this.q)}”</p>`;
    box.innerHTML = html;
  },
  /** Spotify's corner: download (when it isn't yours) and play. */
  corner(n, dl) { return `<span class="sr-corner">${dl ? `<button class="sr-dl" data-srdl="${n}" aria-label="Download">${icon('dl')}</button>` : ''}<button class="sr-play" data-srplay="${n}" aria-label="Play">${icon('play')}</button></span>`; },
  async download(n) {
    const x = this.items[n]; if (!x) return;
    if (x.kind === 'album') return Get.it({ kind: 'album', artist: x.artist, album: x.title, image: x.cover });
    if (x.kind === 'playlist') { const p = await WebPl.playlistData(x); if (p) p.tracks.filter((t) => !Have.song(t)).forEach((t, i) => setTimeout(() => Get.it({ kind: 'song', ...t }), i * 250)); }
  },
  songIds(x) { return x.list.map((s) => s.id || Stream.track({ ...s.t, image: s.t.thumb })); },
  open(n, e) {
    const x = this.items[n]; if (!x) return;
    if (x.kind === 'song') return P.playList(this.songIds(x), x.i);
    if (x.kind === 'artist') return ArtistPage.open(x.name);
    if (x.kind === 'album') return x.local ? Stage.show(x.local) : WebPl.album(x);
    if (x.kind === 'playlist') return WebPl.playlist(x);
  },
  async play(n) {
    const x = this.items[n]; if (!x) return;
    if (x.kind === 'song') return this.open(n);
    if (x.kind === 'album' && x.local) return P.playList(x.local.tracks, 0);
    if (x.kind === 'album') { const p = await WebPl.albumData(x); return p && Stream.play(p.tracks, 0); }
    if (x.kind === 'playlist') { const p = await WebPl.playlistData(x); return p && Stream.play(p.tracks, 0); }
    if (x.kind === 'artist') { const d = await ArtistPage.load(x.name); return d.top?.length && Stream.play(d.top, 0); }
  },
  click(e) {
    const pl = e.target.closest('[data-srplay]'); if (pl) { e.stopPropagation(); return this.play(+pl.dataset.srplay); }
    const dl = e.target.closest('[data-srdl]'); if (dl) { e.stopPropagation(); dl.classList.add('on'); dl.disabled = true; return this.download(+dl.dataset.srdl); }
    const c = e.target.closest('[data-sri]'); if (c) return this.open(+c.dataset.sri, e);
  },
  menu(e) {
    const c = e.target.closest('[data-sri]'); if (!c) return;
    e.preventDefault();
    const x = this.items[+c.dataset.sri], X = e.clientX, Y = e.clientY;
    if (x.kind === 'song') {
      if (x.id) return trackMenu([x.id], X, Y);
      return Menu.show(X, Y, Want.song({ ...x.t, image: x.t.thumb }));
    }
    if (x.kind === 'album') {
      if (x.local) return albumMenu(x.local, X, Y);
      return Menu.show(X, Y, [{ label: 'Open', act: () => WebPl.album(x) }, { label: 'Play', act: () => this.play(+c.dataset.sri) }, '-', ...Want.album({ artist: x.artist, album: x.title, image: x.cover })]);
    }
    if (x.kind === 'artist') return Menu.show(X, Y, [{ label: 'Go to artist', act: () => ArtistPage.open(x.name) }, { label: 'Play their top songs', act: () => this.play(+c.dataset.sri) }, '-', { label: 'Find on Soulseek', act: () => slskFind(slWords(x.name)) }]);
    if (x.kind === 'playlist') return Menu.show(X, Y, [{ label: 'Open', act: () => WebPl.playlist(x) }, { label: 'Play', act: () => this.play(+c.dataset.sri) }, '-', { label: 'Save to your library', act: () => WebPl.save(x.url) }]);
  },
};

/** Albums and playlists found online, opened without being saved (a few are remembered). */
const WebPl = {
  list: LS.get('webpl', []) || [],
  /** (v29) albums opened before their songs are known (not saved; gone once found) */
  wait: new Map(),
  get(id) { return this.list.find((p) => p.id === id) || this.wait.get(id); },
  put(p) { this.list = [p, ...this.list.filter((x) => x.id !== p.id)].slice(0, 6); LS.set('webpl', this.list); },
  show(p, newTab) {
    this.put(p);
    if (SlskTab.on) SlskTab.hide(); if (TagTab.on) TagTab.hide(); if (Stage.open) Stage.hide();
    Tabs.open({ source: { kind: 'webpl', id: p.id }, view: 'songs' });
  },
  async albumData(x, quiet) {
    const id = 'dza' + (x.id || x.yt || hashNum(`${x.artist}|${x.title}`).toString(36));
    const known = this.list.find((p) => p.id === id); if (known) return known; // (not one still being looked up)
    const ask = (title, useIds) => api(`/api/release/tracks?${useIds && x.id ? `id=${x.id}&` : ''}${useIds && x.yt ? `yt=${encodeURIComponent(x.yt)}&` : ''}artist=${encodeURIComponent(firstArtist(x.artist || ''))}&album=${encodeURIComponent(title)}`).catch(() => null);
    let d = await ask(x.title, true);
    // another edition of it ("Collector's Edition", "Deluxe", "Remastered"…): the album itself instead
    if (!d?.tracks?.length && albumBase(x.title) !== x.title) d = await ask(albumBase(x.title), false);
    if (!d?.tracks?.length) { if (!quiet) toast.err('Couldn’t find its songs'); return null; }
    const cover = x.cover || d.cover || '';
    const p = { id, name: d.title || x.title, service: 'deezer', kind: 'album', owner: d.artist || x.artist, image: cover, url: x.url || '', year: d.year,
      tracks: d.tracks.map((t) => ({ title: t.title, artist: t.artist || d.artist || x.artist, album: d.title || x.title, ms: t.ms, thumb: cover, src: t.src || '', id: t.id || '' })) };
    this.put(p); return p;
  },
  /** (v29) An album as a song list: its tab opens at once (title, artist, cover, boxes for the songs),
      and the songs fade in when they've been found. */
  async album(x, newTab) {
    const id = 'dza' + (x.id || x.yt || hashNum(`${x.artist}|${x.title}`).toString(36));
    if (this.list.find((p) => p.id === id)) return this.show(this.get(id), newTab);
    const pend = { id, name: x.title || 'Album', service: 'deezer', kind: 'album', owner: x.artist || '', image: x.cover || '', tracks: [], pending: true };
    this.wait.set(id, pend);
    if (SlskTab.on) SlskTab.hide(); if (TagTab.on) TagTab.hide(); if (Stage.open) Stage.hide();
    Tabs.open({ source: { kind: 'webpl', id }, view: 'songs' });
    const p = await this.albumData(x, true).catch(() => null);
    const here = () => S.source.kind === 'webpl' && S.source.id === id && !SlskTab.on && !TagTab.on;
    if (!p) { pend.pending = 'none'; if (here()) renderMain(); return; }
    this.wait.delete(id);
    if (here()) { renderMain(); for (const el of $$('#splList, .spl-meta, .spl-head .stage-actions')) el.classList.add('fade-in'); Tabs.render(); }
  },
  /** An album you don't have, in the album view like your own (the list view is for search results). */
  async stage(x, fromEl) {
    // yours, if it turns out you have it
    const mine = x.artist && Have.album(x.artist, x.title); if (mine) return Stage.show(mine, fromEl);
    // (v29) the album view opens at once, with what's already known (title, artist, cover) and boxes
    // where the songs go; the songs fade in when they've been found. Nothing waits on the internet.
    const id = 'vx:' + hashNum(`${norm(firstArtist(x.artist || ''))}|${norm(x.title || '')}`).toString(36);
    let A = S.albumById.get(id);
    const fresh = !A || !(A.sp?.tracks?.length);
    if (!A) {
      const img = bigImg(x.cover || '');
      A = { id, title: x.title || '', artist: x.artist || '', year: x.year || '', remote: 'web', has_art: !!img, art_v: 0, tracks: [], duration: 0,
        sp: { tracks: [], image: x.cover || '', album_type: '', service: '', pending: true } };
      if (img) ArtNow.m.set(id, img.startsWith('/') ? img : `/api/spotify/img?u=${encodeURIComponent(img)}`);
      S.albumById.set(id, A);
    }
    if (fresh) A.sp.pending = true;
    Stage.show(A, fromEl);
    if (!fresh) return;
    let p = x.url && !x.id && !x.yt ? await this.linkData({ url: x.url, type: 'album', cover: x.cover }).catch(() => null) : await this.albumData(x, true).catch(() => null);
    // not found online: the songs of it that are in the queue (a streamed album you're playing) still make its page
    if (!p && x.title) {
      const k = norm(x.title), have = P.queue.map((id) => S.tracks[id]).filter((t) => t && norm((t.meta || t).album || '') === k);
      if (have.length) p = { name: x.title, owner: x.artist, image: x.cover, kind: 'album', tracks: have.map((t, i) => { const m = t.meta || t; return { title: m.title || t.title, artist: m.artist || t.artist, ms: m.ms || (t.duration || 0) * 1000, no: m.no || i + 1, src: m.src || '', id: m.id || '', url: m.url || '' }; }) };
    }
    if (!p) { A.sp.pending = 'none'; if (Stage.album === A) { Stage.renderInfo(); Stage.fadeInfo(); } return; }
    const ts = p.tracks.map((t, i) => ({ title: t.title, artist: t.artist || p.owner, ms: t.ms || 0, no: t.no || i + 1, disc: t.disc || 1, src: t.src || '', id: t.id || '', url: t.url || '' }));
    Object.assign(A, { title: p.name || A.title, artist: p.owner || A.artist, year: p.year || A.year, duration: ts.reduce((n, t) => n + t.ms / 1000, 0) });
    A.sp = { tracks: ts, image: p.image || x.cover || '', album_type: p.kind === 'album' ? 'album' : '', service: p.service, pending: false };
    // a cover only the lookup knew: in now, faded in like any late cover
    const img = bigImg(p.image || '');
    if (img && !A.has_art) {
      A.has_art = true; ArtNow.m.set(id, img.startsWith('/') ? img : `/api/spotify/img?u=${encodeURIComponent(img)}`);
      if (Stage.album === A) { Backdrop.id = null; Backdrop.set(A); Stage.gl?.setAlbum?.(Stage.caseData(A), coverUrl(A), null); Tint.apply(); }
    }
    if (Stage.album === A) { Stage.renderInfo(); Stage.fadeInfo(); }
  },
  /** A set or playlist by its link (a SoundCloud artist's albums and playlists). */
  async linkData(x) {
    const id = 'lnk' + hashNum(x.url).toString(36);
    if (this.get(id)) return this.get(id);
    const d = await api('/api/resolve', { body: { url: x.url } }).catch((e) => (toast.err(e.message), null));
    const pl = d?.playlist || d?.album; if (!pl?.tracks?.length) { if (d) toast.err('Couldn’t find its songs'); return null; }
    const p = { ...pl, id, src: x.url, url: x.url, image: pl.image || x.cover, kind: x.type === 'playlist' ? 'playlist' : 'album' };
    this.put(p); return p;
  },
  async link(x) { const p = await this.linkData(x); if (p) this.show(p, true); },
  async playlistData(x) {
    const id = 'dzp' + x.id;
    const saved = Imports.list.find((p) => p.url && p.url.includes(`/playlist/${x.id}`));
    if (saved) return { ...saved, saved: true };
    if (this.get(id)) return this.get(id);
    const d = await api('/api/resolve', { body: { url: x.url } }).catch((e) => (toast.err(e.message), null));
    if (!d || d.kind !== 'playlist') { if (d) toast('That isn’t a playlist'); return null; }
    const p = { ...d.playlist, id, src: x.url, image: d.playlist.image || x.cover };
    this.put(p); return p;
  },
  async playlist(x) {
    const p = await this.playlistData(x); if (!p) return;
    if (p.saved) return Imports.show(p);
    this.show(p);
  },
  /** Into the sidebar with your other playlists (nothing downloads unless you ask). */
  async save(url, from) {
    try {
      const k = await api('/api/import/playlist', { body: { url } }); Imports.put(k); toast(`Saved “${k.name}”`); Hist.add('pl', `Saved “${k.name}”`, 'Playlist');
      if (from) { this.list = this.list.filter((x) => x.id !== from); LS.set('webpl', this.list); Tabs.go({ source: { kind: 'implaylist', id: k.id }, view: 'songs' }, true); }
      Search.render();
    } catch (er) { toast.err(er.message); }
  },
};

const SlskLink = {
  cur: null, hero: null, pl: null, url: '',
  async go(url) {
    clearTimeout(Slsk.timer); if (Slsk.id) Slsk.forget(Slsk.id);
    Object.assign(Slsk, { id: null, q: url, items: [], complete: true, error: '', responses: 0 });
    this.cur = null; this.pl = null; this.url = url;
    this.hero = `<div class="sl-hero small sl-linkhero"><span class="sl-pulse">${icon('peers')}</span><h2>Reading the link…</h2><p>${esc(url)}</p></div>`;
    SlskTab.render(true);
    let d;
    try { d = await api('/api/resolve', { body: { url } }); }
    catch (e) { if (this.url !== url) return; this.hero = `<div class="sl-hero small sl-linkhero">${icon('x')}<h2>Couldn't read that link</h2><p>${esc(e.message)}</p></div>`; SlskTab.render(true); return; }
    if (this.url !== url) return; // something else was searched meanwhile
    if (d.kind === 'playlist') {
      const p = d.playlist;
      this.pl = p;
      this.hero = `<div class="sl-hero small sl-linkhero">${icon('queue')}<h2>${esc(p.name)}</h2><p>A ${esc(svcName(p.service))} ${p.kind === 'album' ? 'album' : 'playlist'} of ${p.tracks.length} songs${p.owner ? ` by ${esc(p.owner)}` : ''}.</p>
        <div class="btn-row center"><button class="bubble pink" data-sllink="batch">${icon('dl')} Get its songs…</button><button class="bubble" data-sllink="keep">Keep it in the sidebar</button></div></div>`;
      SlskTab.render(true);
      return;
    }
    this.hero = null; this.cur = d;
    const q = d.kind === 'album' ? `${slWords(firstArtist(d.artist))} ${slWords(d.album)}` : `${slWords(firstArtist(d.artist))} ${slWords(d.title)}`;
    $('#slQ').value = q;
    await Slsk.search(q, true);
  },
  async act(a) {
    const p = this.pl; if (!p) return;
    if (a === 'batch') SlskBatch.open(p);
    if (a === 'keep') { try { const k = await api('/api/import/playlist', { body: { url: this.url } }); Imports.put(k); toast(`“${k.name}” is in the sidebar now`); } catch (er) { toast.err(er.message); } }
  },
  /** The chip over the results: what the link was, and the other way to search for it. */
  chip() {
    const el = $('#slLink'); if (!el) return;
    const d = this.cur;
    el.hidden = !d;
    if (!d) { el.innerHTML = ''; return; }
    const alt = d.kind === 'track' && d.album ? `<button class="linkish" data-slalt="album">Search the album “${esc(d.album)}” instead</button>` : d.kind === 'album' && d.alt ? `<button class="linkish" data-slalt="song">Back to the song</button>` : '';
    el.innerHTML = `${icon('popout')} ${d.kind === 'album' ? 'Album' : 'Song'} from ${esc(svcName(d.service))}: <b>${esc(d.kind === 'album' ? d.album : d.title)}</b> · ${esc(d.artist)} ${alt}<button class="icon-btn" data-slalt="x" aria-label="Forget the link">${icon('x')}</button>`;
  },
  alt(which) {
    const d = this.cur; if (!d) return;
    if (which === 'x') { this.cur = null; this.chip(); return; }
    if (which === 'album') { this.cur = { ...d, kind: 'album', alt: d }; }
    else if (which === 'song' && d.alt) this.cur = d.alt;
    const c = this.cur;
    const q = c.kind === 'album' ? `${slWords(firstArtist(c.artist))} ${slWords(c.album)}` : `${slWords(firstArtist(c.artist))} ${slWords(c.title)}`;
    $('#slQ').value = q; Slsk.search(q, true);
  },
};

