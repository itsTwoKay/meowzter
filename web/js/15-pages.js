// =====================================================================
// GETTING SOMETHING YOU DON'T HAVE — one menu for every place a song or album you don't have shows up
// (charts, playlists, an artist's records, songs missing from an album)
// =====================================================================
const Want = {
  /** Menu items for a song you don't have: { artist, title, album, ms, url, image } */
  song(t, more = []) {
    const q = `${slWords(firstArtist(t.artist))} ${slWords(t.title)}`;
    const id = () => Stream.track(t);
    return [
      { label: 'Play', act: () => (t.play ? t.play() : P.playList([id()], 0)) },
      { label: 'Play next', act: () => P.playNext([id()]) },
      { label: 'Add to queue', act: () => P.enqueue([id()]) },
      ...Buddies.menuItems(id),
      { label: 'Create song radio', cls: 'radio-item', icon: 'radio', act: () => Radio.open(t) },
      { label: 'Go to artist', act: () => goArtist(t) },
      t.album ? { label: 'Go to album', act: () => WebPl.stage({ title: t.album, artist: firstArtist(t.artist), cover: t.image }) } : null,
      Share.item({ kind: 'song', artist: t.artist, title: t.title, album: t.album || '', ms: t.ms || 0, src: t.src || '', id: t.src ? t.id || '' : '', url: t.url || '' }),
      '-',
      { label: 'Download', act: () => Get.it({ kind: 'song', ...t }) },
      t.album ? { label: 'Download the album', act: () => Get.it({ kind: 'album', artist: t.artist, album: t.album, image: t.image }) } : null,
      { label: 'Find on Soulseek', act: () => slskFind(q) },
      t.album ? { label: 'Find the album on Soulseek', act: () => slskFind(`${slWords(firstArtist(t.artist))} ${slWords(t.album)}`) } : null,
      Torr.has() ? { label: 'Search torrents', act: () => slskFind(q, 'torrents') } : null,
      { label: 'Get from YouTube', act: () => Ytdl.song(t) },
      ...more,
      '-',
      { label: 'Copy artist and title', act: () => copyText(`${t.artist} - ${t.title}`, 'Copied') },
    ].filter(Boolean);
  },
  album(a, more = []) {
    const q = `${slWords(firstArtist(a.artist))} ${slWords(a.album || a.title)}`;
    const w = { artist: a.artist, album: a.album || a.title, image: a.image || a.cover };
    return [
      { label: 'Download', act: () => Get.it({ kind: 'album', ...w }) },
      { label: 'Download in lossless', act: () => QuickGet.album(w, { play: false, prefs: { fmt: 'flac', qual: 'lossless' } }) },
      { label: 'Create album radio', cls: 'radio-item', icon: 'radio', act: () => Radio.open({ artist: a.artist, album: w.album, image: w.image }) },
      Share.item({ kind: 'album', artist: a.artist, album: w.album, title: w.album }),
      { label: 'Pin to my profile', icon: 'pinned', act: () => Buddies.pin({ artist: a.artist, title: w.album, cover: w.image }) },
      '-',
      { label: 'Find on Soulseek', act: () => slskFind(q) },
      Torr.has() ? { label: 'Search torrents', act: () => slskFind(q, 'torrents') } : null,
      ...more,
      '-',
      { label: 'Go to artist', act: () => ArtistPage.open(firstArtist(a.artist)) },
      { label: 'Copy artist and album', act: () => copyText(`${a.artist} - ${a.album || a.title}`, 'Copied') },
    ].filter(Boolean);
  },
};
/** Do you have this song / album already? → its track ids / album. */
/* Suggestions while you type, under both search boxes. The library box suggests from your library; the
   Search box adds what YouTube Music suggests, and only the kinds the chips are on for (Artists only →
   only artists). Arrow keys move through them; Enter on one picks it, Enter on nothing just searches. */
