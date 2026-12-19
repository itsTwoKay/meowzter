// =====================================================================
// FRIENDS — see what they're playing, look through their shelves, keep playlists together, and
// listen along to the same queue at the same moment (see src/buddies.rs)
// =====================================================================
const Buddies = {
  st: null, along: '', lib: new Map(), driving: false, pubT: 0, lastPub: '',
  me() { return this.st?.me || {}; },
  friend(id) { return this.st?.friends?.find((f) => f.id === id); },
  shared() { return this.st?.shared || []; },
  async load() {
    const st = await api('/api/buddy/state').catch(() => null); if (!st) return;
    const was = JSON.stringify([this.st?.friends?.map((f) => [f.id, f.name, f.online, f.status, f.unread, f.now?.title]), this.st?.shared?.map((s) => [s.id, s.v, s.name]), this.st?.me?.on, this.st?.me?.status]);
    this.st = st;
    // a party joined from outside the page (a cdshelf:// link opened the app)
    if (st.listening && !this.along) { this.along = st.listening; this.cur = null; this.bar(); }
    if (typeof Social !== 'undefined') { Social.badge(); if (Social.open && !Social.chat) Social.render(); }
    if (typeof Party !== 'undefined') Party.sync();
    const now = JSON.stringify([st.friends.map((f) => [f.id, f.name, f.online, f.status, f.unread, f.now?.title]), st.shared.map((s) => [s.id, s.v, s.name]), st.me.on, st.me.status]);
    if (now !== was) {
      renderSide(); Tabs.render();
      // (v33) a profile only freshens its header (pictures and the playing bar aren't redrawn)
      if (S.source.kind === 'friend' && this.pfRefresh && !TagTab.on && !SlskTab.on) this.pfRefresh();
      else if (S.source.kind === 'shared' && !TagTab.on && !SlskTab.on && !ListSort.cur) { const y = $('#main').scrollTop; renderMain(); $('#main').scrollTop = y; }
    }
  },
  start() {
    this.load().then(() => this.profilesSoon());
    this.watchShared();
    setInterval(() => this.profilesSoon(), 300000);
    setInterval(() => { if (!document.hidden || this.along) this.load(); }, 5000);
    setInterval(() => this.pub(), 15000);
    setInterval(() => this.tick(), 700);
  },
  async profilesSoon() {
    if (!this.st) return;
    await this.profile('me', true);
    await Promise.all((this.st.friends || []).filter((f) => f.online || !this.profiles.has(f.id)).map((f) => this.profile(f.id, true)));
    renderSide();
  },
  // ---- what a song is, for a friend: enough to play the same recording on their side
  desc(t) {
    if (!t) return null;
    if (!t.lazy && !t.live) {
      const a = S.albumById.get(t.album_id);
      return { artist: t.artist, title: t.title, album: t.album || '', ms: Math.round((t.duration || 0) * 1000), peer: { fid: this.me().id, tid: t.id, aid: a?.has_art ? a.id : '' } };
    }
    const m = t.meta || {};
    return { artist: t.artist, title: t.title, album: t.album || m.album || '', ms: m.ms || Math.round((t.duration || 0) * 1000), src: m.src || t.webSrc || '', id: m.wid || '', url: m.url || '', image: /^https?:/.test(m.image || '') ? m.image : '', peer: m.peer || null };
  },
  /** A song a friend described, as one of ours: your own copy if you have it, else streamed (from them first). */
  track(d) {
    if (!d) return null;
    if (d.peer?.fid === this.me().id && S.tracks[d.peer.tid]) return d.peer.tid;
    const img = d.peer?.aid && d.peer.fid !== this.me().id ? `/api/buddy/f/${d.peer.fid}/cover/${d.peer.aid}` : d.image || '';
    return Stream.track({ ...d, image: img });
  },
  // ---- telling friends what's playing
  pub(force) {
    if (!this.me().on) return;
    const t = P.current(), el = P.audio;
    const now = t ? { ...this.desc(t), playing: !el.paused, pos: el.currentTime || 0, at: Date.now() } : null;
    if (now && !now.ms && el.duration > 0 && isFinite(el.duration)) now.ms = Math.round(el.duration * 1000);
    const key = JSON.stringify([now?.title, now?.artist, now?.playing]);
    if (!force && key === this.lastPub && Date.now() - this.pubT < 14000) return;
    this.lastPub = key; this.pubT = Date.now();
    api('/api/buddy/now', { body: now || {} }).catch(() => {});
    this.host();
  },
  soon() { clearTimeout(this.pubS); this.pubS = setTimeout(() => this.pub(true), 250); },
  // ---- hosting: the queue from here on, and where we are in it
  host() {
    if (!this.me().on || this.along) return;
    const el = P.audio, q = P.queue.slice(P.idx, P.idx + 60).map((id) => this.desc(S.tracks[id])).filter(Boolean);
    const s = q.length ? { queue: q, pos: el.currentTime || 0, playing: !el.paused && !P.waiting, at: Date.now(), name: this.me().name } : { off: true };
    api('/api/buddy/session', { body: s }).catch(() => {});
  },
  // ---- listening along
  async listen(fid) {
    await api('/api/buddy/listen', { body: { fid } }).catch(() => {});
    this.along = fid; this.cur = null; this.bar(); Party.sync(); toast(`Listening along with ${this.friend(fid)?.name || 'your friend'}`);
  },
  async leave(quiet) {
    if (!this.along) return;
    this.along = ''; this.theirMembers = null; P.audio.playbackRate = 1; setTimeout(() => Party.sync());
    await api('/api/buddy/listen', { body: { fid: '' } }).catch(() => {});
    this.bar(); if (!quiet) toast('Stopped listening along');
  },
  bar() { $('#alongBar')?.remove(); if (typeof Party !== 'undefined') Party.sync(); },
  key(d) { return d ? (d.peer?.tid ? 'p:' + d.peer.tid : norm(`${d.artist}|${d.title}`)) : ''; },
  /** Every 0.7 s: as host, songs friends asked for; as listener, follow the host to the moment. */
  async tick() {
    if (!this.me().on) return;
    const needHost = (this.st?.listeners?.length || 0) > 0;
    if (!this.along && !needHost) return;
    const s = await api('/api/buddy/session').catch(() => null); if (!s) return;
    if (s.adds?.length) { for (const d of s.adds) { const id = this.track(d); if (id) P.enqueue([id]); } toast(`${s.adds[0].by || 'A friend'} added ${s.adds.length === 1 ? `“${s.adds[0].title}”` : `${s.adds.length} songs`}`); this.host(); }
    if (needHost && Date.now() - this.pubT > 4000) { this.pubT = Date.now(); this.host(); }
    if (!this.along) return;
    const th = s.their; if (th?.members) { const before = JSON.stringify(this.theirMembers); this.theirMembers = th.members; if (JSON.stringify(th.members) !== before) Party.sync(); }
    if (!th || th.off || !th.queue?.length) { const el = $('#alongSync'); if (el) el.textContent = th ? 'Nothing playing there' : 'Connecting…'; return; }
    const cur = th.queue[0], want = this.key(cur), el = P.audio;
    // where the host is now, on our clock: their position, plus the time since they said so
    const hostNow = Date.now() + (s.offset || 0);
    const pos = th.pos + (th.playing ? (hostNow - th.at) / 1000 : 0);
    const mine = this.key(this.desc(P.current()));
    if (want !== mine) {
      if (this.cur === want && Date.now() - this.loadAt < 8000) return; // still starting
      this.cur = want; this.loadAt = Date.now();
      const ids = th.queue.map((d) => this.track(d)).filter(Boolean);
      this.driving = true; try { P.playList(ids, 0); } finally { this.driving = false; }
      return;
    }
    if (P.waiting || el.readyState < 2) return;
    if (!th.playing) { if (!el.paused) el.pause(); el.playbackRate = 1; if (Math.abs(el.currentTime - pos) > 0.5) el.currentTime = Math.max(0, pos); this.show('Paused there'); return; }
    if (el.paused) el.play().catch(() => {});
    const drift = el.currentTime - pos;
    if (Math.abs(drift) > 0.4) { el.currentTime = Math.max(0, pos + 0.08); el.playbackRate = 1; this.show('Catching up'); }
    else if (Math.abs(drift) > 0.03) { el.playbackRate = clamp(1 - drift * 0.6, 0.95, 1.05); this.show(`${drift > 0 ? '+' : '−'}${Math.round(Math.abs(drift) * 1000)} ms`); }
    else { el.playbackRate = 1; this.show('In sync'); }
  },
  show(t) { const el = $('#alongSync'); if (el && el.textContent !== t) el.textContent = t; },
  /** A song into the queue everyone's listening to (yours, or the one you've joined). */
  addToSession(ids) {
    for (const id of ids) { const d = this.desc(S.tracks[id]); if (d) api('/api/buddy/session/add', { body: { track: d } }).catch((e) => toast.err(e.message)); }
    if (!this.along) P.enqueue(ids);
    toast(ids.length === 1 ? `Added “${S.tracks[ids[0]]?.title}” to the shared queue` : `Added ${ids.length} songs to the shared queue`);
  },
  // ---- a friend's library
  async library(fid, fresh) {
    if (!fresh && this.lib.has(fid)) return this.lib.get(fid);
    const d = await api(`/api/buddy/f/${fid}/library`).catch((e) => ({ error: e.message, albums: [], playlists: [] }));
    if (!d.error) this.lib.set(fid, d);
    return d;
  },
  // ---- profiles: a picture, a banner, a full-screen picture, a few words (yours, and your friends')
  profiles: new Map(),
  async profile(fid, fresh) {
    if (!fresh && this.profiles.has(fid)) return this.profiles.get(fid);
    const p = await api(fid === 'me' ? '/api/buddy/profile' : `/api/buddy/f/${fid}/profile`).catch(() => null);
    if (p) this.profiles.set(fid, p);
    return p;
  },
  pic(fid, kind, p) { return p?.has?.[kind] ? (fid === 'me' ? `/api/buddy/profile/${kind}?v=${p.v}` : `/api/buddy/f/${fid}/pic/${kind}?v=${p.v}`) : ''; },
  /** The friend whose Soulseek name this is (they told us in their profile). */
  bySlsk(user) {
    const u = String(user || '').toLowerCase(); if (!u) return null;
    for (const f of this.st?.friends || []) if (String(this.profiles.get(f.id)?.slsk || '').toLowerCase() === u) return f;
    return null;
  },
  openProfile(fid) { if (SlskTab.on) SlskTab.hide(); if (TagTab.on) TagTab.hide(); if (Stage.open) Stage.hide(); Tabs.open({ source: { kind: 'friend', id: fid }, view: 'grid' }); },
  async renderFriend(main) {
    const fid = S.source.id, me = fid === 'me', f = me ? { id: 'me', name: this.me().name, online: true, now: null } : this.friend(fid);
    if (!f) { main.innerHTML = headerHtml('Friend', '') + '<p class="muted">Not on your friends list any more.</p>'; return; }
    const now = me ? (P.current() ? { ...this.desc(P.current()), playing: !P.audio.paused } : null) : f.now?.title ? f.now : null;
    const cached = this.profiles.get(fid);
    const head = (p) => {
      const ban = this.pic(fid, 'banner', p), av = this.pic(fid, 'avatar', p), col = p?.color || '';
      const st = me ? Social.status() : f.status || 'offline', name = p?.name || f.name, tag = p?.tag || f.tag;
      // (v33) the picture sits in the banner; the #number shows on hover; a click on the name copies it
      return `<div class="pf-banner${ban ? '' : ' none'}" style="${col ? `--pf:${esc(col)};` : ''}">${ban ? `<img src="${ban}" alt="">` : ''}
          <div class="pf-av">${av ? `<img src="${av}" alt="">` : `<span>${esc((name || '?').slice(0, 1).toUpperCase())}</span>`}${stDot(st)}</div></div>
        <div class="pf-head"><div class="pf-id"><small>${me ? 'Your profile' : 'Friend'}</small>
        <h1 class="pf-name" data-fr="copyname" role="button" tabindex="0">${esc(name || '?')}${tag ? `<span class="utag">#${esc(tag)}</span>` : ''}<span class="pf-copied" aria-live="polite"></span></h1>
        <span class="pf-st" data-st="${st}">${stDot(st)} ${me ? STATUS[Social.status()] : st === 'away' ? 'Away' : st === 'online' ? 'Online' : 'Offline'}</span>
        ${p?.bio ? `<p class="pf-bio">${esc(p.bio)}</p>` : ''}
        <div class="pf-now" id="pfNow"></div>
        <div class="stage-actions">${me ? `<button class="bubble pink" data-fr="edit">${icon('user')} Edit profile</button>` : `${now ? `<button class="bubble" data-fr="playnow">${icon('play')} Play their song</button>` : ''}<button class="bubble" data-fr="mix">${icon('shuffle')} Mix our libraries</button><button class="bubble" data-fr="more">•••</button>`}</div></div></div>`;
    };
    // (v33) the page wears the profile's own colour (an open album still wears its own)
    Tint.profile(cached?.color || '');
    main.innerHTML = `<div class="fr-page pf"><div id="pfHead">${cached ? head(cached) : `<div class="pf-banner sk-b"></div><div class="pf-head"><div class="pf-av sk-b"></div><div class="pf-id"><i class="sk-b sk-l" style="width:180px;height:22px"></i><i class="sk-b sk-s" style="margin-top:10px"></i></div></div>`}</div>
      <div id="frBody">${me ? '' : Skel.artist()}</div></div>`;
    main.onclick = (e) => this.friendClick(e, fid);
    main.oncontextmenu = (e) => this.friendMenu(e, fid); // (v33) pins, songs and albums: right-click
    main.innerHTML = main.innerHTML.replace('<div id="frBody">', '<div id="pfExtra"></div><div id="frBody">');
    this.nowLive(fid);
    // (v33) the header is only rewritten when what it shows changed (no pictures loading again)
    let shown = cached ? head(cached) : '';
    const put = (p) => { const box = $('#pfHead'); if (!box) return; const h2 = head(p || { name: f.name }); if (h2 === shown) return; const first = !shown; shown = h2; box.innerHTML = h2; this.nowLive(fid); if (first) box.classList.add('fade-in'); };
    this.pfRefresh = () => { if (S.source.kind === 'friend' && S.source.id === fid) put(this.profiles.get(fid)); else this.pfRefresh = null; };
    this.profile(fid, true).then((p) => { if (S.source.kind === 'friend' && S.source.id === fid && $('#pfHead')) { Tint.profile(p?.color || ''); this.extra(fid, p); put(p); } });
    if (me) { $('#frBody').innerHTML = ''; return; }
    const d = await this.library(fid);
    if (S.source.kind !== 'friend' || S.source.id !== fid) return;
    const box = $('#frBody'); if (!box) return;
    if (d.error) { box.innerHTML = `<p class="muted sr-none">${esc(d.error)}</p>`; return; }
    this.cur_lib = d;
    const taste = Taste.of(d);
    const cov = (a) => (a.has_art ? `<img src="/api/buddy/f/${fid}/cover/${a.id}" alt="" loading="lazy">` : `<i class="sr-fa" style="background:${esc(fallbackArt({ id: a.id }))}"></i>`);
    box.innerHTML = Taste.html(taste, fid) + `${d.playlists.length ? `<section class="sr-part"><h3 class="sr-h">Playlists</h3><div class="sr-row">${d.playlists.map((p, i) => `<div class="sr-card" data-frpl="${i}" tabindex="0" role="button"><div class="sr-pic">${p.image ? `<img src="${Search.img(p.image)}" alt="" loading="lazy">` : icon('queue')}</div><b>${esc(p.name)}</b><small>${p.tracks.length} songs</small></div>`).join('')}</div></section>` : ''}
      <section class="sr-part"><h3 class="sr-h">Their library <small class="muted">${d.albums.length} albums</small></h3><div class="sr-grid">${d.albums.map((a, i) => `<div class="sr-card${Have.album(a.artist, a.title) ? ' have' : ''}" data-fral="${i}" tabindex="0" role="button"><div class="sr-pic">${cov(a)}</div><b>${esc(a.title)}</b><small>${esc(a.artist)}${a.year ? ` · ${a.year}` : ''}</small></div>`).join('')}</div></section>`;
    box.classList.add('fade-in');
  },
  /** What they're playing, kept up to date while the profile is open: the song, how far in, and
      "Listen together" to hear it with them from that moment. */
  nowLive(fid) {
    clearInterval(this.nowT);
    const draw = () => {
      if (S.source.kind !== 'friend' || S.source.id !== fid) { clearInterval(this.nowT); return; }
      const box = $('#pfNow'); if (!box) return;
      const me = fid === 'me', f = me ? null : this.friend(fid);
      let n = null, pos = 0, dur = 0, playing = false;
      if (me) { const t = P.current(); if (t) { n = this.desc(t); pos = P.audio.currentTime || 0; dur = P.audio.duration || t.duration || 0; playing = !P.audio.paused; } }
      else if (f?.now?.title && f.status !== 'offline') { n = f.now; playing = !!n.playing; pos = (n.pos || 0) + (playing && n.at ? (Date.now() - n.at) / 1000 : 0); dur = (n.ms || 0) / 1000; }
      const key = n ? `${n.artist}|${n.title}|${playing}|${this.along === fid}` : (f?.status || 'x');
      if (box.dataset.k !== key) {
        box.dataset.k = key;
        const art = this.nowArt(fid, n);
        box.innerHTML = n ? `<div class="pf-now-t">${art ? `<button class="pf-now-art" data-fr="nowalbum" aria-label="Open the album"><img src="${art}" alt=""></button>` : ''}${playing ? WAVE : ''}<span>${playing ? 'Listening to' : 'Paused on'} <b>${esc(n.title)}</b> — ${artistLinks(n.artist)}</span></div>
          <div class="pf-now-bar"><span class="pf-pos" id="pfPos"></span><div class="pf-track"><i id="pfFill"></i></div><span class="pf-pos" id="pfDur"></span>${me ? '' : `<button class="bubble small${this.along === fid ? '' : ' pink'}" data-fr="along">${this.along === fid ? 'Listening together' : 'Listen together'}</button>${['heart', 'flame'].map((k) => `<button class="icon-btn pf-react${this.reacted === `${fid}|${n.title}|${k}` ? ' on' : ''}" data-react="${k}" aria-label="React">${icon(k)}</button>`).join('')}`}</div>`
          : `<p class="ar-meta">${me ? 'Nothing playing' : f?.status === 'offline' ? (f.seen ? `Last here ${Hist.ago(f.seen * 1000)}` : 'Offline') : 'Not playing anything'}</p>`;
      }
      if (n) { const pct = dur ? Math.min(100, (pos / dur) * 100) : 0; const fl = $('#pfFill'); if (fl) fl.style.width = `${pct}%`; const a = $('#pfPos'); if (a) a.textContent = fmt(Math.min(pos, dur || pos)); const d = $('#pfDur'); if (d) d.textContent = dur ? fmt(dur) : ''; }
    };
    draw(); this.nowT = setInterval(draw, 500);
  },
  /** (v33) The cover of what someone's playing (yours, theirs from their library, or the stream's). */
  nowArt(fid, n) {
    if (!n) return '';
    if (fid === 'me') { const t = P.current(); const a = t && S.albumById.get(t.album_id); return a ? coverUrl(a, true) : ''; }
    if (n.peer?.aid) return `/api/buddy/f/${fid}/cover/${n.peer.aid}`;
    return n.image ? `/api/spotify/img?u=${encodeURIComponent(n.image)}` : '';
  },
  /** That song's album, open. */
  nowAlbum(fid) {
    const n = fid === 'me' ? (P.current() ? this.desc(P.current()) : null) : this.friend(fid)?.now;
    if (!n) return;
    if (fid === 'me') { const a = S.albumById.get(P.current()?.album_id); if (a && !a.remote) return Stage.show(a); }
    const mine = n.album && Have.album(n.artist, n.album); if (mine) return Stage.show(mine);
    WebPl.stage({ title: n.album || n.title, artist: firstArtist(n.artist), cover: this.nowArt(fid, n) });
  },
  /** A profile's pinned albums (with what was written about them), best-rated songs and Last.fm. */
  async extra(fid, p) {
    const box = $('#pfExtra'); if (!box || !p) return;
    const sig = JSON.stringify([fid, p.v, p.pins, p.rated, p.lastfm]);
    if (box.dataset.sig === sig) { this.cur_p = p; return; } // (v33) nothing new: nothing redrawn
    box.dataset.sig = sig;
    this.cur_p = p;
    const me = fid === 'me';
    const pinCover = (x) => (x.cover?.startsWith('peer:') ? (me ? coverUrl(S.albumById.get(x.cover.slice(5)), true) : `/api/buddy/f/${fid}/cover/${x.cover.slice(5)}`) : x.cover ? `/api/spotify/img?u=${encodeURIComponent(bigImg(x.cover))}` : '');
    const pins = (p.pins || []).map((x, i) => `<div class="pin" data-pin="${i}"><div class="pin-art" data-pinplay="${i}">${pinCover(x) ? `<img src="${pinCover(x)}" alt="" loading="lazy">` : icon('disc')}<button class="emb-play" data-pinplay="${i}" aria-label="Play">${icon('play')}</button></div>
        <div class="pin-t"><b>${esc(x.title)}</b><small>${esc(x.artist)}</small>${x.comment ? `<p class="pin-c">${esc(x.comment)}</p>` : ''}
        ${(x.comments || []).slice(-3).map((c) => `<p class="pin-cm"><b>${userTag(c.by, c.tag)}</b> ${esc(c.text)}</p>`).join('')}
        <div class="pin-act"><button class="linkish" data-pincomment="${i}">${icon('chat')} ${(x.comments || []).length ? `${x.comments.length} · ` : ''}Comment</button>${me ? `<button class="linkish" data-pinedit="${i}">Edit</button><button class="linkish" data-pindel="${i}">Unpin</button>` : ''}</div></div></div>`).join('');
    const stars = (n) => '★'.repeat(n) + '<span class="dim">' + '★'.repeat(5 - n) + '</span>';
    const rated = (p.rated || []).slice(0, 12).map((t, i) => `<div class="art-row pf-rated" data-rated="${i}"><span class="n">${i + 1}</span><span class="tt2"><b>${esc(t.title)}</b><small>${esc(t.artist)}${t.album ? ` · ${esc(t.album)}` : ''}</small></span><span class="pf-stars">${stars(t.rating)}</span></div>`).join('');
    box.innerHTML = `${pins || me ? `<section class="sr-part"><h3 class="sr-h">${icon('pinned')} Pinned</h3>${pins ? `<div class="pins">${pins}</div>` : `<p class="muted">Right-click an album → <b>Pin to my profile</b> to put it here, with a few words about it.</p>`}</section>` : ''}
      ${rated ? `<section class="sr-part"><h3 class="sr-h">Best rated</h3><div class="pf-rated-list">${rated}</div></section>` : ''}
      ${p.lastfm ? `<section class="sr-part pf-lfm" id="pfLfm"><h3 class="sr-h">Last.fm <a class="linkish" href="https://www.last.fm/user/${encodeURIComponent(p.lastfm)}" target="_blank" rel="noopener">${esc(p.lastfm)}</a></h3>${Skel.list(3)}</section>` : ''}`;
    box.classList.add('fade-in');
    if (p.lastfm) {
      const l = await api(`/api/lastfm/user/${encodeURIComponent(p.lastfm)}`).catch((e) => ({ error: e.message }));
      const sec = $('#pfLfm'); if (!sec) return;
      if (l.error) { sec.querySelector('.sk')?.replaceWith(Object.assign(document.createElement('p'), { className: 'muted', textContent: l.error })); return; }
      sec.innerHTML = `<h3 class="sr-h">Last.fm <a class="linkish" href="${esc(l.url || '')}" target="_blank" rel="noopener">${esc(l.name || p.lastfm)}</a></h3>
        <p class="pf-lfm-stats"><b>${Number(l.plays || 0).toLocaleString()}</b> plays · <b>${Number(l.artists_n || 0).toLocaleString()}</b> artists${l.since ? ` · since ${new Date(+l.since * 1000).getFullYear()}` : ''}${l.country && l.country !== 'None' ? ` · ${esc(l.country)}` : ''}</p>
        <div class="pf-lfm-cols"><div><h4>This month</h4>${(l.top_artists || []).map((a) => `<p><a class="ar-link" data-artist="${esc(a.name)}">${esc(a.name)}</a> <small>${esc(a.plays)}</small></p>`).join('')}</div>
        <div><h4>Lately</h4>${(l.recent || []).map((t, i) => `<p class="lfm-t" data-lfm="${i}">${t.now ? '♪ ' : ''}<b>${esc(t.title)}</b> <small>${esc(t.artist)}</small></p>`).join('')}</div>
        <div><h4>Loved</h4>${(l.loved || []).map((t, i) => `<p class="lfm-t" data-lfml="${i}"><b>${esc(t.title)}</b> <small>${esc(t.artist)}</small></p>`).join('') || '<p class="muted">—</p>'}</div></div>
        ${(l.top_albums || []).length ? `<div class="sr-row">${l.top_albums.map((a, i) => `<div class="sr-card" data-lfma="${i}" role="button" tabindex="0"><div class="sr-pic">${a.image ? `<img src="/api/spotify/img?u=${encodeURIComponent(bigImg(a.image))}" alt="" loading="lazy">` : icon('disc')}</div><b>${esc(a.title)}</b><small>${esc(a.artist)} · ${esc(a.plays)} plays</small></div>`).join('')}</div>` : ''}`;
      this.cur_lfm = l; sec.classList.add('fade-in');
    }
  },
  /** Pin an album to your profile (with a few words about it, if you like). */
  async pin(x) {
    const words = await Ask.prompt(`Pin “${x.title}”`, '', { ok: 'Pin', placeholder: 'What do you think of it? (optional)' });
    if (words == null) return;
    const a = x.album;
    const body = a ? { artist: a.artist, title: a.title, cover: a.has_art ? `peer:${a.id}` : '', comment: words, tracks: a.tracks.map((id) => this.desc(S.tracks[id])).filter(Boolean) } : { artist: x.artist, title: x.title, cover: x.cover || '', comment: words };
    const p = await api('/api/buddy/pins', { body }).catch((e) => (toast.err(e.message), null));
    if (p) { this.profiles.set('me', p); toast(`Pinned “${x.title}”`); if (S.source.kind === 'friend' && S.source.id === 'me') renderMain(); }
  },
  async pinAct(fid, e) {
    const p = this.cur_p; if (!p) return false;
    const g = (k) => e.target.closest(`[${k}]`)?.getAttribute(k);
    let i = g('data-pinplay');
    if (i != null) { const x = p.pins[+i]; if (x.tracks?.length) P.playList(x.tracks.map((t) => this.track(t)).filter(Boolean), 0); else WebPl.stage({ title: x.title, artist: x.artist, cover: x.cover }); return true; }
    i = g('data-pincomment');
    if (i != null) { const x = p.pins[+i]; const t = await Ask.prompt(`About “${x.title}”`, '', { ok: 'Post', placeholder: 'Say something about it' }); if (!t?.trim()) return true; const r = await api(fid === 'me' ? `/api/buddy/pins/${x.id}/comment` : `/api/buddy/f/${fid}/pin/${x.id}/comment`, { body: { text: t } }).catch((er) => (toast.err(er.message), null)); if (r) { await this.profile(fid, true); this.extra(fid, this.profiles.get(fid)); } return true; }
    i = g('data-pinedit');
    if (i != null) { const x = p.pins[+i]; const t = await Ask.prompt(`About “${x.title}”`, x.comment || '', { ok: 'Save' }); if (t == null) return true; const r = await api(`/api/buddy/pins/${x.id}`, { method: 'PUT', body: { comment: t } }).catch(() => null); if (r) { this.profiles.set('me', r); this.extra('me', r); } return true; }
    i = g('data-pindel');
    if (i != null) { const x = p.pins[+i]; const r = await api(`/api/buddy/pins/${x.id}`, { method: 'DELETE' }).catch(() => null); if (r) { this.profiles.set('me', r); this.extra('me', r); } return true; }
    i = g('data-rated');
    if (i != null) { const list = p.rated.map((t) => (fid === 'me' ? t.tid : Buddies.track({ ...t, peer: { fid, tid: t.tid, aid: t.aid } }))); P.playList(list.filter(Boolean), +i); return true; }
    i = g('data-lfm') ?? g('data-lfml');
    if (i != null) { const t = (g('data-lfm') != null ? this.cur_lfm.recent : this.cur_lfm.loved)[+i]; Stream.play([{ artist: t.artist, title: t.title, album: t.album || '', image: t.image || '' }], 0); return true; }
    i = g('data-lfma');
    if (i != null) { const a = this.cur_lfm.top_albums[+i]; const mine = Have.album(a.artist, a.title); if (mine) Stage.show(mine); else WebPl.stage({ title: a.title, artist: a.artist, cover: a.image }); return true; }
    return false;
  },
  /** (v33) Their name, as friends add them: the Hub username when you share a Hub, else name#1234. */
  copyName(fid, el) {
    const p = this.profiles.get(fid), f = fid === 'me' ? this.me() : this.friend(fid) || {};
    const hub = fid === 'me' && HubUI.st?.signed_in ? HubUI.st.username : '';
    const text = hub || `${p?.name || f.name}${(p?.tag || f.tag) ? `#${p?.tag || f.tag}` : ''}`;
    navigator.clipboard?.writeText(text).then(() => { const c = el?.querySelector('.pf-copied'); if (c) { c.textContent = 'Copied'; clearTimeout(this.copyT); this.copyT = setTimeout(() => { c.textContent = ''; }, 1400); } });
  },
  /** Someone's full-screen picture (or their banner, or picture), with what they're playing over it. */
  async full(fid) {
    const p = await this.profile(fid), f = fid === 'me' ? { name: this.me().name } : this.friend(fid) || {};
    const src = this.pic(fid, 'full', p) || this.pic(fid, 'banner', p) || this.pic(fid, 'avatar', p);
    const now = fid === 'me' ? (P.current() ? this.desc(P.current()) : null) : f.now?.title ? f.now : null;
    const el = h('div', { class: 'pf-full' });
    el.innerHTML = `${src ? `<img src="${src}" alt="">` : `<div class="pf-full-fill" style="${p?.color ? `--pf:${esc(p.color)}` : ''}"></div>`}<div class="pf-full-cap"><b>${esc(p?.name || f.name || '')}</b>${now ? `<span>${icon('play')} ${esc(now.title)} — ${esc(now.artist)}</span>` : ''}</div>`;
    const close = () => { el.classList.remove('on'); setTimeout(() => el.remove(), 220); removeEventListener('keydown', key, true); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    el.addEventListener('click', close); addEventListener('keydown', key, true);
    document.body.append(el); requestAnimationFrame(() => el.classList.add('on'));
  },
  /** Your profile: picture, banner, full-screen picture, a few words, a colour, your Soulseek name. */
  async editProfile() {
    const p = await this.profile('me', true) || {};
    const slskName = SlskTab.status?.user || SlskTab.status?.username || '';
    const pick = (k, label) => `<div class="pf-pick" data-k="${k}"><div class="pf-prev pf-prev-${k}">${p.has?.[k] ? `<img src="${this.pic('me', k, p)}" alt="">` : ''}</div><div><b>${label}</b><div class="btn-row"><label class="bubble small">Choose…<input type="file" accept="image/*" hidden></label><button class="bubble small ghost" data-rm="${k}" type="button">Remove</button></div></div></div>`;
    const w = Dlg.open(`${Dlg.head('Your profile')}<form class="fr-form pf-form" id="pfForm">
      <label class="imp-l"><span>Name</span><input class="field" id="pfName" value="${esc(this.me().name || '')}"></label>
      <label class="imp-l"><span>About you</span><textarea class="field" id="pfBio" rows="3" maxlength="600">${esc(p.bio || '')}</textarea></label>
      ${pick('avatar', 'Picture')}${pick('banner', 'Banner')}
      <div class="imp-l"><span>Page colour</span><div id="pfColorBox"></div></div>
      <div class="pf-row">
      <label class="imp-l"><span>Soulseek name</span><input class="field" id="pfSlsk" value="${esc(p.slsk || slskName)}" placeholder="so friends can tell it's you"></label></div>
      <label class="imp-l"><span>Last.fm name</span><input class="field" id="pfLfmName" value="${esc(p.lastfm || '')}" placeholder="shows your scrobbles on your profile"></label>
      <div class="btn-row"><button class="bubble pink" type="submit">Save</button></div></form>`, { width: 560 });
    const body = {};
    const cp = ColorPick.mount($('#pfColorBox', w), p.color || '');
    for (const box of $$('.pf-pick', w)) {
      const k = box.dataset.k;
      $('input[type=file]', box).onchange = async (e) => {
        const file = e.target.files[0]; if (!file) return;
        const url = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(file); });
        body[k] = url; $('.pf-prev', box).innerHTML = `<img src="${url}" alt="">`;
      };
      $('[data-rm]', box).onclick = () => { body[k] = ''; $('.pf-prev', box).innerHTML = ''; };
    }
    $('#pfForm', w).onsubmit = async (e) => {
      e.preventDefault();
      Object.assign(body, { name: $('#pfName', w).value, bio: $('#pfBio', w).value, color: cp.value(), slsk: $('#pfSlsk', w).value, lastfm: $('#pfLfmName', w).value });
      const out = await api('/api/buddy/profile', { method: 'PUT', body }).catch((er) => (toast.err(er.message), null));
      if (!out) return;
      this.profiles.set('me', out); Dlg.close(w); await this.load();
      if (S.source.kind === 'friend' && S.source.id === 'me') renderMain();
      renderSide();
    };
  },
  /** One of a friend's albums or playlists, as a list you can play. */
  plOf(fid, x, kind) {
    const f = this.friend(fid);
    const tracks = kind === 'album'
      ? x.tracks.map((t) => ({ artist: t.artist || x.artist, title: t.title, album: x.title, ms: t.ms, thumb: x.has_art ? `/api/buddy/f/${fid}/cover/${x.id}` : '', peer: { fid, tid: t.id, aid: x.has_art ? x.id : '' } }))
      : x.tracks.map((t) => (t.tid ? { artist: t.artist, title: t.title, album: t.album, ms: t.ms, peer: { fid, tid: t.tid } } : { ...t }));
    return { id: `fr:${fid}:${x.id}`, name: kind === 'album' ? x.title : x.name, service: 'friend', kind, owner: kind === 'album' ? x.artist : f?.name || '', image: kind === 'album' && x.has_art ? `/api/buddy/f/${fid}/cover/${x.id}` : x.image || '', tracks };
  },
  /** (v33) Right-click on a profile: a pinned album, a best-rated song, an album or playlist in their
      library — play it, get it from them (their own files), or the usual ways to download it. */
  friendMenu(e, fid) {
    const me = fid === 'me', who = me ? '' : this.friend(fid)?.name || 'them';
    const g = (k) => e.target.closest(`[${k}]`)?.getAttribute(k);
    let items = null;
    const albumItems = (al, tracks) => {
      const ids = () => tracks.map((t) => this.track(t)).filter(Boolean);
      const have = Have.album(al.artist, al.title);
      return [
        { label: 'Play', act: () => P.playList(ids(), 0) },
        { label: 'Add to queue', act: () => P.enqueue(ids()) },
        { label: 'Go to album', act: () => (have ? Stage.show(have) : WebPl.stage({ title: al.title, artist: firstArtist(al.artist), cover: al.cover })) },
        '-',
        !me && tracks.some((t) => t.peer?.tid) ? { label: `Download album from ${who}`, icon: 'dl', act: () => FrSave.get(fid, tracks.filter((t) => t.peer?.tid).map((t) => ({ tid: t.peer.tid, artist: t.artist || al.artist, title: t.title, album: al.title }))) } : null,
        ...Want.album({ artist: al.artist, album: al.title, image: al.cover }),
      ].filter(Boolean);
    };
    let i = g('data-pin');
    if (i != null && this.cur_p?.pins?.[+i]) {
      const x = this.cur_p.pins[+i];
      const cover = x.cover?.startsWith('peer:') ? (me ? coverUrl(S.albumById.get(x.cover.slice(5)), true) : `/api/buddy/f/${fid}/cover/${x.cover.slice(5)}`) : x.cover || '';
      items = albumItems({ artist: x.artist, title: x.title, cover }, (x.tracks || []).map((t) => (me ? t : { ...t, peer: t.peer ? { ...t.peer, fid } : null })));
    }
    i = g('data-rated');
    if (!items && i != null && this.cur_p?.rated?.[+i]) {
      const t = this.cur_p.rated[+i];
      const id = () => (me ? t.tid : this.track({ ...t, peer: { fid, tid: t.tid, aid: t.aid } }));
      items = [
        { label: 'Play', act: () => P.playList([id()], 0) },
        { label: 'Play next', act: () => P.playNext([id()]) },
        { label: 'Add to queue', act: () => P.enqueue([id()]) },
        '-',
        !me && t.tid ? { label: `Download song from ${who}`, icon: 'dl', act: () => FrSave.get(fid, [{ tid: t.tid, artist: t.artist, title: t.title, album: t.album || '' }]) } : null,
        ...(me ? [] : Want.song({ artist: t.artist, title: t.title, album: t.album || '' }).filter((x) => x === '-' || !['Play', 'Play next', 'Add to queue'].includes(x.label))),
      ].filter(Boolean);
    }
    i = g('data-fral');
    if (!items && i != null && this.cur_lib?.albums?.[+i]) {
      const x = this.cur_lib.albums[+i];
      const tracks = x.tracks.map((t) => ({ artist: t.artist || x.artist, title: t.title, album: x.title, ms: t.ms, peer: { fid, tid: t.id, aid: x.has_art ? x.id : '' } }));
      items = albumItems({ artist: x.artist, title: x.title, cover: x.has_art ? `/api/buddy/f/${fid}/cover/${x.id}` : '' }, tracks);
    }
    if (!items) return;
    e.preventDefault();
    Menu.show(e.clientX, e.clientY, items);
  },
  async friendClick(e, fid) {
    const rx = e.target.closest('[data-react]');
    if (rx) {
      const n = this.friend(fid)?.now; if (!n?.title) return;
      this.reacted = `${fid}|${n.title}|${rx.dataset.react}`; rx.classList.add('on');
      return api(`/api/buddy/f/${fid}/react`, { body: { kind: rx.dataset.react, title: n.title, artist: n.artist } }).catch((er) => { rx.classList.remove('on'); toast.err(er.message); });
    }
    if (e.target.closest('#pfExtra') && !e.target.closest('a.ar-link') && await this.pinAct(fid, e)) return;
    const a = e.target.closest('[data-fr]')?.dataset.fr, f = this.friend(fid);
    if (a === 'along') return this.along === fid ? this.leave() : this.listen(fid);
    if (a === 'edit') return this.editProfile();
    if (a === 'nowalbum') return this.nowAlbum(fid);
    if (a === 'copyname') return this.copyName(fid, e.target.closest('[data-fr]'));
    if (a === 'add') return Social.addFriend();
    if (a === 'playnow' && f?.now?.title) { const id = this.track(f.now); if (id) P.playList([id], 0); if (f.now.pos) setTimeout(() => { if (P.current()?.id === id) P.audio.currentTime = f.now.pos + (f.now.playing ? (Date.now() - f.now.at) / 1000 : 0); }, 1500); return; }
    if (a === 'mix') return this.mix(fid);
    if (a === 'more') { const r = e.target.closest('[data-fr]').getBoundingClientRect(); return Menu.show(r.left, r.bottom + 4, [{ label: 'Make a shared playlist with them', act: () => this.newShared([fid]) }, { label: 'Look again', act: () => { this.lib.delete(fid); renderMain(); } }, '-', { label: `Remove ${f?.name || 'friend'}`, act: () => this.unfriend(fid) }]); }
    const pl = e.target.closest('[data-frpl]'); if (pl) { const x = this.cur_lib.playlists[+pl.dataset.frpl]; return WebPl.show(this.plOf(fid, x, 'playlist')); }
    const al = e.target.closest('[data-fral]'); if (al) { const x = this.cur_lib.albums[+al.dataset.fral]; return WebPl.show(this.plOf(fid, x, 'album')); }
  },
  /** A playlist of both of your shelves, shared between you: songs you both have first, then turns. */
  async mix(fid) {
    const d = await this.library(fid); if (d.error) return toast.err(d.error);
    const theirs = d.albums.flatMap((a) => a.tracks.map((t) => ({ artist: t.artist || a.artist, title: t.title, album: a.title, ms: t.ms, peer: { fid, tid: t.id, aid: a.has_art ? a.id : '' } })));
    const mineIds = Object.keys(S.plays).filter((id) => S.tracks[id] && !S.tracks[id].lazy).sort((x, y) => (S.plays[y] || 0) - (S.plays[x] || 0));
    const mine = (mineIds.length ? mineIds : shuffleArr(Object.keys(S.tracks).filter((id) => !S.tracks[id].lazy && !S.tracks[id].live))).slice(0, 200).map((id) => this.desc(S.tracks[id]));
    const k = (t) => norm(`${firstArtist(t.artist)}|${slWords(t.title)}`), theirK = new Set(theirs.map(k));
    const both = mine.filter((t) => theirK.has(k(t))).slice(0, 15);
    const used = new Set(both.map(k)), a = shuffleArr(mine.filter((t) => !used.has(k(t)))).slice(0, 25), b2 = shuffleArr(theirs.filter((t) => !used.has(k(t)))).slice(0, 25);
    const me = this.me().name, them = this.friend(fid)?.name || 'Friend';
    const tracks = [...both.map((t) => ({ ...t, by: 'Both' }))];
    for (let i = 0; i < Math.max(a.length, b2.length); i++) { if (a[i]) tracks.push({ ...a[i], by: me }); if (b2[i]) tracks.push({ ...b2[i], by: them }); }
    if (!tracks.length) return toast.err('Nothing to mix yet');
    const s = await api('/api/buddy/shared', { body: { name: `${me} + ${them}`, members: [fid], tracks } }).catch((e) => (toast.err(e.message), null));
    if (s) { await this.load(); this.open(s.id); }
  },
  // ---- shared playlists
  sharedPl(id) {
    const s = this.shared().find((x) => x.id === id); if (!s) return null;
    const owner = s.owner ? this.friend(s.owner)?.name || 'a friend' : 'you';
    const names = [owner === 'you' ? this.me().name : owner, ...s.members.map((m) => (m === this.me().id ? this.me().name : this.friend(m)?.name)).filter(Boolean)];
    // (v37) songs that arrived while you had it open light up for a moment
    const seen = (this._seen ||= new Map()), was = seen.get(id), now = new Set(s.tracks.map((t) => t.k).filter(Boolean)), fresh = (this._fresh ||= new Map());
    seen.set(id, now);
    if (was) for (const k of now) if (!was.has(k)) fresh.set(k, Date.now() + 2400);
    return { id: s.id, name: s.name, service: 'shared', kind: 'playlist', owner: [...new Set(names)].join(', '), image: s.image || '', note: s.sp ? 'Kept in step with Spotify' : '', last: s.last, tracks: s.tracks.map((t) => ({ ...t, fresh: (fresh.get(t.k) || 0) > Date.now(), thumb: t.thumb || (t.peer?.aid && t.peer.fid !== this.me().id ? `/api/buddy/f/${t.peer.fid}/cover/${t.peer.aid}` : t.peer?.aid ? coverUrl(S.albumById.get(t.peer.aid), true) || '' : t.image || '') })), sp: s.sp, mine: !s.owner };
  },
  open(id) { if (SlskTab.on) SlskTab.hide(); if (TagTab.on) TagTab.hide(); if (Stage.open) Stage.hide(); Tabs.open({ source: { kind: 'shared', id }, view: 'songs' }); },
  async saveShared(id, tracks) {
    const s = this.shared().find((x) => x.id === id); if (!s) return;
    s.tracks = tracks.map(({ thumb, ...t }) => t); // keep what's shown quick to change; the real copy answers
    const out = await api(`/api/buddy/shared/${id}`, { method: 'PUT', body: { tracks: s.tracks } }).catch((e) => (toast.err(e.message), null));
    if (out) Object.assign(s, out);
    if (s.sp) this.mirror(id, true);
    renderSide();
  },
  /** (v37) A change by song, made where the playlist is kept, so friends editing at the same time
      don't undo each other: add, remove, move, name. It shows here at once and comes back confirmed. */
  async editShared(id, ops) {
    const s = this.shared().find((x) => x.id === id); if (!s) return;
    const key = () => Math.random().toString(36).slice(2, 12);
    for (const o of ops) {
      if (o.op === 'add') { o.items = o.items.map((t) => ({ ...t, k: t.k || key() })); const at = o.before ? s.tracks.findIndex((t) => t.k === o.before) : -1; s.tracks.splice(at < 0 ? s.tracks.length : at, 0, ...o.items); }
      if (o.op === 'remove') { const ks = new Set([].concat(o.k)); s.tracks = s.tracks.filter((t) => !ks.has(t.k)); }
      if (o.op === 'move') { const ks = [].concat(o.k), mv = ks.map((k) => s.tracks.find((t) => t.k === k)).filter(Boolean); s.tracks = s.tracks.filter((t) => !ks.includes(t.k)); const at = o.before ? s.tracks.findIndex((t) => t.k === o.before) : -1; s.tracks.splice(at < 0 ? s.tracks.length : at, 0, ...mv); }
    }
    this.sharedRedraw(id);
    const out = await api(`/api/buddy/shared/${id}`, { method: 'PUT', body: { ops } }).catch((e) => (toast.err(e.message), null));
    if (out) { Object.assign(s, out); this.sharedRedraw(id); }
    if (s.sp) this.mirror(id, true);
  },
  sharedRedraw(id) {
    renderSide();
    if (S.source.kind === 'shared' && S.source.id === id && !TagTab.on && !SlskTab.on && !ListSort.cur) { const y = $('#main').scrollTop; renderMain(); $('#main').scrollTop = y; }
  },
  /** While a shared playlist is open: say you're here, see who else is, and catch changes within a
      couple of seconds. */
  watchShared() {
    clearInterval(this._hereT);
    const go = async () => {
      if (S.source.kind !== 'shared' || document.hidden) return;
      const id = S.source.id, s = this.shared().find((x) => x.id === id); if (!s) return;
      const r = await api(`/api/buddy/shared/${id}/here`, { method: 'POST' }).catch(() => null); if (!r || S.source.id !== id) return;
      this.here = { id, names: r.here || [] };
      if (r.v !== s.v) { await this.load(); this.sharedRedraw(id); } else this.hereLine();
    };
    this._hereT = setInterval(go, 2000); go();
  },
  hereLine() {
    const el = $('#splHere'); if (!el) return;
    const s = this.shared().find((x) => x.id === S.source.id), names = this.here?.id === S.source.id ? this.here.names : [];
    const ago = (t) => { const d = Date.now() / 1000 - t; return d < 60 ? 'just now' : d < 3600 ? `${Math.round(d / 60)} min ago` : d < 86400 ? `${Math.round(d / 3600)} h ago` : `${Math.round(d / 86400)} d ago`; };
    const who = names.length ? `<span class="here-dot"></span>${esc(names.length === 1 ? names[0] : names.slice(0, -1).join(', ') + ' and ' + names.at(-1))} ${names.length === 1 ? 'is' : 'are'} here too` : '';
    const last = s?.last?.by ? `${esc(s.last.by === this.me().name ? 'You' : s.last.by)} ${esc(s.last.what)} · ${ago(s.last.at)}` : '';
    el.innerHTML = [who, last].filter(Boolean).join('<span class="sep">·</span>');
  },
  addShared(id, ids, sp) {
    const s = this.shared().find((x) => x.id === id); if (!s) return;
    const me = this.me().name;
    const add = [...(ids || []).map((i) => this.desc(S.tracks[i])).filter(Boolean), ...(sp || []).map((t) => ({ artist: t.artist, title: t.title, album: t.album || '', ms: t.ms || 0 }))].map((d) => ({ ...d, by: me }));
    if (!add.length) return;
    this.editShared(id, [{ op: 'add', items: add }]);
    toast(`Added ${add.length === 1 ? `“${add[0].title}”` : `${add.length} songs`} to “${s.name}”`);
  },
  async newShared(members = [], ids = []) {
    const friends = this.st?.friends || [];
    if (!friends.length) return this.dialog();
    const w = Dlg.open(`${Dlg.head('New shared playlist')}<form class="fr-form" id="shForm"><label class="imp-l"><span>Name</span><input class="field" id="shName" value="${esc(`${this.me().name}'s mix`)}" autofocus></label>
      <div class="fr-pick">${friends.map((f) => `<label class="fr-chk"><input type="checkbox" value="${f.id}" ${members.includes(f.id) ? 'checked' : ''}> ${esc(f.name)}</label>`).join('')}</div>
      <div class="btn-row"><button class="bubble pink" type="submit">Make it</button></div></form>`, { width: 440 });
    $('#shForm', w).onsubmit = async (e) => {
      e.preventDefault();
      const m = $$('.fr-chk input:checked', w).map((x) => x.value);
      const tracks = ids.map((i) => ({ ...this.desc(S.tracks[i]), by: this.me().name })).filter((t) => t.title);
      const s = await api('/api/buddy/shared', { body: { name: $('#shName', w).value.trim() || 'Shared playlist', members: m, tracks } }).catch((er) => (toast.err(er.message), null));
      Dlg.close(w); if (s) { await this.load(); this.open(s.id); }
    };
  },
  async members(id) {
    const s = this.shared().find((x) => x.id === id); if (!s || s.owner) return;
    const w = Dlg.open(`${Dlg.head('Who it’s shared with')}<form class="fr-form" id="mbForm"><div class="fr-pick">${(this.st.friends || []).map((f) => `<label class="fr-chk"><input type="checkbox" value="${f.id}" ${s.members.includes(f.id) ? 'checked' : ''}> ${esc(f.name)}</label>`).join('') || '<p class="muted">Add a friend first.</p>'}</div><div class="btn-row"><button class="bubble pink" type="submit">Save</button></div></form>`, { width: 420 });
    $('#mbForm', w).onsubmit = async (e) => { e.preventDefault(); const m = $$('.fr-chk input:checked', w).map((x) => x.value); const out = await api(`/api/buddy/shared/${id}`, { method: 'PUT', body: { members: m } }).catch((er) => (toast.err(er.message), null)); if (out) Object.assign(s, out); Dlg.close(w); renderSide(); renderMain(); };
  },
  /** Keep a Spotify playlist the same as this one (made on your Spotify as a collaborative playlist). */
  async mirror(id, quiet) {
    const s = this.shared().find((x) => x.id === id); if (!s) return;
    if (!Spot.status?.playlist_edit) { if (!quiet) toast.err('Connect Spotify (Settings → Spotify) to keep a copy there'); return; }
    // songs friends added on Spotify's side come in first
    const sp = s.sp && Spot.playlists.find((x) => x.id === s.sp);
    if (sp?.tracks?.length) {
      const have = new Set(s.tracks.map((t) => norm(`${t.artist}|${t.title}`)));
      const extra = sp.tracks.filter((t) => !have.has(norm(`${t.artist}|${t.title}`)) && !(s.gone || []).includes(norm(`${t.artist}|${t.title}`)));
      if (extra.length) { s.tracks.push(...extra.map((t) => ({ artist: t.artist, title: t.title, album: t.album || '', ms: t.ms || 0, uri: t.id ? `spotify:track:${t.id}` : undefined, by: 'Spotify' }))); await api(`/api/buddy/shared/${id}`, { method: 'PUT', body: { tracks: s.tracks } }).catch(() => {}); }
    }
    const d = await api('/api/spotify/mirror', { body: { id: s.sp || '', name: s.name, tracks: s.tracks } }).catch((e) => (quiet || toast.err(e.message), null));
    if (!d) return;
    if (!s.sp && s.owner === '') { const out = await api(`/api/buddy/shared/${id}`, { method: 'PUT', body: { sp: d.id } }).catch(() => null); if (out) Object.assign(s, out); }
    else s.sp = d.id;
    if (!quiet) toast(`On Spotify: ${d.added} songs${d.missed.length ? ` · ${d.missed.length} only here (not on Spotify)` : ''}`);
    renderMain();
  },
  async removeShared(id) {
    const s = this.shared().find((x) => x.id === id); if (!s) return;
    if (!(await Ask.confirm(s.owner ? `Leave “${s.name}”?` : `Delete “${s.name}”?`, s.owner ? 'It stays with the others.' : 'It goes for everyone it’s shared with.', s.owner ? 'Leave' : 'Delete', true))) return;
    await api(`/api/buddy/shared/${id}`, { method: 'DELETE' }).catch(() => {});
    await this.load(); if (S.source.kind === 'shared' && S.source.id === id && Tabs.active > 0) Tabs.close(Tabs.active);
  },
  async unfriend(fid) {
    const f = this.friend(fid); if (!(await Ask.confirm(`Remove ${f?.name || 'this friend'}?`, '', 'Remove', true))) return;
    if (this.along === fid) this.leave(true);
    await api(`/api/buddy/friend/${fid}`, { method: 'DELETE' }); await this.load();
    if (S.source.kind === 'friend' && S.source.id === fid && Tabs.active > 0) Tabs.close(Tabs.active);
  },
  /** Menu items for songs: into a shared playlist, or the queue you're listening to together. */
  menuItems(ids) {
    const st = this.st; if (!st?.friends?.length) return [];
    const out = [{ label: 'Add to a shared playlist', sub: [...st.shared.map((x) => ({ label: x.name, act: () => this.addShared(x.id, typeof ids === 'function' ? [ids()] : ids) })), '-', { label: 'New shared playlist…', act: () => this.newShared([], typeof ids === 'function' ? [ids()] : ids) }] }];
    if (this.along || st.listeners?.length) out.push({ label: 'Add to the shared queue', icon: 'peers', act: () => this.addToSession(typeof ids === 'function' ? [ids()] : ids) });
    return out;
  },
  // ---- the sidebar
  sideHtml(sec, cur) {
    const st = this.st; if (!st) return '';
    const fr = st.friends.map((f) => { const fp = this.profiles.get(f.id), av = this.pic(f.id, 'avatar', fp); return `<button class="nav-item fr-item${f.online ? '' : ' fr-off'}" data-src="friend" data-id="${f.id}" aria-current="${cur('friend', f.id)}"><span class="fr-av">${av ? `<img src="${av}" alt="">` : esc((f.name || '?').slice(0, 1).toUpperCase())}${stDot(f.status)}</span><span class="fr-t"><b>${userTag(f.name, f.tag)}</b><small>${f.status === 'offline' ? 'Offline' : f.online && f.now?.title ? `${f.now.playing ? '♪ ' : ''}${esc(f.now.title)} — ${esc(f.now.artist)}` : f.online ? 'Online' : 'Away'}</small></span>${st.listening === f.id ? icon('peers') : ''}</button>`; }).join('');
    const sh = st.shared.map((s) => `<button class="nav-item sh-pl" data-src="shared" data-id="${s.id}" aria-current="${cur('shared', s.id)}">${icon('peers')} <span class="nl">${esc(s.name)}</span><span class="count">${s.tracks.length}</span></button>`).join('');
    const myP = this.profiles.get('me'), myAv = this.pic('me', 'avatar', myP);
    const you = `<button class="nav-item fr-item fr-me" data-src="friend" data-id="me" aria-current="${cur('friend', 'me')}"><span class="fr-av">${myAv ? `<img src="${myAv}" alt="">` : esc((st.me.name || '?').slice(0, 1).toUpperCase())}${stDot(Social.status())}</span><span class="fr-t"><b>${userTag(st.me.name, st.me.tag)}</b><small>Your profile</small></span></button>`;
    // (v36) just your friends here: not you, and no #numbers (your profile is in the Meowzter menu and the friends panel)
    return sec('shared', 'h-fr', `<span>Friends</span> <button id="addFriend" aria-label="Add a friend">+</button>`, (fr || '<p class="side-empty">No friends yet</p>') + sh);
  },
  // ---- adding friends
  async dialog() {
    await this.load();
    const me = this.me();
    const w = Dlg.open(`${Dlg.head('Friends')}<div class="fr-dlg">
        <label class="imp-l"><span>Your name, as friends see it — you're <b>${userTag(me.name, me.tag)}</b></span><input class="field" id="frName" value="${esc(me.name || '')}"></label>
        <section class="fr-step"><h4>Invite someone</h4><div class="imp-row"><input class="field" id="frCode" readonly placeholder="Make an invite code, then send it to them"><button class="bubble pink" id="frMake">Make code</button><button class="bubble" id="frCopy" disabled>Copy</button></div></section>
        <section class="fr-step"><h4>A code anyone can use</h4><div class="imp-row"><input class="field" id="frOpen" readonly placeholder="For your Soulseek profile or a post"><button class="bubble" id="frOpenMake">${me.open ? 'Show' : 'Make'}</button><button class="bubble ghost" id="frOpenOff" ${me.open ? '' : 'disabled'}>Turn off</button></div></section>
        <section class="fr-step"><h4>Got a code?</h4><form class="imp-row" id="frJoin"><input class="field" id="frIn" placeholder="cdshelf-…"><button class="bubble pink" type="submit">Add</button></form><p class="fr-msg muted" id="frMsg"></p></section>
        <details class="fr-adv"><summary>Connection</summary>
          <label class="imp-l"><span>Address friends use to reach you (your public address or a tunnel; optional)</span><input class="field" id="frPub" value="${esc(me.public || '')}" placeholder="example.com:${me.port || 47815}"></label>
          <label class="imp-l"><span>Friends port</span><input class="field" id="frPort" type="number" min="1024" max="65534" value="${me.port || 47815}"></label>
          <p class="muted fr-note">${me.on ? (me.bound ? `Open on ${(me.addrs || []).map(esc).join(', ')}` : esc(me.error || 'Starting…')) : 'Off until you make or use a code'}. Over the internet, the port has to be forwarded on the router of at least one of you.</p>
          <label class="fr-chk"><input type="checkbox" id="frOn" ${me.on ? 'checked' : ''}> Friends on</label>
        </details></div>`, { width: 560 });
    const msg = (t) => { $('#frMsg', w).textContent = t; };
    const saveMe = () => api('/api/buddy/settings', { body: { name: $('#frName', w).value, public: $('#frPub', w).value, port: +$('#frPort', w).value || 47815 } }).then((st) => { this.st = { ...this.st, ...st }; }).catch(() => {});
    $('#frName', w).onchange = saveMe; $('#frPub', w).onchange = saveMe; $('#frPort', w).onchange = saveMe;
    $('#frOn', w).onchange = (e) => api('/api/buddy/settings', { body: { on: e.target.checked } }).then(() => this.load());
    $('#frMake', w).onclick = async () => { await saveMe(); const d = await api('/api/buddy/invite', { body: {} }).catch((e) => (msg(e.message), null)); if (d) { $('#frCode', w).value = d.code; $('#frCopy', w).disabled = false; $('#frCode', w).select(); this.load(); } };
    $('#frCopy', w).onclick = () => copyText($('#frCode', w).value, 'Copied');
    $('#frOpenMake', w).onclick = async () => { await saveMe(); const d = await api('/api/buddy/open-code', { body: {} }).catch(() => null); if (d?.code) { $('#frOpen', w).value = d.code; $('#frOpen', w).select(); copyText(d.code, 'Copied — paste it into your Soulseek profile'); $('#frOpenOff', w).disabled = false; this.load(); } };
    $('#frOpenOff', w).onclick = async () => { await api('/api/buddy/open-code', { body: { off: true } }).catch(() => null); $('#frOpen', w).value = ''; $('#frOpenOff', w).disabled = true; this.load(); };
    $('#frJoin', w).onsubmit = async (e) => {
      e.preventDefault(); const code = $('#frIn', w).value.trim(); if (!code) return;
      await saveMe(); msg('Reaching them…');
      const f = await api('/api/buddy/accept', { body: { code } }).catch((er) => (msg(er.message), null));
      if (f) { msg(`${f.name} is your friend now`); $('#frIn', w).value = ''; await this.load(); }
    };
  },
};

// =====================================================================
// (v30) ACCOUNT — signed in to a Meowzter Hub (see src/hub.rs and hub/): friends by username,
// and friends reach you wherever you are
// =====================================================================
const HubUI = {
  st: null,
  async load() { this.st = await api('/api/hub/state').catch(() => null); return this.st; },
  host(u) { try { return new URL(u).host; } catch { return u || ''; } },
  async render(el = $('#hubBox')) {
    if (!el) return;
    if (WEB && Local.on) { // (v39) on its own in the browser
      el.innerHTML = WebLink.guest ? `<p class="muted set-note">Meowzter is playing music from this browser. Sign in to play the library on your computer from anywhere, and to see your friends.</p><div class="btn-row" style="margin:0"><a class="bubble pink" href="/login?next=%2Fapp%2F">Sign in</a><a class="bubble ghost" href="/signup?next=%2Fapp%2F">Create account</a></div>`
        : `<p class="muted set-note">Playing music from this browser${WebLink.why === 'off' ? ' while your computer is off' : ''}.</p><div class="btn-row" style="margin:0">${WebLink.devices.some((d) => d.online) ? '<button class="bubble pink" data-hubweb="pc">Play from your computer</button>' : ''}<a class="bubble ghost" href="/account">Account page</a></div>`;
      el.onclick = (e) => { if (e.target.closest('[data-hubweb=pc]')) { localStorage.removeItem('mz.webDev'); location.reload(); } };
      return;
    }
    const s = await this.load() || {};
    if (s.signed_in) {
      const state = s.connected ? 'Connected' : (s.error ? s.error : 'Connecting…');
      el.innerHTML = `<div class="hub-in"><span class="hub-dot${s.connected ? ' on' : ''}"></span><div class="hub-who"><b>${esc(s.username)}</b><small>${esc(this.host(s.url))} · ${esc(state)}</small></div>
        <button class="bubble ghost" data-hub="page">Account page</button><button class="bubble" data-hub="out">Sign out</button></div>${await HubSetup.serverHtml()}`;
    } else {
      el.innerHTML = `<form class="hub-form" id="hubForm">
        <input class="field" name="url" placeholder="Server address" value="${esc(s.url || s.default_url || '')}" spellcheck="false" autocomplete="url" ${s.default_url && (!s.url || s.url === s.default_url) ? 'hidden' : ''}>
        <input class="field" name="login" placeholder="Username or email" autocomplete="username" spellcheck="false">
        <input class="field" name="password" type="password" placeholder="Password" autocomplete="current-password">
        <div class="btn-row" style="margin:0"><button class="bubble pink" type="submit">Sign in</button><button class="bubble ghost" type="button" data-hub="new">Create account</button><span class="hub-gap"></span><button class="linkish hub-other" type="button" data-hub="other">Another server…</button></div>
        <p class="err" id="hubErr">${s.error ? esc(s.error) : ''}</p></form>`;
      $('#hubForm', el).onsubmit = async (e) => {
        e.preventDefault(); const f = e.target, btn = $('button[type=submit]', f); btn.disabled = true; $('#hubErr', el).textContent = '';
        try { await api('/api/hub/login', { body: { url: f.url.value, login: f.login.value, password: f.password.value } }); await Buddies.load(); this.render(el); Devices.start(); }
        catch (er) { $('#hubErr', el).textContent = er.message; btn.disabled = false; }
      };
    }
    el.onclick = async (e) => {
      const a = e.target.closest('[data-hub]')?.dataset.hub; if (!a) return;
      if (a === 'out') { await api('/api/hub/logout', { body: {} }).catch(() => {}); this.render(el); }
      if (a === 'other') { const u = $('#hubForm [name=url]', el); u.hidden = false; u.value = ''; u.focus(); e.target.closest('[data-hub]').hidden = true; }
      if (a === 'srvmore') {
        const r = e.target.closest('[data-hub]').getBoundingClientRect();
        Menu.show(r.left, r.bottom + 4, [
          { label: 'Update it now', act: () => HubSetup.update() },
          { label: 'Move it to a new address…', act: () => HubSetup.address() },
          '-', { label: 'Delete the server…', act: () => HubSetup.remove() },
        ], { minWidth: 220 });
      }
      if (a === 'page') window.open(s.url.replace(/\/$/, '') + '/account', '_blank', 'noopener');
      if (a === 'new') { const u = $('#hubForm [name=url]', el).value.trim(); if (!u) return ($('#hubErr', el).textContent = 'Type the Hub address first'); window.open((/^https?:\/\//.test(u) ? u : 'https://' + u).replace(/\/$/, '') + '/signup', '_blank', 'noopener'); }
    };
  },
  /** Opened from the website (#hub=…&link=…&party=…): sign in to that account, join that party — after a yes. */
  fromLink() {
    const p = new URLSearchParams(location.hash.slice(1)), hub = p.get('hub'), link = p.get('link'), party = p.get('party');
    if (!hub || (!link && !party)) return;
    history.replaceState(null, '', location.pathname + location.search);
    const host = this.host(hub);
    const w = Dlg.open(`<div class="hub-ask"><h3>${link ? `Sign in to ${esc(host)}?` : 'Join the listening party?'}</h3>
      <p class="muted">${link ? (party ? 'Then join the listening party.' : 'Friends find you by your username there.') : esc(host)}</p>
      <div class="btn-row"><button class="bubble pink" data-hubok>${link ? 'Sign in' : 'Join'}</button><button class="bubble ghost" data-dlg-x>Not now</button></div><p class="err" id="hubAskErr"></p></div>`, { width: 420, label: 'Meowzter account' });
    $('[data-hubok]', w).onclick = async (e) => {
      e.target.disabled = true;
      try {
        if (link) await api('/api/hub/link', { body: { url: hub, code: link } });
        Dlg.close(w);
        if (party) await Social.join(party);
        await Buddies.load();
      } catch (er) { $('#hubAskErr', w).textContent = er.message; e.target.disabled = false; }
    };
  },
};

/* (v31) RUN YOUR OWN HUB — the app puts Meowzter Hub on a DigitalOcean server (src/hubsetup.rs):
   a token, an address, an account; then it does the rest and signs you in. */
const HubSetup = {
  form: null, t: 0,
  REGIONS: [['nyc3', 'New York'], ['tor1', 'Toronto'], ['sfo3', 'San Francisco'], ['lon1', 'London'], ['ams3', 'Amsterdam'], ['fra1', 'Frankfurt'], ['sgp1', 'Singapore'], ['syd1', 'Sydney'], ['blr1', 'Bangalore']],
  async serverHtml() {
    const st = await api('/api/hubsetup/state').catch(() => null);
    if (!st?.server?.host) return '';
    // (v36) only on the computer that set the server up; it updates itself, so this is just a line
    return `<div class="hs-srv"><span class="muted">Your server · ${esc(st.server.host)} · keeps itself up to date</span><button class="icon-btn" data-hub="srvmore" aria-label="Server">⋯</button></div>`;
  },
  open() {
    const f = this.form || {};
    const w = this.w = Dlg.open(`<form class="hs" id="hsForm">
      <h3>Run your own Hub</h3><p class="muted hs-sub">A DigitalOcean server, from $4 a month. Meowzter sets it up.</p>
      <label class="hs-l">DigitalOcean token <a href="https://cloud.digitalocean.com/account/api/tokens" target="_blank" rel="noopener">Make one</a></label>
      <input class="field" name="token" type="password" autocomplete="off" spellcheck="false" placeholder="dop_v1_…" required>
      <label class="hs-l">Address</label>
      <div class="seg hs-seg"><button type="button" data-hsaddr="duckdns" aria-pressed="true">Free DuckDNS name</button><button type="button" data-hsaddr="domain" aria-pressed="false">My domain</button></div>
      <div class="hs-addr" data-for="duckdns"><div class="hs-row"><input class="field" name="dname" placeholder="your-name" spellcheck="false"><span class="muted">.duckdns.org</span></div>
        <div class="hs-row"><input class="field" name="dtoken" type="password" placeholder="DuckDNS token" autocomplete="off"><a href="https://www.duckdns.org" target="_blank" rel="noopener">duckdns.org</a></div></div>
      <div class="hs-addr" data-for="domain" hidden><input class="field" name="host" placeholder="hub.example.com" spellcheck="false"></div>
      <div class="hs-two"><div><label class="hs-l">Where</label><select class="field" name="region">${this.REGIONS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></div>
        <div><label class="hs-l">Size</label><div class="seg hs-seg"><button type="button" data-hsmem="512" aria-pressed="true">$4 · 512 MB</button><button type="button" data-hsmem="1024" aria-pressed="false">$6 · 1 GB</button></div></div></div>
      <label class="hs-l">Your account on it</label>
      <div class="hs-two"><input class="field" name="username" placeholder="Username" autocomplete="username" spellcheck="false"><input class="field" name="password" type="password" placeholder="Password" autocomplete="new-password"></div>
      <input class="field" name="email" type="email" placeholder="Email (optional)">
      <div class="btn-row"><button class="bubble pink" type="submit">Create my Hub</button></div>
      <p class="err" id="hsErr"></p></form>
      <div class="hs-run" id="hsRun" hidden></div>`, { width: 520, label: 'Run your own Hub', onClose: () => clearTimeout(this.t) });
    const fm = $('#hsForm', w);
    let addr = f.kind || 'duckdns', mem = f.memory || 512;
    const seg = (attr, v) => w.querySelectorAll(`[${attr}]`).forEach((b) => b.setAttribute('aria-pressed', String(b.getAttribute(attr) === String(v))));
    const setAddr = (k) => { addr = k; seg('data-hsaddr', k); w.querySelectorAll('.hs-addr').forEach((d) => { d.hidden = d.dataset.for !== k; }); };
    w.querySelectorAll('[data-hsaddr]').forEach((b) => b.onclick = () => setAddr(b.dataset.hsaddr));
    w.querySelectorAll('[data-hsmem]').forEach((b) => b.onclick = () => { mem = +b.dataset.hsmem; seg('data-hsmem', mem); });
    for (const [k, v] of Object.entries(f.values || {})) if (fm[k]) fm[k].value = v;
    setAddr(addr); seg('data-hsmem', mem);
    fm.onsubmit = async (e) => {
      e.preventDefault();
      const v = Object.fromEntries(new FormData(fm));
      this.form = { kind: addr, memory: mem, values: { ...v, token: '', password: '', dtoken: '' } };
      const body = { token: v.token, region: v.region, memory: mem, username: v.username, password: v.password, email: v.email,
        addr: addr === 'duckdns' ? { kind: 'duckdns', name: v.dname, token: v.dtoken } : { kind: 'domain', host: v.host } };
      this.body = body;
      try { await api('/api/hubsetup/start', { body }); this.watch(); } catch (er) { $('#hsErr', w).textContent = er.message; }
    };
    api('/api/hubsetup/state').then((st) => { if (st?.running) this.watch(); });
  },
  watch() {
    const w = this.w; if (!w?.isConnected) return;
    $('#hsForm', w).hidden = true; const run = $('#hsRun', w); run.hidden = false;
    const tick = async () => {
      if (!w.isConnected) return;
      const st = await api('/api/hubsetup/state').catch(() => null);
      if (st) {
        const done = !!st.done, failed = !st.running && !!st.error;
        run.innerHTML = `<h3>${done ? 'Your Hub is ready' : failed ? 'Stopped' : st.kind === 'update' ? 'Updating your Hub' : st.kind === 'address' ? 'Moving your Hub' : 'Setting up your Hub'}</h3>
          <ol class="hs-steps">${st.steps.map((s, i) => `<li class="${i < st.step || done ? 'ok' : i === st.step ? (failed ? 'bad' : 'now') : ''}"><span class="hs-mark">${i < st.step || done ? icon('check') : i === st.step && !failed ? '<span class="spin-dot"></span>' : ''}</span>${esc(s)}${i === st.step && st.note && !done ? `<small>${esc(st.note)}</small>` : ''}</li>`).join('')}</ol>
          ${failed ? `<p class="err">${esc(st.error)}</p><div class="btn-row"><button class="bubble pink" data-hs="retry">Try again</button><button class="bubble ghost" data-hs="edit">Change details</button></div>` : ''}
          ${done ? `<p><a href="${esc(st.done)}" target="_blank" rel="noopener">${esc(st.done.replace(/^https?:\/\//, ''))}</a></p><div class="btn-row"><button class="bubble pink" data-dlg-x>Done</button></div>` : ''}`;
        run.onclick = async (e) => {
          const a = e.target.closest('[data-hs]')?.dataset.hs;
          if (a === 'retry') { if (st.kind === 'update') return this.update(); try { await api('/api/hubsetup/start', { body: this.body }); tick(); } catch (er) { run.querySelector('.err').textContent = er.message; } }
          if (a === 'edit') { run.hidden = true; $('#hsForm', w).hidden = false; }
        };
        if (done) { await Buddies.load(); HubUI.render(); }
        if (!st.running) return;
      }
      this.t = setTimeout(tick, 1000);
    };
    tick();
  },
  async update() {
    try { await api('/api/hubsetup/update', { body: {} }); } catch (er) { return; }
    if (!this.w?.isConnected) this.w = Dlg.open(`<div class="hs" style="display:none" id="hsForm"></div><div class="hs-run" id="hsRun"></div>`, { width: 460, label: 'Update your Hub', onClose: () => clearTimeout(this.t) });
    this.watch();
  },
  /** (v36) A bought domain: point it at the server, then move the Hub there (the old address keeps working). */
  async address() {
    const st = await api('/api/hubsetup/state').catch(() => null), ip = st?.server?.ip || '';
    const w = Dlg.open(`<form class="hs" id="hsAddr"><h3>Move to a new address</h3>
      <p class="muted hs-sub">At the company you bought the domain from, add an <b>A record</b> for it pointing to <b>${esc(ip)}</b>. Then type the address here. ${esc(st?.server?.host || '')} keeps working too.</p>
      <input class="field" name="host" placeholder="music.example.com" spellcheck="false" required autofocus>
      <div class="btn-row"><button class="bubble pink" type="submit">Move it</button><button class="bubble ghost" type="button" data-dlg-x>Cancel</button></div><p class="err"></p></form>`, { width: 460, label: 'Move to a new address' });
    $('#hsAddr', w).onsubmit = async (e) => {
      e.preventDefault();
      try { await api('/api/hubsetup/address', { body: { host: e.target.host.value } }); } catch (er) { return ($('.err', w).textContent = er.message); }
      Dlg.close(w);
      this.w = Dlg.open(`<div class="hs" style="display:none" id="hsForm"></div><div class="hs-run" id="hsRun"></div>`, { width: 460, label: 'Moving your Hub', onClose: () => clearTimeout(this.t) });
      this.watch();
    };
  },
  remove() {
    const w = Dlg.open(`<form class="hs" id="hsDel"><h3>Delete the server?</h3><p class="muted hs-sub">The Hub and every account on it go with it. Your music stays here.</p>
      <input class="field" name="token" type="password" placeholder="DigitalOcean token" autocomplete="off" required>
      <div class="btn-row"><button class="bubble pink" type="submit">Delete</button><button class="bubble ghost" type="button" data-dlg-x>Keep it</button></div><p class="err"></p></form>`, { width: 420, label: 'Delete the server' });
    $('#hsDel', w).onsubmit = async (e) => {
      e.preventDefault();
      try { await api('/api/hubsetup/remove', { body: { token: e.target.token.value } }); await api('/api/hub/logout', { body: {} }).catch(() => {}); Dlg.close(w); HubUI.render(); }
      catch (er) { $('.err', w).textContent = er.message; }
    };
  },
};

/* (v33) A colour picker: a saturation/brightness square, a hue strip, a row of ready colours and the
   hex code. ColorPick.mount(el, '#7a5cff') → { value() } ('' = no colour of your own). */
const ColorPick = {
  SW: ['#e0457b', '#ff6b4a', '#f0a92e', '#d4c43a', '#5cc46b', '#2fb3a0', '#3aa0e0', '#4f6bff', '#7a5cff', '#b44fe0', '#8a6a4f', '#6c7a89'],
  hsv2hex(h, s, v) {
    const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
    return '#' + [f(5), f(3), f(1)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
  },
  hex2hsv(hex) {
    const n = parseInt(hex.slice(1), 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
    const h = !d ? 0 : mx === r ? ((g - b) / d + 6) % 6 * 60 : mx === g ? ((b - r) / d + 2) * 60 : ((r - g) / d + 4) * 60;
    return { h, s: mx ? d / mx : 0, v: mx };
  },
  mount(el, initial) {
    let cur = /^#[0-9a-f]{6}$/i.test(initial || '') ? initial.toLowerCase() : '';
    let { h, s, v } = this.hex2hsv(cur || '#7a5cff');
    el.innerHTML = `<div class="cpk"><div class="cpk-sv"><i class="cpk-dot"></i></div>
      <div class="cpk-side"><div class="cpk-hue"><i class="cpk-hdot"></i></div>
        <div class="cpk-sw"><button type="button" class="cpk-none" data-c="" aria-label="No colour of my own"></button>${this.SW.map((c) => `<button type="button" data-c="${c}" style="--c:${c}" aria-label="${c}"></button>`).join('')}</div>
        <div class="cpk-row"><span class="cpk-prev"></span><input class="field cpk-hex" maxlength="7" spellcheck="false" aria-label="Hex colour"></div></div></div>`;
    const sv = $('.cpk-sv', el), hue = $('.cpk-hue', el), hex = $('.cpk-hex', el), prev = $('.cpk-prev', el);
    const paint = (fromInput) => {
      sv.style.setProperty('--h', h);
      $('.cpk-dot', el).style.cssText = `left:${s * 100}%;top:${(1 - v) * 100}%`;
      $('.cpk-hdot', el).style.left = `${(h / 360) * 100}%`;
      prev.style.background = cur || 'transparent'; prev.classList.toggle('none', !cur);
      if (!fromInput) hex.value = cur;
      $$('.cpk-sw button', el).forEach((b) => b.classList.toggle('on', b.dataset.c === cur));
    };
    const drag = (area, fn) => area.addEventListener('pointerdown', (e) => {
      e.preventDefault(); area.setPointerCapture(e.pointerId);
      const go = (ev) => { const r = area.getBoundingClientRect(); fn(clamp((ev.clientX - r.left) / r.width, 0, 1), clamp((ev.clientY - r.top) / r.height, 0, 1)); cur = this.hsv2hex(h, s, v); paint(); };
      go(e); area.onpointermove = go; area.onpointerup = () => { area.onpointermove = null; };
    });
    drag(sv, (x, y) => { s = x; v = 1 - y; });
    drag(hue, (x) => { h = x * 360; });
    $('.cpk-sw', el).onclick = (e) => { const b = e.target.closest('[data-c]'); if (!b) return; cur = b.dataset.c; if (cur) ({ h, s, v } = this.hex2hsv(cur)); paint(); };
    hex.oninput = () => { const t = hex.value.trim(); const x = /^#?[0-9a-f]{6}$/i.test(t) ? '#' + t.replace('#', '').toLowerCase() : null; if (x) { cur = x; ({ h, s, v } = this.hex2hsv(x)); paint(true); } };
    paint();
    return { value: () => cur };
  },
};

/* (v33) Songs being copied from friends: a ring with how far along, in the top bar; History when done. */
const FrSave = {
  async get(fid, tracks) {
    if (!tracks.length) return;
    await api(`/api/buddy/f/${fid}/save`, { body: { tracks } }).catch((e) => Hist.add('fail', 'Couldn’t start the download', e.message));
    this.watch();
  },
  watch() {
    clearTimeout(this.t);
    const tick = async () => {
      const d = await api('/api/buddy/saves').catch(() => null); if (!d) return;
      const run = d.saves.filter((x) => x.state === 'waiting' || x.state === 'getting');
      for (const x of d.saves) {
        if ((x.state === 'done' || x.state === 'failed') && !this.seen?.has(x.id)) {
          (this.seen ||= new Set()).add(x.id);
          Hist.add(x.state === 'done' ? 'dl' : 'fail', x.title, x.state === 'done' ? `From ${Buddies.friend(x.fid)?.name || 'a friend'}` : 'Couldn’t copy it from your friend');
          if (x.state === 'done') { Stream.rescan(); if (x.path) ArtFill.paths([x.path]); }
        }
      }
      let pill = $('#frSavePill');
      if (run.length) {
        if (!pill) { pill = h('span', { id: 'frSavePill', class: 'scan-pill fs-pill' }); $('#tbStatus')?.append(pill); }
        const cur = run.find((x) => x.state === 'getting') || run[0], pct = cur.pct || 0;
        pill.innerHTML = `<span class="dl-ring busy" style="--p:${pct}"></span>${esc(cur.title)} · ${pct}%${run.length > 1 ? ` <small>+${run.length - 1}</small>` : ''}`;
        this.t = setTimeout(tick, 700);
      } else pill?.remove();
    };
    tick();
  },
};
