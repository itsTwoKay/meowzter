// =====================================================================
// PLAYER
// =====================================================================
const FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const EQ_PRESETS = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Bass boost': [7, 6, 4.5, 2, 0, 0, 0, 0, 0, 0],
  'Treble boost': [0, 0, 0, 0, 0, 1, 2.5, 4, 5.5, 6.5],
  Vocal: [-2, -2, -1, 1, 3.5, 4, 3, 1.5, 0, -1],
  Rock: [5, 3.5, 2, -1, -2, -1, 1.5, 3, 4, 4.5],
  Electronic: [6, 5, 1.5, 0, -2, 1.5, 1, 2, 5, 6],
  'Hip-hop': [6, 5, 2.5, 3, -1, -1, 1, 0, 2, 3],
  Acoustic: [4, 3.5, 2.5, 1, 2, 2, 3, 3.5, 3, 1.5],
  Loudness: [6, 4, 0, 0, -2, 0, -1, -4, 4, 2],
  'Y2K club': [8, 6, 2, 0, -3, -2, 0, 3, 6, 8],
};
const P = {
  audio: $('#audio'), els: [$('#audio'), $('#audio2')], gains: new Map(), queue: LS.get('queue', []), idx: LS.get('qidx', -1), unshuffled: null,
  shuffle: LS.get('shuffle', false), repeat: LS.get('repeat', 'off'), counted: false, ctx: null, eq: LS.get('eq', { on: true, pre: 0, gains: EQ_PRESETS.Flat.slice(), preset: 'Flat' }),
  current() { const id = this.queue[this.idx]; return id ? S.tracks[id] : null; },
  ensureCtx() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const pre = ctx.createGain();
      // two players share one chain, each with its own fader: that's how one song hands over to the next
      for (const el of this.els) { const s = ctx.createMediaElementSource(el), g = ctx.createGain(), n = ctx.createGain(); s.connect(g); g.connect(n); n.connect(pre); this.gains.set(el, g); Norm.nodes.set(el, n); }
      const filters = FREQS.map((f, i) => { const b = ctx.createBiquadFilter(); b.type = i === 0 ? 'lowshelf' : i === FREQS.length - 1 ? 'highshelf' : 'peaking'; b.frequency.value = f; b.Q.value = 1.1; return b; });
      const an = ctx.createAnalyser(); an.fftSize = 2048; an.smoothingTimeConstant = 0.78;
      let node = pre; for (const f of filters) { node.connect(f); node = f; } node.connect(an); an.connect(ctx.destination);
      Object.assign(this, { ctx, pre, filters, analyser: an });
      this.applyEq();
      for (const el of this.els) Norm.apply(el, el === this.audio ? this.current() : S.tracks[Gapless.next?.id]);
    } catch (e) { console.warn('Web Audio unavailable', e); }
  },
  applyEq() {
    if (!this.ctx) return;
    const on = this.eq.on;
    this.filters.forEach((f, i) => f.gain.setTargetAtTime(on ? this.eq.gains[i] : 0, this.ctx.currentTime, 0.02));
    this.pre.gain.setTargetAtTime(Math.pow(10, (on ? this.eq.pre : 0) / 20), this.ctx.currentTime, 0.02);
    LS.set('eq', this.eq);
  },
  playList(ids, start = 0, shuffle = false) {
    ids = ids.filter((id) => S.tracks[id]); if (!ids.length) return;
    // Shuffle on the list that's already playing: what's queued is shuffled, the song carries on
    if (shuffle) {
      const cur = this.current()?.id;
      if (cur && ids.includes(cur)) {
        const inQ = new Set(this.queue), hit = ids.reduce((n, x) => n + inQ.has(x), 0);
        if (hit >= ids.length * 0.6) { this.ctxArt = this.ctxArt || this.ctxNext; this.ctxNext = null; this.setShuffle(true); this.saveQ(); Drawers.renderQueue(); return; }
      }
    }
    if (Buddies.along && !Buddies.driving) Buddies.leave();
    // the cover a streamed album's songs show in the player (even the ones you have)
    this.ctxArt = this.ctxNext || null; this.ctxNext = null;
    if (shuffle) { this.unshuffled = ids.slice(); ids = SmartShuffle.order(ids.slice()); start = 0; this.setShuffle(true, true); }
    else if (this.shuffle) { this.unshuffled = ids.slice(); const first = ids[start]; const rest = ids.filter((_, i) => i !== start); SmartShuffle.order(rest); ids = [first, ...rest]; start = 0; }
    else this.unshuffled = null;
    this.queue = ids; this.setSoft(-1); this.load(start, true);
  },
  /* A radio sits at the end of the queue with "soft" priority: songs you queue go in front of it, and
     playing an album (or anything else) clears it away, as Spotify does. */
  soft: LS.get('qsoft', -1), softName: LS.get('qsoftName', ''),
  setSoft(at, name = this.softName) { this.soft = at; this.softName = at < 0 ? '' : name; LS.set('qsoft', this.soft); LS.set('qsoftName', this.softName); },
  playNow(id) { this.queue.splice(this.idx + 1, 0, id); if (this.soft >= 0 && this.idx + 1 <= this.soft) this.soft++; this.load(this.idx + 1, true); },
  playNext(ids) { if (!this.queue.length) return this.playList(ids, 0); this.queue.splice(this.idx + 1, 0, ...ids); if (this.soft >= 0 && this.idx + 1 <= this.soft) this.setSoft(this.soft + ids.length); this.saveQ(); Drawers.renderQueue(); toast(`Playing next: ${ids.length === 1 ? S.tracks[ids[0]].title : ids.length + ' songs'}`); },
  enqueue(ids) {
    const empty = !this.queue.length;
    if (this.soft >= 0 && this.soft > this.idx) { this.queue.splice(this.soft, 0, ...ids); this.setSoft(this.soft + ids.length); }
    else this.queue.push(...ids);
    if (empty) this.load(0, true); this.saveQ(); Drawers.renderQueue();
  },
  /** A radio's songs, after whatever's queued — replacing any radio that was there. */
  enqueueSoft(ids, name) {
    if (this.soft >= 0) this.queue.splice(Math.max(this.soft, this.idx + 1));
    const empty = !this.current();
    if (empty) { this.queue = ids.slice(); this.setSoft(0, name); this.load(0, true); }
    else { const at = this.queue.length; this.queue.push(...ids); this.setSoft(at, name); }
    this.saveQ(); Drawers.renderQueue();
  },
  load(i, autoplay) {
    if (i < 0 || i >= this.queue.length) return;
    // (v38) a song on a drive that isn't plugged in isn't passed over any more: it streams instead
    // (found by its name, like a song you don't have), with a green cloud while it does
    const nx = Gapless.next;
    if (nx && nx.ready && nx.id === this.queue[i]) { // already loaded on the other player: switch instantly
      this.idx = i; this.counted = false; Gapless.swapNow(nx, autoplay);
      this.saveQ(); this.onTrack(); return;
    }
    Gapless.cancel();
    this.idx = i; this.counted = false;
    const t = this.current(); if (!t) return;
    const el = this.audio, tok = this.loadTok = {};
    if ((t.lazy || t.off) && !t.url) {
      // brought back at start-up, not asked to play: shown as it is, found when you press play
      if (!autoplay && !this.booted) { this.waiting = null; el.pause(); el.removeAttribute('src'); this.saveQ(); this.onTrack(); Spin.sync(); return; }
      // what's playing carries on until this one has arrived — no silence while it's found
      if (el.paused || el.ended) { el.pause(); el.removeAttribute('src'); }
      this.waiting = tok; this.waitPlay = autoplay;
      this.saveQ(); this.onTrack(); Spin.sync();
      Stream.resolve(t).then((ok) => {
        if (this.loadTok !== tok) return;
        const go = this.waitPlay; this.waiting = null;
        if (ok) return this.load(i, go);
        Spin.sync();
        Hist.add('fail', `Couldn’t stream “${t.title}”`, t.why || t.artist);
        if (Fails.note(t)) return;
        if (this.queue.slice(i + 1).some((id) => !S.tracks[id]?.failed)) this.load(i + 1, go);
      });
      return;
    }
    this.waiting = null;
    el.src = srcOf(t);
    this.gainTo(el, 1); Norm.apply(el, t);
    const go = () => { if (this.loadTok === tok && autoplay) this.play(); };
    // MP3s: skip the silence at the start (measured, takes a few ms) before the first sound
    if (Gapless.wants(t)) Promise.race([Gapless.probe(t), new Promise((r) => setTimeout(r, 350))]).then((inf) => { if (this.loadTok !== tok) return; if (inf?.lead) el.currentTime = inf.lead; go(); });
    else go();
    this.saveQ(); this.onTrack();
  },
  /** Set one player's fader right away (cancelling any fade in progress). */
  gainTo(el, v) { const g = this.gains.get(el); if (!g || !this.ctx) return; g.gain.cancelScheduledValues(0); g.gain.setValueAtTime(v, this.ctx.currentTime); },
  play() {
    if (!this.current()) { if (S.list[0]) this.playList(S.list[0].tracks, 0); return; }
    this.ensureCtx();
    this.audio.play().catch((e) => { if (e.name !== 'AbortError') toast(`Can't play this file: ${e.message}`); });
  },
  pause() { this.audio.pause(); },
  toggle() {
    // still finding a streamed song: the button still pauses / resumes (whatever's audible, and what comes)
    if (this.waiting) { this.waitPlay = !this.waitPlay; if (this.waitPlay) { if (this.audio.getAttribute('src')) this.audio.play().catch(() => {}); } else this.audio.pause(); Spin.sync(); return; }
    const t = this.current();
    if ((t?.lazy || t?.off) && !t.url && !this.audio.getAttribute('src')) { this.booted = true; return this.load(this.idx, true); }
    if (this.audio.paused) this.play(); else this.pause();
  },
  next(user) {
    if (user && !this.counted && this.audio.currentTime > 2 && this.current()) api(`/api/skipped/${this.current().id}`, { method: 'POST' }).catch(() => {});
    if (this.sleepMode === 'track') return this.sleepNow();
    let n = this.idx + 1;
    if (n >= this.queue.length) { if (this.repeat === 'all' || user) n = 0; else if (Autoplay.on && !this.sleepMode && !Fails.n && this.current()) { Autoplay.go(true); return; } else { this.pause(); this.audio.currentTime = 0; return; } }
    const curAlbum = this.current()?.album_id;
    if (this.sleepMode === 'album' && S.tracks[this.queue[n]]?.album_id !== curAlbum) return this.sleepNow();
    this.load(n, true);
  },
  prev() { if (this.audio.currentTime > 3) this.audio.currentTime = Gapless.leadOf(this.current()); else this.load(Math.max(0, this.idx - 1), true); },
  seek(sec) { if (isFinite(this.audio.duration)) this.audio.currentTime = clamp(sec, 0, this.audio.duration); },
  /** Shuffle on: everything after the playing song is shuffled (what's played stays put and nothing restarts).
      Shuffle off: the songs still to come go back into their original order. */
  setShuffle(on, silentReorder) {
    this.shuffle = on; LS.set('shuffle', on);
    $('#shuffleBtn').setAttribute('aria-pressed', on);
    if (silentReorder) return;
    const head = this.queue.slice(0, this.idx + 1), rest = this.queue.slice(this.idx + 1);
    if (on) {
      if (!this.unshuffled) this.unshuffled = this.queue.slice();
      this.queue = head.concat(SmartShuffle.order(rest));
    } else if (this.unshuffled) {
      const left = new Map();
      for (const id of rest) left.set(id, (left.get(id) || 0) + 1);
      const take = (id) => { const n = left.get(id); if (!n) return false; if (n > 1) left.set(id, n - 1); else left.delete(id); return true; };
      const cur = this.queue[this.idx], at = this.unshuffled.indexOf(cur);
      const order = at >= 0 ? this.unshuffled.slice(at + 1).concat(this.unshuffled.slice(0, at)) : this.unshuffled;
      const back = order.filter(take);
      for (const id of rest) if (take(id)) back.push(id); // songs queued while shuffled keep their place at the end
      this.queue = head.concat(back);
      this.unshuffled = null;
    }
    this.saveQ(); Drawers.renderQueue();
  },
  /** (v29) The queue's shuffle button: what's still to come, in a new order; the song playing carries on. */
  shuffleUpcoming() {
    const head = this.queue.slice(0, this.idx + 1), rest = this.queue.slice(this.idx + 1);
    if (rest.length < 2) return;
    this.queue = head.concat(SmartShuffle.order(rest));
    if (this.soft >= 0) this.setSoft(-1); // radio songs are mixed in with the rest now
    this.saveQ(); Q.render();
  },
  cycleRepeat() {
    this.repeat = { off: 'all', all: 'one', one: 'off' }[this.repeat]; LS.set('repeat', this.repeat);
    this.syncRepeat(); toast(`Repeat: ${{ off: 'off', all: 'whole queue', one: 'this song' }[this.repeat]}`);
  },
  syncRepeat() { const b = $('#repeatBtn'); b.setAttribute('aria-pressed', this.repeat !== 'off'); b.title = `Repeat: ${this.repeat}`; $('#repBadge').textContent = this.repeat === 'one' ? '1' : ''; },
  saveQ() {
    // writing the queue (and every streamed song's details) to storage is slow with a long queue:
    // done once things settle, not on every click
    clearTimeout(this.saveT);
    this.saveT = setTimeout(() => { LS.set('queue', this.queue.slice(0, 5000)); LS.set('qidx', this.idx); Stream.save(); }, 600);
    Remote.soon();
    if (S.source.kind === 'nowplaying' && $('#songsBody')) renderMain();
    const c = $('.nav-item[data-src="nowplaying"] .count'); if (c) c.textContent = this.queue.length;
  },
  sleepNow() { this.pause(); this.sleepMode = null; clearTimeout(this.sleepT); toast('Sleep timer: goodnight ✦'); },
  setSleep(mode) {
    clearTimeout(this.sleepT); this.sleepMode = null;
    if (mode === 'off') return toast('Sleep timer off');
    if (typeof mode === 'number') { this.sleepT = setTimeout(() => this.sleepNow(), mode * 60000); toast(`Stopping in ${mode} minutes`); }
    else { this.sleepMode = mode; toast(mode === 'track' ? 'Stopping after this song' : 'Stopping after this album'); }
  },
  onTrack() {
    const t = this.current(); const a = t && S.albumById.get(t.album_id);
    if (t !== this.logged) { this.logged = t; PlayLog.start(t); if (DeleteLater.ids.size) setTimeout(() => DeleteLater.check(), 1500); }
    $('#npTitle').innerHTML = `<span class="mq">${esc(t ? t.title : 'Nothing playing')}</span>`;
    $('#npArtist').innerHTML = `<span class="mq">${t ? `${artistLinks(t.artist)}${t.album ? ` — <a class="al-link" data-np-album>${esc(t.album)}</a>` : ''}` : ''}</span>`;
    DlNow.sync();
    $('#dock').classList.toggle('streaming', !!t?.live);
    idle(() => Marquee.fit());
    DockArt.set(t, a);
    $('#npTech').textContent = t ? techLine(t) : '';
    if ('mediaSession' in navigator && t) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist, album: t.album, artwork: a && a.has_art ? [{ src: location.origin + coverUrl(a), sizes: '512x512' }] : [] });
    }
    this.onPlayState();
    Motion.swap($('.np-text'));
    // the heavier things (queue, colours, lyrics, the open album) wait until you stop skipping:
    // clicking through songs quickly stays quick, and only the one you land on is drawn
    clearTimeout(this.settleT);
    this.settleT = setTimeout(() => {
      const t = this.current(), a = t && S.albumById.get(t.album_id);
      Q.render({ ifChanged: true }); Viz.setTrack(t, a);
      Tint.apply(); Fsl.track(t, a);
      Stream.ahead(); if (t?.live && !t.lazy || t?.url) Stream.started(t);
      Buddies.soon();
      if (Stage.open && Stage.lyrics) { if (a && Stage.album !== a) Stage.switchTo(a, 1); }
      if (Lyr.active()) Lyr.load(t);
      Remote.soon();
    }, this.lastTrackAt && performance.now() - this.lastTrackAt < 400 ? 140 : 0);
    this.lastTrackAt = performance.now();
  },
  onPlayState() {
    const t = this.current();
    Spin.sync();
    document.title = t ? `${this.audio.paused ? '' : '▶ '}${t.title} — ${t.artist}` : 'Meowzter';
    document.body.classList.toggle('playing', !!t && !this.audio.paused);
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = t ? (this.audio.paused ? 'paused' : 'playing') : 'none';
    Stage.syncPlaying(); syncTiles(); if ($('#songsBody')) drawSongRows(true); Buddies.soon();
    const cid = t?.id; for (const el of $$('#main .art-row[data-tid], #main .art-row[data-w]')) el.classList.toggle('now', (el.dataset.tid || el.dataset.w) === cid);
    Ring.sync();
    Q.render({ ifChanged: true });
  },
};
/* Evening out loudness: every album (or every song) played at the same loudness — ReplayGain tags
   where the files have them, otherwise measured once by the server. On for all albums in Settings, and
   on or off for any one album from its menu. */