const Suggest = {
  boxes: new Map(), cache: new Map(), el: null, inp: null, items: [], sel: -1, mode: '',
  mount(inp, mode) {
    if (!inp || this.boxes.has(inp)) return; this.boxes.set(inp, mode);
    inp.setAttribute('autocomplete', 'off');
    inp.addEventListener('input', () => { this.inp = inp; this.mode = mode; this.soon(); });
    inp.addEventListener('focus', () => { if (inp.value.trim()) { this.inp = inp; this.mode = mode; this.soon(); } });
    inp.addEventListener('blur', () => setTimeout(() => { if (this.inp === inp && !this.el?.matches(':hover')) this.hide(); }, 120));
    inp.addEventListener('keydown', (e) => {
      if (!this.el || this.el.hidden || this.inp !== inp) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); const n = this.items.length;
        this.sel = e.key === 'ArrowDown' ? (this.sel + 1 >= n ? -1 : this.sel + 1) : (this.sel - 1 < -1 ? n - 1 : this.sel - 1);
        this.paint(); return;
      }
      if (e.key === 'Escape') { this.hide(); return; }
      if (e.key === 'Enter' && this.sel >= 0) { e.preventDefault(); e.stopImmediatePropagation(); this.pick(this.items[this.sel]); return; }
      if (e.key === 'Enter') this.hide();
    }, true);
  },
  soon() { clearTimeout(this.t); this.t = setTimeout(() => this.update(), 90); },
  /** Which kinds the Search chips allow. */
  kinds() {
    if (this.mode === 'lib') return new Set(['artist', 'album', 'song']);
    const c = Search.chips;
    if (c.has('all')) return new Set(['text', 'artist', 'album', 'song', 'playlist']);
    const k = new Set(['text']);
    if (c.has('artists')) k.add('artist');
    if (c.has('albums')) k.add('album');
    if (c.has('songs') || c.has('youtube') || c.has('soundcloud') || c.has('bandcamp')) k.add('song');
    if (c.has('playlists')) k.add('playlist');
    return k;
  },
  local(q) {
    const k = norm(q); if (!k) return [];
    const starts = (s) => { const h = norm(s); return h.startsWith(k) || h.includes(' ' + k); };
    const out = [], seenA = new Set();
    for (const a of S.albums) {
      if (a.remote || a.ghost) continue;
      const ak = norm(a.artist);
      if (!seenA.has(ak) && starts(a.artist)) { seenA.add(ak); out.push({ kind: 'artist', title: a.artist, mine: true, a }); }
    }
    for (const a of S.albums) if (!a.remote && !a.ghost && starts(a.title)) out.push({ kind: 'album', title: a.title, artist: a.artist, mine: true, a });
    let n = 0;
    for (const id in S.tracks) { const t = S.tracks[id]; if (t.lazy || t.live || !starts(t.title)) continue; out.push({ kind: 'song', title: t.title, artist: t.artist, mine: true, id }); if (++n > 6) break; }
    return out;
  },
  async update() {
    const inp = this.inp; if (!inp) return;
    const q = inp.value.trim();
    if (q.length < 2 || isLink(q)) return this.hide();
    const want = this.kinds();
    const mine = this.local(q).filter((x) => want.has(x.kind));
    const by = (k) => mine.filter((x) => x.kind === k);
    const show = (web) => {
      if (this.inp !== inp || inp.value.trim() !== q) return;
      const texts = (web?.texts || []).filter(() => want.has('text')).filter((t) => norm(t) !== norm(q)).slice(0, 4).map((t) => ({ kind: 'text', title: t }));
      const have = new Set(mine.map((x) => x.kind + norm(x.title)));
      const fromWeb = (web?.items || []).filter((x) => want.has(x.kind === 'video' ? 'song' : x.kind) && !have.has((x.kind === 'video' ? 'song' : x.kind) + norm(x.title)));
      this.items = [...by('artist').slice(0, 3), ...texts, ...fromWeb.slice(0, 5), ...by('album').slice(0, 3), ...by('song').slice(0, 3)].slice(0, 12);
      this.sel = -1; this.paint();
    };
    show(this.mode === 'web' ? this.cache.get(norm(q)) : null);
    if (this.mode !== 'web') return;
    if (!this.cache.has(norm(q))) {
      this.ctl?.abort(); const ctl = this.ctl = new AbortController();
      const d = await fetch(`/api/web/suggest?q=${encodeURIComponent(q)}`, { signal: ctl.signal }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (d) { this.cache.set(norm(q), d); if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value); }
      show(d);
    }
  },
  paint() {
    if (!this.items.length) return this.hide();
    if (!this.el) {
      this.el = document.createElement('div'); this.el.className = 'suggest'; this.el.setAttribute('role', 'listbox'); document.body.append(this.el);
      this.el.addEventListener('mousedown', (e) => e.preventDefault());
      // (v33) a click anywhere else puts the suggestions away (a menu opened from one doesn't count)
      document.addEventListener('pointerdown', (e) => { if (this.el && !this.el.hidden && !this.el.contains(e.target) && e.target !== this.inp && !e.target.closest?.('.menu')) this.hide(); }, true);
      this.el.addEventListener('click', (e) => { const r = e.target.closest('[data-sg]'); if (r) this.pick(this.items[+r.dataset.sg]); });
      // right-click: the same menus songs, albums and artists have everywhere else
      this.el.addEventListener('contextmenu', (e) => {
        const r = e.target.closest('[data-sg]'), x = r && this.items[+r.dataset.sg]; if (!x) return;
        e.preventDefault(); const X = e.clientX, Y = e.clientY;
        if (x.kind === 'song' || x.kind === 'video') return x.mine && x.id ? trackMenu([x.id], X, Y) : Menu.show(X, Y, Want.song({ artist: x.artist, title: x.title, album: x.album || '', image: x.thumb, src: x.src, id: x.id }));
        if (x.kind === 'album') return x.a ? albumMenu(x.a, X, Y) : Menu.show(X, Y, [{ label: 'Open', act: () => { this.hide(); WebPl.stage({ title: x.title, artist: x.artist, yt: x.browse, cover: x.thumb }); } }, '-', ...Want.album({ artist: x.artist, album: x.title, image: x.thumb })]);
        if (x.kind === 'artist') return Menu.show(X, Y, [{ label: 'Go to artist', act: () => { this.hide(); ArtistPage.open(x.title); } }]);
      });
    }
    const lbl = { artist: 'Artist', album: 'Album', song: 'Song', video: 'Video', playlist: 'Playlist', text: '' };
    const pic = (x) => {
      if (x.kind === 'text') return `<span class="sg-i">${icon('search')}</span>`;
      const al = x.a || (x.id && S.albumById.get(S.tracks[x.id]?.album_id));
      const u = al?.has_art ? coverUrl(al, true) : x.thumb ? `/api/spotify/img?u=${encodeURIComponent(x.thumb)}` : '';
      return `<span class="sg-pic${x.kind === 'artist' ? ' round' : ''}">${u ? `<img src="${u}" alt="" decoding="async">` : icon(x.kind === 'artist' ? 'user' : 'disc')}</span>`;
    };
    this.el.innerHTML = this.items.map((x, i) => `<div class="sg-row${i === this.sel ? ' on' : ''}" data-sg="${i}" role="option">${pic(x)}<span class="sg-t"><b>${esc(x.title)}</b>${x.kind !== 'text' ? `<small>${[lbl[x.kind], x.kind !== 'artist' ? esc(x.artist || '') : '', x.mine ? 'in your library' : ''].filter(Boolean).join(' · ')}</small>` : ''}</span></div>`).join('');
    const r = this.inp.getBoundingClientRect();
    Object.assign(this.el.style, { left: `${r.left}px`, top: `${r.bottom + 4}px`, width: `${Math.max(r.width, 320)}px` });
    this.el.hidden = false;
  },
  hide() { if (this.el) this.el.hidden = true; this.items = []; this.sel = -1; },
  pick(x) {
    const inp = this.inp, mode = this.mode; this.hide(); if (!x || !inp) return;
    if (x.kind === 'text') { inp.value = x.title; return mode === 'web' ? Search.run(x.title) : inp.dispatchEvent(new Event('input')); }
    if (x.kind === 'artist') return ArtistPage.open(x.title);
    if (x.kind === 'album') { if (x.a) return Stage.show(x.a); return WebPl.stage({ title: x.title, artist: x.artist, yt: x.browse, cover: x.thumb }); }
    if (x.kind === 'song' || x.kind === 'video') { if (x.id && x.mine) return P.playList([x.id], 0); return Stream.play([{ artist: x.artist, title: x.title, src: x.src, id: x.id, image: x.thumb }], 0); }
    if (x.kind === 'playlist') { inp.value = x.title; return Search.run(x.title); }
  },
};
addEventListener('resize', () => Suggest.hide());
/* Two titles for the same song, written differently: "Me Niego Estar Solo" and "Me niego a estar
   solo", "Song (Remastered 2011)" and "Song". Small words and version notes don't count; the rest
   must be (nearly) the same words. */
const SONG_STOP = new Set(['a', 'an', 'the', 'de', 'la', 'el', 'los', 'las', 'le', 'les', 'y', 'e', 'and', 'of', 'to', 'en', 'un', 'una', 'del', 'al', 'o', 'feat', 'ft', 'with', 'con']);
function songWords(title) {
  const t = String(title || '').toLowerCase().replace(/\s*[([](?:[^)\]]*(?:remaster|version|mix|edit|mono|stereo|live|demo|bonus|deluxe|explicit|clean)[^)\]]*)[)\]]/g, '').replace(/\s+-\s+(?:\d{4}\s+)?remaster.*$/i, '');
  return norm(t).split(' ').filter((w) => w && !SONG_STOP.has(w));
}
/** (v30) The words that make one recording different from another: notes that only say where a copy
    came from (remastered, explicit, bonus, deluxe, mono…) go, but versions stay — "Me Gusta" and "Me
    Gusta (Version Salsa)" are two songs, as are a remix, a live take, an acoustic or extended one. */
