// =====================================================================
// THE STAGE — the live 3D jewel case (see case3d.js)
// =====================================================================
const GL = webglOK();
if (FLAT) $('.case-hint').textContent = '';
/* The open album with flat covers: just the cover — no 3D, no glow, no shine, no disc. It travels
   between its tile and the middle of the screen with a single eased move (one GPU transform, no
   springs, so nothing overshoots or bounces), and switching albums cross-fades. Same interface as the
   3D jewel-case stage, which is still used when "3D jewel cases" is picked in Settings. */
class FlatStage {
  constructor(stageEl, areaEl, { onMenu } = {}) {
    this.area = areaEl; this.visible = false; this.loading = false; this.anim = null; this.lidOpen = false;
    this.el = h('div', { class: 'fs-cover', hidden: '' });
    this.img = h('img', { alt: '', draggable: 'false', decoding: 'async' });
    this.el.append(this.img);
    stageEl.insertBefore(this.el, areaEl);
    this.el.addEventListener('contextmenu', (e) => { e.preventDefault(); onMenu?.(e); });
    addEventListener('resize', () => this.resize());
  }
  target() {
    const r = this.area.getBoundingClientRect();
    const s = Math.round(Math.max(120, Math.min(r.width * 0.84, r.height * 0.8, 660)));
    return { left: Math.round(r.left + (r.width - s) / 2), top: Math.round(r.top + (r.height - s) / 2), width: s, height: s };
  }
  place(t) { this.t = t; Object.assign(this.el.style, { left: t.left + 'px', top: t.top + 'px', width: t.width + 'px', height: t.height + 'px' }); }
  /** The transform that makes the cover sit exactly over `rect` (a grid tile, a crate slot). */
  over(rect) { const t = this.t; return `translate(${rect.left - t.left}px, ${rect.top - t.top}px) scale(${rect.width / t.width}, ${rect.height / t.height})`; }
  resize() { if (this.visible) this.place(this.target()); }
  /** Show the small cover at once (it's already decoded from the grid), then put the large one in
      its place the moment it's decoded — same size, same spot, so it simply gets sharper. */
  load(url, bg, small) {
    this.el.style.background = bg || '';
    if (!url) { this.img.removeAttribute('src'); this.el.classList.add('noart'); return Promise.resolve(); }
    this.el.classList.remove('noart');
    const img = this.img, k = this.key;
    // (v29) the album opens before its cover is decoded: a quiet box shows where it goes, and the
    // cover fades in over it the moment it's ready (no fade when it's the same album again)
    if (img.dataset.k !== k) { img.dataset.k = k; img.classList.add('pending'); }
    const shown = () => { if (this.key === k) img.classList.remove('pending'); };
    const decoded = (src) => { const im = new Image(); im.decoding = 'async'; im.src = src; return im.decode().then(() => im, () => null); };
    const big = decoded(url);
    const first = small ? Promise.race([decoded(small), new Promise((r) => setTimeout(r, 160))]) : big;
    return first.then((im) => {
      if (this.key !== k) return;
      if (im) { img.src = im.src; shown(); }
      if (small) big.then((b) => { if (b && this.key === k) { img.src = b.src; shown(); } else if (!im) shown(); });
      else if (!im) return new Promise((res) => { img.onload = img.onerror = () => { shown(); res(); }; img.src = url; });
    });
  }
  async setAlbum(cd, url, small) { this.loading = true; const k = (this.key = url + cd.id); await this.load(url, cd.bg, small); if (this.key === k) this.loading = false; }
  /** It simply fades in where it belongs — no flying from the tile. */
  show() {
    // if it was still fading out, it turns round from wherever it got to — no jump back to nothing
    const from = this.visible && !this.el.hidden ? +getComputedStyle(this.el).opacity : 0;
    this.anim?.cancel();
    this.visible = true; this.el.hidden = false;
    this.place(this.target());
    this.anim = this.el.animate([{ opacity: from, transform: from ? 'none' : 'scale(.985)' }, { opacity: 1, transform: 'none' }], { duration: Math.round(280 * (1 - from)) || 1, easing: 'cubic-bezier(.22, .61, .36, 1)' });
  }
  hide() {
    const op = getComputedStyle(this.el).opacity;
    this.anim?.cancel();
    const a = (this.anim = this.el.animate([{ opacity: op }, { opacity: 0 }], { duration: 200, easing: 'cubic-bezier(.16, 1, .3, 1)', fill: 'forwards' }));
    return a.finished.catch(() => {}).then(() => { if (this.anim === a) { this.visible = false; this.el.hidden = true; a.cancel(); } });
  }
  /** The next or previous album: the old cover fades away as the new one fades in, a little offset. */
  async swap(cd, url, dir = 1, small) {
    const old = this.img.cloneNode(); old.className = 'fs-old'; this.el.append(old);
    this.loading = true; const k = (this.key = url + cd.id);
    await this.load(url, cd.bg, small);
    if (this.key === k) this.loading = false;
    const ease = 'cubic-bezier(.22, .61, .36, 1)';
    this.img.animate([{ opacity: 0, transform: `translateX(${dir * 18}px)` }, { opacity: 1, transform: 'none' }], { duration: 360, easing: ease });
    old.animate([{ opacity: 1 }, { opacity: 0, transform: `translateX(${-dir * 18}px)` }], { duration: 300, easing: ease, fill: 'forwards' }).finished.then(() => old.remove(), () => old.remove());
  }
  frame() {} setTheme() {} recolor() {} setBooklet() {} warm() {} turn() {} toggleLid() {} setSpinning() {} setPaused() {}
}
const Stage = {
  el: $('#stage'), area: $('#caseArea'), info: $('#stageInfo'), canvas: $('#caseCanvas'),
  album: null, fromEl: null, fromCrate: false, open: false, lyrics: false,
  get gl() {
    if (!this._gl && FLAT) this._gl = new FlatStage(this.el, this.area, { onMenu: (e) => albumMenu(this.album, e.clientX, e.clientY, { fromStage: true }) });
    if (!this._gl && GL) { this._gl = new CaseStage(this.canvas, { flat: FLAT, onMiss: () => this.hide() }); this._gl.setTheme(true); } // the stage is always dark (album backdrop)
    return this._gl;
  },
  setAlbum(a, tintDelay = 0) {
    const changed = this.album && this.album !== a;
    this.album = a;
    Backdrop.set(a);
    Tint.later(tintDelay); // colours start changing straight away (each surface glides on its own, cheaply)
    Booklet.dress(a);
    this.renderInfo(); this.syncPlaying();
    if (changed) Motion.swap(this.info);
    if (!this.gl) this.area.innerHTML = `<div class="flat-case" style="--art:${esc(artCss(a))}"></div>`;
  },
  /** Get an album ready to open before it's clicked (on hover): cover decoded, backdrop and colours worked out. */
  prefetch(a) {
    if (!a || a.remote || this._pf === a.id) return;
    this._pf = a.id;
    const u = coverUrl(a, 'large'); if (u) { const im = new Image(); im.decoding = 'async'; im.src = u; im.decode().catch(() => {}); }
    Blur.get(a); if (a.has_art && !knownColor(a)) wantColor(a, () => {});
  },
  /** (v29) The open album's cover was replaced: the new one cross-fades in exactly where the old one
      is (no slide), the backdrop washes over to it, and the app's colours follow. */
  coverChanged(a) {
    if (!this.open || !a || this.album?.id !== a.id) return;
    this.album = a;
    // (flat: a straight cross-fade; the 3D case turns to its new cover, as it needs a direction)
    this.gl?.swap?.(this.caseData(a), coverUrl(a, FLAT ? 'large' : false), FLAT ? 0 : 1, FLAT ? coverUrl(a, true) : null);
    Backdrop.id = null; Backdrop.set(a);
    Tint.apply();
  },
  /** (v29) Details that arrive after the page opened fade in over the boxes that held their place. */
  fadeInfo() { const el = this.info; el.classList.remove('info-in'); void el.offsetWidth; el.classList.add('info-in'); },
  renderInfo() {
    if (this.album.remote) return this.renderRemote();
    const a = this.album, ts = a.tracks.map((id) => S.tracks[id]);
    const multi = new Set(ts.map((t) => t.disc || 1)).size > 1;
    let rows = '', lastDisc = null;
    ts.forEach((t, i) => {
      if (multi && t.disc !== lastDisc) { rows += `<div class="tl-disc">Disc ${t.disc || 1}</div>`; lastDisc = t.disc; }
      rows += `<div class="tl-row${t.off ? ' off' : ''}${t.off && t.url ? ' streamed' : ''}" role="button" tabindex="0" draggable="true" data-i="${i}" data-t="${t.id}" style="--i:${i}"><span class="n">${String(t.track ?? i + 1).padStart(2, '0')} .</span>
        <span class="tt"><span class="tt-name">${esc(t.title)}${OffDrive.mark(t)}${WAVE}</span>${t.artist && t.artist !== a.artist ? `<small>${artistLinks(t.artist)}</small>` : ''}</span>${starsHtml(t.id)}<span class="d">${fmt(t.duration)}</span></div>`;
    });
    const plays = albumStats(a).plays;
    const meta = [a.off ? 'Not on this computer: streams instead' : '', a.year, a.genre, `${ts.length} song${ts.length === 1 ? '' : 's'}`, fmtLong(a.duration), a.format, plays ? `${plays} play${plays === 1 ? '' : 's'}` : ''].filter(Boolean).map(esc).join(' · ');
    const playing = P.current()?.album_id === a.id && !P.audio.paused;
    const top = [a.artist, a.year, `${ts.length} track${ts.length === 1 ? '' : 's'}`].filter(Boolean).map(esc).join(' - ');
    this.info.innerHTML = `<div class="al-top">${this.artistLink(a.artist)}${top.slice(esc(a.artist || '').length)}</div><h2 class="al-title">${esc(a.title)}</h2><div class="meta">${meta}</div>
      <div class="stage-actions">
        <button class="bubble pink" data-act="play">${icon(playing ? 'pause' : 'play')} ${playing ? 'Pause' : 'Play'}</button>
        <button class="bubble" data-act="shuffle">${icon('shuffle')} Shuffle</button>
        <button class="bubble" data-act="queue">${icon('queue')} Queue</button>
        <button class="bubble" data-act="lyrics" aria-pressed="${this.lyrics}">${icon('lyrics')} Lyrics</button>
        <button class="bubble" data-act="tags">${icon('tag')} Edit tags</button>
        ${Repair.ok(a) ? '' : `${Repair.dupes(a).length ? `<button class="bubble warn-b" data-act="fixdup">Fix conflict</button>` : ''}${Repair.gappy(a) ? `<button class="bubble warn-b" data-act="findmiss">Find missing</button>` : ''}${Repair.dupes(a).length || Repair.gappy(a) ? `<button class="bubble ghost" data-act="tagok">Issue resolved</button>` : ''}`}
        <button class="bubble" data-act="more" aria-label="More">•••</button>
      </div>
      <div class="tracklist">${rows}</div>
      <div class="lyrics-view" id="lyricsView" aria-live="off"></div>`;
    this.info.classList.toggle('lyrics-mode', this.lyrics);
    if (this.lyrics) Lyr.mount();
    Missing.fill(a);
  },
  /** The artist's name: click for their albums in your library; right-click for everything they've made. */
  artistLink(name) { return name ? `<button class="al-artist" data-artist="${esc(name)}">${esc(name)}</button>` : ''; },
  /** A Spotify album's songs as the queue holds them (yours where you have them, else streamed). */
  remoteIds() { const a = this.album; if (a.sp?.image) P.ctxNext = new Map((a.sp.tracks || []).map((t) => [norm(t.title), a.sp.image])); return (a.sp?.tracks || []).map((t) => Stream.track({ artist: t.artist || a.artist, title: t.title, album: a.title, ms: t.ms, image: a.sp?.image, src: t.src || '', id: t.id || '', url: t.url || '' })); },
  /** A Spotify album: everything about it, but it opens in Spotify rather than playing here. */
  renderRemote() {
    const a = this.album, x = a.sp, ts = x.tracks || [];
    // (v29) still being looked up: the page is already open, with boxes where the songs will be
    const pend = x.pending === true;
    const multi = new Set(ts.map((t) => t.disc || 1)).size > 1;
    let rows = pend ? Skel.rows(8) : x.pending === 'none' ? '<p class="muted al-none">Couldn’t find its songs.</p>' : '', lastDisc = null;
    ts.forEach((t, i) => {
      if (multi && t.disc !== lastDisc) { rows += `<div class="tl-disc">Disc ${t.disc || 1}</div>`; lastDisc = t.disc; }
      const m = { artist: t.artist || a.artist, title: t.title }, have = Have.song(m), wid = have ? '' : Stream.id(m), st = wid ? Stream.state(S.tracks[wid]) : '';
      rows += `<div class="tl-row${have ? '' : a.remote === 'web' ? ' remote' : ' remote missing'}${st === 'ready' ? ' streamed' : ''}" data-i="${i}"${wid ? ` data-w="${wid}"` : ` data-tid="${have}"`} style="--i:${i}"><span class="n">${String(t.no ?? i + 1).padStart(2, '0')} .</span>
        <span class="tt"><span class="tt-name">${esc(t.title)}${t.explicit ? ' <span class="tl-e" title="Explicit">E</span>' : ''}</span>${t.artist && t.artist !== a.artist ? `<small>${artistLinks(t.artist)}</small>` : ''}</span><span></span><span class="d">${fmt((t.ms || 0) / 1000)}</span></div>`;
    });
    const kind = { album: 'Album', single: 'Single', compilation: 'Compilation' }[x.album_type] || '';
    const added = x.added_at ? new Date(x.added_at * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
    const top = [a.artist, a.year, pend ? '' : `${ts.length} track${ts.length === 1 ? '' : 's'}`].filter(Boolean).map(esc).join(' - ');
    const meta = pend ? '' : [kind, x.release_date && x.release_date.length > 4 ? x.release_date : '', fmtLong(a.duration), added ? `saved ${added}` : ''].filter(Boolean).map(esc).join(' · ');
    this.info.innerHTML = `<div class="al-top">${this.artistLink(a.artist)}${top.slice(esc(a.artist || '').length)}</div><h2 class="al-title">${esc(a.title)}</h2><div class="meta">${meta}</div>
      ${a.remote === 'web' && pend ? '<div class="sp-where"><i class="sk-b sk-s" style="width:180px"></i></div>' : a.remote === 'web' ? `<div class="sp-where">${((n) => (n ? `${n} of these on this computer — the rest stream` : 'Streams — not on this computer'))(ts.filter((t) => Have.song({ artist: t.artist || a.artist, title: t.title })).length)}</div>` : `<div class="sp-where"><span class="sp-badge inline">${Spot.badge()}</span>In your Spotify library — not on this computer</div>`}
      <div class="stage-actions">
        <button class="bubble pink" data-act="rplay">${icon('play')} Play</button>
        <button class="bubble" data-act="rshuffle">${icon('shuffle')} Shuffle</button>
        <button class="bubble" data-act="quickget">${icon('dl')} Download</button>
        ${a.remote === 'web' ? `<button class="bubble" data-act="queue">${icon('queue')} Queue</button>` : `<button class="bubble" data-act="spotify">${icon('popout')} Open in Spotify</button>`}
        <button class="bubble" data-act="more" aria-label="More">•••</button>
      </div>
      <div class="tracklist">${rows}</div>
      ${x.copyright ? `<p class="sp-copy">${esc(x.copyright)}</p>` : ''}`;
    this.info.classList.remove('lyrics-mode');
  },
  syncPlaying() {
    if (!this.album) return;
    const cur = P.current(), here = !!(cur && cur.album_id === this.album.id), spinning = here && !P.audio.paused;
    this.gl?.setSpinning(spinning);
    $$('.tl-row', this.info).forEach((r) => r.classList.toggle('now', r.dataset.t === cur?.id));
    const pb = $('[data-act="play"]', this.info);
    if (pb) pb.innerHTML = `${icon(spinning ? 'pause' : 'play')} ${spinning ? 'Pause' : 'Play'}`;
  },
  setLyrics(on) {
    this.lyrics = on;
    this.info.classList.toggle('lyrics-mode', on);
    $('[data-act="lyrics"]', this.info)?.setAttribute('aria-pressed', on);
    $('#lyricsBtn').setAttribute('aria-pressed', on && this.open);
    if (on) Lyr.mount();
  },
  caseData(a) {
    const c = knownColor(a) || { c: '#e9ecf3', t: '#1d1d1f' };
    return { id: a.id, title: a.title, artist: a.artist, color: c.c, textColor: c.t, bg: a.has_art ? '' : fallbackArt(a), tracks: a.remote ? (a.sp?.tracks || []).map((t) => t.title || '') : (a.tracks || []).map((id) => S.tracks[id]?.title || '') };
  },
  clearOut() { for (const x of this.outAnims || []) x.cancel(); this.outAnims = null; },
  async show(a, fromEl, fromRect) {
    if (!a) return;
    this.clearOut(); // (reopened while it was still fading out)
    // the same album clicked again and again: one opening, not a pile of them
    const now = performance.now();
    if (this.album === a && now - (this.shownAt || 0) < 450) return;
    this.shownAt = now;
    // a new album always opens on its songs, even if lyrics were showing before
    if (this.lyrics && this.album !== a) this.setLyrics(false);
    // (open but never shown — a cover that never came — counts as closed, so clicks keep working)
    if (this.open && !this.el.hidden) return this.switchTo(a, 1);
    this.open = true;
    const gl = this.gl;
    // everything is built and the cover decoded first; then it all fades in together, in one frame
    this.setAlbum(a, 0);
    $('#lyricsBtn').setAttribute('aria-pressed', this.lyrics);
    const img = FLAT ? null : fromEl?.querySelector('.tile-img.ready');
    this.fromEl = img ? fromEl : null; this.fromCrate = !FLAT && !img && !!fromRect;
    if (gl) {
      if (!knownColor(a) && a.has_art) wantColor(a, () => { if (this.album === a) gl.recolor(this.caseData(a)); });
      const loaded = gl.setAlbum(this.caseData(a), coverUrl(a, FLAT ? 'large' : false), FLAT ? coverUrl(a, true) : null);
      // (v29) opens at once: a cover that's already decoded is there in the first frame; one that isn't
      // fades in over its box when it arrives (the 3D case waits a touch longer for its texture)
      await Promise.race([loaded, new Promise((r) => setTimeout(r, FLAT ? 60 : 150))]).catch(() => {});
      if (!this.open || this.album !== a) return;
    }
    this.el.hidden = false;
    this.el.getBoundingClientRect(); // styles settle before the fade starts, so its first frame isn't a long one
    requestAnimationFrame(() => {
      if (!this.open) return;
      document.body.classList.add('stage-open'); this.el.classList.add('on');
      if (!gl) return;
      gl.show(img ? img.getBoundingClientRect() : fromRect || null, this.area);
      const el = this.fromEl;
      if (el) requestAnimationFrame(() => { if (this.open && this.fromEl === el) el.classList.add('pulled'); });
      if (this.fromCrate) Crate?.setHidden(a.id);
    });
  },
  switchTo(a, dir = 1) {
    if (!a || a === this.album) return;
    if (this.lyrics) this.setLyrics(false);
    this.release();
    this.setAlbum(a, 0);
    this.gl?.swap(this.caseData(a), coverUrl(a, FLAT ? 'large' : false), dir, FLAT ? coverUrl(a, true) : null);
  },
  /** Stop hiding the grid tile / crate case the open CD came from. */
  /** Stop hiding the grid tile the case came from. When the case has just landed on it, swap in the
      same frame (no fade), so the hand-back is seamless. */
  release(landed) {
    const el = this.fromEl;
    if (el) {
      if (landed) { el.classList.add('landing'); requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('landing'))); }
      el.classList.remove('pulled');
    }
    this.fromEl = null;
    if (this.fromCrate) { Crate?.setHidden(null); this.fromCrate = false; }
  },
  /** Where the case should fly back to: its crate slot or its grid tile, if one is on screen. */
  homeRect() {
    const a = this.album;
    if (S.view === 'crate' && Crate && crateEl?.isConnected && crateAlbum()?.id === a.id) {
      if (!this.fromCrate) { this.release(); this.fromCrate = true; Crate.setHidden(a.id); }
      return Crate.centerRect();
    }
    const el = this.fromEl?.isConnected ? this.fromEl : $(`.tile[data-a="${a.id}"]`);
    const img = el?.querySelector('.tile-img.ready'), r = img?.getBoundingClientRect();
    if (!r || r.bottom < 0 || r.top > innerHeight) return null;
    if (el !== this.fromEl) { this.release(); this.fromEl = el; el.classList.add('pulled'); }
    return r;
  },
  async hide() {
    if (!this.open) return;
    this.open = false;
    // (v29) keys go straight back to the page (Page Down, arrows, Space scroll it at once), not to a
    // button of the album that's fading out
    const ae = document.activeElement;
    if (ae && this.el.contains(ae)) { const back = this.fromEl?.isConnected ? this.fromEl : $('#main'); back.focus?.({ preventScroll: true }); if (document.activeElement === ae) ae.blur(); }
    // (v30) the album fades out as one piece — text, buttons, songs, backdrop and cover together, the
    // same curve for all (each part fading on its own timing left words floating over the grid)
    const parts = [...this.el.children].filter((el) => FLAT || el.id !== 'caseCanvas');
    this.outAnims = parts.map((el) => el.animate([{ opacity: getComputedStyle(el).opacity }, { opacity: 0 }], { duration: 220, easing: 'cubic-bezier(.16, 1, .3, 1)', fill: 'forwards' }));
    this.el.classList.remove('on'); document.body.classList.remove('stage-open');
    $('#lyricsBtn').setAttribute('aria-pressed', false);
    Tint.later(0); // back to the playing album's colours, starting now
    if (this.gl) await this.gl.hide(FLAT ? null : this.homeRect());
    await Promise.all((this.outAnims || []).map((x) => x.finished.catch(() => {})));
    if (this.open) return;
    this.el.hidden = true;
    this.clearOut();
    this.release(true);
  },
  toggleLid() { this.gl?.toggleLid(); },
};
$('#stageClose').onclick = () => Stage.hide();
Stage.info.addEventListener('contextmenu', (e) => {
  const art = e.target.closest('[data-artist]'); if (!art) return; e.preventDefault();
  const n = art.dataset.artist;
  Menu.show(e.clientX, e.clientY, [{ label: 'Their albums in your library', act: () => ArtistPage.local(n) }, { label: `Find more from ${n}`, act: () => ArtistPage.open(n) }, { label: 'Search Soulseek', act: () => slskFind(slWords(n)) }]);
});
$('#stageVeil').onclick = () => Stage.hide();
Stage.info.addEventListener('click', (e) => {
  const a = Stage.album;
  const art = e.target.closest('[data-artist]'); if (art) return ArtistPage.open(art.dataset.artist);
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (a?.remote) {
    if (act === 'spotify') Spot.open(a);
    else if (act === 'quickget') {
      // an album you don't have whose songs are known: every one of them, whoever has which
      const want = a.sp?.tracks?.length ? a.sp.tracks.map((t, i) => ({ title: t.title, artist: t.artist || a.artist, no: t.no || i + 1, disc: t.disc || 1, ms: t.ms || 0, src: t.src || '', id: t.id || '', url: t.url || '' })) : null;
      const web = () => WebDl.album({ name: a.title, owner: a.artist, image: a.sp?.image || '', tracks: want || [] });
      QuickGet.album({ artist: a.artist, album: a.title, image: a.sp?.image, want }, { play: false, fallback: want ? web : null });
      $(`[data-act="quickget"]`, Stage.info)?.classList.add('busy');
    }
    else if (act === 'rplay' || act === 'rshuffle') P.playList(Stage.remoteIds(), 0, act === 'rshuffle');
    else if (act === 'queue') { P.enqueue(Stage.remoteIds()); toast(`Queued ${a.title}`); }
    else if (e.target.closest('.tl-row[data-i]')) P.playList(Stage.remoteIds(), +e.target.closest('.tl-row').dataset.i);
    else if (act === 'more') { const r = e.target.getBoundingClientRect(); if (a.remote === 'web') Menu.show(r.left, r.bottom + 6, Want.album({ artist: a.artist, album: a.title, image: a.sp?.image })); else Spot.menu(a, r.left, r.bottom + 6); }
    return;
  }
  if (act === 'play') { if (P.current()?.album_id === a.id) P.toggle(); else P.playList(a.tracks, 0); }
  else if (act === 'shuffle') { if (P.current()?.album_id === a.id) { P.setShuffle(true); toast('Shuffled the rest of this album'); } else P.playList(a.tracks, 0, true); }
  else if (act === 'queue') { P.enqueue(a.tracks); toast(`Queued ${a.title}`); }
  else if (act === 'lyrics') Stage.setLyrics(!Stage.lyrics);
  else if (act === 'tags') TagStudio.open(a.id);
  else if (act === 'fixdup') Repair.conflict(a);
  else if (act === 'findmiss') Repair.missing(a);
  else if (act === 'tagok') { Repair.resolved(a); }
  else if (act === 'more') { const r = e.target.getBoundingClientRect(); albumMenu(a, r.left, r.bottom + 6); }
  else if (e.target.closest('.ly-line[data-t]')) { const t = +e.target.closest('.ly-line').dataset.t; P.seek(t); if (P.audio.paused) P.play(); }
  else {
    const row = e.target.closest('.tl-row'); if (!row || row.classList.contains('remote')) return;
    // Ctrl+click picks songs one by one, Shift+click picks a run of them; a plain click plays
    if (e.ctrlKey || e.metaKey || e.shiftKey) return TlSel.click(+row.dataset.i, e);
    TlSel.clear();
    if (P.current()?.id === row.dataset.t) P.toggle(); else P.playList(a.tracks, +row.dataset.i);
  }
});
/** Picking songs in the open album's tracklist, to drag them or right-click them together. */
const TlSel = {
  set: new Set(), anchor: null,
  rows() { return $$('.tl-row[data-t]', Stage.info); },
  fresh() { if (this.for !== Stage.album) { this.set.clear(); this.anchor = null; this.for = Stage.album; } },
  click(i, e) {
    this.fresh();
    if (e.shiftKey && this.anchor != null) {
      if (!(e.ctrlKey || e.metaKey)) this.set.clear();
      for (let k = Math.min(i, this.anchor); k <= Math.max(i, this.anchor); k++) this.set.add(k);
    } else { if (this.set.has(i)) this.set.delete(i); else this.set.add(i); this.anchor = i; }
    this.sync();
  },
  all() { this.fresh(); this.rows().forEach((r) => this.set.add(+r.dataset.i)); this.sync(); },
  clear() { this.fresh(); if (!this.set.size && this.anchor == null) return; this.set.clear(); this.anchor = null; this.sync(); },
  ids() { this.fresh(); return this.rows().filter((r) => this.set.has(+r.dataset.i)).map((r) => r.dataset.t); },
  sync() {
    for (const r of this.rows()) { const on = this.set.has(+r.dataset.i); r.classList.toggle('sel', on); r.setAttribute('aria-selected', on); }
    const c = $('#tlSelN', Stage.info); if (c) { c.hidden = this.set.size < 1; c.textContent = this.set.size ? `${this.set.size} selected` : ''; }
  },
};
Stage.info.addEventListener('mousedown', (e) => { if ((e.shiftKey || e.ctrlKey) && e.target.closest('.tl-row')) e.preventDefault(); });
Stage.info.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('tl-row')) { e.preventDefault(); e.stopPropagation(); e.target.click(); } });
Stage.info.addEventListener('dragstart', (e) => {
  const row = e.target.closest('.tl-row'); if (!row) return;
  TlSel.fresh();
  const many = TlSel.set.size > 1 && TlSel.set.has(+row.dataset.i);
  const ids = many ? TlSel.ids() : [row.dataset.t];
  DnD.start(e, ids, many ? `${ids.length} songs` : S.tracks[row.dataset.t]?.title || 'Song');
  // the queue slides out over the album straight away, ready for the drop
  if (!Q.open && !Q.peek) setTimeout(() => { if (DnD.active) { DnD.peeked = true; Q.peek = true; Q.sync(); } }, 60);
  // ...and the album steps aside, back to your albums, so the playlists in the sidebar can take the drop too
  setTimeout(() => { if (DnD.active && Stage.open) { Stage.dragOut = true; Stage.hide(); } }, 240);
});
Stage.info.addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.tl-row'); if (!row) return;
  if (Stage.album?.remote && row.dataset.i != null) {
    e.preventDefault();
    if (row.dataset.tid) return trackMenu([row.dataset.tid], e.clientX, e.clientY);
    const a = Stage.album, t = a.sp?.tracks?.[+row.dataset.i]; if (!t) return;
    return Menu.show(e.clientX, e.clientY, [{ label: 'Play from here', act: () => P.playList(Stage.remoteIds(), +row.dataset.i) }, '-', ...Want.song({ artist: t.artist || a.artist, title: t.title, album: a.title, ms: t.ms, image: a.sp?.image })]);
  }
  if (row.classList.contains('remote') || row.dataset.miss) return;
  e.preventDefault();
  const i = +row.dataset.i;
  TlSel.fresh();
  if (!TlSel.set.has(i)) { TlSel.set = new Set([i]); TlSel.anchor = i; TlSel.sync(); }
  trackMenu(TlSel.ids(), e.clientX, e.clientY);
});