const Norm = {
  nodes: new Map(), data: new Map(),
  mode() { return LS.get('normMode', 'off'); },
  of(albumId) { return (LS.get('normAlbums', {}) || {})[albumId] || ''; },
  setAlbum(albumId, v) { const m = { ...(LS.get('normAlbums', {}) || {}) }; if (v) m[albumId] = v; else delete m[albumId]; LS.set('normAlbums', m); this.reapply(); },
  setMode(v) { LS.set('normMode', v); this.reapply(); },
  /** off | album | track, for this song */
  modeFor(t) {
    if (!t || t.live || !S.albumById.get(t.album_id) || S.albumById.get(t.album_id).remote) return 'off';
    const o = this.of(t.album_id), g = this.mode();
    if (o === 'off') return 'off';
    if (o === 'on') return g === 'track' ? 'track' : 'album';
    return g;
  },
  async load(albumId, urgent) {
    const d = this.data.get(albumId);
    if (d && d.done) return d;
    if (d && d.at && Date.now() - d.at < 3000) return d;
    try { const v = await api(`/api/loudness/album/${encodeURIComponent(albumId)}${urgent ? '?urgent=1' : ''}`); v.at = Date.now(); this.data.set(albumId, v); return v; } catch { return d || null; }
  },
  async dbFor(t) {
    // a streamed song: YouTube says how far it is from its own level (−14 LUFS); ours is −18
    if (t?.lazy) return this.mode() === 'off' || t.loud == null ? 0 : clamp(-t.loud - 4, -18, 9);
    const m = this.modeFor(t); if (m === 'off') return 0;
    const d = await this.load(t.album_id, true); if (!d) return 0;
    const g = m === 'album' ? (d.album ?? d.tracks[t.id]) : (d.tracks[t.id] ?? d.album);
    if (g == null) { if (!d.done) this.later(t); return 0; }
    return clamp(g, -18, 9); // never more than +9 dB: quiet recordings stay a little quiet rather than hiss
  },
  /** Not measured yet: ask again in a moment, while it's still playing. */
  later(t) { clearTimeout(this.lt); this.lt = setTimeout(() => { if (P.current() === t) this.apply(P.audio, t); }, 4000); },
  async apply(el, t) {
    const n = this.nodes.get(el); if (!n || !P.ctx) return;
    const db = await this.dbFor(t);
    if ((el === P.audio ? P.current() : S.tracks[Gapless.next?.id]) !== t) return;
    n.gain.setTargetAtTime(Math.pow(10, db / 20), P.ctx.currentTime, 0.08);
  },
  reapply() { for (const el of P.els) this.apply(el, el === P.audio ? P.current() : S.tracks[Gapless.next?.id]); },
  menu(a) {
    const o = this.of(a.id);
    return { label: 'Even out loudness', sub: [
      { label: `As in Settings (${{ off: 'off', album: 'by album', track: 'by song' }[this.mode()]})`, checked: !o, act: () => this.setAlbum(a.id, '') },
      { label: 'On for this album', checked: o === 'on', act: () => this.setAlbum(a.id, 'on') },
      { label: 'Off for this album', checked: o === 'off', act: () => this.setAlbum(a.id, 'off') },
    ] };
  },
};

