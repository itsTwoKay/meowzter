// =====================================================================
// STREAMING — a song you don't have plays anyway: it's fetched as a quick MP3 into a cache (not your
// library) when it's about to play, starting while it's still arriving, and the next one is fetched
// ahead. Streamed songs show in green. With the record button on, each one is also downloaded for
// keeps in good quality (the song, or its whole album) and playback moves over to it when it lands.
// =====================================================================
const Stream = {
  kept: new Set(), metas: new Map(),
  // (v33) a version is its own song (the salsa one doesn't share a slot with the original)
  id(m) { return 'w:' + hashNum(`${norm(firstArtist(m.artist))}|${recWords(m.title).join(' ')}`).toString(36); },
  /** A song as something the queue can hold: yours if you have it, else one that finds itself. */
  track(m) {
    const have = Have.song(m); if (have && !S.tracks[have]?.lazy) return have;
    const id = this.id(m);
    const prev = this.metas.get(id) || {};
    this.metas.set(id, { artist: m.artist, title: m.title, album: m.album || prev.album || '', ms: m.ms || prev.ms || 0, image: m.image || m.thumb || prev.image || '', src: m.src || prev.src || '', wid: (m.src ? m.id || m.wid : '') || prev.wid || '', url: m.url || prev.url || '', peer: m.peer || prev.peer || null });
    if (S.tracks[id]?.lazy) S.tracks[id].meta = this.metas.get(id);
    if (!S.tracks[id]) {
      const al = m.album || m.title;
      const aid = 'va:' + hashNum(`${norm(firstArtist(m.artist))}|${norm(slWords(al))}`).toString(36);
      if (!S.albumById.has(aid)) S.albumById.set(aid, { id: aid, title: al, artist: m.artist, tracks: [], has_art: true, remote: 'stream', art_v: 0, year: '' });
      const A = S.albumById.get(aid); if (!A.tracks.includes(id)) A.tracks.push(id);
      const img = m.image || m.thumb;
      if (!ArtNow.m.has(aid)) ArtNow.m.set(aid, img ? (img.startsWith('/') ? img : `/api/spotify/img?u=${encodeURIComponent(img)}`) : `/api/slsk/art?artist=${encodeURIComponent(firstArtist(m.artist))}&${m.album ? `album=${encodeURIComponent(m.album)}` : `song=${encodeURIComponent(m.title)}`}`);
      S.tracks[id] = { id, title: m.title, artist: m.artist, album: m.album || '', album_id: aid, duration: (m.ms || 0) / 1000, format: 'stream', live: true, lazy: true, meta: this.metas.get(id) };
    }
    return id;
  },
  ids(list) { return list.map((m) => this.track(m)); },
  /** Play a list of songs (any mix of yours and not), from song i. */
  play(list, i = 0, shuffle = false) { P.playList(this.ids(list), i, shuffle); },
  state(t) { return !t ? '' : t.url ? 'ready' : t.job ? 'find' : t.failed ? 'none' : 'wait'; },
  /** Find a copy of a song to stream (the quickest MP3 there is) and start it arriving. */
  resolve(t) {
    if (!(t?.lazy || t?.off) || t.url) return Promise.resolve(true);
    // (v38) one of yours on a drive that isn't here: found by its name, the same way
    if (t.off && !t.meta) t.meta = { artist: t.artist, title: t.title, album: t.album || '', ms: Math.round((t.duration || 0) * 1000) };
    if (t.failed && Date.now() - t.failed < 120000) return Promise.resolve(false);
    if (t.job) return t.job;
    t.job = (async () => {
      const m = t.meta;
      this.paint(t);
      // a friend's own file (in a shared playlist, or while listening along): sent by them as MP3
      if (m.peer?.fid && m.peer.tid && !t.again && (m.peer.fid === Buddies.me().id || Buddies.friend(m.peer.fid))) {
        Object.assign(t, { url: m.peer.fid === Buddies.me().id ? `/api/stream/${m.peer.tid}` : `/api/buddy/f/${m.peer.fid}/stream/${encodeURIComponent(m.peer.tid)}`, webSrc: 'friend', failed: 0 });
        return true;
      }
      // the quick way: YouTube Music (or SoundCloud / Bandcamp, if that's where the song is from)
      try {
        const d = await api('/api/web/play', { body: { src: m.src || '', id: m.wid || '', url: m.url || '', artist: m.artist, title: m.title, ms: m.ms || 0 } });
        Object.assign(t, { url: d.url, webKey: d.key, webSrc: d.src, webPage: d.page, failed: 0, loud: d.loudness ?? null });
        if (!t.duration && d.found?.ms) t.duration = d.found.ms / 1000;
        return true;
      } catch (e) { t.why = e.message || String(e); /* not there: Soulseek */ }
      // (v39) not found any way: remembered (with why) so it isn't asked for again and again
      if (!SlskTab.ready()) { const st = await api('/api/slsk/status').catch(() => null); if (st) SlskTab.status = st; if (!SlskTab.ready()) { t.failed = Date.now(); return false; } }
      if (!(await VpnGuard.ok())) { t.failed = Date.now(); return false; }
      let c = null;
      try { c = await SlAuto.find({ kind: 'song', artist: m.artist, title: m.title, album: m.album, ms: m.ms }, { fmt: 'mp3', qual: 'any', settle: true, fast: true }); } catch {}
      if (!c?.best) { t.failed = Date.now(); return false; }
      const f = c.best.files[0];
      await api('/api/slsk/download', { body: { user: c.best.r.user, files: [{ filename: f.filename, size: f.size }], cache: true } });
      Object.assign(t, { url: `/api/slsk/live?user=${encodeURIComponent(c.best.r.user)}&file=${encodeURIComponent(f.filename)}&size=${f.size}`, duration: f.length || t.duration, liveSrc: { r: c.best.r, f }, failed: 0 });
      return true;
    })().catch((e) => { t.why = e?.message || t.why; t.failed = Date.now(); return false; }).finally(() => { t.job = null; this.paint(t); });
    this.paint(t);
    return t.job;
  },
  /** The song after this one is found while this one plays. */
  ahead() {
    for (const k of [P.idx + 1, P.idx + 2]) { const t = S.tracks[P.queue[k]]; if ((t?.lazy || t?.off) && !t.url) this.resolve(t); }
  },
  findAhead(list) {
    const want = list.filter((t) => t?.title && !this.asked?.has(norm(`${t.artist}|${t.title}`)));
    if (!want.length) return;
    this.asked ||= new Set(); want.forEach((t) => this.asked.add(norm(`${t.artist}|${t.title}`)));
    api('/api/web/find', { body: want.map((t) => ({ artist: t.artist, title: t.title, ms: t.ms || 0 })) }).catch(() => {});
  },
  /** Pointing at a song you don't have starts finding it, so the click plays at once. */
  warm(id) { const t = S.tracks[id]; if (t?.lazy && !t.url && !t.job) this.resolve(t); },
  /** A streamed song started: with the record button on, keep it. */
  started() {},
  keep(t, what = 'song') {
    const m = t?.meta || t; if (!m) return;
    const key = `${what}|${t.id || this.id(m)}`; if (this.kept.has(key)) return; this.kept.add(key);
    Get.it(what === 'album' ? { kind: 'album', artist: m.artist, album: m.album, image: m.image } : { kind: 'song', artist: m.artist, title: m.title, album: m.album, ms: m.ms, t });
  },
  /** Rows showing a song you don't have: green while it streams, a pulse while it's being found. */
  paint(t) {
    const st = this.state(t);
    for (const el of document.querySelectorAll(`[data-w="${CSS.escape(t.id)}"]`)) {
      el.classList.toggle('streamed', st === 'ready'); el.classList.toggle('finding', st === 'find');
    }
    // (v38) a missing song of yours: its rows and its album show the green cloud while it streams
    if (t.off) {
      for (const el of document.querySelectorAll(`[data-t="${CSS.escape(t.id)}"], .song[data-tid="${CSS.escape(t.id)}"]`)) { el.classList.toggle('streamed', st === 'ready'); el.classList.toggle('finding', st === 'find'); }
      OffDrive.album(t.album_id);
    }
    if (P.current() === t) { $('#npTech').textContent = ''; Spin.sync(); }
  },
  /** The queue survives a restart: songs you don't have are remembered by name. */
  save() { const m = {}; for (const id of P.queue) if (id.startsWith('w:') && this.metas.has(id)) m[id] = this.metas.get(id); LS.set('qmeta', m); },
  restore() { const m = LS.get('qmeta', {}) || {}; for (const [id, meta] of Object.entries(m)) if (!S.tracks[id]) { const nid = this.track(meta); if (nid !== id) P.queue = P.queue.map((x) => (x === id ? nid : x)); } },
};
/* (v38) Songs and albums on a drive that isn't plugged in: shown as they are (not faded), with a
   small file mark; once one of them streams, the mark is a green cloud. */
