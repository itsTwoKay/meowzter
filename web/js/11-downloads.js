// =====================================================================
// VPN CHECK — a warning before downloads start while your VPN isn't connected
// =====================================================================
const VpnGuard = {
  st: null, cfg: null, at: 0,
  async check(force) {
    if (!force && Date.now() - this.at < 4000 && this.st) return this.st;
    try { const d = await api('/api/vpn'); this.st = d.vpn; this.cfg = d.cfg; this.providers = d.providers; this.at = Date.now(); } catch { this.st = null; }
    this.badge();
    return this.st;
  },
  /** The little shield in the top bar while the warning is on: filled when connected. */
  badge() {
    let b = $('#vpnBtn');
    const on = this.cfg?.warn;
    if (!on) { b?.remove(); return; }
    if (!b) { b = h('button', { class: 'icon-btn vpn-btn', id: 'vpnBtn', 'aria-label': 'VPN' }); $('#tbStatus').prepend(b); b.onclick = () => Settings.open('downloads'); }
    const c = this.st?.connected;
    b.className = 'icon-btn vpn-btn ' + (c ? 'up' : c === false ? 'down' : '');
    b.innerHTML = icon('shield');
    b.title = c ? `${this.st.name || 'VPN'} connected` : c === false ? `${this.st?.name || 'VPN'} not connected` : 'VPN';
  },
  /** Before a download: true to go ahead. Asks when the VPN is down (unless you said not to). */
  async ok() {
    if (!this.cfg) await this.check();
    if (!this.cfg?.warn) return true;
    const st = await this.check(true);
    if (!st || st.connected !== false) return true;
    if (LS.get('vpnRemember', '') === 'go') return true;
    return this.ask('start');
  },
  ask(when) {
    if (this.asking) return this.asking;
    this.asking = new Promise((res) => {
      const name = this.st?.name || 'Your VPN';
      const w = Dlg.open(`<div class="ask vpn-ask"><div class="vpn-sign">${icon('shield')}</div><h2>${esc(name)} isn't connected</h2>
        <p>${when === 'start' ? 'Downloads would go out without it.' : 'Downloads are running without it.'}</p>
        <label class="check"><input type="checkbox" id="vpnRem"> Remember my choice</label>
        <div class="ask-btns"><button class="bubble danger" data-v="cancel">${when === 'start' ? 'Cancel' : 'Cancel downloads'}</button><button class="bubble" data-v="go" autofocus>${when === 'start' ? 'Download anyway' : 'Ignore'}</button></div></div>`,
      { label: 'VPN not connected', width: 420, cls: 'ask-modal', onClose: () => { this.asking = null; res(false); } });
      w.addEventListener('click', (e) => {
        const b = e.target.closest('[data-v]'); if (!b) return;
        const go = b.dataset.v === 'go';
        if (go && $('#vpnRem', w).checked) { LS.set('vpnRemember', 'go'); toast('Downloads won’t ask about the VPN again (Settings → Downloads)'); }
        if (!go && when !== 'start') this.cancelAll();
        this.asking = null; res(go); w._onClose = null; Dlg.close(w);
      });
    });
    return this.asking;
  },
  async cancelAll() {
    for (const g of SlskDl.groups.filter((x) => x.state === 'active' || x.state === 'queued')) await SlskDl.cancel(g.key);
    for (const j of Ytdl.jobs.filter((x) => x.state === 'active')) api(`/api/ytdl/${j.id}`, { method: 'DELETE' }).catch(() => {});
    toast('Downloads cancelled');
  },
  /** While downloads run: if the VPN drops, say so (once per drop). */
  async watch() {
    clearTimeout(this.wt);
    this.wt = setTimeout(() => this.watch(), 20000);
    if (!this.cfg?.warn || LS.get('vpnRemember', '') === 'go') return;
    const busy = SlskDl.groups.some((g) => g.state === 'active' || g.state === 'queued') || Ytdl.jobs.some((j) => j.state === 'active') || Torr.list.some((t) => t.state === 'active');
    if (!busy) { this.dropped = false; return; }
    const st = await this.check(true);
    if (st?.connected === false && !this.dropped) { this.dropped = true; this.ask('running'); }
    if (st?.connected) this.dropped = false;
  },
};

// =====================================================================
// TORRENTS — searching the sources you added, handing results to your torrent app
// =====================================================================
/* Torrents without the homework: finds Jackett / Prowlarr (the search side) and qBittorrent /
   Transmission / Deluge (the downloading side) on this computer, reads their keys from their own
   settings, and switches it all on in one go. What's missing comes with a link to get it. */
