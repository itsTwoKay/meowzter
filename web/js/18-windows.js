// =====================================================================
// SEPARATE WINDOWS — the tag editor, Album Auto-Tagger, artwork finder, lyrics and queue can each
// live in their own window (a real OS window in the desktop app, so it can sit on another monitor).
// The main window plays the music; the others mirror it and send it commands over a BroadcastChannel.
// =====================================================================
/** Pass a (possibly big) list of songs to a window that's about to open. */
const Handoff = {
  put(data) {
    const k = Math.random().toString(36).slice(2, 10);
    try {
      const now = Date.now();
      for (let i = localStorage.length - 1; i >= 0; i--) { // tidy up old ones
        const key = localStorage.key(i);
        if (key?.startsWith('cdshelf.h.')) { try { if (now - JSON.parse(localStorage.getItem(key)).t > 864e5) localStorage.removeItem(key); } catch { localStorage.removeItem(key); } }
      }
      localStorage.setItem('cdshelf.h.' + k, JSON.stringify({ t: now, data }));
    } catch { /* storage full or off */ }
    return k;
  },
  take(k) { try { return JSON.parse(localStorage.getItem('cdshelf.h.' + k))?.data ?? null; } catch { return null; } },
};
/** Close this separate window (the desktop app closes its own windows; a browser closes the popup). */
function closeWin() { if (window.ipc && window.__cdshelfDesktop) window.ipc.postMessage('window:close'); else window.close(); }
const Win = {
  desktop: () => !!(window.ipc && window.__cdshelfDesktop),
  /** Open (or bring forward) a separate window. Returns false if the browser blocked it. If the
      desktop app can't open one, `fallback` runs instead (the tool opens inside this window). */
  fallbacks: {},
  open(kind, params = {}, { w = 960, h = 720, title = 'Meowzter', fallback = null } = {}) {
    const url = `${location.origin}/?${new URLSearchParams({ pop: kind, ...params })}`;
    if (this.desktop()) { this.fallbacks[kind] = fallback; window.ipc.postMessage('window:open:' + JSON.stringify({ key: kind, url, title, w, h, dark: Theme.dark })); return true; }
    const win = window.open(url, 'cdshelf-' + kind, `popup=yes,width=${w},height=${h}`);
    if (win) { try { win.focus(); } catch { /* fine */ } return true; }
    return false;
  },
};
window.__cdshelfPopFailed = (kind) => {
  const f = Win.fallbacks[kind]; Win.fallbacks[kind] = null;
  if (f) { f(); toast.err("Couldn't open a separate window, so it opened here"); } else toast.err("Couldn't open a separate window");
};
const Remote = {
  ch: 'BroadcastChannel' in window ? new BroadcastChannel('cdshelf') : null,
  state: null,
  post(m) { try { this.ch?.postMessage(m); } catch { /* window closing */ } },
  // ---- the main window: answers questions, runs commands, tells everyone what's playing
  host() {
    if (!this.ch) return;
    this.ch.onmessage = (e) => {
      const m = e.data || {};
      if (m.type === 'hello') { this.qsig = null; this.publish(); this.look(); }
      else if (m.type === 'cmd') this.run(m);
      else if (m.type === 'jobs') { Jobs.expect = true; Jobs.watch(); }
      else if (m.type === 'artnow') ArtNow.set(m.ids, m.url);
    };
    setInterval(() => { if (!P.audio.paused) this.publish(); }, 2000);
    ['play', 'pause', 'seeked', 'loadedmetadata'].forEach((ev) => P.els.forEach((el) => el.addEventListener(ev, () => { if (el === P.audio) this.soon(); })));
  },
  soon: debounce(() => Remote.publish(), 40),
  publish() {
    const a = P.audio;
    this.post({ type: 'state', track: P.current()?.id || null, playing: !a.paused, time: a.currentTime || 0, dur: a.duration || 0, at: Date.now(),
      queue: P.queue, idx: P.idx, shuffle: P.shuffle, repeat: P.repeat, vol: Vol.pos, muted: a.muted, soft: P.soft, softName: P.softName, ...this.extras() });
  },
  /** (v29) A separate window only has the library: the songs in the queue that aren't files here
      (streamed, from Soulseek, from a friend), their albums and their pictures go along whenever the
      queue changes, so the window shows every song with its cover. */
  extras() {
    const sig = P.queue.join(',');
    if (sig === this.qsig) return {};
    this.qsig = sig;
    const tracks = {}, albums = {}, art = {};
    for (const id of P.queue) {
      const t = S.tracks[id]; if (!t || (t.path && !t.live)) continue;
      tracks[id] = t;
      const al = t.album_id && S.albumById.get(t.album_id);
      if (al && !albums[al.id]) { albums[al.id] = al; const u = ArtNow.m.get(al.id); if (u) art[al.id] = u; }
    }
    try { return { extra: JSON.parse(JSON.stringify({ tracks, albums, art })) }; } catch { return {}; }
  },
  /** (v29) The main window's theme and colours, for the separate windows to wear too. */
  look() { if (!POP) this.post({ type: 'look', theme: Theme.pref, tint: Tint.target || null }); },
  run({ cmd, args = [] }) {
    switch (cmd) {
      case 'toggle': P.toggle(); break;
      case 'next': P.next(true); break;
      case 'prev': P.prev(); break;
      case 'seek': P.seek(args[0]); break;
      case 'load': P.load(args[0], true); break;
      case 'playList': P.playList(args[0], args[1] || 0, args[2]); break;
      case 'enqueue': P.enqueue(args[0]); break;
      case 'playNext': P.playNext(args[0]); break;
      case 'vol': Vol.set(args[0]); break;
      case 'mute': $('#muteBtn').click(); break;
      case 'shuffle': P.setShuffle(!P.shuffle); break;
      case 'shuffleQueue': P.shuffleUpcoming(); break;
      case 'repeat': P.cycleRepeat(); break;
      case 'setQueue': {
        const cur = P.current()?.id, q = (args[0] || []).filter((id) => S.tracks[id]);
        let i = args[1]; if (q[i] !== cur) i = q.indexOf(cur);
        if (i >= 0) { P.queue = q; P.idx = i; P.saveQ(); Q.render(); }
        break;
      }
      case 'openAlbum': { const a = S.albumById.get(args[0]); if (a) Stage.show(a); break; }
    }
    this.soon();
  },
  // ---- a separate window: mirrors the player and sends commands back
  client(onState) {
    if (!this.ch) return;
    this.ch.onmessage = (e) => {
      const m = e.data || {};
      if (m.type === 'state') {
        if (m.extra) {
          Object.assign(S.tracks, m.extra.tracks || {});
          for (const [id, al] of Object.entries(m.extra.albums || {})) if (!S.albumById.has(id) || S.albumById.get(id).remote) S.albumById.set(id, al);
          for (const [id, u] of Object.entries(m.extra.art || {})) ArtNow.m.set(id, u);
        }
        this.state = m; onState(m);
      }
      else if (m.type === 'look') { if (m.theme && m.theme !== Theme.pref) { Theme.pref = m.theme; Theme.apply(); } Tint.adopt(m.tint); }
      else if (m.type === 'library') reloadLibraryHere();
      else if (m.type === 'jobs') { Jobs.expect = true; Jobs.watch(); }
    };
    this.post({ type: 'hello' });
  },
  cmd(cmd, ...args) { this.post({ type: 'cmd', cmd, args }); },
};
/** Where a separate window gets its time from: the main window's player, extrapolated between updates. */
const RemoteClock = {
  get currentTime() { const s = Remote.state; if (!s) return 0; return s.playing ? Math.min(s.dur || 1e9, s.time + (Date.now() - s.at) / 1000) : s.time; },
  set currentTime(t) { Remote.cmd('seek', t); },
  get paused() { return !Remote.state?.playing; },
  get duration() { return Remote.state?.dur || 0; },
  get muted() { return !!Remote.state?.muted; },
  play() { Remote.cmd('toggle'); return Promise.resolve(); }, pause() { Remote.cmd('toggle'); },
  addEventListener() {}, removeEventListener() {},
};
async function reloadLibraryHere() {
  await loadLibrary();
  if (POP === 'tags') TagPage.afterWrite();
  if (POP === 'queue') Q.render();
}
/* Separate windows are ordinary windows with the system's own title bar, styled like the main window. */
const GlassFrame = { mount() {} };
/** Boot for a separate window: just the one thing it shows (plus a small player bar where useful). */
const Pop = {
  async boot(kind) {
    const html = document.documentElement;
    html.classList.add('popout', 'pop-' + kind);
    document.title = { tags: 'Tag editor', autotag: 'Album Auto-Tagger', art: 'Find artwork', lyrics: 'Lyrics', queue: 'Queue' }[kind] + ' — Meowzter';
    GlassFrame.mount(document.title);
    Theme.apply();
    requestAnimationFrame(() => html.classList.remove('booting'));
    const imported = Imports.load(); // alongside the library, so imported playlists are there on the first draw
  try { await loadLibrary(); await imported; } catch (e) { document.body.innerHTML = `<p class="err" style="padding:20px">Couldn't reach Meowzter: ${esc(e.message)}</p>`; return; }
    const params = new URLSearchParams(location.search), hand = params.get('h') ? Handoff.take(params.get('h')) : null;
    // everything that would play here asks the main window instead
    P.audio = RemoteClock;
    Object.assign(P, {
      toggle: () => Remote.cmd('toggle'), play: () => Remote.cmd('toggle'), pause: () => Remote.cmd('toggle'),
      next: () => Remote.cmd('next'), prev: () => Remote.cmd('prev'), seek: (t) => Remote.cmd('seek', t),
      load: (i) => Remote.cmd('load', i), playList: (ids, i, sh) => Remote.cmd('playList', ids, i, sh),
      enqueue: (ids) => Remote.cmd('enqueue', ids), playNext: (ids) => Remote.cmd('playNext', ids),
      saveQ: () => Remote.cmd('setQueue', P.queue, P.idx), setShuffle: () => Remote.cmd('shuffle'), cycleRepeat: () => Remote.cmd('repeat'),
      shuffleUpcoming: () => Remote.cmd('shuffleQueue'),
    });
    $('#vol').oninput = (e) => Remote.cmd('vol', +e.target.value);
    $('#muteBtn').onclick = () => Remote.cmd('mute');
    $('#npBtn').onclick = () => { const t = P.current(); if (t) Remote.cmd('openAlbum', t.album_id); };
    Jobs.init();
    const root = $('#popRoot'); root.hidden = false;
    let lastTrack = null;
    const onState = (s) => {
      P.queue = s.queue || []; P.idx = s.idx ?? -1; P.shuffle = s.shuffle; P.repeat = s.repeat;
      if ('soft' in s) { P.soft = s.soft; P.softName = s.softName; }
      const t = P.current();
      if (s.track !== lastTrack) {
        lastTrack = s.track;
        const a = t && S.albumById.get(t.album_id);
        $('#npTitle').textContent = t ? t.title : (s.track ? '' : 'Nothing playing');
        $('#npArtist').textContent = t ? `${t.artist}${t.album ? ' — ' + t.album : ''}` : '';
        $('#npDisc').style.setProperty('--art', a ? artCss(a, true) : 'var(--fill)');
        $('#npTech').textContent = t ? techLine(t) : '';
        html.style.setProperty('--glass-art', a ? artCss(a, true) : 'none');
        if (kind === 'lyrics') { Fsl.track(t, a); Lyr.load(t); }
      }
      document.body.classList.toggle('playing', !!s.playing);
      $('#playBtn').innerHTML = glyph(s.playing ? 'pause' : 'play');
      $('#shuffleBtn').setAttribute('aria-pressed', !!s.shuffle); P.syncRepeat?.();
      $('#vol').value = s.vol ?? $('#vol').value; Vol.pos = s.vol ?? Vol.pos; syncMute();
      if (kind === 'queue') Q.render();
      if (kind === 'lyrics' && s.playing) Lyr.loop();
    };
    if (kind === 'tags') {
      TagPage.inPop = true; root.append($('#tagPage')); $('#tagPage').hidden = false;
      TagPage.mount($('#tagPage')); TagPage.load(hand?.ids || null, hand?.label);
    } else if (kind === 'autotag') AutoTagger.mount(root, hand?.ids || [], hand?.only || null);
    else if (kind === 'art') ArtFinder.mount(root, hand?.ids || []);
    else if (kind === 'lyrics') {
      Fsl.toggle(true);
      $('#fslClose').onclick = () => closeWin();
      setInterval(() => { if (Lyr.active()) Lyr.sync(RemoteClock.currentTime); setSeekUi(RemoteClock.currentTime, RemoteClock.duration); }, 250);
    } else if (kind === 'queue') {
      root.append($('#qPanel')); Q.open = true; Q.el.classList.add('open');
      $('#qClose').onclick = () => closeWin();
      setInterval(() => setSeekUi(RemoteClock.currentTime, RemoteClock.duration), 500);
    }
    // until the main window answers, show what was playing when the app last saved its queue
    onState({ track: P.current()?.id || null, playing: false, time: 0, dur: P.current()?.duration || 0, at: Date.now(), queue: P.queue, idx: P.idx, shuffle: P.shuffle, repeat: P.repeat, vol: Vol.pos });
    Remote.state = null;
    Remote.client(onState);
    window.cdshelf = { S, P, Q, Lyr, Remote, TagPage, AutoTagger, ArtFinder, Jobs };
  },
};
/** "Open in its own window" for lyrics and the queue (from their buttons' right-click menus). */
function popLyrics() { if (Win.open('lyrics', {}, { w: 760, h: 820, title: 'Lyrics — Meowzter' })) { if (Fsl.open) Fsl.toggle(false); } }
function popQueue() { if (Win.open('queue', {}, { w: 420, h: 760, title: 'Queue — Meowzter' })) Q.toggle(false); }
$('#qPop').onclick = () => popQueue();
$('#fslPop').onclick = () => popLyrics();
$('#lyricsBtn').addEventListener('contextmenu', (e) => { e.preventDefault(); Menu.show(e.clientX, e.clientY - 70, [{ label: 'Lyrics, full view', act: () => openLyrics() }, { label: 'Lyrics in their own window', act: () => popLyrics() }]); });
$('#queueBtn').addEventListener('contextmenu', (e) => { e.preventDefault(); Menu.show(e.clientX, e.clientY - 70, [{ label: 'Show queue column', act: () => Q.toggle(true) }, { label: 'Queue in its own window', act: () => popQueue() }]); });

