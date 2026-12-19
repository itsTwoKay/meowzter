// =====================================================================
// BOOT
// =====================================================================
/* Layout: where the player bar sits (bottom, top, left or right side) and which side the queue
   column is on. Everything but the player bar lives in one frame, which is simply placed in the space
   the bar leaves — so every panel, overlay and the open album follow along without knowing where it is.
   Edit mode (Settings → Appearance, or right-click the player bar) lets you drag them where you like. */
const Layout = {
  p: { dock: 'bottom', queue: 'left', ...(LS.get('layout', {}) || {}) },
  BAR: 82, SIDE: 270,
  apply() {
    const d = this.p.dock, html = document.documentElement, st = html.style;
    const ins = { t: d === 'top' ? this.BAR : 0, b: d === 'bottom' ? this.BAR : 0, l: d === 'left' ? this.SIDE : 0, r: d === 'right' ? this.SIDE : 0 };
    for (const [k, v] of Object.entries(ins)) st.setProperty(`--dock-${k}`, v + 'px');
    st.setProperty('--dock-h', ins.b + 'px');
    html.dataset.dock = d; html.dataset.queue = this.p.queue;
    $('#dock').classList.toggle('vert', d === 'left' || d === 'right');
    requestAnimationFrame(() => { dispatchEvent(new Event('resize')); fitGrid(); Stage._gl?.resize?.(); });
  },
  set(k, v) { if (this.p[k] === v) return; this.p[k] = v; LS.set('layout', this.p); this.apply(); },
  reset() { this.p = { dock: 'bottom', queue: 'left' }; LS.set('layout', this.p); this.apply(); },
  menu(x, y) {
    Menu.show(x, y, [
      { label: 'Player bar', sub: [['bottom', 'At the bottom'], ['top', 'At the top'], ['left', 'On the left'], ['right', 'On the right']].map(([k, l]) => ({ label: l, checked: this.p.dock === k, act: () => this.set('dock', k) })) },
      { label: 'Queue', sub: [['left', 'On the left'], ['right', 'On the right']].map(([k, l]) => ({ label: l, checked: this.p.queue === k, act: () => this.set('queue', k) })) },
      '-', { label: 'Player bar buttons…', act: () => Settings.open('dock') }, { label: 'Reset layout', act: () => this.reset() },
    ], { minWidth: 210 });
  },
  /** Edit mode: drag the player bar to any edge, the queue to either side (or click a spot). */
  edit(on) {
    this.editing = on;
    document.body.classList.toggle('layout-edit', on);
    $('#layoutEdit')?.remove();
    if (!on) return;
    if (!Q.open) Q.toggle(true);
    const ov = h('div', { class: 'lay-ov', id: 'layoutEdit' });
    ov.innerHTML = `<div class="lay-bar"><b>Edit layout</b><span>Drag the player bar to any edge of the window, and the queue to either side — or click a spot.</span><button class="bubble" data-lay="reset">Reset</button><button class="bubble pink" data-lay="done">Done</button></div>
      ${['top', 'bottom', 'left', 'right'].map((k) => `<button class="lay-zone dock-z z-${k}${this.p.dock === k ? ' on' : ''}" data-z="dock:${k}"><span>Player bar ${k === 'top' ? 'at the top' : k === 'bottom' ? 'at the bottom' : `on the ${k}`}</span></button>`).join('')}
      ${['left', 'right'].map((k) => `<button class="lay-zone q-z qz-${k}${this.p.queue === k ? ' on' : ''}" data-z="queue:${k}"><span>Queue on the ${k}</span></button>`).join('')}
      <div class="lay-grip lay-grip-dock" data-grip="dock" title="Drag the player bar">${icon('drag')} Player bar</div>
      <div class="lay-grip lay-grip-q" data-grip="queue" title="Drag the queue">${icon('drag')} Queue</div>`;
    document.body.append(ov);
    this.placeGrips();
    ov.addEventListener('click', (e) => {
      const z = e.target.closest('[data-z]'); if (z) { const [k, v] = z.dataset.z.split(':'); this.set(k, v); return this.edit(true); }
      const a = e.target.closest('[data-lay]')?.dataset.lay;
      if (a === 'done') this.edit(false); else if (a === 'reset') { this.reset(); this.edit(true); }
    });
    ov.addEventListener('pointerdown', (e) => {
      const g = e.target.closest('[data-grip]'); if (!g) return;
      e.preventDefault();
      const kind = g.dataset.grip, zones = $$(`.lay-zone[data-z^="${kind}:"]`, ov);
      ov.classList.add('dragging-' + kind);
      const ghost = h('div', { class: 'lay-ghost' }, kind === 'dock' ? 'Player bar' : 'Queue'); ov.append(ghost);
      let pick = null;
      const move = (ev) => {
        ghost.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 12}px)`;
        let best = null, bd = Infinity;
        for (const z of zones) { const r = z.getBoundingClientRect(), dx = Math.max(r.left - ev.clientX, 0, ev.clientX - r.right), dy = Math.max(r.top - ev.clientY, 0, ev.clientY - r.bottom), d = Math.hypot(dx, dy); if (d < bd) { bd = d; best = z; } }
        pick = bd < 220 ? best : null;
        zones.forEach((z) => z.classList.toggle('hot', z === pick));
      };
      const up = () => {
        removeEventListener('pointermove', move); removeEventListener('pointerup', up);
        ghost.remove(); ov.classList.remove('dragging-' + kind);
        if (pick) { const [k, v] = pick.dataset.z.split(':'); this.set(k, v); }
        this.edit(true);
      };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
      move(e);
    });
  },
  placeGrips() {
    const ov = $('#layoutEdit'); if (!ov) return;
    const put = (g, r) => { if (!g) return; g.style.left = Math.round(r.left + r.width / 2) + 'px'; g.style.top = Math.round(r.top + Math.min(r.height / 2, 40)) + 'px'; };
    put($('.lay-grip-dock', ov), $('#dock').getBoundingClientRect());
    const q = $('#qPanel').getBoundingClientRect(); put($('.lay-grip-q', ov), q.width > 20 ? q : { left: 0, top: 200, width: 120, height: 80 });
  },
};
Layout.apply();
addEventListener('resize', () => Layout.editing && requestAnimationFrame(() => Layout.placeGrips()));
$('#dock').addEventListener('contextmenu', (e) => { if (e.target.closest('input, #lyricsBtn, #queueBtn, #dlNowBtn, .np-wrap')) return; e.preventDefault(); Layout.menu(e.clientX, e.clientY); });

/* Resizable columns: drag the edge of the queue or the library sidebar. */
const Cols = {
  q: clamp(LS.get('qW', 316), 240, 560), side: clamp(LS.get('sideW', 210), 150, 420),
  apply() { const b = $('#body'); b.style.setProperty('--q-w', this.q + 'px'); b.style.setProperty('--side-w', this.side + 'px'); },
  drag(which, e) {
    e.preventDefault();
    const x0 = e.clientX, w0 = this[which], b = $('#body');
    b.classList.add('resizing');
    const sign = which === 'q' && Layout.p.queue === 'right' ? -1 : 1;
    // (v36) one width change per frame, however fast the mouse reports
    const move = (ev) => { this[which] = clamp(w0 + sign * (ev.clientX - x0), which === 'q' ? 240 : 150, which === 'q' ? 560 : 420); if (!this._raf) this._raf = requestAnimationFrame(() => { this._raf = 0; this.apply(); }); };
    const up = () => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); b.classList.remove('resizing');
      cancelAnimationFrame(this._raf); Grid.thaw?.();
      LS.set(which === 'q' ? 'qW' : 'sideW', this[which]);
      if (Stage.open) Stage._gl?.resize(); if (S.view === 'crate') { Crate?.resize(); placeCrateFade(); }
    };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  },
};
Cols.apply();
$('#splitQ').addEventListener('pointerdown', (e) => Cols.drag('q', e));
$('#splitSide').addEventListener('pointerdown', (e) => Cols.drag('side', e));
$('#sideToggle').onclick = () => { S.side = !S.side; LS.set('side', S.side); Glide.run(() => $('#body').classList.toggle('no-side', !S.side)); };
// (v29) every frame while the window is being resized, not once it's let go
{ let rz = 0; addEventListener('resize', () => { cancelAnimationFrame(rz); rz = requestAnimationFrame(() => { if ($('#songsBody')) drawSongRows(true); if (S.view === 'crate') placeCrateFade(); }); }); }

(async function boot() {
  if (POP) return Pop.boot(POP);
  if (WEB) await WebLink.ready; // (v36) the browser version: once the computer is reached
  Remote.host();
  Theme.apply();
  // the theme is known now: let colours animate from here on (not from the browser's white default)
  requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.remove('booting')));
  $('#body').classList.toggle('no-side', !S.side);
  P.setShuffle(P.shuffle, true); P.syncRepeat(); syncMute();
  const imported = Imports.load(); // alongside the library, so imported playlists are there on the first draw
  try { await loadLibrary(); await imported; Stream.restore(); } catch (e) { $('#main').innerHTML = `<p class="err">Couldn't reach the Meowzter server: ${esc(e.message)}. Is it still running?</p>`; return; }
  P.queue = P.queue.filter((id) => S.tracks[id]); if (P.idx >= P.queue.length) P.idx = P.queue.length - 1;
  Tabs.init(); renderSide(); renderMain(); Q.sync(); Suggest.mount($('#search'), 'lib'); document.documentElement.classList.toggle('less-motion', !!LS.get('lessMotion', false));
  if (!POP) { Buddies.start(); Social.start(); HubUI.load().then(() => Devices.start()); setTimeout(() => HubUI.fromLink(), 300); }
  Jobs.init();
  Spot.load().then(() => { if (Spot.count || S.source.id === 'spotify') { renderSide(); if (!TagTab.on && !SlskTab.on) renderMain(); } });
  SlskDl.watch(true); if (!POP) PhoneRemote.tick();
  setInterval(() => { if (!S.scanning && !document.hidden) pollScan(); }, 15000);
  if (!POP) { setTimeout(() => Releases.load(), 20000); setTimeout(() => Update.check(true), 30000); } // the folders are watched: a scan can start by itself
  // the other ways of getting music, and the VPN check
  Torr.config().then((c) => { if (c?.client?.kind) Torr.watch(); });
  Ytdl.watch(); VpnGuard.check().then(() => VpnGuard.watch());
  // when the app goes quiet, get the 3D case ready (context, textures, shaders) so the first CD you
  // open flies out without a stall
  (window.requestIdleCallback || ((f) => setTimeout(f, 400)))(() => {
    if (!GL || Stage._gl) return;
    const t = P.current(), a = (t && S.albumById.get(t.album_id)) || S.list.find((x) => !x.remote && !x.ghost);
    if (a) Stage.gl?.warm(Stage.caseData(a), a.has_art ? coverUrl(a) : null);
  }, { timeout: 2500 });
  requestAnimationFrame(() => { $('#main').scrollTop = Tabs.cur.scroll || 0; });
  // a song you don't have is found when you press play, not at start-up
  if (P.current() && !(P.current().lazy && !P.current().url)) { P.audio.src = srcOf(P.current()); const pos = LS.get('qpos', 0); P.audio.addEventListener('loadedmetadata', () => { if (pos) P.audio.currentTime = pos; setSeekUi(P.audio.currentTime, P.audio.duration); }, { once: true }); }
  // (v29) the player bar shows the song you left off on either way (a streamed one too, before it's found)
  if (P.current()) P.onTrack();
  pollScan();
  // the desktop window appears once the library is really there: fonts in, and the covers on screen decoded
  (async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    try { await Promise.race([document.fonts.ready, wait(800)]); } catch {}
    const imgs = $$('#main img').filter((im) => { const r = im.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }).slice(0, 30);
    await Promise.race([Promise.all(imgs.map((im) => (im.decode ? im.decode().catch(() => {}) : null))), wait(1200)]);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    try { window.ipc?.postMessage('ready'); } catch {}
  })();
  // while nothing's happening, sample the colours of covers not seen yet, so any album you open is tinted at once
  // (v30) the server works them out for the whole library and keeps them: take them all first
  setTimeout(async () => {
    try { const all = await (await fetch('/api/colors')).json(); let n = 0; for (const k in all) if (!S.colors[k]) { S.colors[k] = all[k]; n++; } if (n) saveColors(); } catch {}
    const todo = S.albums.filter((a) => !a.remote && a.has_art && !knownColor(a)).slice(0, 2000);
    let i = 0;
    const idle = window.requestIdleCallback || ((f) => setTimeout(() => f({ timeRemaining: () => 8 }), 250));
    const step = (dl) => {
      while (i < todo.length && colorQ.length < 48 && (!dl || dl.timeRemaining() > 4)) { if (!knownColor(todo[i])) wantColor(todo[i]); i++; }
      if (i < todo.length) idle(step, { timeout: 4000 });
    };
    idle(step, { timeout: 4000 });
  }, 2500);
  window.cdshelf = { Local, Tagr, LDB, Practice, Autoplay, PDrag, Glide, Appear, OffDrive, Tools, Keep, Install, LibRadio, LyTr, YearCard, Fades, Devices, WebLink, HubSetup, EqProfiles, EqUI, DockBtns, NpOrder, UiScale, AppMenu, ColorPick, sameRec, verOf, FrSave, HubUI, Blur, sampleColor, tinyBitmap, Replace, SlAuto, QuickGet, ArtFinder, knownColor, wantColor, slskFind, Missing, Tidy, compareTracks, Repair, toast, goArtist, Social, Share, bigImg, Buddies, ListSort, PlSide, SlskDl, SlskUser, Search, Slsk, Suggest, SlskTab, loadLibrary, renderSide, renderMain, Get, DlMark, DlNow, Spin, ArtistPage, Discover, Settings, Radio, LyFx, Stage, S, P, Q, Tabs, Hist, Repair, TorSetup, Lyr, Fsl, App, Tint, Theme, VGrid, AlbumSel, Grid, Layout, TlSel, Vol, TagEditor, TagPage, AutoTagger, Jobs, Gapless, ThumbRender, Spot, Slsk, SlskTab, SlskDl, SlskMenu, SlskUser, SlskBrowse, SlskChat, SlskLists, FolderPicker, Dlg, Settings, Imports, SlskBatch, SlskLink, SlAuto, QuickGet, LiveQ, Torr, Ytdl, VpnGuard, Discover, ArtistPage, Missing, Want, Ask, ArtNow, Place, MiniViz, Norm, LyFx, QuickGet, PlSide, Search, WebPl, Stream, Radio, Party, DnD, Have, WebDl, DockArt, TabFreeze, sameSong, SmartShuffle, Fill, Repair, DeleteLater, LyFree, Palette, Releases, YearView, Tidy, Identify, Taste, Downloads, PhoneRemote, PlayLog, Update, Scrobble, get Crate() { return Crate; } }; // handy from the dev console
})();