const TorSetup = {
  async open(after) {
    const w = Dlg.open(`${Dlg.head('Torrents')}<div class="ts"><p class="sr-wait"><span class="spin-dot"></span> Looking for your torrent apps…</p></div>`, { label: 'Torrents', width: 520 });
    const d = await api('/api/torrents/detect').catch(() => ({ sources: [], clients: [] }));
    const box = $('.ts', w); if (!box) return;
    const src = d.sources.filter((x) => x.ready && x.url), cl = d.clients.find((x) => x.ready);
    const row = (ok, name, sub) => `<div class="ts-row${ok ? ' ok' : ''}">${icon(ok ? 'check' : 'x')}<span><b>${name}</b>${sub ? `<small>${sub}</small>` : ''}</span></div>`;
    const jk = d.sources.find((x) => !x.ready && !x.empty), pe = d.sources.find((x) => x.empty), qoff = d.clients.find((x) => !x.ready);
    box.innerHTML = `<div class="ts-col"><h5>Search</h5>
        ${src.length ? row(true, src.length === 1 ? esc(src[0].name) : `${esc(src[0].app)} · ${src.length} trackers`, '') : jk ? row(false, esc(jk.app), 'Running, but it needs its API key — paste it below') : pe ? row(false, 'Prowlarr', 'Add a tracker in Prowlarr first') : row(false, 'Nothing found', 'Install <a href="https://github.com/Prowlarr/Prowlarr/releases" target="_blank" rel="noopener">Prowlarr</a> or <a href="https://github.com/Jackett/Jackett/releases" target="_blank" rel="noopener">Jackett</a>, add a tracker, then look again')}
        ${jk && !src.length ? `<input class="field" id="tsKey" placeholder="${esc(jk.app)} API key" autocomplete="off">` : ''}</div>
      <div class="ts-col"><h5>Download</h5>
        ${cl ? row(true, esc(cl.name), cl.login ? 'Sign in with its Web UI name and password' : '') : qoff ? row(false, 'qBittorrent', qoff.webui_off ? 'Turn on its Web UI: Tools → Options → Web UI' : 'Open qBittorrent, then look again') : row(false, 'Nothing found', 'Install <a href="https://www.qbittorrent.org/download" target="_blank" rel="noopener">qBittorrent</a> and turn on its Web UI (Tools → Options → Web UI)')}
        ${cl?.login ? `<div class="ts-login"><input class="field" id="tsUser" placeholder="Name" value="${cl.kind === 'qbittorrent' ? 'admin' : ''}" autocomplete="off"><input class="field" id="tsPass" type="password" placeholder="Password" autocomplete="new-password"></div>` : ''}</div>
      <p class="err" id="tsErr"></p>
      <div class="ask-btns"><button class="bubble" data-ts="again">Look again</button><button class="bubble pink" data-ts="use" ${src.length || jk || cl ? '' : 'disabled'}>Use ${src.length || jk ? (cl ? 'these' : 'it') : 'it'}</button></div>`;
    box.onclick = async (e) => {
      const a = e.target.closest('[data-ts]')?.dataset.ts; if (!a) return;
      if (a === 'again') { Dlg.close(w); return this.open(after); }
      const err = (m) => { $('#tsErr', w).textContent = m || ''; };
      try {
        const have = new Set((Torr.cfg?.sources || (await Torr.config())?.sources || []).map((x) => x.url));
        const list = src.length ? src : jk && $('#tsKey', w)?.value.trim() ? [{ ...jk, key: $('#tsKey', w).value.trim() }] : [];
        for (const x of list) if (!have.has(x.url)) await api('/api/dl/config', { body: { source: { name: x.name, url: x.url, key: x.key || '' } } });
        if (cl) await api('/api/dl/config', { body: { client: { kind: cl.kind, url: cl.url, user: $('#tsUser', w)?.value || '', pass: $('#tsPass', w)?.value || null } } });
        if (cl) { const r = await api('/api/torrents/test', { body: { client: true } }).catch((er) => ({ error: er.message })); if (r.error) return err(r.error); }
        await Torr.config(); Search.chipsHtml(); Torr.watch();
        Dlg.close(w); toast('Torrents are ready'); Hist.add('tor', 'Torrents set up', [list.length ? `${list.length} source${list.length === 1 ? '' : 's'}` : '', cl?.name].filter(Boolean).join(' · '));
        after?.();
      } catch (er) { err(er.message); }
    };
  },
};
const Torr = {
  cfg: null, list: [], timer: 0,
  async config() { try { this.cfg = await api('/api/dl/config'); } catch { this.cfg = null; } return this.cfg; },
  has() { return !!this.cfg?.sources?.some((s) => s.on); },
  async search(q) { return api('/api/torrents/search', { body: { q } }); },
  /** Artist and album from a torrent's name: "Artist - Album (2004) [FLAC 24-96]". */
  parse(title) {
    let t = String(title).replace(/[._]/g, ' ').replace(/\[[^\]]*\]|\{[^}]*\}/g, ' ').replace(/\s+/g, ' ').trim();
    const year = (t.match(/\b(19[5-9]\d|20[0-4]\d)\b/) || [])[1] || '';
    t = t.replace(/\(\s*(19|20)\d\d\s*\)/g, ' ').replace(/\b(flac|mp3|320|v0|web|cd|lossless|24bit|16bit|24-96|24 96|vinyl|remaster(ed)?|deluxe edition|discography)\b/gi, ' ').replace(/\s+/g, ' ').trim();
    const m = t.split(/\s[-–—]\s/);
    return { artist: m.length > 1 ? m[0].trim() : '', album: (m.length > 1 ? m.slice(1).join(' - ') : t).replace(/[-–—\s]+$/, '').trim(), year };
  },
  quality(title) {
    const s = String(title);
    if (/24\s*[-/]?\s*(bit|96|192|88|176)|hi-?res/i.test(s)) return 'FLAC 24-bit';
    if (/flac|lossless|alac/i.test(s)) return 'FLAC';
    if (/320/.test(s)) return 'MP3 320';
    if (/\bv0\b/i.test(s)) return 'MP3 V0';
    if (/mp3/i.test(s)) return 'MP3';
    return '';
  },
  async add(r, to) {
    if (!(await VpnGuard.ok())) return false;
    try {
      const d = await api('/api/torrents/add', { body: { link: r.magnet || r.link, to: to || null } });
      toast(`Sent “${r.title.slice(0, 60)}” to your torrent app`);
      this.watch(); return d;
    } catch (e) { toast.err(e.message); return false; }
  },
  watch() { return Downloads.poll(); },
  ingest(d) {
    const was = new Map(this.list.map((t) => [t.hash, t.state]));
    this.list = d.torrents || []; this.err = d.error || '';
    for (const t of this.list) if (t.state === 'done' && was.has(t.hash) && was.get(t.hash) !== 'done') this.finished(t);
  },
  /** A finished torrent: into the library, and an offer to tag it from the online catalogue. */
  async finished(t) {
    toast(`Downloaded ${t.name}`); Hist.add('tor', t.name, 'Torrent');
    if (inLibrary(t.dir)) { await api('/api/rescan', { method: 'POST' }).catch(() => {}); setTimeout(pollScan, 1500); }
  },
  /** The library's songs inside a finished torrent's folder. */
  idsOf(t) {
    const p = String(t.path || '').replace(/[\\/]+$/, '').toLowerCase();
    return Object.values(S.tracks).filter((x) => String(x.path).toLowerCase().startsWith(p)).map((x) => x.id);
  },
  menu(t, x, y) {
    const ids = this.idsOf(t);
    Menu.show(x, y, [
      t.state === 'done' ? { label: 'Tag from the online catalogue…', act: () => (ids.length ? AutoTagger.launch(ids) : toast('Not in the library yet — it’s scanned in a moment')), disabled: !ids.length } : null,
      t.state === 'done' && ids.length ? { label: 'Play', act: () => P.playList(ids, 0) } : null,
      { label: 'Show in folder', act: () => api('/api/fs/reveal', { body: { path: t.path || t.dir } }).catch(() => copyText(t.path || t.dir, 'Path copied')) },
      '-',
      { label: 'Remove (keep the files)', act: () => api(`/api/torrents/${t.hash}/remove`, { body: { files: false } }).then(() => this.watch()) },
      { label: 'Remove and delete the files', act: async () => { if (await Ask.confirm('Delete the downloaded files too?', esc(t.name), 'Delete', true)) api(`/api/torrents/${t.hash}/remove`, { body: { files: true } }).then(() => this.watch()); } },
    ].filter(Boolean));
  },
  rowsHtml() {
    if (!this.list.length) return '';
    return this.list.map((t) => Downloads.row({ id: 'tor:' + t.hash, attrs: `data-tor="${esc(t.hash)}"`, x: `data-torx="${esc(t.hash)}"`, icon: 'magnet', title: t.name, cls: 'tor',
      sub: `${t.seeds != null ? `${t.seeds} seeding · ` : ''}${fmtSize((t.size || 0) * (t.progress || 0))} of ${fmtSize(t.size || 0)}${t.speed ? ` · ${fmtSpeed(t.speed)}` : ''}`,
      pct: (t.progress || 0) * 100, state: t.state, what: `${t.state === 'done' ? `Done${inLibrary(t.dir) ? ' — in your library' : ''} <button class="linkish" data-tortag="${esc(t.hash)}">Tag from the catalogue</button>` : t.state === 'failed' ? 'Stopped with an error' : t.state === 'paused' ? 'Paused' : t.state === 'queued' ? 'Waiting for peers' : 'Downloading'}` })).join('');
  },

};