/** "320 kbps · MP3 · 44.1 kHz", like foobar's status line. */
function techLine(t) {
  return [t.bitrate ? `${t.bitrate} kbps` : '', (t.format || '').toUpperCase(), t.sample_rate ? `${(t.sample_rate / 1000).toFixed(1).replace(/\.0$/, '')} kHz` : '', t.bit_depth ? `${t.bit_depth}-bit` : ''].filter(Boolean).join(' · ');
}
/* A small spectrum beside the song in the player bar (Foo Alduin has one under the cover). Draws at
   30 fps while music plays and stops completely when it's paused or the window is hidden. */
const DockSpec = {
  cv: $('#dockSpec'), raf: 0, last: 0, bins: null,
  start() { if (!this.raf && this.cv && !POP) this.raf = requestAnimationFrame((t) => this.draw(t)); },
  draw(now) {
    this.raf = 0;
    const an = P.analyser; if (!an || P.audio.paused || !this.cv.offsetParent) { this.clear(); return; }
    this.raf = requestAnimationFrame((t) => this.draw(t));
    if (now - this.last < 33) return; this.last = now;
    const g = this.cv.getContext('2d'), W = this.cv.width, H = this.cv.height, N = 30;
    this.bins ||= new Uint8Array(an.frequencyBinCount); an.getByteFrequencyData(this.bins);
    g.clearRect(0, 0, W, H);
    const grd = g.createLinearGradient(0, 0, 0, H); grd.addColorStop(0, 'rgba(170,200,250,.9)'); grd.addColorStop(1, 'rgba(70,95,140,.35)');
    g.fillStyle = grd;
    const bw = W / N;
    for (let i = 0; i < N; i++) {
      const a0 = Math.floor(Math.pow(i / N, 2) * this.bins.length * 0.7), a1 = Math.max(a0 + 1, Math.floor(Math.pow((i + 1) / N, 2) * this.bins.length * 0.7));
      let m = 0; for (let k = a0; k < a1; k++) m = Math.max(m, this.bins[k]);
      const hgt = Math.max(1, (m / 255) ** 1.4 * H);
      g.fillRect(i * bw + 0.5, H - hgt, bw - 1.5, hgt);
    }
  },
  clear() { this.cv?.getContext('2d').clearRect(0, 0, this.cv.width, this.cv.height); },
};
/** A little ring beside the playing song while a copy of it is being downloaded (or its file rewritten):
    it fills smoothly as the bytes arrive. */
const Ring = {
  html: '<svg class="ring" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2"/><circle class="rf" cx="8" cy="8" r="6.2" pathLength="100"/></svg>',
  sync() {
    const t = P.current(), j = QuickGet.jobFor(t), busy = t && (Jobs.items || []).some((x) => (x.state === 'writing' || x.state === 'queued') && (x.track_id === t.id || x.track === t.id));
    const pct = j ? (j.st === 'get' || j.st === 'landing' ? Math.max(3, j.pct) : 3) : busy ? 50 : -1;
    for (const w of $$('.now .wave, .q-item.now .wave')) {
      let r = w.nextElementSibling?.classList.contains('ring') ? w.nextElementSibling : null;
      if (pct < 0) { r?.remove(); continue; }
      if (!r) { w.insertAdjacentHTML('afterend', this.html); r = w.nextElementSibling; }
      r.style.setProperty('--p', pct.toFixed(1)); r.classList.toggle('spin', !j || j.st === 'find');
    }
  },
};
/** The play button becomes a smoothly spinning ring while a streamed song is on its way (or the
    stream is catching up); it still pauses and plays. */
const Spin = {
  since: 0,
  sync() {
    const t = P.current(), el = P.audio, b = $('#playBtn');
    // (v29) any song that's on its way — streamed or a file still loading — not just streams
    const want = !!(this.radio || (t && (P.waiting || (!el.paused && el.readyState < 3 && el.getAttribute?.('src')))));
    const on = b.classList.contains('loading');
    if (want && !on) {
      // a file that's ready in a blink never flashes the ring: it shows after 120 ms of waiting (a stream at once)
      if (!this.since) this.since = performance.now();
      const wait = this.radio || P.waiting || t?.live ? 0 : 120 - (performance.now() - this.since);
      if (wait > 0) { clearTimeout(this.t); this.t = setTimeout(() => this.sync(), wait + 5); }
      else { clearTimeout(this.endT); b.classList.remove('ending'); b.classList.add('loading'); }
    } else if (!want) {
      this.since = 0; clearTimeout(this.t);
      // the ring fades out still turning, as the play / pause sign fades back in
      if (on) { b.classList.remove('loading'); b.classList.add('ending'); clearTimeout(this.endT); this.endT = setTimeout(() => b.classList.remove('ending'), 260); }
    }
    if (P.waiting) { b.innerHTML = glyph(P.waitPlay ? 'pause' : 'play'); }
  },
};
/** Words that don't fit in the player bar scroll slowly to show the rest, then back. */
const Marquee = {
  fit() {
    for (const box of $$('#npTitle, #npArtist')) {
      const m = box.querySelector('.mq'); if (!m) continue;
      m.classList.remove('run'); m.style.removeProperty('--mq');
      const over = m.scrollWidth - box.clientWidth;
      if (over > 4) { m.style.setProperty('--mq', `-${over + 6}px`); m.style.setProperty('--mqt', `${Math.max(6, over / 18 + 4)}s`); m.classList.add('run'); }
    }
  },
};
{ let mz = 0; addEventListener('resize', () => { cancelAnimationFrame(mz); mz = requestAnimationFrame(() => Marquee.fit()); }); }
/* No hover tooltips anywhere: an element's title becomes its accessible name instead. */
{
  const fix = (el) => { const t = el.getAttribute('title'); if (t && !el.hasAttribute('aria-label') && !el.textContent.trim()) el.setAttribute('aria-label', t); el.removeAttribute('title'); };
  const sweep = (n) => { if (n.nodeType !== 1) return; if (n.hasAttribute('title')) fix(n); n.querySelectorAll('[title]').forEach(fix); };
  sweep(document.documentElement);
  new MutationObserver((ms) => { for (const m of ms) { if (m.type === 'attributes') { if (m.target.hasAttribute('title')) fix(m.target); } else m.addedNodes.forEach(sweep); } })
    .observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });
}
/* Shuffle that feels random: songs you rate higher come up a bit more, songs you've never played get a
   nudge, ones you keep skipping less — and the same artist doesn't play twice in a row (nor, when it can
   be helped, within three songs). Settings → Playback turns it back into a plain shuffle. */
const SmartShuffle = {
  on() { return LS.get('smartShuffle', true); },
  weight(id) {
    const r = S.ratings[id] || 0, p = S.plays[id] || 0, sk = (S.skips || {})[id] || 0;
    let w = 1 + (r >= 5 ? 2 : r >= 4 ? 1.2 : r >= 3 ? 0.4 : r ? -0.5 : 0);
    if (!p) w *= 1.4;
    return Math.max(0.15, w / (1 + sk * 0.3));
  },
  order(ids) {
    if (!this.on() || ids.length < 3) return shuffleArr(ids);
    const keyed = ids.map((id) => [id, Math.random() ** (1 / this.weight(id))]).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
    const art = (id) => norm(firstArtist(S.tracks[id]?.artist || ''));
    const out = [], pool = keyed;
    while (pool.length) {
      const near = out.slice(-3).map(art);
      let i = pool.slice(0, 40).findIndex((id) => !near.includes(art(id)));
      if (i < 0) i = pool.slice(0, 40).findIndex((id) => art(id) !== near[near.length - 1]);
      out.push(pool.splice(Math.max(0, i), 1)[0]);
    }
    ids.splice(0, ids.length, ...out);
    return ids;
  },
};
function shuffleArr(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; }

// audio events — there are two players (see Gapless); only the current one drives the UI
const VOL_CURVE = 3; // gain = position³ — the bottom of the slider is genuinely quiet
const Vol = {
  pos: clamp(LS.get('volPos', LS.get('vol', 0.6)), 0, 1),
  set(p) { this.pos = clamp(p, 0, 1); for (const el of P.els) { el.volume = Math.pow(this.pos, VOL_CURVE); el.muted = false; } $('#vol').value = this.pos; LS.set('volPos', this.pos); syncMute(); },
  nudge(d) { this.set(this.pos + d); },
};
for (const el of P.els) el.volume = Math.pow(Vol.pos, VOL_CURVE);
$('#vol').value = Vol.pos;
const onAudio = (type, fn) => P.els.forEach((el) => el.addEventListener(type, (e) => { if (el === P.audio) fn(e); }));
onAudio('waiting', () => Spin.sync());
onAudio('playing', () => Spin.sync());
onAudio('canplay', () => Spin.sync());
onAudio('pause', () => Spin.sync());
onAudio('loadedmetadata', () => Spin.sync());
setInterval(() => Spin.sync(), 1500);
onAudio('play', () => { DockSpec.start(); if (Lyr.active()) Lyr.loop(); document.body.classList.add('playing'); $('#playBtn').innerHTML = glyph('pause'); $('#playBtn').setAttribute('aria-label', 'Pause'); P.onPlayState(); });
onAudio('pause', () => { if (P.waiting) return; Gapless.unschedule(); document.body.classList.remove('playing'); $('#playBtn').innerHTML = glyph('play'); $('#playBtn').setAttribute('aria-label', 'Play'); P.onPlayState(); LS.set('qpos', P.audio.currentTime); });
onAudio('seeking', () => Gapless.unschedule());
// (v29) a song that stops to buffer, or whose length is corrected, has its hand-over timed again
onAudio('waiting', () => Gapless.unschedule());
onAudio('durationchange', () => Gapless.unschedule());
/* A streamed song whose connection broke (or that stopped short of its end) is picked up again where
   it was, a few times, before giving up on it. */