const OffDrive = {
  streaming(aid) { const a = S.albumById.get(aid); return !!a?.tracks?.some((id) => { const t = S.tracks[id]; return t?.off && t.url; }); },
  album(aid) { const on = this.streaming(aid); for (const el of document.querySelectorAll(`.tile[data-a="${CSS.escape(aid)}"]`)) el.classList.toggle('streaming', on); },
  /** (v39) a song's file went missing while Meowzter was open (its drive pulled out): its album now
      streams like the rest of that drive, until the library notices the drive is back */
  gone(t) {
    const a = S.albumById.get(t.album_id);
    for (const id of a?.tracks || [t.id]) { const x = S.tracks[id]; if (x && !x.lazy) x.off = true; }
    if (a) { a.off = true; for (const el of document.querySelectorAll(`.tile[data-a="${CSS.escape(a.id)}"]`)) el.classList.add('off'); }
    api('/api/rescan', { method: 'POST' }).catch(() => {});
  },
  mark(t) { return t?.off ? `<i class="miss-mark${t.url ? ' on' : ''}" aria-label="${t.url ? 'Streaming' : 'Not on this computer'}">${icon(t.url ? 'cloud' : 'file')}</i>` : ''; },
};
{
  let wt = 0, last = null;
  document.addEventListener('mouseover', (e) => {
    const r = e.target.closest?.('[data-w]'); if (r === last) return; last = r; clearTimeout(wt);
    if (r) wt = setTimeout(() => Stream.warm(r.dataset.w), 220);
  }, { passive: true });
}
/* GETTING IT, NO QUESTIONS — the download buttons. Soulseek in the format you prefer when it's set up
   and has it; otherwise the copy that streams (YouTube Music, SoundCloud, Bandcamp) goes into your
   library, tagged. Albums are fetched song by song the same way. */