// =====================================================================
// yt-dlp — audio from YouTube (and the many sites yt-dlp knows)
// =====================================================================
const Ytdl = {
  jobs: [], st: null, timer: 0, hidden: new Set(),
  async status() { try { this.st = await api('/api/ytdl/status'); } catch { this.st = null; } return this.st; },
  async get({ target, artist = '', title = '', album = '', to = null }) {
    if (!(await VpnGuard.ok())) return null;
    if (!this.st) await this.status();
    if (!this.st?.installed) { toast.err('Set up yt-dlp first (Settings → Downloads)'); Settings.open('downloads'); return null; }
    try { const d = await api('/api/ytdl', { body: { target, artist, title, album, to } }); toast(`Getting “${title || target}” with yt-dlp`); this.watch(); return d.id; }
    catch (e) { toast.err(e.message); return null; }
  },
  song(t) { return this.get({ target: `${firstArtist(t.artist)} ${t.title} audio`, artist: firstArtist(t.artist), title: t.title, album: t.album || '' }); },
  watch() { return Downloads.poll(); },
  ingest(list) {
    const d = { jobs: list };
    const was = new Map(this.jobs.map((j) => [j.id, j.state]));
    this.jobs = (d.jobs || []).filter((j) => !this.hidden.has(j.id));
    for (const j of this.jobs) if (j.state === 'done' && was.get(j.id) === 'active') { toast(`Got ${j.title || 'it'} from YouTube`); Hist.add('yt', j.title || 'A song', 'From YouTube'); if (inLibrary(j.dir)) { api('/api/rescan', { method: 'POST' }).catch(() => {}); setTimeout(pollScan, 1200); } }
  },
  rowsHtml() {
    return this.jobs.map((j) => Downloads.row({ id: 'yt:' + j.id, attrs: `data-yt="${esc(j.id)}"`, x: `data-ytx="${esc(j.id)}"`, icon: 'play', title: j.title || j.target, sub: `yt-dlp${j.artist ? ` · ${esc(j.artist)}` : ''}`, pct: j.pct || 0,
      state: j.state === 'active' ? 'active' : j.state, what: j.state === 'done' ? 'Done' : j.state === 'failed' ? esc(j.error || 'Failed') : j.state === 'cancelled' ? 'Cancelled' : `${(j.pct || 0).toFixed(0)}%` })).join('');
  },

};