const SAME_REC = /^(?:\d{4}\s+)?(?:digital(?:ly)?\s+)?remaster(?:ed)?(?:\s+\d{4})?(?:\s+version)?$|^explicit$|^clean$|^mono$|^stereo$|^bonus(?:\s+track)?$|^deluxe(?:\s+edition)?$|^album\s+version$|^original(?:\s+version)?$|^(?:feat|ft|with)\b.*$/;
function recWords(title) {
  let t = String(title || '').toLowerCase();
  t = t.replace(/\s*[([]([^)\]]*)[)\]]/g, (m, inner) => (SAME_REC.test(norm(inner).replace(/\.$/, '')) ? ' ' : ` ${inner} `));
  t = t.replace(/\s+[-–—]\s+(.*)$/, (m, tail) => (SAME_REC.test(norm(tail)) ? '' : ` ${tail}`));
  return norm(t).split(' ').filter((w) => w && !SONG_STOP.has(w));
}
/** (v33) The same recording: the same words (versions kept apart) by the same first artist. */
function sameRec(a, b) {
  if (!a || !b) return false;
  if (a.id && a.id === b.id) return true;
  return recWords(a.title).join(' ') === recWords(b.title).join(' ') && norm(firstArtist(a.artist)) === norm(firstArtist(b.artist));
}
/** (v33) The version words of a title (salsa, acustica, live, remix…): what's in recWords but not songWords. */
function verOf(title) { const base = new Set(songWords(title)); return recWords(title).filter((w) => !base.has(w)).sort().join(' '); }
const sameVer = (a, b) => verOf(a) === verOf(b);
/** Same title, but the same recording only if the lengths are within four seconds of each other. */
function splitByLength(g) {
  if (g.length < 2) return [];
  g = g.slice().sort((a, b) => (a.duration || 0) - (b.duration || 0));
  const out = []; let cur = [g[0]];
  for (const t of g.slice(1)) { const p = cur[cur.length - 1]; if (!t.duration || !p.duration || Math.abs(t.duration - p.duration) <= 4) cur.push(t); else { if (cur.length > 1) out.push(cur); cur = [t]; } }
  if (cur.length > 1) out.push(cur);
  return out;
}
/** (v30) An album's songs set against its tracklist: one row per song on the release, in its order, with
    yours beside it — and what's wrong: missing, there twice, in the wrong place, not on the release.
    Without a tracklist, your own numbering shows the gaps and the doubles. */
