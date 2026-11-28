// =====================================================================
// SOCIAL — your status, friends at a glance, messages (over Soulseek, or the friends link when a
// friend has no Soulseek name), links that turn into playable cards, sharing, listening parties
// =====================================================================
/** "jam#0423": a name and its four digits. */
function userTag(name, tag) { return `${esc(name || '?')}${tag ? `<span class="utag">#${esc(tag)}</span>` : ''}`; }
const STATUS = { online: 'Online', away: 'Away', offline: 'Appear offline' };
function stDot(st) { return `<i class="st-mark" data-st="${st || 'offline'}"></i>`; }
const Share = {
  PLATS: [['youtube', 'YouTube'], ['ytmusic', 'YouTube Music'], ['spotify', 'Spotify'], ['deezer', 'Deezer'], ['apple', 'Apple Music'], ['soundcloud', 'SoundCloud']],
  get platform() { return LS.get('sharePlat', 'youtube'); },
  /** What a song or album is, for a link: from a track id, a song you don't have, or an album. */
  descOf(x) {
    if (typeof x === 'string') { const t = S.tracks[x]; if (!t) return null; const m = t.meta || {}; return { kind: 'song', artist: t.artist, title: t.title, album: t.album || m.album || '', ms: m.ms || Math.round((t.duration || 0) * 1000), src: m.src || '', id: m.wid || '', url: m.url || '' }; }
    if (x?.tracks && x.title && !x.kind) return { kind: 'album', artist: x.artist, album: x.title, title: x.title };
    return x;
  },
  async link(x, platform = this.platform) {
    const d = this.descOf(x); if (!d) return null;
    const r = await api('/api/share/link', { body: { ...d, platform } }).catch((e) => (toast.err(e.message), null));
    if (r?.note) toast(`Not on ${this.PLATS.find((p) => p[0] === platform)?.[1] || platform} — shared the YouTube link`);
    return r?.url || null;
  },
  async copy(x, platform) { const u = await this.link(x, platform); if (u) copyText(u, 'Link copied'); },
  async send(x, to) { const u = await this.link(x); if (u) Social.sendTo(to, u); },
  /** The "Share" item for a menu: copy a link (your service, or another), or send it to a friend. */
  item(x) {
    const friends = Social.people().slice(0, 8);
    return { label: 'Share', icon: 'share', sub: [
      { label: `Copy ${this.PLATS.find((p) => p[0] === this.platform)?.[1] || 'YouTube'} link`, act: () => this.copy(x) },
      { label: 'Copy link for…', sub: this.PLATS.filter((p) => p[0] !== this.platform).map(([k, n]) => ({ label: n, act: () => this.copy(x, k) })) },
      ...(friends.length ? ['-', ...friends.map((p) => ({ label: `Send to ${p.name}${p.tag ? '#' + p.tag : ''}`, act: () => this.send(x, p) }))] : []),
      '-', { label: 'Listening party link', icon: 'peers', act: () => Social.party(true) },
    ] };
  },
};
const Social = {
  open: false, chat: null, slskChats: [], info: new Map(), t: 0, idleAt: Date.now(), auto: false,
  me() { return Buddies.me(); },
  status() { return Buddies.st?.me?.status || 'online'; },
  /** Everyone you can message: Meowzter friends first, then people you've talked to on Soulseek. */
  people() {
    const fr = (Buddies.st?.friends || []).map((f) => ({ kind: 'friend', id: f.id, name: f.name, tag: f.tag, status: f.status, now: f.now, unread: (f.unread || 0) + (this.slskUnread(Buddies.profiles.get(f.id)?.slsk) || 0), slsk: Buddies.profiles.get(f.id)?.slsk || '' }));
    const taken = new Set(fr.map((f) => String(f.slsk).toLowerCase()).filter(Boolean));
    const sl = this.slskChats.filter((c) => !taken.has(String(c.username).toLowerCase())).map((c) => ({ kind: 'slsk', id: c.username, name: c.username, status: '', unread: c.unAcknowledgedMessageCount || 0, slsk: c.username }));
    const rank = { online: 0, away: 1, offline: 2 };
    return [...fr.sort((a, b) => (rank[a.status] ?? 3) - (rank[b.status] ?? 3) || a.name.localeCompare(b.name)), ...sl];
  },
  slskUnread(user) { if (!user) return 0; return this.slskChats.find((c) => String(c.username).toLowerCase() === String(user).toLowerCase())?.unAcknowledgedMessageCount || 0; },
  async poll() {
    // Soulseek's conversations, when Soulseek is running (its status is checked now and then)
    if (!SlskTab.status || Date.now() - (this.stAt || 0) > 60000) { this.stAt = Date.now(); const st = await api('/api/slsk/status').catch(() => null); if (st) SlskTab.status = st; }
    if (SlskTab.ready()) { try { this.slskChats = (await api('/api/slsk/chat')).chats || []; } catch { this.slskChats = []; } } else this.slskChats = [];
    if (this.slskChats.some((c) => c.unAcknowledgedMessageCount > 0)) this.scanRequests();
    this.badge();
    if (this.open && !this.chat) this.render();
  },
  badge() {
    const n = this.people().reduce((s, p) => s + (p.unread || 0), 0);
    const b = $('#socialN'); if (b) b.textContent = n ? (n > 99 ? '99+' : n) : '';
    const d = $('#socialDot'); if (d) d.dataset.st = Buddies.me().on ? this.status() : 'off';
  },
  start() {
    $('#socialBtn').onclick = () => this.toggle();
    $('#socialBtn').oncontextmenu = (e) => { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); this.statusMenu(r.right - 200, r.bottom + 6); };
    this.poll(); setInterval(() => this.poll(), 8000); this.dragInit();
    // away by itself after ten minutes without touching anything (and back when you do)
    const back = () => { this.idleAt = Date.now(); if (this.auto) { this.auto = false; this.setStatus('online', true); } };
    for (const ev of ['pointerdown', 'keydown', 'wheel']) addEventListener(ev, back, { passive: true, capture: true });
    setInterval(() => { if (!this.auto && this.status() === 'online' && Date.now() - this.idleAt > 600000) { this.auto = true; this.setStatus('away', true); } }, 30000);
  },
  statusMenu(x, y) {
    Menu.show(x, y, [
      { label: 'Status' },
      ...Object.entries(STATUS).map(([k, l]) => ({ label: l, checked: this.status() === k, act: () => { this.auto = false; this.setStatus(k); } })),
      '-', { label: 'Your profile', act: () => Buddies.openProfile('me') },
      { label: 'Add a friend…', act: () => this.addFriend() },
    ]);
  },
  async setStatus(st, quiet) {
    const r = await api('/api/buddy/settings', { body: { status: st } }).catch(() => null);
    if (r && Buddies.st) Buddies.st.me = r.me;
    this.badge(); if (this.open) this.render();
    if (!quiet) toast(`Status: ${STATUS[st]}`);
  },
  toggle(on = !this.open) {
    this.open = on;
    let p = $('#socialPanel');
    if (!on) { p?.classList.remove('on'); clearTimeout(this.t); $('#socialBtn').setAttribute('aria-pressed', 'false'); return; }
    if (!p) {
      p = h('aside', { id: 'socialPanel', class: 'social', 'aria-label': 'Friends and messages' }); document.body.append(p);
      p.addEventListener('click', (e) => this.click(e));
      p.addEventListener('contextmenu', (e) => this.context(e));
      p.addEventListener('dragover', (e) => {
        const row = e.target.closest('.so-row[data-so-i]');
        $$('.so-row.drop', p).forEach((x) => x !== row && x.classList.remove('drop'));
        if (!this.chat && row && (e.dataTransfer.types.includes('text/x-tracks') || e.dataTransfer.types.includes('text/x-sptracks'))) { e.preventDefault(); row.classList.add('drop'); return; }
        if (this.chat && (e.dataTransfer.types.includes('text/x-tracks') || e.dataTransfer.types.includes('text/x-sptracks') || e.dataTransfer.types.includes('text/uri-list'))) { e.preventDefault(); p.classList.add('drop'); } });
      p.addEventListener('dragleave', (e) => { if (!p.contains(e.relatedTarget)) { p.classList.remove('drop'); $$('.so-row.drop', p).forEach((x) => x.classList.remove('drop')); } });
      p.addEventListener('drop', (e) => this.drop(e));
      addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.open && !document.querySelector('.modal, .menu')) this.toggle(false); });
      // clicking anywhere else puts it away (menus and dialogs it opened don't count)
      addEventListener('pointerdown', (e) => {
        if (!this.open || e.target.closest('#socialPanel, #socialBtn, .menu, .modal-wrap, #modalRoot, .toast, #toast')) return;
        this.toggle(false);
      }, true);
    }
    $('#socialBtn').setAttribute('aria-pressed', 'true');
    p.style.top = `${Math.round($('.topbar')?.getBoundingClientRect().bottom || 56)}px`;
    requestAnimationFrame(() => p.classList.add('on'));
    this.render();
  },
  render() {
    const p = $('#socialPanel'); if (!p) return;
    if (this.chat) return this.renderChat();
    const me = this.me(), mp = Buddies.profiles.get('me'), av = Buddies.pic('me', 'avatar', mp);
    const people = this.people();
    p.innerHTML = `<header class="so-head"><button class="so-me" data-so="me">${this.avatar(av, me.name, this.status())}<span class="so-t"><b>${userTag(me.name, me.tag)}</b><small>${STATUS[this.status()] || ''}</small></span></button><button class="icon-btn" data-so="status" aria-label="Status">${icon('down')}</button><button class="icon-btn" data-so="add" aria-label="Add a friend">${icon('plus')}</button><button class="icon-btn" data-so="close" aria-label="Close">${icon('x')}</button></header>
      ${(() => { const rs = (Buddies.st?.reactions || []).filter((r) => Date.now() / 1000 - r.at < 86400 * 2).slice(0, 4); return rs.length ? `<div class="so-reacts">${rs.map((r) => `<div class="so-react">${icon(r.kind)}<span><b>${esc(r.name)}</b> on ${esc(r.title)}</span><time>${Hist.ago(r.at * 1000)}</time></div>`).join('')}</div>` : ''; })()}
      ${(Buddies.st?.requests || []).length ? `<div class="so-reqs"><h4>Friend requests</h4>${Buddies.st.requests.map((r) => `<div class="so-req">${this.avatar('', r.name, '')}<span class="so-t"><b>${userTag(r.name, r.tag)}</b><small>${r.via === 'slsk' ? `Soulseek: ${esc(r.user || '')}` : 'Wants to be friends'}</small></span><button class="bubble small pink" data-req-ok="${esc(r.id)}">Accept</button><button class="icon-btn" data-req-no="${esc(r.id)}" aria-label="Decline">${icon('x')}</button></div>`).join('')}</div>` : ''}
      <div class="so-party">${me.party ? `<button class="bubble" data-so="partyend">End party</button><button class="icon-btn so-link on" data-so="partycopy" aria-label="Copy party link">${icon('link')}</button>` : `<button class="bubble pink" data-so="party">Start a listening party</button>`}<form class="so-join" data-so-form="join"><input class="field" placeholder="Paste a party link to join" aria-label="Party link"></form></div>
      <div class="so-list">${this.meRow()}${people.length ? people.map((x, i) => `<button class="so-row" data-so-i="${i}">${this.avatar(x.kind === 'friend' ? Buddies.pic(x.id, 'avatar', Buddies.profiles.get(x.id)) : '', x.name, x.kind === 'friend' ? x.status : '')}<span class="so-t"><b>${userTag(x.name, x.tag)}</b><small>${x.kind === 'slsk' ? 'Soulseek' : x.status === 'offline' ? 'Offline' : x.now?.title ? `${x.now.playing ? '♪ ' : ''}${esc(x.now.title)} — ${esc(x.now.artist)}` : STATUS[x.status] || ''}</small></span>${x.unread ? `<b class="so-n">${x.unread}</b>` : ''}</button>`).join('') : ''}</div>`;
    p.classList.remove('chatting'); // (v33) as tall as the list it holds
    this.peopleNow = people;
    const jf = $('[data-so-form="join"]', p); jf.onsubmit = (e) => { e.preventDefault(); const v = $('input', jf).value.trim(); if (v) this.join(v); };
  },
  /** (v33) You, first in the list: what you're playing, and your profile a click away. */
  meRow() {
    const me = this.me(), av = Buddies.pic('me', 'avatar', Buddies.profiles.get('me')), t = P.current();
    const what = t ? `${!P.audio.paused ? '♪ ' : ''}${esc(t.title)} — ${esc(t.artist)}` : STATUS[this.status()] || '';
    return `<button class="so-row so-you" data-so="me">${this.avatar(av, me.name, this.status())}<span class="so-t"><b>${esc(me.name)} <span class="so-youtag">you</span></b><small>${what}</small></span></button>`;
  },
  avatar(src, name, st) { return `<span class="so-av">${src ? `<img src="${src}" alt="">` : `<span>${esc((name || '?').slice(0, 1).toUpperCase())}</span>`}${st ? stDot(st) : ''}</span>`; },
  // ---- a conversation
  openChat(x) { this.chat = x; this.lastHtml = ''; this.render(); },
  how(x) { return x.kind === 'slsk' || (x.slsk && SlskTab.ready()) ? 'slsk' : 'peer'; },
  async renderChat() {
    const p = $('#socialPanel'), x = this.chat; if (!p || !x) return;
    p.classList.add('chatting');
    const f = x.kind === 'friend' ? Buddies.friend(x.id) : null, st = f?.status || '';
    if (!$('.so-chat', p) || p.dataset.chat !== x.kind + x.id) {
      p.dataset.chat = x.kind + x.id;
      p.innerHTML = `<header class="so-head"><button class="icon-btn" data-so="back" aria-label="Back">${icon('left')}</button>${this.avatar(f ? Buddies.pic(f.id, 'avatar', Buddies.profiles.get(f.id)) : '', x.name, st)}<span class="so-t"><b>${userTag(x.name, x.tag)}</b><small id="soSub"></small></span>${f ? `<button class="icon-btn" data-so="profile" aria-label="Profile">${icon('user')}</button>` : `<button class="icon-btn" data-so="slinfo" aria-label="Soulseek info">${icon('user')}</button>`}<button class="icon-btn" data-so="close" aria-label="Close">${icon('x')}</button></header>
        <div class="so-chat" id="soLog">${Skel.list(3)}</div>
        <div class="so-attach" id="soAttach" hidden></div>
        <form class="so-send" id="soSend"><input class="field" id="soIn" placeholder="Message ${esc(x.name)} — or drop songs and albums here" autocomplete="off"><button class="bubble pink" type="submit">${icon('right')}</button></form>`;
      $('#soSend', p).onsubmit = (e) => { e.preventDefault(); const inp = $('#soIn', p), t = inp.value.trim(); inp.value = ''; if (this.pending?.length) return this.sendPending(t); if (t) this.sendTo(x, t); };
      $('#soAttach', p).addEventListener('click', (e) => { const r = e.target.closest('[data-att-x]'); if (r) { this.pending.splice(+r.dataset.attX, 1); this.attach([]); } });
      setTimeout(() => $('#soIn', p)?.focus(), 50);
    }
    const sub = $('#soSub', p); if (sub) sub.textContent = f ? (f.status === 'offline' ? 'Offline' : f.now?.title ? `♪ ${f.now.title} — ${f.now.artist}` : STATUS[f.status] || '') : 'Soulseek';
    await this.loadLog();
  },
  async loadLog() {
    clearTimeout(this.t);
    const x = this.chat, log = $('#soLog'); if (!x || !log) return;
    let msgs = [];
    try {
      if (this.how(x) === 'slsk') {
        const d = await api(`/api/slsk/chat/${encodeURIComponent(x.slsk || x.id)}`).catch((er) => { if (x.kind !== 'friend') throw er; return { messages: [] }; });
        msgs = (d.messages || []).map((m) => ({ out: m.direction === 'Out', text: m.message, at: Date.parse(m.timestamp) / 1000 }));
      }
      if (x.kind === 'friend') { const pm = (await api(`/api/buddy/msgs/${x.id}`).catch(() => ({ messages: [] }))).messages || []; msgs = [...msgs, ...pm].sort((a, b) => a.at - b.at); }
    } catch (e) { log.innerHTML = `<p class="err">${esc(e.message)}</p>`; }
    if (this.chat !== x) return;
    const html = msgs.length ? msgs.map((m) => `<div class="so-m ${m.out ? 'out' : 'in'}">${this.msgHtml(m.text)}<small>${new Date(m.at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</small></div>`).join('') : `<p class="muted so-empty">Say hi — or drop a song or an album in here.</p>`;
    if (html !== this.lastHtml) { this.lastHtml = html; const end = log.scrollTop + log.clientHeight >= log.scrollHeight - 30 || !log.dataset.seen; log.innerHTML = html; log.dataset.seen = 1; this.fillEmbeds(log); if (end) log.scrollTop = log.scrollHeight; }
    this.t = setTimeout(() => this.loadLog(), 2500);
  },
  /** A message's words, with every link turned into a card. */
  msgHtml(text) {
    const parts = String(text).split(/((?:https?:\/\/|cdshelf:\/\/)[^\s<>"]+)/g);
    let cards = '';
    const words = parts.map((s, i) => { if (i % 2) { cards += `<div class="emb" data-url="${esc(s)}">${this.embSkel()}</div>`; return `<a class="so-link" href="${esc(s)}" target="_blank" rel="noopener">${esc(s.length > 60 ? s.slice(0, 57) + '…' : s)}</a>`; } return esc(s); }).join('');
    const onlyLink = parts.length === 3 && !parts[0].trim() && !parts[2].trim();
    return `${onlyLink ? '' : `<p>${words}</p>`}${cards}`;
  },
  embSkel() { return '<span class="emb-pic sk-b"></span><span class="emb-t"><i class="sk-b sk-l"></i><i class="sk-b sk-s"></i></span>'; },
  async fillEmbeds(root) {
    for (const el of $$('.emb[data-url]:not(.done)', root)) {
      el.classList.add('done'); const url = el.dataset.url;
      const d = await this.linkInfo(url);
      if (!el.isConnected) continue;
      if (!d) { const m = el.closest('.so-m'); if (m && !m.querySelector('p')) el.outerHTML = `<p><a class="so-link" href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a></p>`; else el.remove(); continue; }
      el.dataset.kind = d.kind;
      const img = d.image ? (d.image.startsWith('/') ? d.image : `/api/spotify/img?u=${encodeURIComponent(bigImg(d.image))}`) : '';
      const svc = { youtube: 'YouTube', spotify: 'Spotify', deezer: 'Deezer', apple: 'Apple Music', soundcloud: 'SoundCloud', bandcamp: 'Bandcamp', party: 'Meowzter' }[d.service] || d.service || '';
      el.innerHTML = `<span class="emb-pic">${img ? `<img src="${img}" alt="">` : icon(d.kind === 'party' ? 'peers' : 'disc')}</span><button class="emb-play" data-emb="play" aria-label="${d.kind === 'party' ? 'Join' : 'Play'}">${icon(d.kind === 'party' ? 'peers' : 'play')}</button>
        <span class="emb-t"><b>${esc(d.title || '')}</b><small>${esc(d.artist || '')}${d.kind !== 'song' && d.kind !== 'party' ? ` · ${d.kind === 'album' ? 'Album' : 'Playlist'}${d.count ? ` · ${d.count} songs` : ''}` : ''}</small><small class="emb-svc">${esc(svc)}</small></span>`;
      el.classList.add('fade-in');
    }
  },
  async linkInfo(url) {
    if (this.info.has(url)) return this.info.get(url);
    let d = null;
    if (url.startsWith('cdshelf://party/')) {
      try { const j = JSON.parse(atob(url.split('/').pop().replace(/-/g, '+').replace(/_/g, '/'))); d = { kind: 'party', service: 'party', title: `${j.name}'s listening party`, artist: 'Join to hear it together', link: url }; } catch { d = null; }
    } else d = await api(`/api/share/info?url=${encodeURIComponent(url)}`).catch(() => null);
    this.info.set(url, d); return d;
  },
  /** A link's song as one you can play (the same YouTube recording when the link is to one). */
  embSong(d) { return { artist: d.artist, title: d.title, album: d.album || '', ms: d.ms || 0, src: d.src || '', id: d.id || '', url: d.src === 'sc' ? d.url : '', image: d.image || '' }; },
  async embAct(el, how) {
    const d = await this.linkInfo(el.dataset.url); if (!d) return;
    if (d.kind === 'party') return this.join(el.dataset.url);
    if (d.kind === 'song') { const t = this.embSong(d); return how === 'next' ? P.playNext([Stream.track(t)]) : Stream.play([t], 0); }
    const p = await WebPl.linkData({ url: d.url, type: d.kind, cover: d.image }); if (!p) return;
    if (how === 'open') return WebPl.show(p, true);
    Stream.play(p.tracks, 0);
  },
  context(e) {
    const el = e.target.closest('.emb[data-url]'); if (!el) return;
    e.preventDefault();
    const d = this.info.get(el.dataset.url); if (!d) return;
    if (d.kind === 'party') return Menu.show(e.clientX, e.clientY, [{ label: 'Join the party', act: () => this.join(el.dataset.url) }, { label: 'Copy link', act: () => copyText(el.dataset.url, 'Copied') }]);
    if (d.kind === 'song') return Menu.show(e.clientX, e.clientY, [...Want.song(this.embSong(d)), '-', { label: 'Copy link', act: () => copyText(el.dataset.url, 'Copied') }, { label: 'Open the link', act: () => window.open(el.dataset.url, '_blank', 'noopener') }]);
    Menu.show(e.clientX, e.clientY, [{ label: 'Play', act: () => this.embAct(el) }, { label: 'Open', act: () => this.embAct(el, 'open') }, '-', ...Want.album({ artist: d.artist, album: d.title, image: d.image }), '-', { label: 'Copy link', act: () => copyText(el.dataset.url, 'Copied') }]);
  },
  async sendTo(x, text) {
    if (!x) return;
    if (x.kind === 'friend' && !x.slsk) { const f = Social.people().find((p) => p.id === x.id); if (f) x = f; }
    try {
      // Soulseek when they have a name there; a friend is reached over the friends link otherwise (or when Soulseek isn't running)
      let sent = false;
      if (this.how(x) === 'slsk') { try { await api(`/api/slsk/chat/${encodeURIComponent(x.slsk || x.id)}`, { body: { text } }); sent = true; } catch (er) { if (x.kind !== 'friend') throw er; } }
      if (!sent) await api(`/api/buddy/msgs/${x.id}`, { body: { text } });
      if (this.chat && this.chat.id === x.id) this.loadLog(); else toast(`Sent to ${x.name}`);
    } catch (e) { toast.err(e.message); }
  },
  async drop(e) {
    const p = $('#socialPanel'); p.classList.remove('drop');
    // onto someone in the list: their conversation opens with it ready to send
    const row = e.target.closest('.so-row[data-so-i]');
    if (!this.chat && row) { e.preventDefault(); const items = this.dropped(e); this.openChat(this.peopleNow[+row.dataset.soI]); return setTimeout(() => this.attach(items), 60); }
    if (!this.chat) return;
    e.preventDefault();
    if (e.dataTransfer.types.includes('text/x-tracks') || e.dataTransfer.types.includes('text/x-sptracks')) return this.attach(this.dropped(e));
    let ids = [], sp = [];
    try { ids = JSON.parse(e.dataTransfer.getData('text/x-tracks') || '[]'); sp = JSON.parse(e.dataTransfer.getData('text/x-sptracks') || '[]'); } catch {}
    const uri = e.dataTransfer.getData('text/uri-list');
    if (uri && !ids.length && !sp.length) return this.sendTo(this.chat, uri.split('\n')[0]);
    const albums = new Set(ids.map((id) => S.tracks[id]?.album_id).filter(Boolean));
    let what = [];
    if (ids.length > 1 && albums.size === 1) { const a = S.albumById.get([...albums][0]); what = [{ kind: 'album', artist: a?.artist || S.tracks[ids[0]].artist, album: a?.title || S.tracks[ids[0]].album, title: a?.title || '' }]; }
    else what = [...ids.slice(0, 5), ...sp.slice(0, 5).map((t) => ({ kind: 'song', artist: t.artist, title: t.title, album: t.album || '', ms: t.ms || 0 }))];
    for (const w of what) { const u = await Share.link(w); if (u) await this.sendTo(this.chat, u); }
  },
  /** Add a friend by name: their username (with an account), their Meowzter name (name#1234) or their Soulseek name. */
  addFriend() {
    const w = Dlg.open(`<form class="addfr" id="afForm"><h3>Add a friend</h3><input class="field" id="afIn" placeholder="${HubUI.st?.signed_in ? 'Username, name#1234, or Soulseek name' : 'name#1234, or their Soulseek name'}" autocomplete="off" spellcheck="false" autofocus><button class="bubble pink addfr-go" type="submit">Send request</button><p class="af-msg muted" id="afMsg"></p></form>`, { width: 460, label: 'Add a friend' });
    const msg = (t) => { $('#afMsg', w).textContent = t; };
    setTimeout(() => $('#afIn', w)?.focus(), 30);
    $('#afForm', w).onsubmit = async (e) => {
      e.preventDefault(); const to = $('#afIn', w).value.trim(); if (!to) return;
      const btn = $('button[type=submit]', w); btn.disabled = true; msg('Looking for them…');
      try {
        const r = await api('/api/buddy/request', { body: { to } });
        if (r.already) msg(`${r.already} is already your friend`);
        else if (r.sent === 'direct') { msg(`Request sent to ${r.name}#${r.tag}`); setTimeout(() => Dlg.close(w), 1400); }
        else if (r.sent === 'hub') { msg(`Request sent to ${r.name}`); setTimeout(() => Dlg.close(w), 1400); }
        else {
          if (!SlskTab.ready()) { msg(r.unsure ? 'Nobody you know knows that name — and Soulseek isn’t running to try it there.' : 'Soulseek isn’t running, so a Soulseek name can’t be reached right now.'); return; }
          const me = this.me();
          await api(`/api/slsk/chat/${encodeURIComponent(r.user)}`, { body: { text: `[Meowzter] ${me.name}#${me.tag} would like to be friends: ${r.code}` } });
          msg(`Sent to ${r.user} on Soulseek — it shows up in their Meowzter as a request.`); setTimeout(() => Dlg.close(w), 2200);
        }
      } catch (er) { msg(er.message); } finally { btn.disabled = false; }
    };
  },
  /** Requests that came in as Soulseek messages: picked out of new messages and listed to accept. */
  async scanRequests() {
    const seen = new Set(LS.get('reqSeen', []));
    for (const c of this.slskChats.filter((x) => x.unAcknowledgedMessageCount > 0)) {
      const d = await api(`/api/slsk/chat/${encodeURIComponent(c.username)}`).catch(() => null); if (!d) continue;
      for (const m of d.messages || []) {
        if (m.direction === 'Out') continue;
        const code = (String(m.message).match(/\[(?:Meowzter|CD Shelf)\][^\n]*?(cdshelf-[A-Za-z0-9_-]{20,})/) || [])[1];
        if (!code || seen.has(code)) continue;
        seen.add(code);
        await api('/api/buddy/requests', { body: { code, via: 'slsk', user: c.username } }).catch(() => {});
        toast(`${c.username} wants to be friends`);
      }
    }
    LS.set('reqSeen', [...seen].slice(-200));
    Buddies.load();
  },
  // ---- dragging songs to the social button: hold there and the list opens; drop on someone
  dragInit() {
    const b = $('#socialBtn');
    const isMusic = (e) => ['text/x-tracks', 'text/x-sptracks', 'text/x-album'].some((t) => e.dataTransfer.types.includes(t));
    b.addEventListener('dragenter', (e) => { if (!isMusic(e)) return; b.classList.add('drop'); clearTimeout(this.dragT); this.dragT = setTimeout(() => { if (!this.open) this.toggle(true); }, 650); });
    b.addEventListener('dragover', (e) => { if (isMusic(e)) e.preventDefault(); });
    b.addEventListener('dragleave', () => { b.classList.remove('drop'); clearTimeout(this.dragT); });
    b.addEventListener('drop', (e) => { e.preventDefault(); b.classList.remove('drop'); clearTimeout(this.dragT); if (!this.open) this.toggle(true); });
    document.addEventListener('dragend', () => { clearTimeout(this.dragT); b.classList.remove('drop'); $$('#socialPanel .so-row.drop').forEach((x) => x.classList.remove('drop')); });
  },
  /** What was dropped, as things to share: an album (when it's all one album's songs) or songs. */
  dropped(e) {
    if (DnD.laterAlbum) { const a = DnD.laterAlbum; DnD.laterAlbum = null; DnD.later = null; return [a]; }
    let ids = [], sp = [];
    try { ids = JSON.parse(e.dataTransfer.getData('text/x-tracks') || '[]'); sp = JSON.parse(e.dataTransfer.getData('text/x-sptracks') || '[]'); } catch {}
    const albums = new Set(ids.map((id) => S.tracks[id]?.album_id).filter(Boolean));
    if (ids.length > 1 && albums.size === 1) { const a = S.albumById.get([...albums][0]); return [{ kind: 'album', artist: a?.artist || S.tracks[ids[0]].artist, album: a?.title || S.tracks[ids[0]].album, title: a?.title || '', img: a ? coverUrl(a, true) : '' }]; }
    return [...ids.slice(0, 5).map((id) => ({ ...Share.descOf(id), img: coverUrl(albumOf(id), true) || S.tracks[id]?.meta?.image || '' })), ...sp.slice(0, 5).map((t) => ({ kind: 'song', artist: t.artist, title: t.title, album: t.album || '', ms: t.ms || 0, img: t.image || '' }))];
  },
  /** Things waiting to be sent in the open conversation (shown above the box; Enter sends them, with
      whatever you've typed as a note). */
  attach(items) {
    this.pending = [...(this.pending || []), ...items].slice(0, 6);
    const box = $('#soAttach'); if (!box) return;
    box.innerHTML = this.pending.map((x, i) => `<div class="so-att">${x.img ? `<img src="${x.img.startsWith('/') ? x.img : `/api/spotify/img?u=${encodeURIComponent(x.img)}`}" alt="">` : `<span class="emb-pic">${icon('disc')}</span>`}<span class="so-t"><b>${esc(x.kind === 'album' ? x.album : x.title)}</b><small>${esc(x.artist || '')}${x.kind === 'album' ? ' · Album' : ''}</small></span><button class="icon-btn" data-att-x="${i}" aria-label="Remove">${icon('x')}</button></div>`).join('');
    box.hidden = !this.pending.length;
    $('#soIn')?.focus();
  },
  async sendPending(note) {
    const items = this.pending || []; this.pending = []; this.attach([]);
    const x = this.chat;
    for (const w of items) { const u = await Share.link(w); if (u) await this.sendTo(x, note ? `${u}\n${note}` : u); note = ''; }
    if (note) await this.sendTo(x, note);
  },
  // ---- listening parties
  async party(copy) {
    const r = await api('/api/buddy/party', { body: {} }).catch((e) => (toast.err(e.message), null)); if (!r) return;
    await Buddies.load(); this.badge();
    if (copy) copyText(r.link, 'Party link copied — anyone who opens it hears what you play');
    if (this.open) this.render();
    return r.link;
  },
  async endParty() { await api('/api/buddy/party', { method: 'DELETE' }).catch(() => {}); await Buddies.load(); toast('Party ended'); if (this.open) this.render(); },
  async join(link) {
    const r = await api('/api/buddy/join', { body: { link } }).catch((e) => (toast.err(e.message), null)); if (!r) return;
    await Buddies.load(); Buddies.profilesSoon();
    Buddies.along = r.host; Buddies.cur = null; Buddies.bar();
    toast(`Joined ${Buddies.friend(r.host)?.name || 'the'} party`);
  },
  click(e) {
    const a = e.target.closest('[data-so]')?.dataset.so;
    if (a === 'close') return this.toggle(false);
    if (a === 'back') { this.chat = null; delete $('#socialPanel').dataset.chat; clearTimeout(this.t); this.poll(); return this.render(); }
    if (a === 'status') { const r = e.target.closest('button').getBoundingClientRect(); return this.statusMenu(r.left - 150, r.bottom + 4); }
    if (a === 'me') return Buddies.openProfile('me');
    if (a === 'add') return this.addFriend();
    if (a === 'party') return this.party(true);
    if (a === 'partycopy') return this.party(true);
    if (a === 'partyend') return this.endParty();
    if (a === 'profile') return Buddies.openProfile(this.chat.id);
    if (a === 'slinfo') return SlskUser.open(this.chat.id);
    const ok = e.target.closest('[data-req-ok]'); if (ok) { ok.disabled = true; return api(`/api/buddy/requests/${encodeURIComponent(ok.dataset.reqOk)}`, { body: {} }).then((f) => { toast(`${f.name} is your friend now`); Buddies.load(); Buddies.profilesSoon(); }).catch((er) => { ok.disabled = false; toast.err(er.message); }); }
    const no = e.target.closest('[data-req-no]'); if (no) return api(`/api/buddy/requests/${encodeURIComponent(no.dataset.reqNo)}`, { method: 'DELETE' }).then(() => Buddies.load());
    const emb = e.target.closest('.emb[data-url]');
    if (emb) { if (e.target.closest('a')) return; e.preventDefault(); return this.embAct(emb, e.target.closest('[data-emb="play"]') ? 'play' : 'open'); }
    const row = e.target.closest('[data-so-i]'); if (row) return this.openChat(this.peopleNow[+row.dataset.soI]);
  },
};
/* The listening party: its button by the lyrics button (green while one's on), and a slim bar above
   the player — the same colour as the player — with a small square for everyone in it. */
const Party = {
  hosting() { return !!Buddies.st?.me?.party; },
  on() { return this.hosting() || !!Buddies.along; },
  members() {
    if (Buddies.along) return Buddies.theirMembers || [{ id: Buddies.along, name: Buddies.friend(Buddies.along)?.name || '…', host: true }, { id: 'me', name: Buddies.me().name }];
    const me = Buddies.me();
    return [{ id: 'me', name: me.name, tag: me.tag, host: true }, ...(Buddies.st?.listeners || []).map((id) => { const f = Buddies.friend(id); return { id, name: f?.name || 'Friend', tag: f?.tag }; })];
  },
  sync() {
    const on = this.on();
    const btn = $('#partyBtn'); if (btn) { btn.setAttribute('aria-pressed', on); btn.classList.toggle('on', on); }
    let bar = $('#partyBar');
    document.body.classList.toggle('in-party', on);
    // (v35) it fades in, a light runs along it, the listeners arrive one by one; ending, it fades away
    if (!on) { if (bar && !bar.classList.contains('out')) { bar.classList.remove('in'); bar.classList.add('out'); clearTimeout(bar._t); bar._t = setTimeout(() => { if (bar.classList.contains('out')) bar.remove(); }, 420); } return; }
    if (bar?.classList.contains('out')) { clearTimeout(bar._t); bar.classList.remove('out'); bar.classList.add('in', 'settled'); }
    if (!bar) {
      bar = h('div', { id: 'partyBar', class: 'party-bar' }); $('#dock').before(bar);
      requestAnimationFrame(() => requestAnimationFrame(() => bar.classList.add('in')));
      bar._t = setTimeout(() => bar.classList.add('settled'), 1700); bar._seen = new Set();
      bar.addEventListener('click', (e) => { const a = e.target.closest('[data-pb]')?.dataset.pb; if (a === 'copy') Social.party(true); if (a === 'end') Social.endParty(); if (a === 'leave') Buddies.leave(); const m = e.target.closest('[data-pbm]'); if (m && m.dataset.pbm !== 'me') Buddies.openProfile(m.dataset.pbm); });
    }
    const ms = this.members(), host = ms.find((m) => m.host);
    const seen = bar._seen ||= new Set(), settled = bar.classList.contains('settled');
    const sq = (m, i) => { const av = m.id === 'me' ? Buddies.pic('me', 'avatar', Buddies.profiles.get('me')) : Buddies.pic(m.id, 'avatar', Buddies.profiles.get(m.id)); const fresh = settled && !seen.has(m.id); return `<button class="pb-sq${fresh ? ' new' : ''}" style="--i:${i}" data-pbm="${esc(m.id === Buddies.me().id ? 'me' : m.id)}" aria-label="${esc(m.name)}">${av ? `<img src="${av}" alt="">` : esc((m.name || '?').slice(0, 1).toUpperCase())}</button>`; };
    const html = `<span class="pb-t">${Buddies.along ? `${esc(host?.name || 'A friend')}’s party` : 'Your listening party'}</span><span class="pb-n">${ms.length} listening</span><span class="pb-sqs">${ms.slice(0, 10).map(sq).join('')}${ms.length > 10 ? `<span class="pb-more">+${ms.length - 10}</span>` : ''}</span>
      ${Buddies.along ? '<span class="along-sync" id="alongSync"></span>' : ''}${this.hosting() ? `<button class="icon-btn pb-link" data-pb="copy" aria-label="Copy party link">${icon('link')}</button><button class="icon-btn pb-x" data-pb="end" aria-label="End the party">${icon('x')}</button>` : `<button class="icon-btn pb-x" data-pb="leave" aria-label="Leave the party">${icon('x')}</button>`}`;
    if (bar._html !== html) { bar._html = html; bar.innerHTML = html; } // (v33) only when it changed: no re-fetched pictures
    for (const m of ms) seen.add(m.id);
  },
  click(e) {
    if (!this.on()) return Social.party(true).then(() => this.sync());
    const r = e.currentTarget.getBoundingClientRect();
    Menu.show(r.left, r.top - 8, this.hosting() ? [{ label: 'Copy party link', act: () => Social.party(true) }, { label: 'End party', act: () => Social.endParty() }] : [{ label: 'Leave the party', act: () => Buddies.leave() }], { above: true });
  },
};
$('#partyBtn').onclick = (e) => Party.click(e);
const Radio = {
  list: LS.get('radios', []) || [],
  get(id) { return this.list.find((r) => r.id === id); },
  async open(t) {
    const seed = { artist: t.artist, title: t.title || '', album: t.title ? '' : t.album || '' };
    // out of the open album / search / tags, onto the radio's own tab straight away
    if (Stage.open) Stage.hide(); if (SlskTab.on) SlskTab.hide(); if (TagTab.on) TagTab.hide(); if (Fsl.open) Fsl.toggle(false);
    Spin.radio = true; $('#playBtn').classList.add('loading');
    let d;
    try { d = await api('/api/radio', { body: seed }); } catch (e) { Spin.radio = false; Spin.sync(); return Hist.add('fail', 'Couldn’t make a radio', e.message); }
    Spin.radio = false; Spin.sync();
    const r = { id: 'r' + hashNum(`${seed.artist}|${seed.title}|${seed.album}|${Date.now()}`).toString(36), name: d.name, service: 'radio', kind: 'radio', seed, image: t.image || t.thumb || d.tracks[0]?.thumb || '', tracks: d.tracks, at: Date.now(), from: d.from || '' };
    this.list = [r, ...this.list.filter((x) => !(x.seed.artist === seed.artist && x.seed.title === seed.title && (x.seed.album || '') === seed.album))].slice(0, 8);
    LS.set('radios', this.list);
    Tabs.open({ view: 'songs', source: { kind: 'radio', id: r.id } });
    const ids = Stream.ids(r.tracks);
    const cur = P.current();
    // (v33) the song it's made from is usually playing already: it plays on, and the radio queues up
    // after it (any copy of that same recording in the radio is left out)
    const rest = cur ? ids.filter((id) => !sameRec(S.tracks[id], cur)) : ids;
    P.enqueueSoft(rest, r.name);
  },
};
/* Older callers: playing a list "continuously" is just playing it now. */
const LiveQ = {
  on: false,
  start(list, i = 0) { Stream.play(list, i); return Promise.resolve(); },
  stop() {}, pill() {}, ahead() {},
  keep(what) { const t = P.current(); if (t?.live) Stream.keep(t, what); },
  virtual(m, src) {
    const id = 'v:' + hashNum(`${src.user}|${src.filename}`).toString(36);
    const aid = 'va:' + hashNum(`${m.artist}|${m.album || m.title}`).toString(36);
    if (!S.albumById.has(aid)) S.albumById.set(aid, { id: aid, title: m.album || m.title, artist: m.artist, tracks: [id], has_art: true, remote: 'stream', art_v: 0, year: '' });
    if (!ArtNow.m.has(aid)) ArtNow.m.set(aid, m.art && (m.art.startsWith('/') || m.art.startsWith('http')) ? m.art : `/api/slsk/art?artist=${encodeURIComponent(m.artist)}&album=${encodeURIComponent(m.album || m.title)}`);
    S.tracks[id] = { id, title: m.title, artist: m.artist, album: m.album || '', album_id: aid, duration: src.length || (m.ms || 0) / 1000, format: 'stream', live: true, path: '', meta: m,
      url: `/api/slsk/live?user=${encodeURIComponent(src.user)}&file=${encodeURIComponent(src.filename)}&size=${src.size}` };
    return S.tracks[id];
  },
  /** The high-quality copy has arrived: play on from it. */
  swapToLocal(j, id) {
    const cur = P.current();
    // the song playing right now plays on from the stream (switching mid-song is an audible jump); the
    // queue's other copies — and the next time it's played — use your new file
    P.queue = P.queue.map((x, i) => { if (i === P.idx) return x; const t = S.tracks[x]; return t?.live && norm(t.title) === norm(j.title) && norm(firstArtist(t.artist)) === norm(firstArtist(j.artist)) ? id : x; });
    P.saveQ();
  },
};