const Resume = {
  n: new Map(),
  go(t, el) {
    if (!t?.live || !el.getAttribute('src')) return false;
    const c = (this.n.get(t.id) || 0) + 1; if (c > 5) return false;
    this.n.set(t.id, c);
    const at = el.currentTime || 0, src = el.getAttribute('src');
    setTimeout(() => {
      if (P.current() !== t || P.audio !== el) return;
      el.src = src; el.load();
      el.addEventListener('loadedmetadata', () => { try { el.currentTime = at; } catch {} el.play().catch(() => {}); }, { once: true });
    }, 300 * c);
    return true;
  },
};
onAudio('ended', () => {
  if (P.waiting) return;
  const t = P.current(), el = P.audio, want = isFinite(el.duration) ? el.duration : t?.duration || 0;
  if (t?.live && want && el.currentTime < want - 3 && Resume.go(t, el)) return;
  // a file that "ends" well before its length (a dropped connection, a decoder hiccup): carry on from
  // there once rather than skipping to the next song
  const full = Math.max(want, t?.duration || 0);
  if (t && !t.live && full && el.currentTime < full - 4 && Date.now() - (t.__resumed || 0) > 30000) {
    t.__resumed = Date.now(); const at = el.currentTime, src = el.getAttribute('src');
    el.src = src; el.addEventListener('loadedmetadata', () => { el.currentTime = at; el.play().catch(() => {}); }, { once: true }); return;
  }
  if (P.repeat === 'one') { P.audio.currentTime = Gapless.leadOf(P.current()); P.play(); } else P.next(false); });
onAudio('error', () => {
  if (Resume.go(P.current(), P.audio)) return;
  // a streamed song that still won't play: found again from scratch once, then passed over
  const t = P.current();
  if ((t?.lazy || t?.off) && t.url && !t.again) { t.again = true; t.url = null; t.webKey = null; Resume.n.delete(t.id); return P.load(P.idx, true); }
  if ((t?.lazy || t?.off) && !P.audio.getAttribute('src')) return;
  // (v39) a file of yours that isn't there any more (its drive just went): it streams instead
  if (t && !t.lazy && !t.off && !t.remote && !t.live && !t.__checked) {
    t.__checked = Date.now();
    fetch(`/api/stream/${encodeURIComponent(t.id)}`, { method: 'HEAD' }).then((r) => {
      if (r.status !== 404 || P.current() !== t) return P.audio.dispatchEvent(new Event('error'));
      OffDrive.gone(t); P.load(P.idx, true);
    }).catch(() => {});
    return;
  }
  // a file of yours: asked for again once (same place) before it's passed over
  const el = P.audio;
  if (t && !t.live && Date.now() - (t.__reloaded || 0) > 30000 && el.getAttribute('src')) {
    t.__reloaded = Date.now(); const at = el.currentTime || 0, src = el.getAttribute('src');
    setTimeout(() => { if (P.current() !== t) return; el.src = src; el.addEventListener('loadedmetadata', () => { el.currentTime = at; el.play().catch(() => {}); }, { once: true }); }, 400); return;
  }
  if (P.current() && P.audio.getAttribute('src')) { Hist.add('fail', `Couldn't play “${P.current().title}”`, 'Skipped'); if (Fails.note(P.current())) return; setTimeout(() => P.next(false), 800); } });
/* (v39) Songs that won't play are passed over — but three in a row and it stops, says why, and offers
   the fix, instead of going through the whole queue (and Autoplay's) failing one after another. */
const Fails = {
  n: 0, last: [],
  note(t) {
    this.n++; this.last.push(t); if (this.last.length > 3) this.last.shift();
    if (this.n < 3) return false;
    P.waiting = null; P.pause(); Spin.sync();
    const why = [...this.last].reverse().map((x) => x?.why).find(Boolean) || '';
    const el = $('#npTech');
    if (el) {
      el.innerHTML = `<span class="np-fail">Couldn’t play ${this.n} songs in a row${why ? `: ${esc(why.slice(0, 140))}` : ''}</span> <button class="linkish" data-fails="tools">Helper tools</button> <button class="linkish" data-fails="again">Try again</button>`;
      el.onclick = (e) => {
        const k = e.target.closest('[data-fails]')?.dataset.fails; if (!k) return;
        if (k === 'tools') Settings.open('downloads');
        if (k === 'again') { for (const x of this.last) if (x) { x.failed = 0; x.again = false; } this.n = 0; P.load(P.idx, true); }
      };
    }
    return true;
  },
};
onAudio('playing', () => { if (Fails.n) { Fails.n = 0; Fails.last = []; const el = $('#npTech'); if (el?.querySelector('.np-fail')) el.onclick = null; } });
P.els.forEach((el) => el.addEventListener('error', () => { if (Gapless.next?.el === el) Gapless.cancel(); }));
/* Every song played past half-way (or four minutes) goes into the play log — the year in review and
   scrobbling (Last.fm, ListenBrainz) are made from it; "now playing" is sent as each song starts. */
const Scrobble = {
  async draw(box) {
    if (!box) return;
    const d = await api('/api/scrobble').catch(() => null); if (!d) return;
    const l = d.lastfm, b = d.listenbrainz;
    box.innerHTML = `<div class="set-grid">
      <span>Last.fm</span><div>${l.connected ? `Scrobbling as <b>${esc(l.user || '')}</b> <button class="linkish" data-scr="lfm-off">Disconnect</button>`
        : !l.key ? '<span class="muted">Add the Last.fm API key above first.</span>'
        : l.waiting ? `<button class="bubble" data-scr="lfm-finish">I said yes on Last.fm</button>`
        : `<form class="imp-row" style="margin:0" data-scrform="lfm"><input class="field" id="lfmSecret" placeholder="${l.secret ? 'Shared secret saved' : 'Shared secret (next to the API key)'}" autocomplete="off" spellcheck="false"><button class="bubble" data-scr="lfm-start" type="button">Connect</button></form>`}</div>
      <span>ListenBrainz</span><div>${b.connected ? `Scrobbling as <b>${esc(b.user || '')}</b> <button class="linkish" data-scr="lb-off">Disconnect</button>`
        : `<form class="imp-row" style="margin:0"><input class="field" id="lbTok" placeholder="User token (listenbrainz.org/settings)" autocomplete="off" spellcheck="false"><button class="bubble" data-scr="lb-on" type="button">Connect</button></form>`}</div>
    </div><p class="muted set-note" id="scrMsg"></p>`;
    LS.set('scrobbleOn', l.connected || b.connected);
  },
  async act(a, box) {
    const msg = (t) => { const m = $('#scrMsg', box); if (m) m.textContent = t; };
    try {
      if (a === 'lfm-start') { const d = await api('/api/scrobble/lastfm/start', { body: { secret: $('#lfmSecret', box)?.value || '' } }); open(d.url, '_blank'); }
      else if (a === 'lfm-finish') await api('/api/scrobble/lastfm/finish', { method: 'POST' });
      else if (a === 'lfm-off') await api('/api/scrobble/lastfm/off', { method: 'POST' });
      else if (a === 'lb-on') await api('/api/scrobble/listenbrainz', { body: { token: $('#lbTok', box)?.value || '' } });
      else if (a === 'lb-off') await api('/api/scrobble/listenbrainz', { body: { token: '' } });
      await this.draw(box);
    } catch (e) { msg(e.message); }
  },
};
const PlayLog = {
  started: 0,
  meta(t) { const m = t.meta || t; return { track: t.lazy ? '' : t.id, artist: firstArtist(m.artist || t.artist || ''), title: m.title || t.title, album: m.album || t.album || '', album_artist: t.album_artist || '', src: t.lazy ? 'stream' : t.live ? 'friend' : 'file' }; },
  counted(t, d) { api('/api/plays/log', { body: { ...this.meta(t), ms: Math.round((d || t.duration || 0) * 1000), ts: Math.round((this.started || Date.now()) / 1000) } }).catch(() => {}); },
  start(t) { this.started = Date.now(); if (t && LS.get('scrobbleOn', false)) api('/api/scrobble/now', { body: { ...this.meta(t), ms: Math.round((t.duration || 0) * 1000) } }).catch(() => {}); },
};
/* The phone remote's go-between: what's playing goes to the server, the phone's taps come back. */
const PhoneRemote = {
  t: 0, active: false,
  async tick() {
    clearTimeout(this.t);
    const t = P.current(), m = t ? PlayLog.meta(t) : {};
    const a = t && S.albumById.get(t.album_id);
    const st = t ? { id: t.id, albumId: a && !a.remote ? a.id : '', title: m.title, artist: m.artist, album: m.album, playing: !P.audio.paused, pos: P.audio.currentTime || 0, dur: isFinite(P.audio.duration) ? P.audio.duration : 0, at: Date.now(), vol: Vol.pos, art: a && !a.remote && a.has_art ? coverUrl(a, true) : '' } : { vol: Vol.pos };
    // (v39) the queue (what's next, a good way ahead), shuffle, repeat and love, for the remote's own screens
    Object.assign(st, { shuffle: !!P.shuffle, repeat: P.repeat, loved: !!t && (S.ratings[t.id] || 0) >= 5, idx: P.idx, qlen: P.queue.length,
      queue: P.queue.slice(Math.max(0, P.idx), P.idx + 101).map((id, k) => { const x = S.tracks[id], al = x && S.albumById.get(x.album_id); return x ? { i: P.idx + k, id, t: x.title, a: x.artist, al: al && !al.remote && al.has_art ? al.id : '', d: Math.round(x.duration || 0) } : { i: P.idx + k, id, t: '…', a: '' }; }) });
    try {
      const r = await api('/api/remote/sync', { body: st });
      this.active = r.active;
      for (const c of r.cmds || []) this.run(c);
      if ((r.cmds || []).length) { this.t = setTimeout(() => this.tick(), 150); return; }
    } catch { this.active = false; }
    this.t = setTimeout(() => this.tick(), this.active ? 1000 : 3000);
  },
  /** What the phone asked for. */
  run(c) {
    const ids = (x) => (Array.isArray(x) ? x : []).filter((id) => S.tracks[id]);
    const albumIds = (id, from = 0) => (S.albumById.get(id)?.tracks || []).filter((x) => S.tracks[x]).slice(Math.max(0, from));
    switch (c.cmd) {
      case 'toggle': return P.toggle();
      case 'next': return P.next(true);
      case 'prev': return P.prev();
      case 'seek': if (isFinite(+c.v)) P.audio.currentTime = +c.v; return;
      case 'vol': return Vol.set(+c.v);
      case 'jump': if (+c.i >= 0 && +c.i < P.queue.length) P.load(+c.i, true); return;
      case 'remove': if (+c.i !== P.idx) Q.removeMany([+c.i]); return;
      case 'move': { const f = +c.from, to = +c.to; if (f === P.idx || to <= P.idx || f < 0 || f >= P.queue.length) return; const [id] = P.queue.splice(f, 1); P.queue.splice(clamp(to, P.idx + 1, P.queue.length), 0, id); P.saveQ(); Drawers.renderQueue(); return; }
      case 'playAlbum': { const l = albumIds(c.id); if (l.length) { if (c.shuffle && !P.shuffle) P.setShuffle(true); P.playList(l, clamp(+c.from || 0, 0, l.length - 1)); } return; }
      case 'queueAlbum': { const l = albumIds(c.id); if (l.length) (c.next ? P.playNext(l) : P.enqueue(l)); return; }
      case 'playTracks': { const l = ids(c.ids); if (l.length) P.playList(l, clamp(+c.from || 0, 0, l.length - 1)); return; }
      case 'playNext': { const l = ids(c.ids); if (l.length) P.playNext(l); return; }
      case 'addTracks': { const l = ids(c.ids); if (l.length) P.enqueue(l); return; }
      case 'shuffle': return P.setShuffle(!P.shuffle);
      case 'repeat': return P.cycleRepeat();
      case 'love': { const t = P.current(); if (t && !t.remote) rateTrack(t.id, (S.ratings[t.id] || 0) >= 5 ? 0 : 5).then(() => DockBtns.sync?.()); return; }
    }
  },
  async show(box) {
    const d = await api('/api/remote/pair').catch(() => null); if (!d) return;
    box.innerHTML = `<div class="rm-pair"><div class="rm-qr">${d.svg}</div><div><p>Scan with your phone's camera (same Wi-Fi).</p><p class="muted rm-url">${esc(d.url)}</p><button class="linkish" type="button" data-rmnew>New code (unpairs phones)</button></div></div>`;
    this.tick();
  },
};
let lastSave = 0;
onAudio('timeupdate', () => {
  if (P.waiting) return;
  const el = P.audio, d = el.duration, c = el.currentTime;
  if (!seekDrag) setSeekUi(c, d);
  const t = P.current();
  if (t && !P.counted && isFinite(d) && (c > d * 0.5 || c > 240)) {
    P.counted = true; S.plays[t.id] = (S.plays[t.id] || 0) + 1; S.last[t.id] = Date.now() / 1000 | 0;
    if (!t.live) api(`/api/played/${t.id}`, { method: 'POST' }).catch(() => {});
    PlayLog.counted(t, d);
  }
  if (Date.now() - lastSave > 5000) { lastSave = Date.now(); LS.set('qpos', c); }
  Lyr.sync(c);
  Gapless.tick();
});
onAudio('progress', () => { try { const el = P.audio, b = el.buffered; if (b.length && el.duration) $('#seekBuf').style.width = (b.end(b.length - 1) / el.duration * 100) + '%'; } catch { /* ignore */ } });