function compareTracks(a, rel) {
  const mine = a.tracks.map((id) => S.tracks[id]).filter(Boolean).sort((x, y) => (x.disc || 1) - (y.disc || 1) || (x.track || 0) - (y.track || 0));
  const rows = [];
  if (rel?.length) {
    const free = new Set(mine), rk = (t) => recWords(t.title).join(' ');
    for (const r of rel) {
      const k = rk(r);
      let hit = [...free].find((x) => rk(x) === k) || [...free].find((x) => sameSong(x.title, r.title) && !/\(|\[|-\s/.test(x.title.replace(r.title, '')))
        || [...free].find((x) => r.no && x.track === r.no && (x.disc || 1) === (r.disc || 1) && r.ms && Math.abs((x.duration || 0) - r.ms / 1000) < 3);
      const row = { rel: r, mine: [] };
      if (hit) {
        free.delete(hit); row.mine.push(hit);
        // more copies of the same recording
        for (const x of [...free]) if (rk(x) === rk(hit) && (!x.duration || !hit.duration || Math.abs(x.duration - hit.duration) <= 4)) { free.delete(x); row.mine.push(x); }
      }
      row.st = !hit ? 'miss' : row.mine.length > 1 ? 'twice' : (hit.track && r.no && (hit.track !== r.no || (hit.disc || 1) !== (r.disc || 1))) ? 'order' : 'ok';
      rows.push(row);
    }
    for (const x of free) rows.push({ rel: null, mine: [x], st: 'extra' });
    return rows;
  }
  // no tracklist: by your numbers
  const byNo = new Map();
  for (const t of mine) { const k = `${t.disc || 1}-${t.track || 0}`; byNo.set(k, [...(byNo.get(k) || []), t]); }
  const discs = [...new Set(mine.map((t) => t.disc || 1))];
  for (const d of discs) {
    const nos = mine.filter((t) => (t.disc || 1) === d).map((t) => t.track || 0);
    const top = Math.max(0, ...nos, ...mine.filter((t) => (t.disc || 1) === d).map((t) => t.track_total || 0));
    for (let n = 1; n <= top; n++) {
      const g = byNo.get(`${d}-${n}`) || [];
      rows.push({ rel: { no: n, disc: d, title: '' }, mine: g, st: !g.length ? 'miss' : g.length > 1 ? 'twice' : 'ok' });
    }
    for (const t of byNo.get(`${d}-0`) || []) rows.push({ rel: null, mine: [t], st: 'order' });
  }
  return rows;
}
function sameSong(a, b) {
  const x = songWords(a), y = songWords(b); if (!x.length || !y.length) return norm(a) === norm(b);
  if (x.join(' ') === y.join(' ')) return true;
  const ys = new Set(y), common = x.filter((w) => ys.has(w)).length;
  return common / Math.max(x.length, y.length) >= 0.8;
}
/** An album's name without its edition: "DAMN. COLLECTORS EDITION." → "DAMN.", "Rumours (Deluxe)" → "Rumours". */
function albumBase(t) {
  const ED = /\b(deluxe|collector'?s|expanded|special|anniversary|bonus track|platinum|super deluxe|limited|remaster(ed)?|reissue|edition|version|tour|complete|definitive|legacy)\b/i;
  let s = String(t || '');
  s = s.replace(/\s+\d+(st|nd|rd|th)\s+anniversary(\s+(edition|version))?\.?$/i, '');
  s = s.replace(/\s*[([][^)\]]*[)\]]/g, (m) => (ED.test(m) ? '' : m));
  s = s.replace(/\s*[-–:]\s*[^-–:]*$/, (m) => (ED.test(m) ? '' : m));
  s = s.replace(/\s+(\d+(st|nd|rd|th)\s+anniversary\s+)?((super\s+)?deluxe|collector'?s|expanded|special|platinum|limited|anniversary)(\s+(edition|version))?\.?$/i, '');
  return s.trim() || String(t || '');
}
const Have = {
  song(t) {
    const id = Spot.localIndex().get(Spot.tkey(t.artist, t.title)); if (id && S.tracks[id]) return id;
    // the same song with its title written a little differently
    const list = Spot.byArtist?.get(norm(firstArtist(t.artist || ''))) || [];
    const hit = list.find((x) => sameSong(x.title, t.title) && sameVer(x.title, t.title) && (!t.ms || !x.duration || Math.abs(x.duration - t.ms / 1000) < 8));
    return hit ? hit.id : null;
  },
  album(artist, title) {
    const ar = norm(firstArtist(artist)), byArt = (a) => !a.remote && (norm(a.artist).includes(ar) || ar.includes(norm(a.artist)));
    const k = norm(slWords(title));
    // the same edition, else any edition of it (Deluxe, Collector's Edition, Remastered… are one album here)
    return S.albums.find((a) => byArt(a) && norm(slWords(a.title)) === k)
      || S.albums.find((a) => byArt(a) && norm(albumBase(a.title)) === norm(albumBase(title))) || null;
  },
};

// =====================================================================
// DISCOVER — what's hot this week, from the charts
// =====================================================================
const Discover = {
  sources: null, data: new Map(),
  cur() { const c = LS.get('discoverSrc', 'spotify-global'); const g = c.split('-')[0], m = LS.get('discLast', {}) || {}; if (m[g] !== c) LS.set('discLast', { ...m, [g]: c }); return c; },
  cc() { return /^spotify-(global|weekly)/.test(this.cur()) ? LS.get('discoverSpCC', '') : LS.get('discoverCC', 'us'); },
  GROUPS: [['spotify', 'Spotify'], ['billboard', 'Billboard'], ['apple', 'Apple Music'], ['deezer', 'Deezer'], ['uk', 'UK Charts']],
  open() { if (SlskTab.on) SlskTab.hide(); if (TagTab.on) TagTab.hide(); if (Stage.open) Stage.hide(); Tabs.go({ source: { kind: 'discover' }, view: 'songs' }); },
  async load(id, force) {
    const key = `${id}:${this.cc()}`;
    if (!force && this.data.has(key)) return this.data.get(key);
    const p = api(`/api/charts/${id}${this.cc() ? `?cc=${this.cc()}` : ''}`).catch((e) => ({ error: e.message, items: [] }));
    this.data.set(key, p);
    const v = await p; if (v.error) this.data.delete(key);
    return v;
  },
  view() { return LS.get('discView', 'list'); },
  async render(main) {
    if (!this.sources) { try { this.sources = (await api('/api/charts/list')).sources; } catch { this.sources = []; } }
    const id = this.cur(), src = this.sources.find((s) => s.id === id) || this.sources[0];
    main.innerHTML = `<div class="disc-head"><h1>${icon('flame')} Discover</h1>
      <div class="disc-src" role="tablist">${this.GROUPS.filter(([g]) => this.sources.some((s) => s.id.startsWith(g + '-'))).map(([g, l]) => `<button class="chip${src?.id.startsWith(g + '-') ? ' on' : ''}" data-dgrp="${g}">${l}</button>`).join('')}</div>
      <div class="disc-src disc-sub">${this.sources.filter((s) => src && s.id.split('-')[0] === src.id.split('-')[0]).map((s) => `<button class="chip small${s.id === src?.id ? ' on' : ''}" data-dsrc="${s.id}">${esc(s.name.replace(/^(Spotify|Apple Music|Deezer|Billboard)\s*·?\s*/, '') || s.name)}</button>`).join('')}</div></div>
      <div class="disc-bar"><button class="bubble pink" data-dall="play">${icon('play')} Play</button><button class="bubble" data-dall="shuffle">${icon('shuffle')} Shuffle</button>
        ${/^apple|^spotify-(global|weekly)/.test(src?.id) ? `<label class="pick">Country <select id="discCC">${(/^spotify/.test(src.id) ? [''] : []).concat(['us', 'gb', 'ca', 'au', 'de', 'fr', 'es', 'mx', 'br', 'ar', 'co', 'cl', 'jp', 'kr', 'se', 'nl', 'it', 'in', 'pr']).map((c) => `<option value="${c}" ${c === this.cc() ? 'selected' : ''}>${c ? c.toUpperCase() : 'Global'}</option>`).join('')}</select></label>` : ''}
        <span class="spacer"></span><div class="seg disc-view">${[['list', 'List'], ['grid', 'Grid']].map(([k, l]) => `<button data-dview="${k}" aria-pressed="${this.view() === k}">${l}</button>`).join('')}</div></div>
      <div class="disc-body" id="discBody">${Skel.list(3)}<div class="sk-grid">${Skel.cards(10)}</div></div>`;
    main.onclick = (e) => this.click(e);
    main.oncontextmenu = (e) => this.menu(e);
    const cc = $('#discCC'); if (cc) cc.onchange = () => { LS.set(/^spotify/.test(this.cur()) ? 'discoverSpCC' : 'discoverCC', cc.value.toLowerCase()); this.render(main); };
    if (!src) return;
    const d = await this.load(src.id);
    if (S.source.kind !== 'discover' || this.cur() !== src.id) return;
    const body = $('#discBody'); if (!body) return;
    if (d.error) { body.innerHTML = `<div class="sl-hero small">${icon('x')}<h2>Couldn't load ${esc(src.name)}</h2><p>${esc(d.error)}</p><button class="bubble" data-dretry>Try again</button></div>`; return; }
    this.items = d.items; this.kind = d.kind;
    this.draw(body);
  },
  /** A chart entry's picture: its own, or its album's cover looked up. */
  art(it) {
    if (it.image) return `/api/spotify/img?u=${encodeURIComponent(it.image)}`;
    const a = encodeURIComponent(firstArtist(it.artist));
    return this.kind === 'albums' || it.album ? `/api/slsk/art?artist=${a}&album=${encodeURIComponent(this.kind === 'albums' ? it.title : it.album)}` : `/api/slsk/art?artist=${a}&song=${encodeURIComponent(it.title)}`;
  },
  draw(body = $('#discBody')) {
    if (!body || !this.items) return;
    const albums = this.kind === 'albums', grid = this.view() === 'grid', cur = P.current();
    const list = this.items.map((it) => (albums ? { ...it, haveA: Have.album(it.artist, it.title) } : { ...it, have: Have.song(it), wid: Have.song(it) ? '' : Stream.id(it) }));
    if (albums) this.items = list; else this.songs = list;
    const sub = (it) => esc(it.artist) + (albums && it.haveA ? ' · in your library' : '');
    if (grid) {
      body.innerHTML = `<div class="disc-grid">${list.map((it, i) => `<div class="disc-al${it.have || it.haveA ? ' have' : ''}" data-di="${i}"${it.wid ? ` data-w="${it.wid}"` : ''} tabindex="0"><div class="disc-art"><img src="${this.art(it)}" alt="" loading="lazy" onerror="this.remove()"><span class="disc-rank">${it.rank}</span>
        <span class="disc-acts"><button data-dact="play" aria-label="Play">${icon('play')}</button></span></div><b>${esc(it.title)}</b><small>${sub(it)}</small></div>`).join('')}</div>`;
    } else {
      body.innerHTML = `<div class="art-list disc-list">${list.map((it, i) => { const st = it.wid ? Stream.state(S.tracks[it.wid]) : '', now = cur && (cur.id === it.have || cur.id === it.wid);
        return `<div class="art-row${it.have || it.haveA ? '' : ' remote'}${st === 'ready' ? ' streamed' : st === 'find' ? ' finding' : ''}${now ? ' now' : ''}" data-di="${i}"${it.wid ? ` data-w="${it.wid}"` : it.have ? ` data-tid="${it.have}"` : ''} tabindex="0"><span class="n">${it.rank}</span><span class="thumb"><img src="${this.art(it)}" alt="" loading="lazy" onerror="this.remove()"></span>
          <span class="tt2"><b>${esc(it.title)}</b><small>${sub(it)}</small></span><span class="al">${esc(albums ? '' : it.album || '')}</span><span class="where">${it.have || it.haveA ? '' : icon('cloud')}</span><span class="d"></span></div>`; }).join('')}</div>`;
    }
  },
  /** Everything in the chart as songs the queue can hold. */
  ids() { return (this.songs || []).map((x) => x.have || Stream.track(x)); },
  click(e) {
    const s = e.target.closest('[data-dsrc]'); if (s) { LS.set('discoverSrc', s.dataset.dsrc); return this.render($('#main')); }
    const g = e.target.closest('[data-dgrp]'); if (g) { const last = LS.get('discLast', {})[g.dataset.dgrp]; const first = this.sources.find((x) => x.id === last) || this.sources.find((x) => x.id.startsWith(g.dataset.dgrp + '-')); if (first) LS.set('discoverSrc', first.id); return this.render($('#main')); }
    const v = e.target.closest('[data-dview]'); if (v) { LS.set('discView', v.dataset.dview); $$('[data-dview]').forEach((b) => b.setAttribute('aria-pressed', b === v)); return this.draw(); }
    if (e.target.closest('[data-dretry]')) { this.data.clear(); return this.render($('#main')); }
    const all = e.target.closest('[data-dall]')?.dataset.dall;
    if (all) {
      if (this.kind === 'albums') { const have = this.items.filter((x) => x.haveA); if (have.length) P.playList(have.flatMap((x) => x.haveA.tracks), 0, all === 'shuffle'); else toast('None of these are in your library yet'); return; }
      return P.playList(this.ids(), 0, all === 'shuffle');
    }
    const row = e.target.closest('[data-di]'); if (!row) return;
    const it = (this.kind === 'albums' ? this.items : this.songs)[+row.dataset.di];
    if (this.kind === 'albums') {
      if (it.haveA) return e.target.closest('[data-dact]') ? P.playList(it.haveA.tracks, 0) : Stage.show(it.haveA);
      return Menu.show(e.clientX, e.clientY, Want.album({ ...it, album: it.title }));
    }
    P.playList(this.ids(), +row.dataset.di);
  },
  menu(e) {
    const row = e.target.closest('[data-di]'); if (!row) return; e.preventDefault();
    const it = (this.kind === 'albums' ? this.items : this.songs)[+row.dataset.di];
    if (this.kind === 'albums') { const have = Have.album(it.artist, it.title); return have ? albumMenu(have, e.clientX, e.clientY) : Menu.show(e.clientX, e.clientY, Want.album({ ...it, album: it.title })); }
    if (it.have) return trackMenu([it.have], e.clientX, e.clientY);
    Menu.show(e.clientX, e.clientY, Want.song(it));
  },
};

// =====================================================================
// AN ARTIST — what you have of theirs, and everything they've put out
// =====================================================================
/* Placeholders the shape of what's coming (pictures, names), so a page opens at once and its parts
   fade in as they arrive. */
const Skel = {
  rows(n) { return Array.from({ length: n }, () => '<div class="sk-row"><i class="sk-b sk-pic"></i><span><i class="sk-b sk-l"></i><i class="sk-b sk-s"></i></span></div>').join(''); },
  cards(n) { return Array.from({ length: n }, () => '<div class="sk-card"><i class="sk-b sk-sq"></i><i class="sk-b sk-l"></i><i class="sk-b sk-s"></i></div>').join(''); },
  artist() { return `<div class="sk"><i class="sk-b sk-h"></i>${this.rows(5)}<i class="sk-b sk-h"></i><div class="sk-grid">${this.cards(8)}</div></div>`; },
  list(n = 10) { return `<div class="sk">${this.rows(n)}</div>`; },
};
const Fade = {
  /** Put a picture into a box once it has loaded, fading in over what was there. */
  img(box, src) {
    if (!box || !src) return;
    const im = new Image(); im.alt = ''; im.decoding = 'async';
    im.onload = () => { im.classList.add('in'); box.querySelectorAll('img').forEach((x) => x.remove()); box.querySelector('.i')?.remove(); box.append(im); };
    im.src = src;
  },
};
// every picture fades in when it arrives, rather than popping in
document.addEventListener('load', (e) => { const t = e.target; if (t.tagName === 'IMG') { t.classList.add('in'); t.classList.remove('gone'); } }, true);
// one that never comes stops the placeholder pulsing (and isn't shown as a broken picture)
document.addEventListener('error', (e) => { const t = e.target; if (t.tagName === 'IMG') t.classList.add('in', 'gone'); }, true);
// pictures that were already loaded when they were put on the page (from the cache, or loaded aside
// first) fire no load event there: they're shown at once
new MutationObserver((ms) => {
  for (const m of ms) for (const n of m.addedNodes) {
    if (n.nodeType !== 1) continue;
    const imgs = n.tagName === 'IMG' ? [n] : n.getElementsByTagName ? n.getElementsByTagName('img') : [];
    for (const im of imgs) if (im.complete && !im.classList.contains('in')) im.classList.add('in'), im.naturalWidth || im.classList.add('gone');
  }
}).observe(document.documentElement, { childList: true, subtree: true });
const ArtistPage = {
  data: new Map(), showAll: false,
  open(name, newTab, plat, url) {
    if (!name) return; if (SlskTab.on) SlskTab.hide(); if (TagTab.on) TagTab.hide(); if (Stage.open) Stage.hide(); if (Fsl.open) Fsl.toggle(false);
    Tabs.open({ source: { kind: 'artist', id: name, ...(plat ? { plat } : {}), ...(url ? { url } : {}) }, view: 'grid' });
  },
  /** Clicking the artist in an open album: their albums in your library (the search box says whose). */
  local(name) {
    if (Stage.open) Stage.hide();
    if (SlskTab.on) SlskTab.hide(); if (TagTab.on) TagTab.hide();
    $('#search').value = name;
    Tabs.go({ source: { kind: 'library' }, view: S.view === 'songs' ? 'grid' : (S.source.kind === 'library' ? S.view : Tabs.cur.libView || 'grid'), q: name });
  },
  PLATS: [['', 'Catalogue'], ['ytm', 'YouTube Music'], ['sc', 'SoundCloud']],
  async load(name, plat = '', url = '') {
    const k = `${plat}|${norm(name)}|${url}`;
    let d = this.data.get(k);
    if (d) return d;
    if (!plat) d = await api(`/api/artist?name=${encodeURIComponent(name)}`).catch((er) => ({ error: er.message, albums: [], top: [], related: [] }));
    else {
      // their profile on that service, in the same shape as the catalogue's page
      const p = await api(`/api/web/profile?src=${plat}&name=${encodeURIComponent(name)}&url=${encodeURIComponent(url)}`).catch((er) => ({ error: er.message }));
      const thumb = (t) => ({ ...t, thumb: t.thumb || t.image || '' });
      d = { error: p.error, plat, artist: { picture: p.picture || '', fans: p.followers || 0, name: p.name || name, url: p.url || '', about: p.about || '' },
        top: (p.top || []).map(thumb), tracks: (p.tracks || []).map(thumb), related: [],
        albums: (p.albums || []).map((x) => ({ ...x, link: x.url && plat === 'sc' ? x.url : '' })),
        appears: (p.appears || []).map((x) => ({ ...x })), playlists: p.playlists || [] };
    }
    if (!d.error) this.data.set(k, d);
    return d;
  },
  mine(name) {
    const n = norm(name);
    return S.albums.filter((a) => !a.remote && !a.ghost && (norm(a.artist) === n || norm(a.artist).split(/ & | and |, /).includes(n))).sort((x, y) => (y.year || 0) - (x.year || 0));
  },
  async render(main) {
    const name = S.source.id, plat = S.source.plat || '', mine = plat ? [] : this.mine(name);
    // the same artist, already drawn (the library changed under it — a download landed, an album was
    // deleted): only the records and songs are brought up to date, in place, where you're scrolled to
    if (this.d && this.name === name && (this.plat || '') === plat && main.querySelector('.ar-page #arBody')) {
      const y = main.scrollTop; this.draw(); main.scrollTop = y; return;
    }
    this.plat = plat;
    this.showAll = false;
    main.innerHTML = `<div class="ar-page"><div class="ar-head"><div class="ar-pic" id="arPic">${mine[0]?.has_art ? `<img src="${coverUrl(mine[0], true)}" alt="">` : icon('user')}</div><div class="ar-id"><small>Artist</small><h1>${esc(name)}</h1><p class="ar-meta" id="arMeta">${mine.length ? `${mine.length} in your library` : ''}</p>
      <div class="stage-actions"><button class="bubble pink" data-ar="play">${icon('play')} Play</button><button class="bubble" data-ar="shuffle">${icon('shuffle')} Shuffle</button><button class="bubble" data-ar="get">${icon('dl')} Download</button><button class="bubble" data-ar="radio">${icon('radio')} Radio</button><button class="bubble" data-ar="more" aria-label="More">•••</button></div></div></div>
      <div id="arBody">${Skel.artist()}</div></div>`;
    main.onclick = (e) => this.click(e);
    main.oncontextmenu = (e) => this.menu(e);
    main.ondragstart = (e) => {
      const r = e.target.closest('[data-art]'), x = r && this.top?.[+r.dataset.art]; if (!x) return;
      if (x.id) return DnD.start(e, [x.id], x.t.title);
      e.dataTransfer.setData('text/x-sptracks', JSON.stringify([{ artist: x.t.artist, title: x.t.title }])); e.dataTransfer.effectAllowed = 'copy';
    };
    $('.ar-id', main)?.insertAdjacentHTML('beforeend', `<div class="seg ar-plat" role="group">${this.PLATS.map(([k, l]) => `<button data-arplat="${k}" aria-pressed="${plat === k}">${l}</button>`).join('')}</div>`);
    const d = await this.load(name, plat, S.source.url || '');
    if (S.source.kind !== 'artist' || S.source.id !== name || (S.source.plat || '') !== plat) return;
    this.d = d; this.name = name;
    if (d.artist?.picture) Fade.img($('#arPic'), `/api/spotify/img?u=${encodeURIComponent(bigImg(d.artist.picture))}`);
    if (plat && d.artist?.name && norm(d.artist.name) !== norm(name)) $('.ar-id h1, .ar-id h2', main)?.insertAdjacentHTML('beforeend', ` <small class="ar-as">${esc(d.artist.name)}</small>`);
    this.draw(); $('#arBody')?.classList.add('fade-in');
  },
  /** Records being downloaded show it on their card (a ring and a dimmed cover), updated in place. */
  marks() {
    if (S.source.kind !== 'artist' || !this.disc) return;
    for (const c of $$('#arBody .sr-card.missing[data-ard]')) {
      const x = this.disc[+c.dataset.ard]; if (!x) continue;
      const k = norm(x.title);
      const q = QuickGet.jobs.find((j) => j.kind === 'album' && j.st !== 'done' && j.st !== 'fail' && norm(j.title) === k);
      const w = WebDl.jobs.find((j) => j.state === 'active' && norm(j.album) === k);
      const p = q ? Math.max(4, q.pct || 0) : w ? Math.max(4, (w.done / Math.max(1, w.total)) * 100) : Date.now() - (this.asked?.get(k) || 0) < 60000 ? 4 : -1;
      c.classList.toggle('getting', p >= 0);
      if (p >= 0) c.style.setProperty('--p', (p / 100).toFixed(3)); else c.style.removeProperty('--p');
      const pic = c.querySelector('.sr-pic'); if (pic) pic.dataset.pct = p >= 0 && (q?.pct || w) ? `${Math.round(p)}%` : '';
    }
  },
  /** The page under the header: popular songs, the records (have / missing), who else to hear. */
  draw() {
    const name = this.name, d = this.d, box = $('#arBody'); if (!box) return;
    const mine = this.mine(name), cur = P.current()?.id;
    // the records: the catalogue's, each matched against your library, plus anything of yours it doesn't list
    const disc = (d.albums || []).map((x) => ({ ...x, have: Have.album(name, x.title) }));
    const matched = new Set(disc.map((x) => x.have).filter(Boolean));
    const extra = mine.filter((a) => !matched.has(a)).map((a) => ({ title: a.title, year: a.year || '', type: 'album', have: a }));
    this.disc = [...extra, ...disc].sort((a, b) => String(b.date || b.year || '').localeCompare(String(a.date || a.year || '')));
    const nDisc = this.disc.length;
    this.disc.push(...(d.appears || []).map((x) => ({ ...x, have: Have.album(x.artist || name, x.title), appears: true })));
    const nHave = this.disc.slice(0, nDisc).filter((x) => x.have).length;
    $('#arMeta').innerHTML = [d.artist?.fans ? `${Number(d.artist.fans).toLocaleString()} fans` : '', nDisc ? `<b>${nHave}</b> of ${nDisc} records in your library` : ''].filter(Boolean).join(' · ');
    // popular: their top songs, yours where you have them
    let top = (d.top?.length ? d.top : d.tracks || []).map((t) => ({ t, id: d.plat ? null : Have.song(t) }));
    if (!top.length) top = mine.flatMap((a) => a.tracks).slice(0, 10).map((id) => { const t = S.tracks[id]; return t && { id, t: { title: t.title, artist: t.artist, album: t.album, ms: t.duration * 1000 } }; }).filter(Boolean);
    this.top = top;
    Stream.findAhead(top.filter((x) => !x.id && !(x.t.src && x.t.id)).slice(0, 10).map((x) => x.t));
    const n = this.showAll ? 10 : 5;
    const row = (x, i) => {
      const t = x.t, wid = x.id ? '' : Stream.id(t), st = Stream.state(wid && S.tracks[wid]), now = (x.id || wid) === cur;
      const lt = x.id && S.tracks[x.id], al = lt && S.albumById.get(lt.album_id), th = al?.has_art ? coverUrl(al, true) : t.thumb ? `/api/spotify/img?u=${encodeURIComponent(t.thumb)}` : '';
      return `<div class="art-row${x.id ? '' : ' remote'}${st === 'ready' ? ' streamed' : st === 'find' ? ' finding' : ''}${now ? ' now' : ''}" data-art="${i}"${wid ? ` data-w="${wid}"` : ` data-tid="${x.id}"`} role="button" tabindex="0" draggable="true">
        <span class="n">${i + 1}</span><span class="thumb">${th ? `<img src="${th}" alt="" loading="lazy">` : ''}${now ? WAVE : ''}</span>
        <span class="tt2"><b>${esc(t.title)}</b><small>${esc(t.album || '')}</small></span><span class="al"></span><span class="where">${x.id ? icon('check') : ''}</span><span class="d">${t.ms ? fmt(t.ms / 1000) : ''}</span></div>`;
    };
    const f = LS.get('arDisc', 'all');
    const kinds = [['all', 'All'], ['album', 'Albums'], ['single', 'Singles and EPs'], ['compile', 'Compilations'], ['have', 'In your library'], ['missing', 'Missing']];
    const shown = this.disc.map((x, i) => ({ ...x, i })).filter((x) => !x.appears).filter((x) => f === 'all' || (f === 'have' ? x.have : f === 'missing' ? !x.have : f === 'single' ? (x.type === 'single' || x.type === 'ep') : (x.type || 'album') === f));
    const cover = (x) => x.have ? (x.have.has_art ? `<img src="${coverUrl(x.have, true)}" alt="" loading="lazy">` : `<i class="sr-fa" style="background:${esc(fallbackArt(x.have))}"></i>`)
      : `${icon('disc')}<img src="${x.cover ? `/api/spotify/img?u=${encodeURIComponent(x.cover)}` : `/api/slsk/art?artist=${encodeURIComponent(name)}&album=${encodeURIComponent(x.title)}`}" alt="" loading="lazy" onerror="this.remove()">`;
    const typ = (x) => ({ single: 'Single', ep: 'EP', compile: 'Compilation' }[x.type] || 'Album');
    box.innerHTML = `${top.length ? `<section class="sr-part"><h3 class="sr-h">Popular</h3><div class="art-list ar-top">${top.slice(0, n).map(row).join('')}</div>${top.length > 5 ? `<button class="linkish ar-more" data-ar="less">${this.showAll ? 'Show less' : 'Show more'}</button>` : ''}</section>` : ''}
      <section class="sr-part"><h3 class="sr-h">Discography</h3><nav class="sr-chips ar-chips">${kinds.filter(([k]) => k === 'all' || this.disc.some((x) => (k === 'have' ? x.have : k === 'missing' ? !x.have : k === 'single' ? (x.type === 'single' || x.type === 'ep') : (x.type || 'album') === k))).map(([k, l]) => `<button class="sr-chip" data-ardisc="${k}" aria-pressed="${f === k}">${l}</button>`).join('')}</nav>
        ${d.error && !this.disc.length ? `<p class="muted sr-none">${esc(d.error)}</p>` : ''}
        <div class="sr-grid">${shown.map((x) => `<div class="sr-card${x.have ? ' have' : ' missing'}" data-ard="${x.i}" tabindex="0" role="button"><div class="sr-pic">${cover(x)}${x.have ? `<span class="sr-have">${icon('check')}</span>` : ''}<span class="sr-corner">${x.have ? '' : `<button class="sr-dl" data-ardl="${x.i}" aria-label="Download">${icon('dl')}</button>`}<button class="sr-play" data-arplay="${x.i}" aria-label="Play">${icon('play')}</button></span></div><b>${esc(x.title)}</b><small>${[x.year, typ(x)].filter(Boolean).join(' · ')}</small></div>`).join('')}</div></section>
      ${this.disc.some((x) => x.appears) ? `<section class="sr-part"><h3 class="sr-h">Appears on</h3><div class="sr-row">${this.disc.map((x, i) => ({ ...x, i })).filter((x) => x.appears).slice(0, 14).map((x) => `<div class="sr-card${x.have ? ' have' : ' missing'}" data-ard="${x.i}" tabindex="0" role="button"><div class="sr-pic">${cover(x)}${x.have ? `<span class="sr-have">${icon('check')}</span>` : ''}<span class="sr-corner">${x.have ? '' : `<button class="sr-dl" data-ardl="${x.i}" aria-label="Download">${icon('dl')}</button>`}<button class="sr-play" data-arplay="${x.i}" aria-label="Play">${icon('play')}</button></span></div><b>${esc(x.title)}</b><small>${esc(x.artist || '')}${x.year ? ` · ${x.year}` : ''}</small></div>`).join('')}</div></section>` : ''}
      ${d.playlists?.length ? `<section class="sr-part"><h3 class="sr-h">Playlists</h3><div class="sr-row">${d.playlists.slice(0, 14).map((x, i) => `<div class="sr-card" data-arpl="${i}" tabindex="0" role="button"><div class="sr-pic">${x.cover ? `<img src="/api/spotify/img?u=${encodeURIComponent(x.cover)}" alt="" loading="lazy">` : icon('queue')}</div><b>${esc(x.title)}</b><small>${x.count ? `${x.count} songs` : 'Playlist'}</small></div>`).join('')}</div></section>` : ''}
      ${d.artist?.about ? `<section class="sr-part ar-about"><h3 class="sr-h">About</h3><p>${esc(String(d.artist.about).slice(0, 600))}</p></section>` : ''}
      ${d.related?.length ? `<section class="sr-part"><h3 class="sr-h">Fans also like</h3><div class="sr-row">${d.related.slice(0, 7).map((r) => `<div class="sr-card artist" data-arrel="${esc(r.name)}" tabindex="0" role="button"><div class="sr-pic">${r.picture ? `<img src="/api/spotify/img?u=${encodeURIComponent(r.picture)}" alt="" loading="lazy">` : icon('user')}</div><b>${esc(r.name)}</b><small>Artist</small></div>`).join('')}</div></section>` : ''}`;
    this.marks();
  },
  topIds() { return (this.top || []).map((x) => x.id || Stream.track({ ...x.t, image: x.t.thumb })); },
  afterDraw() { this.marks(); },
  async playRec(x, shuffle) {
    if (x.have) return P.playList(x.have.tracks, 0, shuffle);
    if (x.link) { const p = await WebPl.linkData(x); if (p) Stream.play(p.tracks, 0, shuffle); return; }
    const p = await WebPl.albumData({ id: x.id, yt: x.yt, title: x.title, artist: x.artist || this.name, cover: x.cover }); if (p) Stream.play(p.tracks, 0, shuffle);
  },
  click(e) {
    const pb = e.target.closest('[data-arplat]');
    if (pb) { const plat = pb.dataset.arplat; if (plat !== (S.source.plat || '')) Tabs.go({ source: { kind: 'artist', id: S.source.id, ...(plat ? { plat } : {}), ...(plat === 'sc' && S.source.url ? { url: S.source.url } : {}) } }, true); return; }
    const spl = e.target.closest('[data-arpl]'); if (spl) { const x = this.d?.playlists?.[+spl.dataset.arpl]; return x && WebPl.link(x); }
    const a = e.target.closest('[data-ar]')?.dataset.ar, name = S.source.id;
    const mine = S.source.plat ? [] : this.mine(name), ids = mine.flatMap((x) => x.tracks);
    if (a === 'play') return this.top?.length ? P.playList(this.topIds(), 0) : ids.length && P.playList(ids, 0);
    if (a === 'shuffle') return ids.length ? P.playList([...new Set([...ids, ...this.topIds()])], 0, true) : P.playList(this.topIds(), 0, true);
    if (a === 'get') { const miss = (this.top || []).filter((x) => !x.id); if (!miss.length) return toast.err('Their popular songs are all in your library'); miss.forEach((x, n) => setTimeout(() => Get.it({ kind: 'song', ...x.t, image: x.t.thumb }), n * 250)); e.target.closest('[data-ar]').disabled = true; return; }
    if (a === 'radio') { const t = this.top?.[0]?.t; return t ? Radio.open({ ...t, image: t.thumb }) : toast.err('Nothing to start a radio from'); }
    if (a === 'less') { this.showAll = !this.showAll; return this.draw(); }
    if (a === 'more') { const r = e.target.closest('[data-ar]').getBoundingClientRect(); return Menu.show(r.left, r.bottom + 4, [{ label: 'Find on Soulseek', act: () => slskFind(slWords(name)) }, Torr.has() ? { label: 'Search torrents', act: () => slskFind(slWords(name), 'torrents') } : null, { label: 'Show their albums in the library', act: () => this.local(name), disabled: !mine.length }, '-', { label: 'Copy name', act: () => copyText(name, 'Copied') }].filter(Boolean)); }
    const dc = e.target.closest('[data-ardisc]'); if (dc) { LS.set('arDisc', dc.dataset.ardisc); return this.draw(); }
    const tr = e.target.closest('[data-art]'); if (tr) return P.playList(this.topIds(), +tr.dataset.art);
    const rel = e.target.closest('[data-arrel]'); if (rel) return this.open(rel.dataset.arrel);
    const pl = e.target.closest('[data-arplay]'); if (pl) { e.stopPropagation(); return this.playRec(this.disc[+pl.dataset.arplay]); }
    const dl = e.target.closest('[data-ardl]'); if (dl) { e.stopPropagation(); dl.disabled = true; dl.classList.add('on'); const x = this.disc[+dl.dataset.ardl]; (this.asked ||= new Map()).set(norm(x.title), Date.now()); dl.closest('.sr-card')?.classList.add('getting'); setTimeout(() => this.marks(), 300); return Get.it({ kind: 'album', artist: x.artist || name, album: x.title, image: x.cover }); }
    const d = e.target.closest('[data-ard]'); if (!d) return;
    const x = this.disc[+d.dataset.ard];
    if (x.have) return Stage.show(x.have);
    if (x.link) return WebPl.link(x);
    WebPl.stage({ id: x.id, yt: x.yt, title: x.title, artist: x.artist || name, cover: x.cover });
  },
  menu(e) {
    const name = S.source.id;
    const tr = e.target.closest('[data-art]');
    if (tr) { e.preventDefault(); const x = this.top[+tr.dataset.art]; return x.id ? trackMenu([x.id], e.clientX, e.clientY) : Menu.show(e.clientX, e.clientY, Want.song({ ...x.t, image: x.t.thumb })); }
    const d = e.target.closest('[data-ard]'); if (!d) return; e.preventDefault();
    const x = this.disc[+d.dataset.ard];
    if (x.have) return albumMenu(x.have, e.clientX, e.clientY);
    Menu.show(e.clientX, e.clientY, [{ label: 'Open', act: () => WebPl.stage({ id: x.id, yt: x.yt, title: x.title, artist: x.artist || name, cover: x.cover }) }, { label: 'Play', act: () => this.playRec(x) }, '-', ...Want.album({ artist: name, album: x.title, image: x.cover })]);
  },
};

// =====================================================================
// SONGS AN ALBUM IS MISSING — the full tracklist (from Deezer's catalogue), the ones you don't have
// shown faded in the open album, ready to find
// =====================================================================
const Missing = {
  data: new Map(),
  /** (v30) An album's tracklist online (remembered once found; a miss is asked again next time), by its
      album artist when it has one. */
  async list(a) {
    const have = this.data.get(a.id); if (have?.tracks?.length) return have;
    const t0 = a.tracks.map((id) => S.tracks[id]).find(Boolean), who = t0?.album_artist || a.artist;
    const d = await api(`/api/release/tracks?artist=${encodeURIComponent(who)}&album=${encodeURIComponent(a.title)}`).catch(() => ({ tracks: [] }));
    if (d?.tracks?.length) this.data.set(a.id, d);
    return d || { tracks: [] };
  },
  async fill(a) {
    if (!a || a.remote || LS.get('showMissing', true) === false || Repair.ok(a)) return;
    const d = await this.list(a);
    if (Stage.album !== a || !d.tracks?.length) return;
    const list = $('.tracklist', Stage.info); if (!list || list.querySelector('.tl-row.missing')) return;
    const have = a.tracks.map((id) => S.tracks[id]).filter(Boolean);
    // a song counts as there when its title is the same song (written differently or not), or it sits
    // at the same place on the album with the same length; each of yours stands for one of theirs
    const free = new Set(have);
    const miss = d.tracks.filter((t) => {
      const hit = [...free].find((x) => sameSong(x.title, t.title)) || [...free].find((x) => t.no && x.track === t.no && (x.disc || 1) === (t.disc || 1) && t.ms && Math.abs(x.duration - t.ms / 1000) < 3);
      if (hit) { free.delete(hit); return false; }
      return true;
    });
    // a release with many more songs than yours (a deluxe edition, or the wrong match): leave it
    if (!miss.length || miss.length > Math.max(6, have.length * 1.5)) return;
    for (const t of miss) {
      const row = h('div', { class: 'tl-row missing', 'data-miss': '1', 'data-w': Stream.id({ artist: t.artist || a.artist, title: t.title }), 'data-no': String(t.no || 0), 'data-disc': String(t.disc || 1), tabindex: '0' });
      row.innerHTML = `<span class="n">${String(t.no || '').padStart(2, '0')} .</span><span class="tt"><span class="tt-name">${esc(t.title)}</span></span><span class="tl-get">${icon('dl')}</span><span class="d">${fmt((t.ms || 0) / 1000)}</span>`;
      row._miss = { artist: t.artist || a.artist, title: t.title, album: a.title, ms: t.ms, image: d.cover };
      // in its place by track number (and disc)
      const rows = [...list.querySelectorAll('.tl-row[data-t], .tl-row.missing')];
      const pos = (r) => { if (r.dataset.t) { const x = S.tracks[r.dataset.t]; return x ? [x.disc || 1, x.track || 0] : null; } return [+r.dataset.disc || 1, +r.dataset.no || 0]; };
      const after = rows.filter((r) => { const p = pos(r); return p && (p[0] < (t.disc || 1) || (p[0] === (t.disc || 1) && p[1] < (t.no || 0))); }).pop();
      if (after) after.after(row); else list.prepend(row);
    }
    const acts = $('.stage-actions', Stage.info);
    if (acts && !$('[data-act="findmiss"]', acts)) $('[data-act="more"]', acts)?.insertAdjacentHTML('beforebegin', '<button class="bubble warn-b" data-act="findmiss">Find missing</button>' + ($('[data-act="tagok"]', acts) ? '' : '<button class="bubble ghost" data-act="tagok">Issue resolved</button>'));
  },
};
addEventListener('click', (e) => {
  const r = e.target.closest('.tl-row.missing'); if (!r || !r._miss) return;
  if (e.target.closest('.tl-get')) return QuickGet.song(r._miss, { play: false });
  // the whole album in order, the songs you don't have streaming in their places
  const rows = [...r.parentElement.querySelectorAll('.tl-row[data-t], .tl-row.missing')];
  const ids = rows.map((x) => x.dataset.t || (x._miss && Stream.track(x._miss))).filter(Boolean);
  P.playList(ids, rows.indexOf(r));
});
addEventListener('contextmenu', (e) => { const r = e.target.closest('.tl-row.missing'); if (!r || !r._miss) return; e.preventDefault(); Menu.show(e.clientX, e.clientY, Want.song(r._miss)); });