// =====================================================================
// QUICK DOWNLOAD & PLAY — no questions: the closest match in the format you like, straight into the
// library. While it arrives it sits in the library half-faded, a scan line filling it in as it lands.
// If the source stalls or fails, the half-done files go and another source is tried.
// =====================================================================
const QuickGet = {
  jobs: [],
  prefs() { return LS.get('quickPrefs', { fmt: 'any', qual: 'any' }); },
  key(w) { return norm(`${firstArtist(w.artist)}|${w.kind === 'song' ? w.title : w.album}`); },
  ghosts() { return this.jobs.filter((j) => j.st !== 'done'); },
  async start(w, { play = true, prefs = null, quiet = false, fallback = null } = {}) {
    if (!SlskTab.ready()) { const st = await api('/api/slsk/status').catch(() => null); if (st) SlskTab.status = st; if (!SlskTab.ready()) { if (fallback) return fallback(); toast.err('Soulseek isn’t ready yet'); return; } }
    if (!(await VpnGuard.ok())) return;
    const key = this.key(w);
    let j = this.jobs.find((x) => x.key === key && x.st !== 'done');
    if (j) { if (!quiet) toast('Already on its way'); return; }
    j = { key, id: 'ghost:' + key, ghost: true, kind: w.kind, w, prefs, fallback, title: w.kind === 'song' ? w.title : w.album, artist: firstArtist(w.artist), year: w.year || '', play, st: 'find', pct: 0, tried: [], tries: 0, note: 'Finding it…', at: Date.now(), art: w.image || '' };
    if (!j.art) j.art = `/api/slsk/art?artist=${encodeURIComponent(j.artist)}&album=${encodeURIComponent(w.album || w.title)}`;
    this.jobs.push(j);
    if (!quiet) toast(w.kind === 'song' ? `Getting “${j.title}”` : `Getting ${j.title}`);
    this.redraw();
    this.run(j);
  },
  album(w, o) { return this.start({ kind: 'album', ...w }, o); },
  /* (download marks follow every change) */
  song(w, o) { return this.start({ kind: 'song', ...w }, o); },
  /** From a Soulseek result you right-clicked: those files, from that person. */
  async fromResult(r, files) {
    if (!(await VpnGuard.ok())) return;
    const w = { kind: files.length === 1 ? 'song' : 'album', artist: r.artist, album: r.album, title: files.length === 1 ? files[0].name.replace(/\.[^.]+$/, '').replace(/^\d+[\s.\-_]+/, '') : r.album };
    const key = this.key(w);
    const j = { key, id: 'ghost:' + key, ghost: true, kind: w.kind, w, title: w.kind === 'song' ? w.title : w.album, artist: r.artist, play: true, st: 'get', pct: 0, tried: [r.user], tries: 1, user: r.user, dir: r.dir, files, at: Date.now(), last: Date.now(), art: `/api/slsk/art?artist=${encodeURIComponent(r.artist)}&album=${encodeURIComponent(r.album)}`, note: `From ${r.user}` };
    this.jobs.push(j); this.redraw();
    await api('/api/slsk/download', { body: { user: r.user, files: files.map((f) => ({ filename: f.filename, size: f.size })) } }).catch((e) => { j.st = 'fail'; j.note = e.message; });
    SlskDl.watch(); this.redraw();
  },
  async run(j) {
    j.st = 'find'; j.note = j.tries ? 'Trying someone else…' : 'Finding it…'; this.redraw();
    const p = j.prefs || this.prefs();
    let c;
    try { c = await SlAuto.find(j.w, { fmt: p.fmt, qual: p.qual, settle: true, exclude: new Set(j.tried) }); } catch (e) { c = { best: null, why: e.message }; }
    if (!c.best) {
      if (j.fallback && !j.tries) { this.jobs = this.jobs.filter((x) => x !== j); this.redraw(); return j.fallback(); }
      j.st = 'fail'; j.note = c.why || 'Not found'; this.redraw(); Hist.add('fail', `Couldn’t find ${j.title}`, j.note); return;
    }
    const b = c.best;
    Object.assign(j, { user: b.r.user, dir: b.r.dir, files: b.files, st: 'get', pct: 0, last: Date.now(), quality: slQuality(b.r), note: `${slQuality(b.r)} · ${b.r.user}` });
    j.tried.push(b.r.user); j.tries++;
    try { await api('/api/slsk/download', { body: { user: b.r.user, files: b.files.map((f) => ({ filename: f.filename, size: f.size })) } }); }
    catch (e) { j.st = 'fail'; j.note = e.message; }
    SlskDl.watch(); this.redraw();
  },
  /** Called with every downloads update. */
  update(groups) {
    for (const j of this.jobs) {
      if (j.st !== 'get') continue;
      const g = groups.find((x) => x.user === j.user && x.dir === j.dir);
      if (!g) { if (Date.now() - j.last > 60000) this.retry(j, 'It vanished from the downloads'); continue; }
      if (g.pct > j.pct + 0.1) j.last = Date.now();
      j.pct = g.pct;
      if (g.state === 'done' || (g.ok && g.ok === g.n)) { this.landed(j); continue; }
      if (j.kind === 'song' && j.play && !j.playing && g.going && g.files.some((f) => (f.bytes || 0) > 400000)) this.playEarly(j, g);
      if (g.state === 'failed') this.retry(j, 'The source stopped sending');
      else if (Date.now() - j.last > (g.state === 'queued' ? 150000 : 90000)) this.retry(j, g.state === 'queued' ? 'Waited too long in their queue' : 'The download stalled');
    }
    this.tick();
  },
  /** A song can start playing from the part that's arrived. */
  playEarly(j, g) {
    const f = g.files[0]; if (!f) return;
    j.playing = true;
    const t = LiveQ.virtual({ title: j.title, artist: j.artist, album: j.w.album || '', ms: (j.files?.[0]?.length || 0) * 1000, art: j.art }, { user: j.user, filename: f.filename, size: f.size, length: j.files?.[0]?.length || 0 });
    P.playList([t.id], 0);
    toast(`Playing ${j.title} while it downloads`);
  },
  async retry(j, why) {
    if (j.retrying) return;
    j.retrying = true;
    toast(`${j.title}: ${why} — trying another source`);
    await api('/api/slsk/scrap', { body: { user: j.user, dir: j.dir } }).catch(() => {});
    j.retrying = false;
    if (j.tries >= 4) { j.st = 'fail'; j.note = 'No one could send it'; this.redraw(); return; }
    this.run(j);
  },
  async landed(j) {
    j.st = 'landing'; j.pct = 100; j.note = 'Putting it in the library…'; this.tick();
    await api('/api/rescan', { method: 'POST' }).catch(() => {});
    const t0 = Date.now();
    const names = (j.files || []).map((f) => baseName(String(f.filename).replace(/\\/g, '/')).toLowerCase());
    const old = new Set(j.replace || []);
    const find = () => Object.values(S.tracks).filter((t) => !old.has(t.id) && names.some((n) => String(t.path).toLowerCase().endsWith(n.replace(/\.[^.]+$/, '')) || String(t.path).toLowerCase().endsWith(n)));
    let ids = [];
    while (Date.now() - t0 < 20000) {
      await new Promise((r) => setTimeout(r, 900));
      const st = await api('/api/status').catch(() => null);
      if (st && !st.scanning) { await loadLibrary(); ids = find().map((t) => t.id); if (ids.length) break; }
    }
    j.st = 'done';
    // (v30) Delete and replace: the new copy is in, so the old one goes to the Recycle Bin
    if (j.replace?.length && ids.length) {
      try { await api('/api/delete', { body: { ids: j.replace } }); await loadLibrary(); ids = find().map((t) => t.id); Hist.add('del', `Replaced ${j.title}`, `${slQualityText(j)} copy in; the old one is in the Recycle Bin`); }
      catch (e) { Hist.add('fail', `Couldn’t delete the old copy of ${j.title}`, e.message); }
    } else if (j.replace?.length) Hist.add('fail', `${j.title}: the new copy didn’t turn up`, 'The old one was kept');
    renderSide(); renderMain();
    if (!ids.length) { Hist.add('dl', j.title, 'Downloaded'); return; }
    ArtFill.ids(ids); // (v33) the folder's cover inside every song (found online if the folder has none)
    const al = S.tracks[ids[0]]?.album_id;
    // the copy someone shared was short of songs: the rest come from the stream, into the same folder
    if (j.kind === 'album' && S.albumById.get(al)) Fill.album(S.albumById.get(al), j.w.want || undefined);
    if (j.play && !j.playing) P.playList(j.kind === 'album' ? (S.albumById.get(al)?.tracks || ids) : ids, 0);
    else if (j.kind === 'song' && P.current()?.live) LiveQ.swapToLocal(j, ids[0]);
    requestAnimationFrame(() => VGrid.reveal(al, 'nearest'));
  },
  remove(j) { this.jobs = this.jobs.filter((x) => x !== j); this.redraw(); },
  menu(j, x, y) {
    Menu.show(x, y, [
      { label: j.note || '', head: true },
      j.st === 'fail' ? { label: 'Try again', act: () => { j.tries = 0; j.tried = []; this.run(j); } } : null,
      j.st === 'get' ? { label: 'Find another source', act: () => this.retry(j, 'Switching') } : null,
      { label: 'Show downloads', act: () => { SlskTab.show(); $('#slskPage').classList.remove('side-off'); } },
      '-', { label: j.st === 'get' ? 'Cancel' : 'Remove', act: async () => { if (j.st === 'get') await api('/api/slsk/scrap', { body: { user: j.user, dir: j.dir } }).catch(() => {}); this.remove(j); } },
    ].filter(Boolean));
  },
  /** The job getting this song (or the album it's on), if there is one. */
  jobFor(t) {
    if (!t) return null;
    const ti = norm(slWords(t.title)), ar = norm(firstArtist(t.artist)), al = norm(slWords(t.album || ''));
    return this.jobs.find((j) => j.st !== 'done' && j.st !== 'fail' && norm(j.artist) === ar && (j.kind === 'song' ? norm(slWords(j.title)) === ti : al && norm(slWords(j.title)) === al)) || null;
  },
  /** The grid shows the ghosts first; only their progress changes after that. */
  redraw() {
    // the grid is only rebuilt when ghosts come or go (progress is painted in place)
    const sig = this.ghosts().map((j) => j.id).join('|');
    if (sig !== this.sig && S.source.kind === 'library' && !TagTab.on && !SlskTab.on && !Stage.open) { this.sig = sig; renderMain(); }
    this.tick();
  },
  tick() {
    Ring.sync(); DlMark.soon(); ArtistPage.marks();
    for (const j of this.jobs) {
      const el = document.querySelector(`.tile[data-a="${CSS.escape(j.id)}"]`); if (!el) continue;
      el.style.setProperty('--p', (Math.max(2, j.pct) / 100).toFixed(3));
      el.classList.toggle('fail', j.st === 'fail'); el.classList.toggle('finding', j.st === 'find');
      const n = el.querySelector('.ghost-note'); if (n) n.textContent = j.st === 'get' ? `${j.pct.toFixed(0)}% · ${j.note || ''}` : j.note || '';
    }
    // (v33) a missing song of the open album that's on its way: a ring with how far along it is
    for (const r of document.querySelectorAll('.tl-row.missing')) {
      const m = r._miss; if (!m) continue;
      const j = this.jobs.find((x) => x.kind === 'song' && norm(x.w?.title || '') === norm(m.title) && norm(firstArtist(x.w?.artist || '')) === norm(firstArtist(m.artist)));
      const g = r.querySelector('.tl-get'); if (!g || !j) continue;
      const pct = Math.round(j.pct || 0);
      const html = j.st === 'fail' ? icon('x') : j.st === 'done' ? icon('check') : `<span class="dl-ring${j.st === 'find' || !pct ? ' spin' : ''}" style="--p:${pct}"></span><small class="tl-pct">${j.st === 'find' ? '' : pct + '%'}</small>`;
      if (g._h !== html) { g._h = html; g.innerHTML = html; r.classList.toggle('getting', j.st !== 'fail' && j.st !== 'done'); }
    }
  },
};
function ghostTileHtml(j) {
  return `<div class="tile ghost${j.st === 'fail' ? ' fail' : ''}${j.st === 'find' ? ' finding' : ''}" data-a="${esc(j.id)}" tabindex="0" role="button" style="--p:${(Math.max(2, j.pct) / 100).toFixed(3)}" aria-label="${esc(j.title)}, downloading">
    <div class="tile-art flat ghost-art"><img class="tile-img ready cover g-base" alt="" src="${esc(j.art)}" draggable="false" onerror="this.style.visibility='hidden'"><img class="tile-img ready cover g-fill" alt="" src="${esc(j.art)}" draggable="false" onerror="this.style.visibility='hidden'"><i class="g-scan"></i></div>
    <span class="tile-title">${esc(j.title)}</span><span class="tile-sub ghost-note">${esc(j.note || '')}</span></div>`;
}