const Get = {
  web: new Map(),
  key(m) { return `${norm(firstArtist(m.artist))}|${norm(slWords(m.title || ''))}`; },
  it(w) {
    if (w.kind === 'album') {
      const fb = () => this.albumWeb(w);
      return QuickGet.album({ artist: w.artist, album: w.album, image: w.image }, { play: false, quiet: true, prefs: QuickGet.prefs(), fallback: fb });
    }
    const fb = () => this.songWeb(w);
    return QuickGet.song({ artist: w.artist, title: w.title, album: w.album, ms: w.ms }, { play: false, quiet: true, prefs: QuickGet.prefs(), fallback: fb });
  },
  async songWeb(w) {
    const k = this.key(w); if (this.web.has(k)) return;
    this.web.set(k, { pct: -1, title: w.title }); DlMark.soon();
    try {
      const t = w.t;
      const d = t?.webKey ? { key: t.webKey } : await api('/api/web/play', { body: { artist: w.artist, title: w.title, ms: w.ms || 0, src: t?.meta?.src || '', id: t?.meta?.wid || '', url: t?.meta?.url || '' } });
      const r = await api('/api/web/keep', { body: { key: d.key, artist: w.artist, title: w.title, album: w.album || '' } });
      Hist.add('dl', w.title, `${w.artist} · streamed copy`);
      if (r?.path) ArtFill.paths([r.path]); else this.rescan(); // (v33) its cover inside it
    } catch (e) { Hist.add('fail', `Couldn’t get “${w.title}”`, e.message); }
    this.web.delete(k); DlMark.soon();
  },
  /** One library refresh for a run of downloads, not one per song (each refresh redraws a lot). */
  rescan() { clearTimeout(this.rt); this.rt = setTimeout(async () => { await api('/api/rescan', { method: 'POST' }).catch(() => {}); setTimeout(pollScan, 1200); }, 2500); },
  async albumWeb(w) {
    const p = await WebPl.albumData({ title: w.album, artist: w.artist, cover: w.image });
    if (!p) return Hist.add('fail', `Couldn’t find ${w.album}`, w.artist);
    WebDl.album(p);
  },
  /** Song or album? The download buttons ask with a small menu (no window). */
  menu(x, y, m, opts = {}) {
    Menu.show(x, y, [
      { label: 'Download the song', act: () => this.it({ kind: 'song', ...m }) },
      m.album ? { label: 'Download the album', act: () => this.it({ kind: 'album', artist: m.artist, album: m.album, image: m.image }) } : null,
    ], opts);
  },
};
/* An album saved from the stream: three songs at a time, kept aside until every song is in and then
   put in the library together (so it never shows up half there). × stops it; "Keep what came" puts the
   finished songs in the library as they are. */