/* Gapless playback. The next song is loaded on a second player well before this one ends; the
   hand-over is timed on the audio clock (not a timer), so it lands within a few milliseconds, and a
   20 ms equal-power cross-fade hides any remainder. MP3s carry a little silence at each end from
   the encoder; that is measured once per file (by decoding its first and last few hundred KB) and
   skipped, and the setting "Trim MP3 start silence" also skips any longer silence at the start. */
const Gapless = {
  on: LS.get('gapless', true), trim: LS.get('trimMp3', true), lat: LS.get('gapLat', 0.03),
  next: null, info: new Map(), done: new Map(), octx: null,
  isMp3(t) { return /^MP[23]$/i.test(t?.format || ''); },
  wants(t) { return this.isMp3(t) && (this.on || this.trim); },
  leadOf(t) { return (t && this.done.get(t.id)?.lead) || 0; },
  probe(t) {
    if (!this.wants(t)) return Promise.resolve({ lead: 0, tail: 0 });
    const key = `${t.id}:${this.trim}`;
    if (this.info.has(key)) return this.info.get(key);
    const job = (async () => {
      try {
        const url = `/api/stream/${t.id}`;
        const get = async (range) => new Uint8Array(await (await fetch(url, { headers: { Range: range } })).arrayBuffer());
        const head = await get('bytes=0-9');
        let skip = 0; // jump over an ID3 tag (it can hold a big cover) to the first audio frame
        if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) skip = 10 + ((head[6] & 127) << 21 | (head[7] & 127) << 14 | (head[8] & 127) << 7 | (head[9] & 127)) + (head[5] & 0x10 ? 10 : 0);
        this.octx ||= new OfflineAudioContext(1, 1, 44100);
        const decode = async (bytes) => { try { return await this.octx.decodeAudioData(bytes.buffer); } catch { return null; } };
        const loud = (buf, th, fromEnd) => {
          const n = buf.length, ch = [...Array(buf.numberOfChannels)].map((_, i) => buf.getChannelData(i));
          if (!fromEnd) { for (let i = 0; i < n; i++) for (const c of ch) if (Math.abs(c[i]) > th) return i / buf.sampleRate; }
          else { for (let i = n - 1; i >= 0; i--) for (const c of ch) if (Math.abs(c[i]) > th) return (n - 1 - i) / buf.sampleRate; }
          return 0; // all quiet: a fragment that's silent throughout tells us nothing
        };
        const a = await decode(await get(`bytes=${skip}-${skip + 262143}`));
        // the encoder's own delay is at most ~50 ms; "trim" also removes real silence, up to 2 s
        let lead = a ? loud(a, this.trim ? 0.0005 : 0.0001, false) : 0;
        lead = Math.min(lead, this.trim ? 2 : 0.06);
        let tail = 0;
        if (this.on) { const z = await decode(await get('bytes=-131072')); tail = z ? Math.min(0.06, loud(z, 0.0001, true)) : 0; }
        const r = { lead: Math.max(0, lead - 0.002), tail };
        this.done.set(t.id, r);
        return r;
      } catch { return { lead: 0, tail: 0 }; }
    })();
    this.info.set(key, job);
    return job;
  },
  /** Called a few times a second while playing: get the next song ready, then time the hand-over. */
  tick() {
    if (!this.on || P.repeat === 'one' || P.sleepMode === 'track') return;
    const el = P.audio, cur = P.current();
    if (!cur || el.paused || !isFinite(el.duration)) return;
    // (v29) the browser's idea of the length is off from the real one (a VBR MP3 without its index, a
    // stream still arriving): timing a hand-over from it would cut the song short, so this one simply
    // plays to its own end and the next starts then
    if (cur.duration && Math.abs(el.duration - cur.duration) > 2) return;
    // nothing is timed while the song is still buffering (its clock has stopped, the hand-over's hasn't)
    if (el.readyState < 3) { this.unschedule(); return; }
    const rem = el.duration - el.currentTime;
    if (rem > 30) return;
    let n = P.idx + 1;
    if (n >= P.queue.length) { if (P.repeat === 'all') n = 0; else return; }
    const id = P.queue[n], t = S.tracks[id];
    if (!t || (P.sleepMode === 'album' && t.album_id !== cur.album_id)) return;
    if ((t.lazy || t.off) && !t.url) { Stream.resolve(t); return; }
    if (this.next && (this.next.id !== id || this.next.idx !== n)) this.cancel();
    if (!this.next) this.prepare(id, n, t);
    if (this.next.ready && !this.next.cs && rem < 2.5 + this.fade(cur, t)) this.schedule();
  },
  /** Seconds of crossfade between two songs: the setting, except between neighbours on the same album
      (a live album or a DJ mix keeps running into itself without a dip). */
  fade(a, b) {
    const x = +LS.get('xfade', 0) || 0;
    if (!x || !a || !b) return 0;
    if (a.album_id && a.album_id === b.album_id && (b.track || 0) === (a.track || 0) + 1) return 0;
    return x;
  },
  prepare(id, idx, t) {
    const el = P.els.find((x) => x !== P.audio), nx = this.next = { id, idx, el, ready: false, lead: 0, cs: null };
    P.gainTo(el, 0);
    el.src = srcOf(S.tracks[id] || { id }); el.load(); Norm.apply(el, t);
    const meta = new Promise((r) => el.addEventListener('loadedmetadata', r, { once: true }));
    Promise.all([this.probe(t), meta]).then(([inf]) => {
      if (this.next !== nx) return;
      nx.lead = inf.lead || 0;
      el.currentTime = nx.lead;
      const ok = () => { if (this.next === nx) nx.ready = true; };
      el.readyState >= 3 && !el.seeking ? ok() : el.addEventListener('canplay', ok, { once: true });
    });
  },
  async schedule() {
    const nx = this.next, ctx = P.ctx, el = P.audio;
    if (!nx || !ctx || nx.cs) return;
    nx.cs = true;
    const tail = (await this.probe(P.current())).tail || 0;
    if (this.next !== nx || el.paused) { if (this.next === nx) nx.cs = null; return; }
    nx.tail = tail;
    const rem = (el.duration - tail - el.currentTime) / (el.playbackRate || 1);
    nx.fade = Math.min(this.fade(P.current(), S.tracks[nx.id]), Math.max(0, rem - 0.2));
    const tEnd = ctx.currentTime + rem - nx.fade;
    // a silent source that "ends" when it's time to start the next song: its event comes from the
    // audio thread, so it isn't delayed by timers being slowed while the window is minimised
    const cs = ctx.createConstantSource(), z = ctx.createGain();
    z.gain.value = 0; cs.connect(z); z.connect(ctx.destination);
    cs.onended = () => this.handoff(nx, tEnd);
    cs.start(); cs.stop(Math.max(ctx.currentTime + 0.001, tEnd - this.lat - 0.004));
    nx.cs = cs;
  },
  unschedule() { const nx = this.next; if (nx?.cs && nx.cs !== true) { nx.cs.onended = null; try { nx.cs.stop(); } catch { /* already stopped */ } } if (nx) nx.cs = null; },
  handoff(nx, tEnd) {
    if (this.next !== nx || P.audio.paused || P.queue[nx.idx] !== nx.id || !nx.ready) return;
    // (v29) where the song really is now: if it fell behind the timer (it stalled to buffer, or its
    // length changed), it isn't cut short — the hand-over is timed again from here
    { const o = P.audio, left = (o.duration - (nx.tail || 0) - o.currentTime) / (o.playbackRate || 1);
      if (!isFinite(left) || left > (nx.fade || 0) + 0.35) { nx.cs = null; return; } }
    const ctx = P.ctx, old = P.audio, now = ctx.currentTime, wall = performance.now();
    const start = Math.max(now, tEnd - 0.006), F = nx.fade > 0.05 ? nx.fade : 0.022, N = nx.fade > 0.05 ? 128 : 32;
    const down = new Float32Array(N), up = new Float32Array(N);
    for (let i = 0; i < N; i++) { const x = i / (N - 1); down[i] = Math.cos(x * Math.PI / 2); up[i] = Math.sin(x * Math.PI / 2); }
    const gOld = P.gains.get(old).gain, gNew = P.gains.get(nx.el).gain;
    gOld.cancelScheduledValues(0); gOld.setValueAtTime(1, now); gOld.setValueCurveAtTime(down, start, F);
    gNew.cancelScheduledValues(0); gNew.setValueAtTime(0, now); gNew.setValueCurveAtTime(up, start, F);
    nx.el.play().catch(() => {});
    this.next = null;
    P.audio = nx.el; P.idx = nx.idx; P.counted = false;
    P.saveQ(); P.onTrack();
    setTimeout(() => { old.pause(); P.gainTo(old, 1); old.removeAttribute('src'); old.load(); }, (start - now + F) * 1000 + 150);
    // learn how long "play" really takes on this machine, so the next hand-over is tighter
    const target = wall + (tEnd - 0.004 - now) * 1000, from = nx.lead;
    const check = () => {
      const c = nx.el.currentTime;
      if (c > from + 0.004) { const err = (performance.now() - (c - from) * 1000 - target) / 1000; if (Math.abs(err) < 0.25) { this.lat = clamp(this.lat + err * 0.5, 0, 0.25); LS.set('gapLat', +this.lat.toFixed(4)); } }
      else if (performance.now() - wall < 1500) setTimeout(check, 2);
    };
    setTimeout(check, 2);
  },
  /** Skipping to the song that's already waiting on the other player: switch at once. */
  swapNow(nx, autoplay) {
    this.unschedule();
    const old = P.audio;
    this.next = null; P.audio = nx.el;
    P.gainTo(nx.el, 1);
    old.pause(); P.gainTo(old, 1); old.removeAttribute('src'); old.load();
    if (autoplay) P.play();
  },
  cancel() {
    const nx = this.next; if (!nx) return;
    this.unschedule(); this.next = null;
    nx.el.removeAttribute('src'); nx.el.load(); P.gainTo(nx.el, 1);
  },
};