const slQualityText = (j) => j.quality || 'New';
/* (v30) Delete and replace: Soulseek is searched for the album, every copy found listed best first
   (lossless and hi-res at the top, then the fastest). Click one to see its files, "Replace with this"
   to fetch it; once it's in the library the old copy goes to the Recycle Bin (not before). */
const Replace = {
  async open(a) {
    const w = { kind: 'album', artist: a.album_artist || a.artist, album: a.title, songs: a.tracks.map((id) => S.tracks[id]?.title).filter(Boolean).slice(0, 30) };
    const dlg = Dlg.open(`${Dlg.head('Delete and replace')}<div class="rp"><p class="muted">${esc(a.title)} — ${esc(a.artist)} · you have ${a.tracks.length} song${a.tracks.length === 1 ? '' : 's'}${a.format ? ', ' + esc(a.format) : ''}</p><div class="rp-list">${Skel.list(6)}</div>
      <div class="ask-btns"><button class="bubble" data-rp="search">Open in Search</button></div></div>`, { label: 'Delete and replace', width: 640 });
    dlg.addEventListener('click', (e) => { if (e.target.closest('[data-rp="search"]')) { Dlg.close(dlg); slskFind(SlAuto.query(w)); } });
    if (!SlskTab.ready()) { const st = await api('/api/slsk/status').catch(() => null); if (st) SlskTab.status = st; }
    const box = $('.rp-list', dlg); if (!box) return;
    if (!SlskTab.ready()) { box.innerHTML = '<p class="muted">Soulseek isn’t ready yet.</p>'; return; }
    let found = [];
    try { found = await SlAuto.search(SlAuto.query(w)); } catch (e) { box.innerHTML = `<p class="muted">${esc(e.message)}</p>`; return; }
    if (!dlg.isConnected) return;
    // songs matched loosely here (a different copy may name them differently): the album and artist must fit
    const picks = SlAuto.rank(found, { ...w, songs: [] }).sort((x, y) => y.tier - x.tier || (y.r.tracks >= a.tracks.length) - (x.r.tracks >= a.tracks.length) || y.score - x.score);
    if (!picks.length) { box.innerHTML = `<p class="muted">${found.length ? 'Nobody has a copy that matches.' : 'Nobody has it right now.'}</p>`; return; }
    const size = (p) => fmtSize(p.files.reduce((n, f) => n + (f.size || 0), 0));
    box.innerHTML = picks.slice(0, 40).map((p, i) => `<div class="rp-row" data-i="${i}" tabindex="0">
        <span class="rp-q t${p.tier}">${esc(slQuality(p.r))}</span><span class="rp-n">${p.r.tracks} song${p.r.tracks === 1 ? '' : 's'} · ${size(p)}</span>
        <span class="rp-u">${esc(p.r.user)}${p.r.free_slot ? ' · free now' : p.r.queue ? ` · ${p.r.queue} waiting` : ''}</span>
        <div class="rp-files" hidden>${p.files.map((f) => `<div>${esc(f.name)}</div>`).join('')}<button class="bubble pink" data-go="${i}">Replace with this</button></div></div>`).join('');
    const pick = (row) => { $$('.rp-row.on', box).forEach((r) => { if (r !== row) { r.classList.remove('on'); $('.rp-files', r).hidden = true; } }); row.classList.toggle('on'); $('.rp-files', row).hidden = !row.classList.contains('on'); row.focus({ preventScroll: true }); row.scrollIntoView({ block: 'nearest' }); };
    box.addEventListener('click', (e) => {
      const go = e.target.closest('[data-go]');
      if (go) { Dlg.close(dlg); return this.go(a, w, picks[+go.dataset.go]); }
      const row = e.target.closest('.rp-row'); if (row && !e.target.closest('.rp-files')) pick(row);
    });
    // ↑ ↓ go through them, Enter opens one
    box.addEventListener('keydown', (e) => {
      const row = e.target.closest('.rp-row'); if (!row) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling; if (n) pick(n); }
      if (e.key === 'Enter' && !e.target.closest('button')) { e.preventDefault(); pick(row); }
    });
  },
  async go(a, w, p) {
    if (!(await VpnGuard.ok())) return;
    const key = QuickGet.key(w);
    const j = { key, id: 'ghost:' + key, ghost: true, kind: 'album', w, title: a.title, artist: firstArtist(a.artist), play: false, st: 'get', pct: 0, tried: [p.r.user], tries: 1, user: p.r.user, dir: p.r.dir, files: p.files, at: Date.now(), last: Date.now(),
      quality: slQuality(p.r), note: `${slQuality(p.r)} · ${p.r.user}`, replace: a.tracks.slice(), art: coverUrl(a, true) };
    QuickGet.jobs.push(j); QuickGet.redraw();
    toast(`Replacing ${a.title}`);
    try { await api('/api/slsk/download', { body: { user: p.r.user, files: p.files.map((f) => ({ filename: f.filename, size: f.size })) } }); }
    catch (e) { j.st = 'fail'; j.note = e.message; }
    SlskDl.watch(); QuickGet.redraw();
  },
};

/* (v33) Downloaded songs get their cover inside them: the folder's picture, or one found for it. Then
   the library looks again, so the covers show. */
const ArtFill = {
  ids(ids) { this.send({ ids }); },
  paths(paths) { this.send({ paths }); },
  send(body) {
    api('/api/art/fill', { body }).then(() => { clearTimeout(this.t); this.t = setTimeout(async () => { await api('/api/rescan', { method: 'POST' }).catch(() => {}); pollScan(); }, 6000); }).catch(() => {});
  },
};