/* A music link dropped anywhere (from a browser, a chat…): the Search tab opens on it — what it is,
   with its download buttons. */
{
  const hasLink = (e) => !DnD.active && [...(e.dataTransfer?.types || [])].some((t) => t === 'text/uri-list' || t === 'text/x-moz-url');
  addEventListener('dragover', (e) => {
    if (!hasLink(e) || e.target.closest?.('input, textarea, #soAttach, .so-chat')) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; document.body.classList.add('link-over');
  });
  addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('link-over'); });
  // (v38) never left up: it goes the moment the drag stops coming (dragged away, let go elsewhere, Esc)
  let seen = 0;
  addEventListener('dragover', () => { seen = Date.now(); }, true);
  setInterval(() => { if (document.body.classList.contains('link-over') && Date.now() - seen > 350) document.body.classList.remove('link-over'); }, 200);
  for (const ev of ['dragend', 'blur', 'mouseleave', 'pointerdown']) addEventListener(ev, () => document.body.classList.remove('link-over'));
  addEventListener('drop', (e) => {
    document.body.classList.remove('link-over');
    if (e.defaultPrevented || !hasLink(e)) return;
    const raw = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '';
    const url = raw.split(/\r?\n/).find((l) => l && !l.startsWith('#'))?.trim();
    if (!url || !isLink(url)) return;
    e.preventDefault();
    SlskTab.show();
    const inp = $('#slQ'); if (inp) inp.value = url;
    Search.run(url);
  });
}

// a recent search, right-clicked: forgotten
addEventListener('contextmenu', (e) => {
  const b = e.target.closest?.('[data-recent]'); if (!b) return;
  e.preventDefault(); Slsk.forget(b.dataset.recent);
  const box = b.closest('.sl-recent'); b.remove();
  if (box && !box.querySelector('[data-recent]')) box.remove();
}, true);
