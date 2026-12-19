// =====================================================================
// SETTINGS → DOWNLOADS: VPN, torrent sources, your torrent app, yt-dlp, folders
// =====================================================================
/* (v38) yt-dlp, Deno and ffmpeg: their versions, the newest, and Update (or by themselves, daily).
   Also the YouTube settings Meowzter fetches from GitHub, so YouTube's changes are fixed without a
   new Meowzter. */
const Tools = {
  async draw() {
    const box = $('#toolsBox'); if (!box) return;
    const d = await api('/api/tools').catch(() => null); if (!d || !$('#toolsBox')) return;
    const ago = (t) => { if (!t) return 'built in'; const s = Date.now() / 1000 - t; return s < 120 ? 'just now' : s < 7200 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`; };
    box.innerHTML = `<div class="tool-list">${d.tools.map((t) => {
      const pct = t.busy && t.total ? Math.round((t.done / t.total) * 100) : 0;
      const state = t.busy ? `<span class="dl-ring busy" style="--p:${pct}"></span><span class="muted">${t.total ? pct + '%' : 'Getting it…'}</span>`
        : !t.version ? `<button class="bubble small pink" data-tool="${t.id}">Get it</button>`
        : t.current || !t.latest ? `<span class="muted">${t.latest ? 'Newest' : ''}</span><button class="linkish" data-tool="${t.id}">${t.id === 'ffmpeg' ? 'Get again' : 'Reinstall'}</button>`
        : `<button class="bubble small pink" data-tool="${t.id}">Update to ${esc(t.latest)}</button>`;
      return `<div class="tool-row"><span><b>${esc(t.name)}</b> <small class="muted">${t.version ? esc(t.version) : 'not here'}</small><small>${esc(t.what)}</small>${t.error ? `<small class="err">${esc(t.error)}</small>` : ''}</span><span class="tool-st">${state}</span></div>`;
    }).join('')}</div>
      <div class="set-grid"><span>yt-dlp builds</span><div class="seg" data-toolch>${[['stable', 'Stable'], ['nightly', 'Daily']].map(([k, l]) => `<button data-v="${k}" aria-pressed="${d.prefs.channel === k}">${l}</button>`).join('')}</div></div>
      <label class="check"><input type="checkbox" id="toolAuto" ${d.prefs.auto ? 'checked' : ''}> Keep them up to date by themselves</label>
      <p class="muted set-note">YouTube settings ${d.youtube.v ? `v${d.youtube.v}, fetched ${ago(d.youtube.at)}` : 'built in'} <button class="linkish" data-tool="yt">Check now</button><span id="ytConfSt"></span></p>
      <div class="btn-row"><button class="bubble small" data-tool="test">Test playback from YouTube</button></div><div id="toolTest" class="tool-test"></div>`;
    box.onclick = async (e) => {
      const b = e.target.closest('[data-tool]'); const ch = e.target.closest('[data-toolch] button');
      if (ch) { await api('/api/tools/settings', { method: 'POST', body: { ...d.prefs, channel: ch.dataset.v } }); return this.draw(); }
      if (!b) return;
      if (b.dataset.tool === 'test') {
        const box = $('#toolTest'); b.disabled = true; box.innerHTML = '<p class="muted">Trying each step… (up to a minute)</p>';
        const r = await api('/api/tools/test', { method: 'POST' }).catch((er) => ({ steps: [{ step: 'Meowzter', ok: false, detail: er.message }] }));
        b.disabled = false;
        if (!$('#toolTest')) return;
        box.innerHTML = r.steps.map((x) => `<div class="tt-row ${x.ok ? 'ok' : 'bad'}"><b>${x.ok ? '✓' : '✕'} ${esc(x.step)}</b><small>${esc(x.detail || '')}</small></div>`).join('');
        return;
      }
      if (b.dataset.tool === 'yt') { const st = $('#ytConfSt'); st.textContent = ' · checking…'; const r = await api('/api/tools/youtube', { method: 'POST' }).catch((er) => ({ error: er.message })); st.textContent = r.error ? ` · ${r.error}` : r.changed ? ' · updated' : ' · already the newest'; setTimeout(() => this.draw(), 1200); return; }
      await api('/api/tools/update', { method: 'POST', body: { id: b.dataset.tool } }); this.watch();
    };
    $('#toolAuto').onchange = (e) => api('/api/tools/settings', { method: 'POST', body: { ...d.prefs, auto: e.target.checked } });
    if (d.tools.some((t) => t.busy)) this.watch();
  },
  watch() { clearTimeout(this._t); this._t = setTimeout(() => this.draw(), 700); },
};
const DlSettings = {
  async html() {
    const [cfg, vpn, yt] = await Promise.all([Torr.config(), api('/api/vpn').catch(() => null), Ytdl.status()]);
    if (!cfg) return '<p class="muted">Couldn’t load.</p>';
    VpnGuard.cfg = vpn?.cfg || VpnGuard.cfg; VpnGuard.st = vpn?.vpn || null; VpnGuard.badge();
    const v = vpn?.vpn || {}, provs = vpn?.providers || [];
    const kinds = [['', 'None'], ['qbittorrent', 'qBittorrent'], ['transmission', 'Transmission'], ['deluge', 'Deluge']];
    const web = await api('/api/web/status').catch(() => ({}));
    const browsers = [['firefox', 'Firefox'], ['chrome', 'Chrome'], ['edge', 'Edge'], ['brave', 'Brave'], ['opera', 'Opera'], ['vivaldi', 'Vivaldi'], ['chromium', 'Chromium'], ['safari', 'Safari']];
    return `<div class="dls">
      <h4 class="set-h4">${icon('play')} YouTube</h4>
      <div class="set-grid"><span>Signed in with</span><label class="pick"><select id="ytBrowser">${browsers.map(([k, l]) => `<option value="${k}" ${(web.browser || 'firefox') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
      <div class="btn-row"><button class="bubble pink" data-dls="ytsync">${web.browser ? 'Sync again' : 'Sync liked songs and playlists'}</button><span class="muted" id="ytSyncSt"></span></div>
      <h4 class="set-h4">${icon('cloud')} SoundCloud</h4>
      <div class="set-grid"><span>Your profile</span><input class="field" id="scUser" placeholder="soundcloud.com/you" value="${esc(LS.get('scUser', ''))}" autocomplete="off"></div>
      <div class="btn-row"><button class="bubble pink" data-dls="scsync">Sync likes and sets</button><span class="muted" id="scSyncSt"></span></div>
      <h4 class="set-h4">${icon('bolt')} Helper tools</h4>
      <div id="toolsBox" class="tools-box"></div>
      <h4 class="set-h4">${icon('shield')} VPN</h4>
      <div class="set-grid"><span>Your VPN</span><label class="pick"><select id="vpnProv"><option value="auto">Find it by itself</option>${provs.map((p) => `<option value="${p.id}" ${cfg.vpn.provider === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}<option value="off" ${cfg.vpn.provider === 'off' ? 'selected' : ''}>I don't use one</option></select></label>
        <span>Now</span><span class="vpn-now ${v.connected ? 'up' : v.connected === false ? 'down' : ''}"><i class="dot ${v.connected ? 'on' : v.connected === false ? 'off' : ''}"></i>${v.connected ? `${esc(v.name || 'VPN')} connected` : v.connected === false ? `${esc(v.name || 'No VPN')} not connected` : '—'} <button class="linkish" data-dls="vpncheck">Check</button></span></div>
      <label class="check"><input type="checkbox" id="vpnWarn" ${cfg.vpn.warn ? 'checked' : ''}> Warn me before downloading without it</label>
      ${LS.get('vpnRemember', '') ? '<p class="muted set-note">You chose to download without asking. <button class="linkish" data-dls="vpnask">Ask again</button></p>' : ''}

      <h4 class="set-h4">${icon('magnet')} Torrents</h4>
      <div class="btn-row"><button class="bubble pink" data-dls="tsetup">${icon('magnet')} Set up torrents</button></div>
      <h4 class="set-h4">Torrent sources</h4>
      <div class="tsrc-list">${cfg.sources.length ? cfg.sources.map((s) => `<div class="tsrc" data-src="${s.id}"><label class="check"><input type="checkbox" data-srcon ${s.on ? 'checked' : ''}></label><span class="tsrc-t"><b>${esc(s.name)}</b><small>${esc(s.url)}${s.has_key ? ' · key saved' : ''}</small></span><button class="bubble small ghost" data-dls="test">Test</button><button class="icon-btn" data-dls="rm" aria-label="Remove">${icon('x')}</button></div>`).join('') : '<p class="muted" style="margin:0">None yet. Add any Torznab feed — Jackett, Prowlarr, or a tracker that offers one.</p>'}</div>
      <form class="tsrc-add" id="tsrcAdd"><input class="field" id="tsName" placeholder="Name"><input class="field" id="tsUrl" placeholder="Torznab address (https://…/api)"><input class="field" id="tsKey" placeholder="API key" autocomplete="off"><button class="bubble" type="submit">Add</button></form>

      <h4 class="set-h4">Torrent app</h4>
      <div class="set-grid"><span>App</span><label class="pick"><select id="tcKind">${kinds.map(([k, l]) => `<option value="${k}" ${cfg.client.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <span>Web address</span><input class="field" id="tcUrl" value="${esc(cfg.client.url)}" placeholder="http://localhost:8080">
        <span>Name</span><input class="field" id="tcUser" value="${esc(cfg.client.user)}" autocomplete="off">
        <span>Password</span><input class="field" id="tcPass" type="password" placeholder="${cfg.client.has_pass ? '•••••••• (saved)' : ''}" autocomplete="new-password"></div>
      <div class="btn-row"><button class="bubble" data-dls="client">Save</button><button class="bubble ghost" data-dls="ctest">Test</button><span class="muted" id="tcMsg"></span></div>

      <h4 class="set-h4">${icon('play')} yt-dlp downloads</h4>
      <div class="btn-row"><label class="pick">Format <select id="ytFmt">${[['m4a', 'M4A'], ['mp3', 'MP3'], ['opus', 'Opus'], ['flac', 'FLAC']].map(([k, l]) => `<option value="${k}" ${cfg.ytdl_format === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>

      <h4 class="set-h4">Folders</h4>
      <div class="set-grid"><span>Torrents</span><span class="dls-dir">${esc(cfg.torrent_dir || cfg.default_dir)} <button class="linkish" data-dls="tdir">Change…</button>${cfg.torrent_dir ? ' <button class="linkish" data-dls="tdirreset">Default</button>' : ''}</span>
        <span>yt-dlp</span><span class="dls-dir">${esc(cfg.ytdl_dir || cfg.default_dir)} <button class="linkish" data-dls="ydir">Change…</button>${cfg.ytdl_dir ? ' <button class="linkish" data-dls="ydirreset">Default</button>' : ''}</span></div>

      <h4 class="set-h4">${icon('bolt')} Quick download</h4>
      <div class="set-grid"><span>Format</span><div class="seg" data-qp="fmt">${[['any', 'Any'], ['flac', 'FLAC'], ['mp3', 'MP3']].map(([k, l]) => `<button data-v="${k}" aria-pressed="${QuickGet.prefs().fmt === k}">${l}</button>`).join('')}</div>
        <span>Quality</span><div class="seg" data-qp="qual">${[['any', 'Any'], ['320', '320+'], ['lossless', 'Lossless'], ['hires', 'Hi-res']].map(([k, l]) => `<button data-v="${k}" aria-pressed="${QuickGet.prefs().qual === k}">${l}</button>`).join('')}</div>
        <span>Keep as</span><div class="seg" data-keep>${[['flac', 'FLAC'], ['mp3', 'MP3 320']].map(([k, l]) => `<button data-v="${k}" aria-pressed="${LS.get('keepFmt', 'flac') === k}">${l}</button>`).join('')}</div></div>
      <p class="muted set-note">Streamed songs are cached, not saved: <span id="cacheInfo">…</span> <button class="linkish" data-dls="cacheclear">Clear</button></p>
    </div>`;
  },
  async mount() {
    const box = $('#dlsBox'); if (!box) return;
    box.innerHTML = await this.html();
    Tools.draw();
    api('/api/slsk/cache').then((d) => { const el = $('#cacheInfo'); if (el) el.textContent = `${d.files} song${d.files === 1 ? '' : 's'}, ${fmtSize(d.bytes)}`; }).catch(() => {});
  },
  async click(e) {
    const box = e.target.closest('#dlsBox'); if (!box) return;
    const a = e.target.closest('[data-dls]')?.dataset.dls;
    if (a === 'tools') { await api('/api/web/tools', { method: 'POST' }).catch(() => {}); return; }
    if (a === 'ytsync') {
      const st = $('#ytSyncSt'); st.textContent = 'Reading your YouTube…';
      try { const r = await api('/api/web/yt/sync', { body: { browser: $('#ytBrowser').value } }); r.playlists.forEach((p) => Imports.put(p)); st.textContent = `${r.playlists.length} playlist${r.playlists.length === 1 ? '' : 's'} synced`; Hist.add('pl', 'YouTube synced', `${r.playlists.length} playlists`); }
      catch (er) { st.textContent = er.message; }
      return;
    }
    if (a === 'scsync') {
      const st = $('#scSyncSt'), u = $('#scUser').value.trim(); if (!u) return $('#scUser').focus();
      LS.set('scUser', u); st.textContent = 'Reading your SoundCloud…';
      try { const r = await api('/api/web/sc/sync', { body: { user: u } }); r.playlists.forEach((p) => Imports.put(p)); st.textContent = `${r.playlists.length} synced`; Hist.add('pl', 'SoundCloud synced', `${r.playlists.length} playlists`); }
      catch (er) { st.textContent = er.message; }
      return;
    }
    const set = (body) => api('/api/dl/config', { body }).then(() => this.mount()).catch((er) => toast.err(er.message));
    const qp = e.target.closest('[data-qp] button'); if (qp) { const k = qp.parentElement.dataset.qp; LS.set('quickPrefs', { ...QuickGet.prefs(), [k]: qp.dataset.v }); $$('button', qp.parentElement).forEach((b) => b.setAttribute('aria-pressed', b === qp)); return; }
    const kp = e.target.closest('[data-keep] button'); if (kp) { LS.set('keepFmt', kp.dataset.v); $$('button', kp.parentElement).forEach((b) => b.setAttribute('aria-pressed', b === kp)); return; }
    if (!a) return;
    const src = e.target.closest('[data-src]')?.dataset.src;
    if (a === 'vpncheck') { await VpnGuard.check(true); return this.mount(); }
    if (a === 'vpnask') { LS.set('vpnRemember', ''); return this.mount(); }
    if (a === 'rm') return set({ source: { id: src, remove: true } });
    if (a === 'test') { const b = e.target.closest('button'); b.textContent = '…'; try { const r = await api('/api/torrents/test', { body: { source: src } }); b.textContent = '✓ ' + r.message; } catch (er) { b.textContent = 'Failed'; toast.err(er.message); } return; }
    if (a === 'client') return set({ client: { kind: $('#tcKind').value, url: $('#tcUrl').value, user: $('#tcUser').value, pass: $('#tcPass').value || null } }).then(() => Torr.watch());
    if (a === 'tsetup') return TorSetup.open(() => Settings.open('downloads'));
    if (a === 'ctest') { const m = $('#tcMsg'); m.textContent = 'Checking…'; try { await api('/api/dl/config', { body: { client: { kind: $('#tcKind').value, url: $('#tcUrl').value, user: $('#tcUser').value, pass: $('#tcPass').value || null } } }); const r = await api('/api/torrents/test', { body: { client: true } }); m.textContent = r.message; } catch (er) { m.textContent = er.message; } return; }
    if (a === 'ytinstall') { await api('/api/ytdl/install', { method: 'POST' }); const t = setInterval(async () => { const s = await Ytdl.status(); if (!$('#dlsBox')) return clearInterval(t); this.mount(); if (!s?.installing) clearInterval(t); }, 800); return; }
    if (a === 'tdir' || a === 'ydir') { const d = await FolderPicker.pick(a === 'tdir' ? 'Where torrents go' : 'Where yt-dlp saves'); if (d) set(a === 'tdir' ? { torrent_dir: d } : { ytdl_dir: d }); return; }
    if (a === 'tdirreset') return set({ torrent_dir: '' });
    if (a === 'ydirreset') return set({ ytdl_dir: '' });
    if (a === 'cacheclear') { await api('/api/slsk/cache', { method: 'DELETE' }); return this.mount(); }
  },
  change(e) {
    if (!e.target.closest('#dlsBox')) return;
    const set = (body) => api('/api/dl/config', { body }).then(() => { VpnGuard.at = 0; VpnGuard.check(true); this.mount(); }).catch((er) => toast.err(er.message));
    if (e.target.id === 'vpnProv' || e.target.id === 'vpnWarn') return set({ vpn: { provider: $('#vpnProv').value, warn: $('#vpnWarn').checked } });
    if (e.target.id === 'ytFmt') return set({ ytdl_format: e.target.value });
    if (e.target.matches('[data-srcon]')) { const id = e.target.closest('[data-src]').dataset.src; const s = Torr.cfg.sources.find((x) => x.id === id); return set({ source: { id, name: s.name, url: s.url, on: e.target.checked } }); }
  },
  submit(e) {
    if (e.target.id !== 'tsrcAdd') return;
    e.preventDefault();
    api('/api/dl/config', { body: { source: { name: $('#tsName').value, url: $('#tsUrl').value, key: $('#tsKey').value } } }).then(() => this.mount()).catch((er) => toast.err(er.message));
  },
};

function slskFind(q, mode) {
  q = String(q).replace(/\s*[([][^)\]]*(remaster|deluxe|edition|version|anniversary|expanded|mono|stereo|feat\.?|with )[^)\]]*[)\]]/gi, ' ')
    .replace(/\s+-\s+(\d{4}\s+)?(remaster(ed)?|deluxe|single|live|radio edit).*$/i, ' ').replace(/[^\p{L}\p{N}'.&]+/gu, ' ').replace(/(^|\s)\.+|\.+(\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
  SlskTab.show();
  Search.only(mode === 'torrents' ? 'torrents' : 'slsk');
  const go = () => { const i = $('#slQ'); if (!i) return; i.value = q; Search.run(q, true); if (mode !== 'torrents' && !SlskTab.ready()) toast.err('Soulseek is still getting ready'); };
  if (SlskTab.status) go(); else setTimeout(go, 700);
}
/** Is this folder one of the music folders, or inside one? */
function inLibrary(dir) {
  const clean = (x) => String(x || '').replace(/[\\/]+$/, '').toLowerCase();
  const d = clean(dir);
  return !!d && S.roots.some((r) => { const rr = clean(r); return d === rr || d.startsWith(rr + '/') || d.startsWith(rr + '\\'); });
}
const ordinal = (n) => { n = +n; const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };

/* A list you tick and drag into order (the Soulseek right-click menu, …). */
const OrdList = {
  wire(list, save) {
    if (!list) return;
    let drag = null;
    list.addEventListener('change', save);
    list.addEventListener('dragstart', (e) => { drag = e.target.closest('.ord-i'); if (!drag) return; drag.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', drag.dataset.k); });
    list.addEventListener('dragover', (e) => {
      if (!drag) return; e.preventDefault();
      const over = e.target.closest('.ord-i'); if (!over || over === drag) return;
      const r = over.getBoundingClientRect();
      list.insertBefore(drag, e.clientY > r.top + r.height / 2 ? over.nextSibling : over);
    });
    list.addEventListener('dragend', () => { drag?.classList.remove('dragging'); drag = null; save(); });
  },
};

const Settings = {
  /** Hidden albums (unhide / hide again) and songs removed from the library (put back). */
  hiddenHtml() {
    const hid = new Set(LS.get('hiddenAlbums', []));
    const albums = [...S.hiddenAlbums, ...(this.unhid || [])].filter((a, i, l) => l.indexOf(a) === i);
    const byAlbum = new Map();
    for (const t of S.removed || []) { const k = `${t.album} — ${t.artist}`; if (!byAlbum.has(k)) byAlbum.set(k, []); byAlbum.get(k).push(t.id); }
    if (!albums.length && !byAlbum.size) return '<p class="muted" style="margin:0">Nothing hidden.</p>';
    return `<div class="hid-list">${albums.map((a) => `<div class="hid-i"><span class="hid-art" style="--art:${esc(artCss(a, true))}"></span><span class="hid-t"><b>${esc(a.title)}</b><small>${esc(a.artist)}</small></span><button class="bubble small${hid.has(a.id) ? '' : ' ghost'}" data-hid="${esc(a.id)}">${hid.has(a.id) ? 'Unhide' : 'Hide again'}</button></div>`).join('')}
      ${[...byAlbum].map(([k, ids]) => `<div class="hid-i"><span class="hid-art removed">${icon('trash')}</span><span class="hid-t"><b>${esc(k)}</b><small>${ids.length} song${ids.length === 1 ? '' : 's'} removed from the library</small></span><button class="bubble small" data-unremove="${esc(ids.join(','))}">Put back</button></div>`).join('')}</div>`;
  },
  async hiddenClick(e) {
    const h = e.target.closest('[data-hid]'), u = e.target.closest('[data-unremove]');
    if (!h && !u) return;
    if (h) {
      const id = h.dataset.hid, list = new Set(LS.get('hiddenAlbums', []));
      const a = [...S.hiddenAlbums, ...(this.unhid || [])].find((x) => x.id === id);
      if (list.has(id)) { list.delete(id); this.unhid = [...(this.unhid || []), a].filter(Boolean); } else list.add(id);
      LS.set('hiddenAlbums', [...list]);
    } else {
      const ids = new Set(u.dataset.unremove.split(','));
      LS.set('removedTracks', LS.get('removedTracks', []).filter((id) => !ids.has(id)));
    }
    await loadLibrary(); renderSide(); renderMain();
    $('#hidBox').innerHTML = this.hiddenHtml();
  },
  open(section) {
    this.unhid = [];
    this.roots = S.roots.length ? S.roots.slice() : [''];
    const missing = S.albums.filter((a) => !a.has_art && !a.remote).length;
    $('#modalRoot').innerHTML = `<div class="modal-wrap" id="setWrap"><div class="modal" role="dialog" aria-modal="true" aria-label="Settings" style="width:min(760px,100%)">
      <header><h2>Settings</h2><button class="icon-btn" data-s="close" aria-label="Close">${icon('x')}</button></header>
      <div class="pane">
        <section class="set-sec" id="setAccount"><h3>Account</h3><div id="hubBox"></div></section>
        ${Local.on ? '<section class="set-sec" id="setFolders"><h3>Your music in this browser</h3><div id="localBox"></div></section>' : `<section class="set-sec" id="setFolders"><h3>Music folders</h3><div id="rootRows"></div>
          <div style="display:flex;gap:8px;margin-top:8px"><button class="bubble ghost" data-s="addroot">Add folder</button><button class="bubble pink" data-s="saveroots">Save and rescan</button><button class="bubble" data-s="rescan">Rescan now</button></div>
          <p class="err" id="rootErr2"></p></section>`}
        <section class="set-sec" id="setSpotify"><h3>Spotify</h3><div id="spBox"><p class="muted"><span class="spin-dot"></span> Checking…</p></div></section>
        <section class="set-sec" id="setSlsk"><h3>Soulseek</h3><div id="slBox"><p class="muted"><span class="spin-dot"></span> Checking…</p></div><div id="slPeople"></div>
          <h4 class="set-h4">Right-click menu</h4><div class="ordlist" id="slMenuList">${SlskMenu.layout().map(({ k, on }) => `<div class="ord-i" draggable="true" data-k="${k}"><span class="grip">${icon('drag')}</span><label class="check"><input type="checkbox" ${on ? 'checked' : ''}> ${esc(SlskMenu.ITEMS.find((x) => x[0] === k)[1])}</label></div>`).join('')}</div></section>
        <section class="set-sec" id="setDownloads"><h3>Downloads</h3><div id="dlsBox"><p class="muted"><span class="spin-dot"></span></p></div></section>
        <section class="set-sec" id="setHidden"><h3>Hidden &amp; removed</h3><div id="hidBox">${Settings.hiddenHtml()}</div></section>
        <section class="set-sec"><h3>Missing covers</h3>
          <p class="muted" style="margin:0 0 8px">${missing ? `${missing} album${missing > 1 ? 's have' : ' has'} no cover.` : 'Every album has a cover.'}</p>
          ${missing ? '<button class="bubble lime" data-s="fixart">Find missing covers</button>' : ''}<div id="fixArea"></div></section>
        <section class="set-sec"><h3>Scrolling</h3>
          ${(() => { const steps = [0.35, 0.5, 0.7, 1, 1.3, 1.6, 2], cur = scrollSens(), at = steps.reduce((b, v, i) => (Math.abs(v - cur) < Math.abs(steps[b] - cur) ? i : b), 0);
            return `<div class="notches" role="radiogroup" aria-label="Scroll sensitivity"><span class="nt-end">Gentle</span><div class="nt-rail" style="--at:${at};--n:${steps.length - 1}">${steps.map((v, i) => `<button role="radio" data-sens="${v}" aria-checked="${i === at}" aria-label="${i + 1} of ${steps.length}" class="${i <= at ? 'on' : ''}"></button>`).join('')}<i class="nt-fill"></i></div><span class="nt-end">Quick</span></div>`; })()}</section>
        <section class="set-sec"><h3>Playback</h3>
          <label class="check"><input type="checkbox" id="gaplessIn" ${Gapless.on ? 'checked' : ''}> Gapless playback</label>
          <label class="check"><input type="checkbox" id="trimIn" ${Gapless.trim ? 'checked' : ''}> Trim the silence at the start of MP3s</label>
          <div class="set-grid" style="margin-top:10px"><span>Even out loudness</span><div class="seg">${[['off', 'Off'], ['album', 'By album'], ['track', 'By song']].map(([k, l]) => `<button data-normset="${k}" aria-pressed="${Norm.mode() === k}">${l}</button>`).join('')}</div></div>
          <label class="check" style="margin-top:10px"><input type="checkbox" id="smoothSet" ${LS.get('smoothFades', true) !== false ? 'checked' : ''}> Fade in and out when pausing and skipping</label>
          <label class="check"><input type="checkbox" id="autoplaySet" ${Autoplay.on ? 'checked' : ''}> When the queue runs out, keep playing music like it</label>
          <div class="set-grid" style="margin-top:10px"><span>Crossfade</span><div class="xf-row"><input type="range" id="xfSet" min="0" max="12" step="1" value="${+LS.get('xfade', 0) || 0}"><output id="xfOut">${+LS.get('xfade', 0) ? `${+LS.get('xfade', 0)} s` : 'Off'}</output></div></div>
          <div class="set-grid" style="margin-top:10px"><span>Shuffle</span><div class="seg"><button data-smartset="1" aria-pressed="${SmartShuffle.on()}">Smart</button><button data-smartset="0" aria-pressed="${!SmartShuffle.on()}">Plain</button></div></div>
</section>
        ${Keep.ok ? '<section class="set-sec" id="setKeep"><h3>On this device</h3><div id="keepBox"></div></section>' : ''}
        <section class="set-sec" id="setEq"><h3>Equalizer</h3><div id="eqSetBox"></div></section>
        <section class="set-sec" id="setDock"><h3>Player bar</h3><p class="muted set-note">The buttons on the right of the player bar: turn them on or off, and drag them into the order you like.</p><div id="dockSetBox">${DockBtns.settingsHtml()}</div></section>
        <section class="set-sec" id="setLook"><h3>Appearance</h3>
          <div class="set-grid">
            <span>Theme</span><div class="seg">${[['light', 'Light'], ['dark', 'Dark'], ['system', 'Follow the system']].map(([k, l]) => `<button data-themeset="${k}" aria-pressed="${Theme.pref === k}">${l}</button>`).join('')}</div>
            <span>Album art</span><div class="seg">${[['flat', 'Flat covers'], ['case', '3D jewel cases']].map(([k, l]) => `<button data-casestyle="${k}" aria-pressed="${(FLAT ? 'flat' : 'case') === k}">${l}</button>`).join('')}</div>
            <span>Player bar</span><div class="seg">${[['bottom', 'Bottom'], ['top', 'Top'], ['left', 'Left'], ['right', 'Right']].map(([k, l]) => `<button data-layset="dock:${k}" aria-pressed="${Layout.p.dock === k}">${l}</button>`).join('')}</div>
            <span>Queue</span><div class="seg">${[['left', 'Left'], ['right', 'Right']].map(([k, l]) => `<button data-layset="queue:${k}" aria-pressed="${Layout.p.queue === k}">${l}</button>`).join('')}</div>
          </div>
          <label class="check"><input type="checkbox" id="tintIn" ${Tint.on ? 'checked' : ''}> Colour the app with the album that's playing</label>
          <label class="check"><input type="checkbox" id="motionIn" ${lessMotion() ? 'checked' : ''}> Less motion</label>
          <p class="muted set-note">Interface size: Ctrl + and Ctrl − (Ctrl 0 for the usual size). Album size: Ctrl Shift + and Ctrl Shift −, or Ctrl + mouse wheel over the albums. Volume: + and −.</p>
</section>
        <section class="set-sec" id="setShare"><h3>Sharing &amp; friends</h3>
          <div class="set-grid">
            <span>Share links from</span><div class="seg">${Share.PLATS.map(([k, l]) => `<button data-shareplat="${k}" aria-pressed="${Share.platform === k}">${l}</button>`).join('')}</div>
            <span>Last.fm API key</span><form class="imp-row" id="lfmForm" style="margin:0"><input class="field" id="lfmKey" placeholder="For Last.fm on profiles (free at last.fm/api)" autocomplete="off" spellcheck="false"><button class="bubble" type="submit">Save</button></form>
          </div>
          <p class="muted set-note">Your Last.fm name goes in your profile (Edit profile). <button class="linkish" type="button" data-setfr>Invite codes and connection…</button></p></section>
        <section class="set-sec" id="setScrobble"><h3>Scrobbling</h3><div id="scrBox"></div></section>
        <section class="set-sec" id="setAbout"><h3>About &amp; updates</h3><div id="updBox"></div></section>
        <section class="set-sec" id="setRemote"><h3>Phone remote</h3><div id="rmBox"><button class="bubble" type="button" data-rmshow>Show the code</button></div></section>
        <section class="set-sec"><h3>Lyrics</h3>
          <div class="set-grid">
            <span>Animation</span><div class="seg">${[['sweep', 'Word sweep'], ['glow', 'Glow'], ['fade', 'Line fade']].map(([k, l]) => `<button data-lyset="lyStyle" data-v="${k}" aria-pressed="${Lyr.opts().style === k}">${l}</button>`).join('')}</div>
            <span>Alignment</span><div class="seg">${[['left', 'Left'], ['center', 'Centre']].map(([k, l]) => `<button data-lyset="lyAlign" data-v="${k}" aria-pressed="${Lyr.opts().align === k}">${l}</button>`).join('')}</div>
            <span>Text size</span><div class="seg">${[['s', 'Small'], ['m', 'Medium'], ['l', 'Large']].map(([k, l]) => `<button data-lyset="lySize" data-v="${k}" aria-pressed="${Lyr.opts().size === k}">${l}</button>`).join('')}</div>
          </div>
          <label class="check"><input type="checkbox" id="lyBlurIn" ${Lyr.opts().blur ? 'checked' : ''}> Soften the lines that aren't being sung</label></section>
        <section class="set-sec" id="setBackup"><h3>Your settings &amp; backup</h3>
          <p class="muted set-note" style="margin-top:0">Settings, ratings, play counts and playlists are kept in <code id="dataDir">your app-data folder</code>. Export a backup to keep a copy somewhere safe; import it after reinstalling to get everything back.</p>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
            <a class="bubble pink" href="/api/backup" download>Export backup</a>
            <button class="bubble" data-s="import">Import backup…</button>
            <button class="bubble ghost" data-s="opendata">Open data folder</button>
            <input type="file" id="importIn" accept="application/json,.json" hidden>
          </div><p class="err" id="importErr"></p></section>
        <section class="set-sec" id="setKeys"><h3>Keyboard</h3><div class="kbd-list">
          <kbd>Ctrl K</kbd><span>Go to anything (albums, artists, songs, friends, actions)</span><kbd>Space</kbd><span>Play / pause</span><kbd>Ctrl ←/→</kbd><span>Previous / next song</span><kbd>← →</kbd><span>Seek 5 s · switch albums when one is open</span>
          <kbd>↑ ↓</kbd><span>Volume · turn the open case over</span><kbd>Enter</kbd><span>Open or close the album</span><kbd>/</kbd><span>Search</span><kbd>E</kbd><span>Edit tags of the open album</span>
          <kbd>Q</kbd><span>Queue</span><kbd>Ctrl T · Ctrl W</kbd><span>New tab · close tab</span><kbd>Ctrl Tab</kbd><span>Next tab</span><kbd>Alt ← →</kbd><span>Back · forward</span><kbd>L</kbd><span>Lyrics (full view)</span><kbd>F11 · F</kbd><span>Full screen</span><kbd>V</kbd><span>Equalizer</span><kbd>S</kbd><span>Shuffle</span><kbd>R</kbd><span>Repeat</span><kbd>M</kbd><span>Mute</span><kbd>Esc</kbd><span>Close</span></div></section>
      </div></div></div>`;
    this.renderRoots();
    Keep.draw(); Local.draw();
    EqUI.mount($('#eqSetBox'), true); DockBtns.wire($('#dockSetBox'));
    Conns.render();
    HubUI.render();
    if (section) requestAnimationFrame(() => $({ account: '#setAccount', eq: '#setEq', keep: '#setKeep', dock: '#setDock', folders: '#setFolders', spotify: '#setSpotify', downloads: '#setDownloads', hidden: '#setHidden', remote: '#setRemote', scrobble: '#setScrobble', about: '#setAbout', backup: '#setBackup', keyboard: '#setKeys', appearance: '#setLook', slsk: '#setSlsk' }[section] || '#setSlsk')?.scrollIntoView({ block: 'start' }));
    api('/api/datadir').then((d) => { const el = $('#dataDir'); if (el) el.textContent = d.path; }).catch(() => {});
    $('#importIn').onchange = (e) => { const f = e.target.files[0]; if (f) this.importBackup(f); };
    const w = $('#setWrap');
    w.addEventListener('click', (e) => this.onClick(e));
    w.addEventListener('click', (e) => this.hiddenClick(e));
    w.addEventListener('click', (e) => DlSettings.click(e));
    w.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sens]'); if (!b) return;
      const v = +b.dataset.sens; LS.set('scrollSens', v); if (Crate) Crate.sens = v;
      const rail = b.parentElement, bs = [...rail.querySelectorAll('[data-sens]')], at = bs.indexOf(b);
      rail.style.setProperty('--at', at); bs.forEach((x, i) => { x.classList.toggle('on', i <= at); x.setAttribute('aria-checked', i === at); });
    });
    w.addEventListener('change', (e) => DlSettings.change(e));
    w.addEventListener('submit', (e) => DlSettings.submit(e));
    DlSettings.mount();
    api('/api/lastfm/key').then((k) => { const i = $('#lfmKey', w); if (i && k.set) i.placeholder = 'Saved — paste a new one to change it'; }).catch(() => {});
    $('#lfmForm', w).addEventListener('submit', async (e) => { e.preventDefault(); e.stopPropagation(); const i = $('#lfmKey', w); const r = await api('/api/lastfm/key', { body: { key: i.value } }).catch(() => null); i.value = ''; i.placeholder = r?.set ? 'Saved — paste a new one to change it' : 'For Last.fm on profiles (free at last.fm/api)'; Scrobble.draw($('#scrBox', w)); });
    Scrobble.draw($('#scrBox', w)); Update.draw($('#updBox', w));
    w.addEventListener('click', (e) => Conns.onClick(e));
    OrdList.wire($('#slMenuList', w), () => LS.set('slMenu', $$('#slMenuList .ord-i', w).map((el) => ({ k: el.dataset.k, on: $('input', el).checked }))));
    w.addEventListener('change', (e) => Conns.onChange(e));
    w.addEventListener('input', (e) => {
      if (e.target.dataset.root != null) this.roots[+e.target.dataset.root] = e.target.value;
      if (e.target.id === 'sensIn') { LS.set('scrollSens', +e.target.value); if (Crate) Crate.sens = +e.target.value; }
      if (e.target.id === 'smoothSet') LS.set('smoothFades', e.target.checked);
      if (e.target.id === 'autoplaySet') LS.set('autoplay', e.target.checked);
      if (e.target.id === 'xfSet') { LS.set('xfade', +e.target.value); $('#xfOut', w).textContent = +e.target.value ? `${e.target.value} s` : 'Off'; }
      if (e.target.id === 'tintIn') Tint.set(e.target.checked);
      if (e.target.id === 'motionIn') { LS.set('lessMotion', e.target.checked); document.documentElement.classList.toggle('less-motion', e.target.checked); }
      if (e.target.id === 'gaplessIn') { Gapless.on = e.target.checked; LS.set('gapless', Gapless.on); if (!Gapless.on) Gapless.cancel(); }
      if (e.target.id === 'trimIn') { Gapless.trim = e.target.checked; LS.set('trimMp3', Gapless.trim); Gapless.cancel(); }
      if (e.target.id === 'lyBlurIn') { LS.set('lyBlur', e.target.checked); Lyr.render(); }
    });
  },
  renderRoots() {
    if (!$('#rootRows')) return;
    $('#rootRows').innerHTML = this.roots.map((r, i) => `<div class="root-row"><input class="field" data-root="${i}" value="${esc(r)}" placeholder="${esc(S.defaultRoot || 'Folder path')}" aria-label="Music folder ${i + 1}"><button class="icon-btn" data-rmroot="${i}" aria-label="Remove folder">${icon('x')}</button></div>`).join('');
  },
  async onClick(e) {
    if (e.target.id === 'setWrap') return this.close();
    const cs = e.target.closest('[data-casestyle]');
    if (cs) { if ((FLAT ? 'flat' : 'case') !== cs.dataset.casestyle) { LS.set('caseStyle', cs.dataset.casestyle); putSettings(true).then(() => location.reload()); } return; }
    const th = e.target.closest('[data-themeset]'); if (th) { Theme.set(th.dataset.themeset); return; }
    const lay = e.target.closest('[data-layset]'); if (lay) { const [k, v] = lay.dataset.layset.split(':'); Layout.set(k, v); $$(`[data-layset^="${k}:"]`).forEach((x) => x.setAttribute('aria-pressed', x === lay)); return; }
    if (e.target.closest('[data-setfr]')) return Buddies.dialog();
    const sp2 = e.target.closest('[data-shareplat]'); if (sp2) { LS.set('sharePlat', sp2.dataset.shareplat); $$('[data-shareplat]').forEach((x) => x.setAttribute('aria-pressed', x === sp2)); return; }
    if (e.target.closest('[data-rmshow]')) return PhoneRemote.show($('#rmBox'));
    if (e.target.closest('[data-rmnew]')) return api('/api/remote/unpair', { method: 'POST' }).then(() => PhoneRemote.show($('#rmBox')));
    const sc = e.target.closest('[data-scr]'); if (sc) return Scrobble.act(sc.dataset.scr, $('#scrBox'));
    const sm = e.target.closest('[data-smartset]'); if (sm) { LS.set('smartShuffle', sm.dataset.smartset === '1'); $$('[data-smartset]').forEach((x) => x.setAttribute('aria-pressed', x === sm)); return; }
    const nm = e.target.closest('[data-normset]'); if (nm) { Norm.setMode(nm.dataset.normset); $$('[data-normset]').forEach((x) => x.setAttribute('aria-pressed', x === nm)); return; }
    const ly = e.target.closest('[data-lyset]'); if (ly) { LS.set(ly.dataset.lyset, ly.dataset.v); $$(`[data-lyset="${ly.dataset.lyset}"]`).forEach((b) => b.setAttribute('aria-pressed', b === ly)); Lyr.render(); return; }
    const rm = e.target.closest('[data-rmroot]'); if (rm) { this.roots.splice(+rm.dataset.rmroot, 1); if (!this.roots.length) this.roots.push(''); this.renderRoots(); return; }
    const pick = e.target.closest('[data-fixpick]'); if (pick) return;
    const s = e.target.closest('[data-s]')?.dataset.s;
    if (s === 'close') this.close();
    else if (s === 'addroot') { this.roots.push(''); this.renderRoots(); $$('#rootRows input').pop().focus(); }
    else if (s === 'saveroots') {
      try { await api('/api/roots', { body: { roots: this.roots.filter((r) => r.trim()) } }); S.roots = this.roots.filter((r) => r.trim()); toast('Scanning your folders…'); this.close(); pollScan(); }
      catch (er) { $('#rootErr2').textContent = er.message; }
    } else if (s === 'rescan') { await api('/api/rescan', { method: 'POST' }); toast('Rescanning…'); this.close(); pollScan(); }
    else if (s === 'fixart') this.findMissing(e.target.closest('button'));
    else if (s === 'applyfix') this.applyFix(e.target.closest('button'));
    else if (s === 'opendata') api('/api/datadir', { method: 'POST' }).catch(() => {});
    else if (s === 'layout') { this.close(); Layout.edit(true); }
    else if (s === 'layoutreset') { Layout.reset(); toast('Layout reset'); }
    else if (s === 'import') $('#importIn').click();
  },
  /** Restore a backup: settings, folders, ratings, plays and playlists, then reload with them. */
  async importBackup(file) {
    try {
      const data = JSON.parse(await file.text());
      await api('/api/backup', { body: data });
      const fresh = await api('/api/settings'); // keep the page's copy in step, so leaving the page can't overwrite the restore
      Object.keys(SETTINGS).forEach((k) => delete SETTINGS[k]); Object.assign(SETTINGS, fresh);
      try { Object.keys(localStorage).filter((k) => k.startsWith('cdshelf.') && k !== 'cdshelf.colors').forEach((k) => localStorage.removeItem(k)); } catch { /* fine */ }
      toast('Backup restored'); setTimeout(() => location.reload(), 500);
    } catch (er) { $('#importErr').textContent = er.message || 'That file could not be read.'; }
  },
  close() { clearTimeout(Conns.t); if (Conns.wasSyncing) Conns.watchSync(); $('#modalRoot').innerHTML = ''; },
  async findMissing(btn) {
    btn.disabled = true;
    const area = $('#fixArea'), todo = S.albums.filter((a) => !a.has_art && !a.remote).slice(0, 60);
    this.fixes = [];
    for (let i = 0; i < todo.length; i++) {
      const a = todo[i];
      area.innerHTML = `<p><span class="spin-dot"></span> Looking up ${i + 1} of ${todo.length}: ${esc(a.title)}</p>`;
      let hit = null;
      for (const src of ['itunes', 'deezer']) {
        const res = await api(`/api/lookup/search?source=${src}&artist=${encodeURIComponent(a.artist === 'Various Artists' ? '' : a.artist)}&album=${encodeURIComponent(a.title)}`).catch(() => []);
        hit = res.find((r) => r.cover_full && (norm(r.title).includes(norm(a.title)) || norm(a.title).includes(norm(r.title))) && (a.artist === 'Various Artists' || norm(r.artist).includes(norm(a.artist).split(' ')[0])));
        if (hit) break;
      }
      if (hit) this.fixes.push({ a, hit, on: true });
      if (!$('#fixArea')) return;
    }
    area.innerHTML = this.fixes.length ? `<div class="fix-grid">${this.fixes.map((f, i) => `<label class="fix-item"><input type="checkbox" data-fixpick="${i}" checked><img src="${esc(f.hit.cover_thumb)}" alt=""><span><b>${esc(f.a.title)}</b><br>${esc(f.a.artist)}<br><span class="muted">${SOURCES[f.hit.source]}: ${esc(f.hit.title)}</span></span></label>`).join('')}</div>
      <p><button class="bubble pink" data-s="applyfix">Save ${this.fixes.length} cover${this.fixes.length > 1 ? 's' : ''}</button> <span class="muted">Untick any that look wrong.</span></p>`
      : `<p class="muted">Couldn't find confident matches for these albums. Try the tag editor on each one — you can search by hand there.</p>`;
    btn.disabled = false;
  },
  async applyFix(btn) {
    const picks = this.fixes.filter((f, i) => $(`[data-fixpick="${i}"]`)?.checked);
    btn.disabled = true; let done = 0, failed = 0;
    for (const f of picks) {
      btn.textContent = `Saving ${++done} / ${picks.length}`;
      try { await api('/api/tags', { method: 'PUT', body: { edits: f.a.tracks.map((id) => ({ id })), cover: { url: f.hit.cover_full }, embed_art: LS.get('embedArt', true), folder_art: LS.get('folderArt', false) } }); ArtNow.m.set(f.a.id, f.hit.cover_thumb || f.hit.cover_full); f.a.has_art = true; }
      catch { failed++; }
    }
    toast(failed ? `${picks.length - failed} covers saved, ${failed} failed` : `${picks.length} cover${picks.length === 1 ? '' : 's'} saved`);
    renderMain();
    this.close(); Jobs.expect = true; Jobs.watch();
  },
};

/* Settings → Spotify and Soulseek: connecting your accounts. */
const Conns = {
  t: 0,
  async render() {
    const [sp, sl] = await Promise.all([api('/api/spotify/status').catch(() => null), api('/api/slsk/status').catch(() => null)]);
    if (!$('#spBox')) return;
    Spot.status = sp || Spot.status;
    $('#spBox').innerHTML = this.spHtml(sp);
    if (!$('#slBox').dataset.editing) $('#slBox').innerHTML = this.slHtml(sl);
    if (!$('#slPeople')?.innerHTML) this.people();
    clearTimeout(this.t);
    if (sp?.sync?.running) this.t = setTimeout(() => this.render(), 900);
    else if (this.wasSyncing) { this.wasSyncing = false; await Spot.load(); renderSide(); renderMain(); toast(sp?.sync?.error ? `Spotify: ${sp.sync.error}` : `Imported ${sp.albums} albums from Spotify`); }
    this.wasSyncing = !!sp?.sync?.running;
  },
  spHtml(st) {
    if (!st) return `<p class="err">Couldn't ask the Meowzter server about Spotify.</p>`;
    const uri = `<div class="copy-row"><code>${esc(st.redirect_uri)}</code><button class="bubble small" data-copy="${esc(st.redirect_uri)}">${icon('copy')} Copy</button></div>`;
    const idRow = `<div class="copy-row"><input class="field" id="spClient" value="${esc(st.client_id || '')}" placeholder="Client ID (32 letters and numbers)" spellcheck="false" aria-label="Spotify Client ID"><button class="bubble small" data-sp="saveid">Save</button></div>`;
    // (v36) the sign-in comes back to the computer Meowzter runs on: from a browser elsewhere it can't
    if (WEB && !st.connected) return `<p class="muted set-note" style="margin-top:0">Connect Spotify from Meowzter on your computer (Settings → Spotify): it takes one click there, and then it's here too.</p>`;
    if (!st.configured) {
      return `<p class="muted set-note" style="margin-top:0">Bring the albums saved in your Spotify library into the library. They show with a badge, open in Spotify, and an album you also have as files only shows once.</p>
        <ol class="steps"><li>Sign in at <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener">developer.spotify.com/dashboard</a> and create an app (any name; tick <b>Web API</b>).</li>
        <li>Add this as its Redirect URI:${uri}</li><li>Paste the app's Client ID:${idRow}</li></ol>
        <p class="muted set-note">Spotify's rules: the app's owner needs Premium, and an app can be used by up to 5 accounts you add under <i>User Management</i>.</p><p class="err" id="spErr"></p>`;
    }
    const sync = st.sync || {};
    const when = st.synced_at ? new Date(st.synced_at * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
    const line = !st.connected ? 'Not connected yet.'
      : sync.running ? `<span class="spin-dot"></span> Importing… ${sync.done}${sync.total ? ` of ${sync.total}` : ''} albums`
      : `Signed in${st.user ? ` as <b>${esc(st.user)}</b>` : ''} · ${st.albums} albums${st.playlist_access ? ` · ${st.playlists} playlists` : ''}${when ? ` · updated ${esc(when)}` : ''}`;
    return `<p class="conn-line">${st.connected ? '<i class="dot on"></i>' : '<i class="dot"></i>'}${line}</p>
      ${sync.error && !sync.running ? `<p class="err">${esc(sync.error)}</p>` : ''}
      ${st.connected && !st.playlist_access ? `<p class="muted set-note">To bring in your playlists too, Spotify needs you to sign in once more. <button class="linkish" data-sp="login">Connect again</button></p>` : ''}
      <div class="btn-row">${st.connected ? `<button class="bubble pink" data-sp="sync" ${sync.running ? 'disabled' : ''}>${icon('repeat')} Update now</button><button class="bubble" data-sp="disconnect">Disconnect</button><button class="bubble" data-sp="forget">Disconnect and remove albums</button>` : `<button class="bubble pink" data-sp="login">${icon('cloud')} Connect Spotify</button>`}</div>
      <label class="check"><input type="checkbox" id="spShow" ${Spot.show() ? 'checked' : ''}> Show Spotify albums in the library</label>
      <div class="set-grid sp-badge-row"><span>Badge</span><div class="btn-row"><span class="sp-badge inline">${Spot.badge()}</span>
        <button class="bubble small" data-sp="badge">${icon('image')} Use Spotify's icon…</button>${st.badge ? '<button class="bubble small" data-sp="nobadge">Plain badge</button>' : ''}<input type="file" id="spBadgeIn" accept="image/png,image/svg+xml,image/webp" hidden></div></div>
      <p class="muted set-note">Meowzter doesn't include Spotify's logo. To show it on the covers, download the icon from Spotify's <a href="https://developer.spotify.com/documentation/design" target="_blank" rel="noopener">design guidelines</a> and choose it here.</p>
      ${st.builtin ? `<details class="tp-more"><summary>Use your own Spotify app instead</summary><p class="muted set-note">Make an app at <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener">developer.spotify.com/dashboard</a>, add this Redirect URI:</p>${uri}<p class="muted set-note">and paste its Client ID:</p>${idRow}</details>` : `<details class="tp-more"><summary>App details</summary><p class="muted set-note">Redirect URI registered on your Spotify app:</p>${uri}<p class="muted set-note">Client ID:</p>${idRow}</details>`}<p class="err" id="spErr"></p>`;
  },
  slHtml(st) {
    st ||= {};
    const e = st.engine || {};
    const own = `<details class="tp-more"${st.configured && !st.managed ? ' open' : ''}><summary>Advanced: use my own slskd</summary>

      <div class="set-grid conn-grid">
        <span>slskd address</span><input class="field" id="slUrl" value="${esc(st.url || 'http://localhost:5030')}" spellcheck="false">
        <span>API key</span><input class="field" id="slKey" type="password" placeholder="${st.has_key && !st.managed ? 'Saved — type to replace' : 'From slskd.yml'}" autocomplete="off">
        <span>Downloads folder</span><input class="field" id="slDir" value="${esc(!st.managed ? st.dir || '' : '')}" placeholder="slskd's downloads folder" spellcheck="false">
      </div>
      <label class="check"><input type="checkbox" id="slAdd" ${!st.dir || inLibrary(st.dir) ? 'checked' : ''}> Add finished downloads to my library</label>
      <div class="btn-row"><button class="bubble" data-sl="save">Use this slskd</button></div></details>`;
    if (!st.managed) {
      const state = !st.configured ? '' : st.logged_in ? `<span class="dot on"></span>Connected to Soulseek through your slskd${st.username ? ` as <b>${esc(st.username)}</b>` : ''}` : `<span class="dot off"></span>${esc(st.error || 'Your slskd isn\'t answering')}`;
      return `${state ? `<p class="conn-line">${state}</p>` : ''}
        ${st.can_manage === false ? '' : `<p class="muted set-note" style="margin-top:0">Meowzter can run Soulseek for you in the background — just pick a name.</p><div class="btn-row"><button class="bubble pink" data-sl="getstarted">${icon('peers')} Set up Soulseek</button></div>`}
        ${own}<p class="err" id="slErr"></p>`;
    }
    const line = e.phase === 'download' ? `<span class="dot warn"></span>Getting the Soulseek engine… ${e.total ? Math.round((e.done / e.total) * 100) + '%' : ''}`
      : e.phase === 'start' ? '<span class="dot warn"></span>Starting the Soulseek engine…'
      : e.phase === 'error' ? `<span class="dot off"></span>${esc(e.error || 'The engine stopped')}`
      : st.logged_in ? `<span class="dot on"></span>Connected to Soulseek as <b>${esc(st.username || st.user)}</b>`
      : e.problem ? `<span class="dot off"></span>${esc(e.problem)}` : `<span class="dot warn"></span>Signing in as ${esc(st.user)}…`;
    return `<p class="conn-line">${line}</p>
      
      <div class="set-grid conn-grid">
        <span>Download folder</span><div class="sl-dirrow"><code class="sl-path" title="${esc(st.dir || '')}">${esc(st.dir || '')}</code><button class="bubble" data-sl="dir">Change…</button>${st.chosen_dir ? `<button class="bubble ghost" data-sl="dirreset" title="Back to ${esc(st.default_dir || 'the automatic folder')}">Default</button>` : ''}</div>
        <span>Download to… starts in</span><code class="sl-path">${esc(st.last_to || 'the last folder you pick')}</code>
        <span>Name</span><input class="field" id="slUser" value="${esc(st.user || '')}" maxlength="30" spellcheck="false">
        <span>Password</span><input class="field" id="slPass" type="password" placeholder="Unchanged" autocomplete="off">
      </div>
      <label class="check"><input type="checkbox" id="slShare" ${st.share ? 'checked' : ''}> Share my music folders on Soulseek</label>
      <div class="btn-row"><button class="bubble pink" data-sl="account">Save</button><button class="bubble" data-sl="restart">Restart the engine</button><button class="bubble" data-sl="off">Turn Soulseek off</button></div>
      ${own}<p class="err" id="slErr"></p>`;
  },
  async onClick(e) {
    const cp = e.target.closest('[data-copy]'); if (cp) { navigator.clipboard?.writeText(cp.dataset.copy).then(() => toast('Copied')); return; }
    const ul = e.target.closest('[data-unlist]'); if (ul) { await SlskLists.set(ul.dataset.unlist, ul.dataset.u, false); return this.people(); }
    const sp = e.target.closest('[data-sp]')?.dataset.sp, sl = e.target.closest('[data-sl]')?.dataset.sl;
    const fail = (id, er) => { const el = $(id); if (el) el.textContent = er.message; };
    if (sl === 'dir' || sl === 'dirreset') {
      const st = await api('/api/slsk/status').catch(() => ({}));
      const dir = sl === 'dirreset' ? '' : await FolderPicker.pick('Where Soulseek downloads go', st.dir || '');
      if (dir == null) return;
      try { const r = await api('/api/slsk/folder', { body: { dir } }); toast(`Soulseek downloads now go to ${r.dir}`); SlskDl.dir = r.dir; this.slRefresh(); } catch (er) { fail('#slErr', er); }
      return;
    }
    try {
      if (sp === 'saveid') { await api('/api/spotify/config', { body: { client_id: $('#spClient').value } }); toast('Saved'); this.render(); }
      else if (sp === 'login') { const { url } = await api('/api/spotify/login', { method: 'POST' }); window.open(url, '_blank'); this.awaitLogin(); }
      else if (sp === 'sync') { await api('/api/spotify/sync', { method: 'POST' }); this.wasSyncing = true; this.render(); }
      else if (sp === 'disconnect' || sp === 'forget') {
        if (sp === 'forget' && !(await Ask.confirm('Disconnect Spotify?', 'Its albums leave the library.', 'Disconnect', true))) return;
        await api('/api/spotify/disconnect', { body: { forget: sp === 'forget' } });
        if (sp === 'forget') { await Spot.load(); renderSide(); renderMain(); }
        this.render();
      } else if (sp === 'badge') $('#spBadgeIn').click();
      else if (sl === 'getstarted') { Settings.close(); SlskTab.show(); }
      else if (sl === 'restart') { await api('/api/slsk/engine', { body: { action: 'restart' } }); toast('Restarting the Soulseek engine'); this.slRefresh(); }
      else if (sl === 'off') { if (!(await Ask.confirm('Turn Soulseek off?', 'Downloads stay where they are.', 'Turn off', true))) return; await api('/api/slsk/engine', { body: { action: 'off' } }); this.slRefresh(); }
      else if (sl === 'account') {
        const user = $('#slUser').value.trim(), pass = $('#slPass').value, share = $('#slShare').checked, st = SlskTab.status || {};
        if (pass || user !== st.user) { if (!pass) throw new Error('Type the password for that name too.'); await api('/api/slsk/setup', { body: { user, pass, share } }); }
        else await api('/api/slsk/engine', { body: { action: 'restart', share } });
        toast('Saved — the Soulseek engine is restarting'); this.slRefresh();
      }
      else if (sp === 'nobadge') { await api('/api/spotify/badge', { method: 'DELETE' }); Spot.status.badge = false; Spot.badgeV = Date.now(); this.render(); renderMain(); }
      else if (sl === 'save') {
        const key = $('#slKey').value, dir = $('#slDir').value.trim();
        await api('/api/slsk/config', { body: { url: $('#slUrl').value, api_key: key ? key : null, dir } });
        if (dir && $('#slAdd').checked && !S.roots.includes(dir)) { const roots = [...S.roots, dir]; await api('/api/roots', { body: { roots } }); S.roots = roots; pollScan(); }
        delete $('#slBox').dataset.editing; SlskDl.dir = dir;
        const st = await api('/api/slsk/status'); $('#slBox').innerHTML = this.slHtml(st);
        toast(st.logged_in ? 'Connected to Soulseek' : 'Saved'); SlskTab.status = st; if (SlskTab.on) SlskTab.renderHead();
      }
    } catch (er) { fail(sp ? '#spErr' : '#slErr', er); }
  },
  /** Buddies, bans, ignores and blocked addresses, each with a way to take someone off. */
  async people() {
    const el = $('#slPeople'); if (!el) return;
    const l = await SlskLists.load();
    const kinds = [['buddies', 'Buddies', 'Served first when they download from you'], ['banned', 'Banned', "Can't download from you; their results are hidden"], ['ignored', 'Ignored', 'Their results and messages are hidden'],
      ['blocked_ips', 'Blocked addresses', 'Nobody at these addresses can reach you'], ['ignored_ips', 'Ignored addresses', 'Results from these people are hidden']];
    const any = kinds.some(([k]) => (l[k] || []).length);
    el.innerHTML = any ? `<h4 class="sl-people-h">People</h4>${kinds.filter(([k]) => (l[k] || []).length).map(([k, label, note]) => `<div class="sl-people"><span title="${esc(note)}">${label}</span><div>${l[k].map((x) => { const u = x.user ?? x; return `<span class="chip">${esc(u)}${x.ip ? ` <small>${esc(x.ip)}</small>` : ''}<button class="icon-btn" data-unlist="${k}" data-u="${esc(u)}" title="Take ${esc(u)} off" aria-label="Take ${esc(u)} off">${icon('x')}</button></span>`; }).join('')}</div></div>`).join('')}`
      : '';
  },
  async slRefresh() {
    delete $('#slBox')?.dataset.editing;
    this.people();
    const st = await api('/api/slsk/status').catch(() => null);
    if (st) { SlskTab.status = st; SlskDl.dir = st.dir || ''; if ($('#slBox')) $('#slBox').innerHTML = this.slHtml(st); if (SlskTab.on) { SlskTab.renderHead(); SlskTab.watchStatus(); } }
  },
  async onChange(e) {
    if (e.target.id === 'spShow') Spot.setShow(e.target.checked);
    if (e.target.closest('#slBox')) $('#slBox').dataset.editing = '1';
    if (e.target.id === 'spBadgeIn') {
      const f = e.target.files?.[0]; if (!f) return;
      const r = await fetch('/api/spotify/badge', { method: 'PUT', body: f });
      if (!r.ok) { const j = await r.json().catch(() => ({})); $('#spErr').textContent = j.error || 'Could not use that image'; return; }
      Spot.status = { ...(Spot.status || {}), badge: true }; Spot.badgeV = Date.now(); this.render(); renderMain();
    }
  },
  /** After "Connect", the sign-in happens in the browser; watch for it to finish. */
  awaitLogin() {
    let n = 0;
    const tick = async () => {
      const st = await api('/api/spotify/status').catch(() => null);
      if (st?.connected) { this.wasSyncing = true; toast('Connected to Spotify — importing your albums'); if ($('#spBox')) this.render(); else this.watchSync(); return; }
      if (++n < 150) setTimeout(tick, 2000);
    };
    setTimeout(tick, 2000);
  },
  /** Settings closed while importing: still pick up the albums when it's done. */
  async watchSync() {
    const st = await api('/api/spotify/status').catch(() => null);
    if (st?.sync?.running) return setTimeout(() => this.watchSync(), 1500);
    await Spot.load(); renderSide(); renderMain();
    if (st && !st.sync?.error) toast(`Imported ${st.albums} albums from Spotify`);
  },
};