/** The open CD's backdrop: its own cover, blown up and darkened, cross-fading between albums. */
/* Backdrops, MusicBee style: the cover melted into a soft field of its own colours.
   Each one is blurred once on a small canvas (cheap, and as smooth as a real lens blur), cached,
   then simply scaled up by the GPU. Used behind the open CD and the full-screen lyrics. */
const Blur = {
  cache: new Map(), loading: new Map(), keep: [],
  /** A small tile of grey noise, made once, laid over every backdrop as dither. */
  noise() {
    if (this._n) return this._n;
    const c = this._n = document.createElement('canvas'); c.width = c.height = 96;
    const g = c.getContext('2d'), px = g.createImageData(96, 96), d = px.data;
    for (let i = 0; i < d.length; i += 4) { const v = 128 + (Math.random() - 0.5) * 14; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; }
    g.putImageData(px, 0, 0); return c;
  },
  get(a) {
    if (!a) return Promise.resolve(null);
    const k = colorKey(a);
    if (this.cache.has(k)) return Promise.resolve(this.cache.get(k));
    if (this.loading.has(k)) return this.loading.get(k);
    if (serverColor(a)) {
      /* (v30) a library cover's backdrop is made by the server once and kept: here it's only
         fetched and decoded (off the main thread), so opening an album paints nothing itself */
      const url = `/api/backdrop/${a.id}?v=${a.art_v}`, im = new Image(); im.decoding = 'async'; im.src = url;
      const job = im.decode().then(() => url, () => null).then((u) => {
        if (!u) { this.loading.delete(k); return this.get({ ...a, remote: 'here' }); } // the server couldn't: paint it here
        this.cache.set(k, u); this.keep.push(im); if (this.keep.length > 24) this.keep.shift(); // decoded ones stay ready
        return u;
      });
      this.loading.set(k, job);
      return job.finally(() => this.loading.delete(k));
    }
    const job = new Promise((res) => {
      const draw = (src) => {
        /* Big enough that stretching it to the screen stays smooth, with a fine noise layer laid
           over it so the soft gradients don't fall into bands. All canvas drawing (GPU) and an async
           encode — nothing reads pixels back, so the page never waits on it. */
        const W = 640, H = 400, out = document.createElement('canvas');
        out.width = W; out.height = H;
        const o = out.getContext('2d');
        o.filter = 'blur(38px)';
        o.drawImage(src, -W * 0.12, -H * 0.3, W * 1.24, W * 1.24);
        o.filter = 'blur(14px)';
        o.globalAlpha = 0.6; o.drawImage(out, 0, 0); o.globalAlpha = 1; o.filter = 'none';
        o.fillStyle = 'rgba(0,0,0,.42)'; o.fillRect(0, 0, W, H); // the backdrop's dimming, baked in
        o.globalCompositeOperation = 'overlay'; o.globalAlpha = 0.5;
        o.fillStyle = o.createPattern(Blur.noise(), 'repeat'); o.fillRect(0, 0, W, H);
        src.close?.();
        out.toBlob((b) => { const url = b ? URL.createObjectURL(b) : null; this.cache.set(k, url); res(url); }, 'image/png');
      };
      if (!a.has_art) {
        const c = document.createElement('canvas'); c.width = c.height = 40;
        const g = c.getContext('2d'), n = hashNum(a.id), h = n % 360;
        const grd = g.createLinearGradient(0, 0, 40, 40); grd.addColorStop(0, `hsl(${h} 70% 55%)`); grd.addColorStop(1, `hsl(${(h + 80) % 360} 70% 45%)`);
        g.fillStyle = grd; g.fillRect(0, 0, 40, 40); draw(c); return;
      }
      tinyBitmap(coverUrl(a, true), 48).then((b) => {
        if (!b) { this.cache.set(k, null); return res(null); }
        idle(() => { try { draw(b); } catch { this.cache.set(k, null); res(null); } });
      });
    });
    this.loading.set(k, job);
    return job.finally(() => this.loading.delete(k));
  },
};
/** The open CD's backdrop, cross-fading between albums. */
/* The blurred cover behind an open album: the new one fades in on top of the old (which stays fully
   there underneath until it's covered), so flipping albums is one smooth wash, never a dip. */
const Backdrop = {
  layers: [$('#sbgA'), $('#sbgB')], cur: 0, id: null,
  async set(a) {
    if (!a || this.id === a.id) return;
    this.id = a.id;
    const url = await Blur.get(a);
    if (this.id !== a.id) return;
    const next = this.layers[1 - this.cur], prev = this.layers[this.cur];
    clearTimeout(this.t);
    next.style.setProperty('--blur', url ? `url("${url}")` : 'none');
    prev.style.zIndex = '0'; next.style.zIndex = '1';
    next.classList.remove('on'); void next.offsetWidth; next.classList.add('on');
    this.t = setTimeout(() => { if (this.layers[this.cur] !== prev) prev.classList.remove('on'); }, 950);
    this.cur = 1 - this.cur;
  },
};