/* Albums from the streaming sources are downloaded by the server (so closing the window doesn't stop
   them): three songs at a time into a holding folder, into the library once all are in. */
const WebDl = {
  jobs: [], seen: new Map(),
  async album(p) {
    if (this.jobs.some((j) => j.album === p.name && j.state === 'active')) return;
    await api('/api/web/albums', { body: { album: p.name, artist: p.owner || '', cover: p.image || '', tracks: p.tracks.map((t, i) => ({ artist: t.artist, title: t.title, ms: t.ms || 0, src: t.src || '', id: t.id || '', url: t.url || '', no: t.no || i + 1 })) } }).catch((e) => toast.err(e.message));
    Downloads.poll();
  },
  ingest(list) {
    this.jobs = list || [];
    for (const j of this.jobs) {
      const was = this.seen.get(j.id);
      if (was && was !== j.state && j.state === 'done') { Get.rescan(); Hist.add('dl', j.album, `${j.done} of ${j.total} songs · streamed copies`); }
      this.seen.set(j.id, j.state);
    }
  },
  rowsHtml() {
    return this.jobs.filter((j) => j.state !== 'cancelled').map((j) => Downloads.row({ id: 'web:' + j.id, icon: 'cloud', title: j.album, sub: `${j.artist || ''} · streamed copies`, pct: (j.done / Math.max(1, j.total)) * 100,
      state: j.state === 'active' ? 'active' : j.state === 'held' ? 'failed' : 'done',
      what: j.state === 'done' ? 'Done — in your library' : j.state === 'held' ? `${j.failed.length} song${j.failed.length === 1 ? '' : 's'} didn't come` : `${j.done} of ${j.total}`,
      held: j.state !== 'done' && j.done ? { got: j.done, waiting: j.state === 'active' } : null })).join('');
  },
};
/* One download queue: everything — Soulseek, yt-dlp, torrents, streamed albums — is asked for in one
   request and drawn by one list; × and *Keep* go through one call whatever the source. */