// seek bar
let seekDrag = false;
function setSeekUi(c, d) {
  const pct = d ? clamp(c / d, 0, 1) * 100 : 0;
  $('#seekFill').style.width = pct + '%'; $('#seekKnob').style.left = pct + '%';
  $('#tCur').textContent = fmt(c); $('#tDur').textContent = fmt(d);
  $('#seekBar').setAttribute('aria-valuenow', Math.round(pct));
}
const seekBar = $('#seekBar');
const seekAt = (e) => { const r = seekBar.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1) * (P.audio.duration || 0); };
seekBar.addEventListener('pointerdown', (e) => { seekDrag = true; seekBar.setPointerCapture(e.pointerId); setSeekUi(seekAt(e), P.audio.duration); });
seekBar.addEventListener('pointermove', (e) => { if (seekDrag) setSeekUi(seekAt(e), P.audio.duration); });
seekBar.addEventListener('pointerup', (e) => { if (!seekDrag) return; seekDrag = false; P.seek(seekAt(e)); });
seekBar.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); P.seek(P.audio.currentTime + (e.key === 'ArrowLeft' ? -5 : 5)); } });

// dock buttons
$('#playBtn').onclick = () => P.toggle();
// (the theme is chosen in Settings; the top-bar button became the social menu)
$('#prevBtn').onclick = () => P.prev();
$('#nextBtn').onclick = () => P.next(true);
$('#shuffleBtn').onclick = () => { P.setShuffle(!P.shuffle); toast(P.shuffle ? 'Shuffle on' : 'Shuffle off'); };
$('#repeatBtn').onclick = () => P.cycleRepeat();
$('#vol').oninput = (e) => Vol.set(+e.target.value);
$('#vol').closest('.vol-wrap').addEventListener('wheel', (e) => { e.preventDefault(); Vol.nudge(-Math.sign(e.deltaY) * 0.04); }, { passive: false });
$('#muteBtn').onclick = () => { const m = !P.audio.muted; for (const el of P.els) el.muted = m; syncMute(); };
function syncMute() { $('#muteBtn').innerHTML = icon(P.audio.muted || Vol.pos === 0 ? 'mute' : 'vol'); $('#vol').style.setProperty('--pct', (P.audio.muted ? 0 : Vol.pos * 100) + '%'); }
$('#npBtn').onclick = (e) => { if (e.target.closest('a.ar-link, [data-np-album]')) return; const t = P.current(); if (t) goAlbum(t); };
$('#sleepBtn').onclick = (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  Menu.show(r.left, r.top - 8, [
    { label: '15 minutes', act: () => P.setSleep(15) }, { label: '30 minutes', act: () => P.setSleep(30) }, { label: '60 minutes', act: () => P.setSleep(60) },
    { label: 'End of this song', act: () => P.setSleep('track') }, { label: 'End of this album', act: () => P.setSleep('album') }, '-', { label: 'Turn off', act: () => P.setSleep('off') },
  ], { above: true });
};
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', () => P.play()); ms.setActionHandler('pause', () => P.pause());
  ms.setActionHandler('previoustrack', () => P.prev()); ms.setActionHandler('nexttrack', () => P.next(true));
  try { ms.setActionHandler('seekto', (d) => P.seek(d.seekTime)); } catch { /* unsupported */ }
  // (v37) the lock screen's progress bar
  let posAt = 0;
  onAudio('timeupdate', () => { if (Date.now() - posAt < 1000) return; posAt = Date.now(); const a = P.audio; if (isFinite(a.duration) && a.duration > 0) { try { ms.setPositionState({ duration: a.duration, position: Math.min(a.currentTime, a.duration), playbackRate: a.playbackRate || 1 }); } catch { /* not supported */ } } });
  try { ms.setActionHandler('seekbackward', (d) => P.seek(P.audio.currentTime - (d.seekOffset || 10))); ms.setActionHandler('seekforward', (d) => P.seek(P.audio.currentTime + (d.seekOffset || 10))); } catch { /* unsupported */ }
}

// ---------------------------------------------------------------- EQ
/* (v36) One equalizer, in two places: the small panel that opens from the spectrum in the player bar,
   and Settings → Equalizer. Flat sliders of our own (drag anywhere on a band, scroll over it, arrow
   keys, double-click for 0) over a drawn curve of the sound. Named profiles: the built-in ones, and
   your own — save what you've set, rename, update or delete them. */