const Downloads = {
  timer: 0,
  async poll() {
    clearTimeout(this.timer);
    let d;
    try { d = await api('/api/downloads'); } catch (e) { SlskDl.err = e.message; SlskDl.render(); this.timer = setTimeout(() => this.poll(), 15000); return; }
    if (d.slsk?.groups) SlskDl.ingest(d.slsk); else SlskDl.err = SlskTab.status?.configured ? d.slsk?.error || '' : '';
    Ytdl.ingest(d.ytdl || []);
    Torr.ingest(d.torrents || {});
    WebDl.ingest(d.web || []);
    SlskDl.render(); ArtistPage.marks();
    const busy = SlskDl.groups.some((g) => g.state === 'active' || g.state === 'queued') || Ytdl.jobs.some((j) => j.state === 'active') || Torr.list.some((t) => t.state !== 'done') || WebDl.jobs.some((j) => j.state === 'active');
    this.timer = setTimeout(() => this.poll(), busy ? (SlskTab.on ? 1200 : 2500) : SlskTab.on ? 5000 : 30000);
  },
  async act(id, act) {
    await api('/api/downloads/act', { body: { id, act } }).catch((e) => toast.err(e.message));
    this.poll();
  },
  /** The one row every download is drawn with. */
  row(j) {
    return `<div class="dl-g ${j.cls || ''} ${j.state}" data-job="${esc(j.id)}" ${j.attrs || ''}><div class="dl-top"><b>${icon(j.icon)} ${esc(j.title)}</b><button class="icon-btn dl-x" ${j.x || `data-jobx="${esc(j.id)}"`} aria-label="Stop and remove">${icon('x')}</button></div>
      <div class="dl-sub">${j.sub}</div><div class="dl-bar"><i style="width:${(j.pct || 0).toFixed(1)}%"></i></div>
      <div class="dl-state">${j.what}${j.extra || ''}</div>
      ${j.held ? `<div class="dl-held">${j.held.waiting ? 'Goes in your library when every song is in' : 'Not in your library until the rest come'} · <button class="linkish" data-jobkeep="${esc(j.id)}">Keep the ${j.held.got} that came</button></div>` : ''}</div>`;
  },
};
/* A song that's downloading (or having its tags written) shows a ring where its length is; when it
   lands it's an ordinary song in your library. */
const DlMark = {
  t: 0,
  soon() { if (!this.t) this.t = requestAnimationFrame(() => { this.t = 0; this.paint(); }); },
  state() {
    const songs = new Map(), albums = new Map(), ids = new Set();
    for (const j of QuickGet.jobs) {
      if (j.st === 'done' || j.st === 'fail') continue;
      const pct = j.st === 'get' || j.st === 'landing' ? Math.max(3, j.pct || 0) : -1;
      if (j.kind === 'album') albums.set(`${norm(firstArtist(j.w.artist))}|${norm(slWords(j.w.album || ''))}`, pct);
      else songs.set(Get.key(j.w), pct);
    }
    for (const [k, v] of Get.web) songs.set(k, v.pct);
    for (const x of Jobs.items || []) if (x.state === 'writing' || x.state === 'queued') ids.add(x.track_id || x.track);
    return { songs, albums, ids };
  },
  paint() {
    const st = this.state(), any = st.songs.size || st.albums.size || st.ids.size;
    if (!any && !this.shown) { DlNow.sync(); return; }
    this.shown = !!any;
    const rows = $$('.art-row[data-w], .art-row[data-tid], .tl-row[data-t], .tl-row[data-w], .q-item[data-q]');
    for (const r of rows) {
      const id = r.dataset.t || r.dataset.tid || r.dataset.w || P.queue[+r.dataset.q];
      const t = S.tracks[id] || (r._miss ? r._miss : null);
      let pct = null;
      if (t && any) {
        if (st.ids.has(id)) pct = -1;
        else {
          const m = t.meta || t;
          const sk = Get.key(m), ak = `${norm(firstArtist(m.artist || ''))}|${norm(slWords(m.album || ''))}`;
          if (st.songs.has(sk)) pct = st.songs.get(sk); else if (m.album && st.albums.has(ak)) pct = st.albums.get(ak);
        }
      }
      const cell = r.querySelector(':scope > .d, :scope > .t'); if (!cell) continue;
      let ring = cell.querySelector('.ring');
      if (pct == null) { if (ring) { ring.remove(); r.classList.remove('dl-busy'); } continue; }
      r.classList.add('dl-busy');
      if (!ring) { cell.insertAdjacentHTML('beforeend', Ring.html); ring = cell.querySelector('.ring'); }
      ring.classList.toggle('spin', pct < 0); ring.style.setProperty('--p', (pct < 0 ? 25 : pct).toFixed(1));
    }
    DlNow.sync();
    clearTimeout(this.iv); if (any) this.iv = setTimeout(() => this.paint(), 1200);
  },
};
/* The download button in the player bar: gets what's playing (the song, or its album — right-click
   to choose which), no questions; a ring shows it coming, a tick that it's yours. */