const eqPop = $('#eqPop');
const eqTxt = (v) => (v > 0 ? '+' : '') + v;
const EqProfiles = {
  mine() { return LS.get('eqProfiles', []) || []; },
  put(list) { LS.set('eqProfiles', list); },
  all() { return [...Object.entries(EQ_PRESETS).map(([name, gains]) => ({ name, gains, pre: 0, builtin: true })), ...this.mine()]; },
  get(name) { return this.all().find((p) => p.name === name); },
  apply(p) { P.eq.gains = p.gains.slice(); P.eq.pre = p.pre || 0; P.eq.preset = p.name; if (!P.eq.on) P.eq.on = true; P.applyEq(); EqUI.refresh(); },
  /** Is what's set now exactly a saved profile? */
  same(p) { return !!p && p.gains.every((g, i) => g === P.eq.gains[i]) && (p.pre || 0) === P.eq.pre; },
  freeName(base) { const names = new Set(this.all().map((p) => p.name)); let n = base, k = 2; while (names.has(n)) n = `${base} ${k++}`; return n; },
  async saveAs() {
    const name = (await Ask.prompt('Save equalizer profile', this.freeName('My sound'), { ok: 'Save' }))?.trim(); if (!name) return;
    const list = this.mine().filter((p) => p.name !== name);
    if (EQ_PRESETS[name]) return toast.err('That name belongs to a built-in profile');
    list.push({ name, gains: P.eq.gains.slice(), pre: P.eq.pre }); this.put(list);
    P.eq.preset = name; P.applyEq(); EqUI.refresh();
  },
  async rename(name) {
    const to = (await Ask.prompt('Rename profile', name, { ok: 'Rename' }))?.trim(); if (!to || to === name) return;
    if (this.all().some((p) => p.name === to)) return toast.err('There is already a profile with that name');
    this.put(this.mine().map((p) => (p.name === name ? { ...p, name: to } : p)));
    if (P.eq.preset === name) { P.eq.preset = to; P.applyEq(); }
    EqUI.refresh();
  },
  update(name) { this.put(this.mine().map((p) => (p.name === name ? { ...p, gains: P.eq.gains.slice(), pre: P.eq.pre } : p))); P.eq.preset = name; P.applyEq(); EqUI.refresh(); },
  remove(name) { this.put(this.mine().filter((p) => p.name !== name)); if (P.eq.preset === name) { P.eq.preset = 'Custom'; P.applyEq(); } EqUI.refresh(); },
  menu(name, x, y) {
    Menu.show(x, y, [
      { label: 'Use', act: () => this.apply(this.get(name)) },
      { label: 'Rename…', act: () => this.rename(name) },
      { label: 'Save what’s set now into it', act: () => this.update(name) },
      '-', { label: 'Delete', act: () => this.remove(name) },
    ], { minWidth: 200 });
  },
};
function eqSlider(b, v, label, name) {
  return `<div class="eqb"><output>${eqTxt(v)}</output><div class="eqs" role="slider" tabindex="0" data-b="${b}" aria-label="${label}" aria-valuemin="-12" aria-valuemax="12" aria-valuenow="${v}" style="--v:${((v + 12) / 24).toFixed(4)}"><i class="eqs-mid"></i><i class="eqs-fill"></i><i class="eqs-thumb"></i></div><span>${name}</span></div>`;
}
const EqUI = {
  /** The smooth line through the bands, drawn behind the sliders. */
  curve(gains) {
    const n = gains.length, pts = gains.map((g, i) => [((i + 0.5) / n) * 1000, 100 - (g / 12) * 100]);
    let d = `M0 ${pts[0][1].toFixed(1)} L${pts[0][0]} ${pts[0][1].toFixed(1)}`;
    for (let i = 1; i < n; i++) { const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], cx = (x0 + x1) / 2; d += ` C${cx} ${y0.toFixed(1)} ${cx} ${y1.toFixed(1)} ${x1} ${y1.toFixed(1)}`; }
    d += ` L1000 ${pts[n - 1][1].toFixed(1)}`;
    return `<path class="eq-area" d="${d} L1000 100 L0 100 Z"/><path class="eq-line" d="${d}"/>`;
  },
  html(full) {
    const eq = P.eq, cur = EqProfiles.get(eq.preset), dirty = !EqProfiles.same(cur);
    const label = dirty ? 'Custom' : eq.preset;
    const mine = EqProfiles.mine();
    return `<div class="eq-ui${full ? ' full' : ''}${eq.on ? '' : ' off'}">
      <div class="eq-top">
        <label class="switch"><input type="checkbox" data-eq="on" ${eq.on ? 'checked' : ''}><span>Equalizer</span></label>
        <button class="eq-pick" data-eq="pick" aria-haspopup="menu">${esc(label)}${icon('down')}</button>
        ${dirty ? `<button class="bubble small" data-eq="save">Save as profile…</button>` : ''}
        <span class="eq-gap"></span>
        <button class="linkish" data-eq="reset">Reset</button>
        ${full ? '' : `<button class="icon-btn" data-eq="close" aria-label="Close equalizer">${icon('x')}</button>`}
      </div>
      <div class="eq-stage"><svg class="eq-curve" viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">${this.curve(eq.gains)}</svg>
        <div class="eq-bands">${eqSlider('pre', eq.pre, 'Preamp', 'Pre')}<i class="eq-sep"></i>${FREQS.map((f, i) => eqSlider(i, eq.gains[i], `${f} Hz`, f >= 1000 ? f / 1000 + 'k' : f)).join('')}</div></div>
      ${full ? `<div class="eq-profs"><h4>Profiles</h4><div class="eq-chips">${EqProfiles.all().map((p) => `<button class="eq-chip${p.name === eq.preset && !dirty ? ' on' : ''}${p.builtin ? '' : ' mine'}" data-eq-use="${esc(p.name)}"><svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true"><polyline points="${p.gains.map((g, i) => `${(i / 9) * 100},${20 - g * 1.5}`).join(' ')}"/></svg><span>${esc(p.name)}</span>${p.builtin ? '' : `<i data-eq-more="${esc(p.name)}" aria-label="More">⋯</i>`}</button>`).join('')}<button class="eq-chip add" data-eq="save">${icon('plus')}<span>New profile</span></button></div>
        ${mine.length ? '<p class="muted set-note">Right-click one of yours (or its ⋯) to rename, update or delete it.</p>' : ''}</div>` : ''}
    </div>`;
  },
  mount(host, full) { host.innerHTML = this.html(full); host._eqFull = !!full; this.hosts.add(host); },
  hosts: new Set(),
  refresh() { for (const h of [...this.hosts]) { if (!h.isConnected || (h === eqPop && eqPop.hidden)) { if (!h.isConnected) this.hosts.delete(h); continue; } h.innerHTML = this.html(h._eqFull); } },
  /** Only the line and the label, while a slider moves (the sliders themselves aren't redrawn). */
  live() {
    for (const h of this.hosts) {
      const svg = h.querySelector('.eq-curve'); if (svg) svg.innerHTML = this.curve(P.eq.gains);
      const pick = h.querySelector('.eq-pick'); if (pick && pick.firstChild) pick.firstChild.textContent = EqProfiles.same(EqProfiles.get(P.eq.preset)) ? P.eq.preset : 'Custom';
      if (!h.querySelector('[data-eq="save"]:not(.add)') && !EqProfiles.same(EqProfiles.get(P.eq.preset))) h.querySelector('.eq-gap')?.insertAdjacentHTML('beforebegin', '<button class="bubble small" data-eq="save">Save as profile…</button>');
      h.querySelectorAll('.eq-chip.on').forEach((c) => { if (!EqProfiles.same(EqProfiles.get(c.dataset.eqUse))) c.classList.remove('on'); });
    }
  },
};
function renderEq() { EqUI.mount(eqPop, false); }
function eqSet(el, v) {
  v = clamp(Math.round(v * 2) / 2, -12, 12);
  const b = el.dataset.b;
  if (b === 'pre') { if (P.eq.pre === v) return; P.eq.pre = v; } else { if (P.eq.gains[+b] === v) return; P.eq.gains[+b] = v; }
  el.style.setProperty('--v', ((v + 12) / 24).toFixed(4)); el.setAttribute('aria-valuenow', v);
  el.previousElementSibling.textContent = eqTxt(v);
  // the same slider in the other place follows
  for (const h of EqUI.hosts) { const o = h.querySelector(`.eqs[data-b="${b}"]`); if (o && o !== el) { o.style.setProperty('--v', ((v + 12) / 24).toFixed(4)); o.previousElementSibling.textContent = eqTxt(v); } }
  P.applyEq(); EqUI.live();
}
const eqVal = (el) => (el.dataset.b === 'pre' ? P.eq.pre : P.eq.gains[+el.dataset.b]);
const inEq = (e) => e.target.closest?.('.eq-ui');
addEventListener('pointerdown', (e) => {
  if (!inEq(e)) return;
  const el = e.target.closest('.eqs'); if (!el) return;
  e.preventDefault(); el.focus(); el.setPointerCapture(e.pointerId); el.classList.add('held');
  const r = el.getBoundingClientRect();
  const at = (y) => 12 - ((y - r.top) / r.height) * 24;
  eqSet(el, at(e.clientY));
  const move = (ev) => eqSet(el, at(ev.clientY));
  const up = () => { el.classList.remove('held'); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
  el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
});
addEventListener('dblclick', (e) => { if (!inEq(e)) return; const el = e.target.closest('.eqs'); if (el) eqSet(el, 0); });
addEventListener('wheel', (e) => { if (!inEq(e)) return; const el = e.target.closest('.eqs'); if (!el) return; e.preventDefault(); eqSet(el, eqVal(el) - Math.sign(e.deltaY) * 0.5); }, { passive: false });
addEventListener('keydown', (e) => {
  if (!inEq(e)) return;
  const el = e.target.closest('.eqs'); if (!el) return;
  const d = { ArrowUp: 0.5, ArrowRight: 0.5, ArrowDown: -0.5, ArrowLeft: -0.5, PageUp: 3, PageDown: -3 }[e.key];
  if (d) { e.preventDefault(); eqSet(el, eqVal(el) + d); } else if (e.key === 'Home' || e.key === '0') { e.preventDefault(); eqSet(el, 0); }
});
addEventListener('change', (e) => {
  if (!inEq(e) || e.target.dataset.eq !== 'on') return;
  P.eq.on = e.target.checked; P.applyEq(); EqUI.refresh();
});
addEventListener('click', (e) => {
  if (!inEq(e)) return;
  const more = e.target.closest('[data-eq-more]'); if (more) { e.stopPropagation(); const r = more.getBoundingClientRect(); return EqProfiles.menu(more.dataset.eqMore, r.left, r.bottom + 4); }
  const use = e.target.closest('[data-eq-use]'); if (use) return EqProfiles.apply(EqProfiles.get(use.dataset.eqUse));
  const b = e.target.closest('[data-eq]'); if (!b) return;
  const k = b.dataset.eq;
  if (k === 'close') toggleEq(false);
  else if (k === 'save') EqProfiles.saveAs();
  else if (k === 'reset') EqProfiles.apply(EqProfiles.get('Flat'));
  else if (k === 'pick') {
    const r = b.getBoundingClientRect(), mine = EqProfiles.mine(), dirty = !EqProfiles.same(EqProfiles.get(P.eq.preset));
    Menu.show(r.left, r.bottom + 4, [
      ...Object.keys(EQ_PRESETS).map((n) => ({ label: n, checked: !dirty && P.eq.preset === n, act: () => EqProfiles.apply(EqProfiles.get(n)) })),
      ...(mine.length ? ['-', ...mine.map((p) => ({ label: p.name, checked: !dirty && P.eq.preset === p.name, act: () => EqProfiles.apply(p) }))] : []),
      '-', { label: 'Save what’s set now as a profile…', act: () => EqProfiles.saveAs() },
      { label: 'All profiles in Settings…', act: () => { toggleEq(false); Settings.open('eq'); } },
    ], { minWidth: 210 });
  }
});
addEventListener('contextmenu', (e) => {
  const c = e.target.closest?.('.eq-ui .eq-chip.mine'); if (!c) return;
  e.preventDefault(); EqProfiles.menu(c.dataset.eqUse, e.clientX, e.clientY);
});
/** Placed next to its button, clear of the player bar wherever the bar is. */
function placePop(pop, btn) {
  const b = btn.getBoundingClientRect(), w = pop.offsetWidth, hgt = pop.offsetHeight, dock = $('#dock').getBoundingClientRect(), m = 12;
  let x, y;
  if (Layout.p.dock === 'left' || Layout.p.dock === 'right') {
    x = Layout.p.dock === 'left' ? dock.right + m : dock.left - w - m; y = clamp(b.top + b.height / 2 - hgt / 2, m, innerHeight - hgt - m);
  } else {
    x = clamp(b.left + b.width / 2 - w / 2, m, innerWidth - w - m);
    y = Layout.p.dock === 'top' ? dock.bottom + m : dock.top - hgt - m;
  }
  pop.style.left = x + 'px'; pop.style.top = Math.max(m, y) + 'px';
}
function toggleEq(on = eqPop.hidden, from) { eqPop.hidden = !on; $('#eqBtn')?.setAttribute('aria-pressed', on); $('#miniViz').setAttribute('aria-pressed', on); if (on) { renderEq(); placePop(eqPop, from || ($('#eqBtn')?.offsetParent ? $('#eqBtn') : $('#miniViz'))); } }
$('#eqBtn').onclick = (e) => toggleEq(undefined, e.currentTarget);


/* (v37) Smooth transitions: pausing fades out (180 ms) instead of cutting, playing fades back in, and
   skipping (next / previous) dips the song out before the next one rises in — nothing starts or stops
   with a click. The crossfade between songs as they end (Settings → Crossfade) is separate. */
const Fades = {
  get on() { return LS.get('smoothFades', true) !== false; },
  ok() { return this.on && P.ctx && P.ctx.state === 'running' && !Gapless.next?.cs; },
  ramp(el, from, to, ms) { const g = P.gains.get(el); if (!g) return; const t = P.ctx.currentTime; g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(from, t); g.gain.linearRampToValueAtTime(to, t + ms / 1000); },
  pend: 0, rise: false,
};
{
  const pause0 = P.pause.bind(P), play0 = P.play.bind(P), next0 = P.next.bind(P), prev0 = P.prev.bind(P);
  P.pause = function () {
    clearTimeout(Fades.pend);
    if (!Fades.ok() || this.audio.paused) return pause0();
    const el = this.audio; Fades.ramp(el, 1, 0, 180);
    Fades.pend = setTimeout(() => { if (el === P.audio) pause0(); P.gainTo(el, 1); }, 190);
  };
  P.play = function () {
    const fading = !!Fades.pend; clearTimeout(Fades.pend); Fades.pend = 0;
    if (Fades.ok()) { const el = this.audio; if (!el.paused && fading) { Fades.ramp(el, 0.3, 1, 220); return; } P.gainTo(el, 0); play0(); setTimeout(() => P.ctx && Fades.ramp(el, 0, 1, 260), 30); return; }
    play0();
  };
  const dip = (go) => {
    if (!Fades.ok() || P.audio.paused) return go();
    const el = P.audio; Fades.ramp(el, 1, 0, 140);
    setTimeout(() => { go(); if (P.audio !== el || el.src) { P.gainTo(P.audio, 0); Fades.rise = true; } P.gainTo(el, 1); }, 150);
  };
  P.next = function (user) { if (!user) return next0(user); dip(() => next0(user)); };
  P.prev = function () { dip(() => prev0()); };
  onAudio('playing', () => { if (!Fades.rise) return; Fades.rise = false; if (P.ctx) Fades.ramp(P.audio, 0, 1, 260); });
  // a safety net: never leave a song silent if it didn't start
  onAudio('pause', () => { if (Fades.rise && P.ctx) { Fades.rise = false; P.gainTo(P.audio, 1); } });
  // (v38) …or if a song failed (a missing file) in the middle of a fade, or the sound was asleep
  onAudio('error', () => { Fades.rise = false; clearTimeout(Fades.pend); Fades.pend = 0; if (P.ctx) P.gainTo(P.audio, 1); });
  onAudio('playing', () => setTimeout(() => {
    const g = P.gains?.get(P.audio);
    if (g && !Fades.pend && !Fades.rise && !P.audio.paused && !(+LS.get('xfade', 0)) && g.gain.value < 0.05) Fades.ramp(P.audio, g.gain.value, 1, 200);
  }, 450));
}

/* (v38) The queue running out isn't the end: with Autoplay on (the default), it carries on with your
   own music like the last song (Library radio), lined up a little before the end so it follows on
   without a gap. Off, playing stops as before. */
const Autoplay = {
  busy: false, at: -1,
  get on() { return LS.get('autoplay', true) !== false; },
  async go(now) {
    if (this.busy) return; this.busy = true;
    const t = P.current(), before = P.queue.length;
    try { if (t) await LibRadio.start(t, { quiet: true }); } finally { this.busy = false; }
    if (now) { if (P.queue.length > before) P.load(before, true); else { P.pause(); P.audio.currentTime = 0; } }
  },
};
onAudio('timeupdate', () => {
  const el = P.audio;
  if (!Autoplay.on || P.sleepMode || P.repeat !== 'off' || P.idx !== P.queue.length - 1 || Autoplay.at === P.idx || !isFinite(el.duration)) return;
  if (el.duration - el.currentTime > 25) return;
  Autoplay.at = P.idx; Autoplay.go(false);
});

/* (v38) Practice: for learning a song (on guitar, say). Slower or faster without the pitch changing
   (50–150%), and a loop over the part you're working on: set its start and end as it plays, or drag
   them on the seek bar. Keys: [ start, ] end, \\ no loop, Shift+, and Shift+. slower and faster, P opens it.
   The speed stays until you change it; a loop belongs to its song. */
const Practice = {
  rate: +LS.get('practiceRate', 1) || 1, a: null, b: null, tid: null, raf: 0,
  setRate(r) {
    this.rate = clamp(Math.round(r * 20) / 20, 0.5, 1.5); LS.set('practiceRate', this.rate);
    for (const el of P.els || [P.audio]) { el.preservesPitch = true; el.playbackRate = this.rate; }
    this.paint();
  },
  here() { const t = P.current(); if (t?.id !== this.tid) { this.tid = t?.id || null; this.a = this.b = null; } },
  setA() { this.here(); this.a = P.audio.currentTime; if (this.b != null && this.b <= this.a + 0.5) this.b = null; this.paint(); this.watch(); },
  setB() { this.here(); const t = P.audio.currentTime; if (this.a == null) this.a = Math.max(0, t - 8); if (t > this.a + 0.5) this.b = t; this.paint(); this.watch(); if (this.b != null) P.seek(this.a); },
  clear() { this.a = this.b = null; this.paint(); },
  /** While a loop is set and playing: back to its start the moment the end goes by. */
  watch() {
    cancelAnimationFrame(this.raf);
    const tick = () => {
      if (this.a == null || this.b == null || P.current()?.id !== this.tid) return;
      const el = P.audio;
      if (!el.paused && el.currentTime >= this.b) el.currentTime = this.a;
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  },
  paint() {
    const box = $('#abLoop'), d = P.audio.duration;
    const on = this.a != null && P.current()?.id === this.tid && isFinite(d) && d > 0;
    if (box) {
      box.hidden = !on;
      if (on) { box.style.left = `${(this.a / d) * 100}%`; box.style.width = `${(((this.b ?? this.a) - this.a) / d) * 100}%`; box.classList.toggle('open', this.b == null); }
    }
    const b = $('#dock-practice'); if (b) { b.classList.toggle('on', this.rate !== 1 || on); b.dataset.rate = this.rate !== 1 ? Math.round(this.rate * 100) + '%' : ''; }
    const pn = $('#practicePop'); if (pn) this.fill(pn);
  },
  fill(pn) {
    const fmtT = (x) => (x == null ? '—' : fmt(x));
    pn.querySelector('.pr-rate b').textContent = Math.round(this.rate * 100) + '%';
    pn.querySelector('#prRange').value = this.rate;
    pn.querySelector('.pr-loop-t').textContent = this.a == null ? 'No loop' : `${fmtT(this.a)} → ${fmtT(this.b)}`;
  },
  open(anchor) {
    $('#practicePop')?.remove();
    const pn = h('div', { class: 'practice-pop', id: 'practicePop', role: 'dialog', 'aria-label': 'Practice' });
    pn.innerHTML = `<div class="pr-rate"><button class="icon-btn" data-pr="slower" aria-label="Slower">−</button><b></b><button class="icon-btn" data-pr="faster" aria-label="Faster">+</button></div>
      <input type="range" id="prRange" min="0.5" max="1.5" step="0.05" aria-label="Speed">
      <div class="pr-row"><button class="bubble small" data-pr="a">Loop start</button><button class="bubble small" data-pr="b">Loop end</button><button class="linkish" data-pr="clear">Clear</button></div>
      <p class="pr-loop-t muted"></p><button class="linkish pr-reset" data-pr="reset">Normal speed</button>`;
    document.body.append(pn); this.fill(pn);
    const r = (anchor || $('#seekBar')).getBoundingClientRect();
    const top = Math.min(r.top, $('#dock')?.getBoundingClientRect().top ?? r.top);
    pn.style.left = `${clamp(r.left + r.width / 2 - 130, 8, innerWidth - 268)}px`; pn.style.bottom = `${innerHeight - top + 10}px`;
    pn.addEventListener('click', (e) => {
      const k = e.target.closest('[data-pr]')?.dataset.pr; if (!k) return;
      ({ slower: () => this.setRate(this.rate - 0.05), faster: () => this.setRate(this.rate + 0.05), a: () => this.setA(), b: () => this.setB(), clear: () => this.clear(), reset: () => this.setRate(1) })[k]();
    });
    pn.querySelector('#prRange').addEventListener('input', (e) => this.setRate(+e.target.value));
    const away = (e) => { if (!pn.contains(e.target) && !e.target.closest('#dock-practice')) { pn.classList.add('gone'); setTimeout(() => pn.remove(), 200); removeEventListener('pointerdown', away, true); } };
    setTimeout(() => addEventListener('pointerdown', away, true), 0);
  },
};
// a new song: its own loop (none), the same speed
onAudio('loadedmetadata', () => { for (const el of P.els || [P.audio]) { el.preservesPitch = true; el.playbackRate = Practice.rate; } Practice.here(); Practice.paint(); });
onAudio('play', () => { if (P.audio.playbackRate !== Practice.rate) P.audio.playbackRate = Practice.rate; if (Practice.b != null) Practice.watch(); });
// dragging the loop's ends on the seek bar
$('#abLoop')?.addEventListener('pointerdown', (e) => {
  const end = e.target.classList.contains('ab-a') ? 'a' : e.target.classList.contains('ab-b') ? 'b' : null; if (!end) return;
  e.preventDefault(); e.stopPropagation();
  const bar = $('#seekBar').getBoundingClientRect(), d = P.audio.duration;
  const mv = (ev) => { const x = clamp((ev.clientX - bar.left) / bar.width, 0, 1) * d; if (end === 'a') Practice.a = Math.min(x, (Practice.b ?? d) - 0.5); else Practice.b = Math.max(x, Practice.a + 0.5); Practice.paint(); };
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); Practice.watch(); };
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
});