const DlNow = {
  what: LS.get('dlNowWhat', 'song'),
  sync() {
    const b = $('#dlNowBtn'), t = P.current(); if (!b) return;
    const have = !!t && !t.live;
    const m = t?.meta || t;
    const st = !t || have ? null : DlMark.state();
    const k = m && Get.key(m), ak = m && `${norm(firstArtist(m.artist || ''))}|${norm(slWords(m.album || ''))}`;
    const pct = st ? (st.songs.has(k) ? st.songs.get(k) : st.albums.has(ak) ? st.albums.get(ak) : null) : null;
    b.disabled = !t; b.classList.toggle('have', have); b.classList.toggle('busy', pct != null); b.classList.toggle('spin', pct != null && pct < 0);
    b.style.setProperty('--p', pct == null || pct < 0 ? 25 : pct);
    b.setAttribute('aria-label', have ? 'In your library' : this.what === 'album' ? 'Download this album' : 'Download this song');
  },
  go(what = this.what) {
    const t = P.current(); if (!t || !t.live) return;
    const m = t.meta || t;
    Get.it(what === 'album' && m.album ? { kind: 'album', artist: m.artist, album: m.album, image: m.image } : { kind: 'song', artist: m.artist, title: m.title, album: m.album, ms: m.ms, t });
    setTimeout(() => this.sync(), 50);
  },
};
$('#dlNowBtn').onclick = () => DlNow.go();
$('#dlNowBtn').oncontextmenu = (e) => {
  e.preventDefault(); e.stopPropagation();
  const r = $('#dlNowBtn').getBoundingClientRect(), set = (w) => { DlNow.what = w; LS.set('dlNowWhat', w); DlNow.sync(); };
  Menu.show(r.left, r.top - 8, [
    { label: 'Download song', act: () => { set('song'); DlNow.go('song'); } },
    { label: 'Download album', act: () => { set('album'); DlNow.go('album'); }, disabled: !(P.current()?.meta || P.current())?.album },
  ], { above: true });
};
/* The song in the player bar: its artist opens their page (in a new tab), its album the album; the
   right-click menu has everything the album view has (and, for a streamed song, every way to get it). */
$('#npBtn').addEventListener('click', (e) => {
  const al = e.target.closest('[data-np-album]'); if (!al) return;
  e.preventDefault(); e.stopPropagation();
  const t = P.current(); if (t) goAlbum(t, true);
}, true);
/** A song's album: yours opens; one you don't have opens as a list of songs to stream. */
function goAlbum(t, newTab) {
  if (!t) return;
  const a = S.albumById.get(t.album_id);
  if (a && !a.remote && !a.ghost && a.tracks?.length) return Stage.show(a, $(`.tile[data-a="${CSS.escape(a.id)}"]`));
  const m = t.meta || t, al = m.album || a?.title;
  if (!al) return toast.err('This song doesn’t say what album it’s from');
  WebPl.stage({ title: al, artist: firstArtist(m.artist || a?.artist || ''), cover: m.image });
}
$('#npBtn').addEventListener('contextmenu', (e) => {
  e.preventDefault(); e.stopPropagation();
  const t = P.current(); if (!t) return;
  if (t.live) {
    const m = t.meta || t;
    return Menu.show(e.clientX, e.clientY - 8, [...Want.song({ artist: m.artist, title: m.title, album: m.album, ms: m.ms, image: m.image, play: () => P.play() })].filter((x) => x.label !== 'Play'), { above: true });
  }
  trackMenu([t.id], e.clientX, e.clientY - 8, { above: true });
});
/* SONG RADIO — fifty songs that go with one song, as a playlist in a tab of its own, queued behind
   anything you've queued (and cleared away when you play something else). */
