// =====================================================================
// PLAYLISTS FROM OTHER SERVICES — YouTube Music, Apple Music, Deezer, Spotify links, CSV / text lists
// =====================================================================
const SVC = {
  spotify: { name: 'Spotify', open: 'Open in Spotify', abbr: 'SP' },
  youtube: { name: 'YouTube Music', open: 'Open in YouTube Music', abbr: 'YT' },
  apple: { name: 'Apple Music', open: 'Open in Apple Music', abbr: 'AM' },
  deezer: { name: 'Deezer', open: 'Open in Deezer', abbr: 'DZ' },
  list: { name: 'Imported list', open: '', abbr: 'LIST' },
  other: { name: 'Imported', open: 'Open the link', abbr: 'LINK' },
  friend: { name: 'A friend’s', open: '', abbr: 'FR' },
  shared: { name: 'Shared', open: '', abbr: 'SH' },
};
const svcName = (s) => (SVC[s] || SVC.other).name;
const isLink = (q) => /^\s*(https?:\/\/|www\.|open\.spotify|music\.(apple|youtube)|(www\.)?deezer\.com|spotify:)/i.test(q);
const Imports = {
  list: [],
  async load() { try { this.list = (await api('/api/import/playlists')).playlists || []; } catch { this.list = []; } },
  get(id) { return this.list.find((p) => p.id === id); },
  img(u) { return u ? `/api/spotify/img?u=${encodeURIComponent(u)}` : ''; },
  put(p) { this.list = [p, ...this.list.filter((x) => x.id !== p.id)]; renderSide(); },
  show(p) { if (SlskTab.on) SlskTab.hide(); if (TagTab.on) TagTab.hide(); if (Stage.open) Stage.hide(); Tabs.go({ source: { kind: 'implaylist', id: p.id }, view: 'songs' }); },
  /** Import by link (any service) or from a CSV / pasted list. */
  dialog(prefill = '') {
    const w = Dlg.open(`${Dlg.head('Import a playlist')}
      <div class="imp">
        <label class="imp-l"><span>Link to a playlist or album</span>
          <form class="imp-row" id="impForm"><input class="field" id="impUrl" placeholder="https://music.youtube.com/playlist?list=…" value="${esc(prefill)}" spellcheck="false" autocomplete="off" autofocus><button class="bubble pink" type="submit">Import</button></form></label>
        <p class="muted imp-svcs" hidden>Works with <b>YouTube Music</b> and YouTube playlists, <b>Apple Music</b>, <b>Spotify</b>, <b>Deezer</b>, and album links from Tidal, Amazon, Bandcamp, SoundCloud and others. The playlist has to be public or shared by link.</p>
        <p class="err" id="impErr"></p>
        <div class="imp-or"><span>or</span></div>
        <label class="imp-l"><span>A list of songs</span>
          <textarea class="field imp-text" id="impText" rows="6" spellcheck="false" placeholder="One song a line:  Artist - Title\n— or paste / open a CSV exported from Tidal, Amazon Music or anywhere (TuneMyMusic, Soundiiz and Exportify all make one)."></textarea></label>
        <div class="imp-row"><input class="field" id="impName" placeholder="Name for this playlist"><label class="bubble ghost imp-file">Open a CSV…<input type="file" id="impFile" accept=".csv,.tsv,.txt,text/csv,text/plain" hidden></label><button class="bubble" id="impTextGo">Import list</button></div>
      </div>`, { label: 'Import a playlist', width: 620, cls: 'imp-modal' });
    const err = (m) => { $('#impErr', w).textContent = m || ''; };
    const busy = (b, on) => { b.disabled = on; b.classList.toggle('busy', on); };
    $('#impForm', w).onsubmit = async (e) => {
      e.preventDefault();
      const url = $('#impUrl', w).value.trim(); if (!url) return;
      const b = $('#impForm button', w); busy(b, true); err(''); b.textContent = 'Reading…';
      try { const p = await api('/api/import/playlist', { body: { url } }); this.put(p); Dlg.close(w); this.show(p); Hist.add('pl', `Imported “${p.name}”`, `${p.tracks.length} songs`); toast(`Imported “${p.name}” — ${p.tracks.length} songs from ${svcName(p.service)}`); }
      catch (er) { err(er.message); } finally { busy(b, false); b.textContent = 'Import'; }
    };
    $('#impFile', w).onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      $('#impText', w).value = await f.text();
      if (!$('#impName', w).value) $('#impName', w).value = f.name.replace(/\.(csv|tsv|txt)$/i, '').replace(/[_-]+/g, ' ');
    };
    $('#impTextGo', w).onclick = async () => {
      const text = $('#impText', w).value; if (!text.trim()) return err('Paste some songs first, or open a CSV.');
      err('');
      try { const p = await api('/api/import/text', { body: { name: $('#impName', w).value, text } }); this.put(p); Dlg.close(w); this.show(p); Hist.add('pl', `Imported “${p.name}”`, `${p.tracks.length} songs`); toast(`Imported “${p.name}” — ${p.tracks.length} songs`); }
      catch (er) { err(er.message); }
    };
  },
  async refresh(p) {
    toast(`Updating “${p.name}”…`);
    try { const n = await api(`/api/import/refresh/${encodeURIComponent(p.id)}`, { method: 'POST' }); this.put(n); if (S.source.kind === 'implaylist' && S.source.id === p.id) renderMain(); toast(`Updated — ${n.tracks.length} songs`); }
    catch (e) { toast.err(e.message); }
  },
  async remove(p) {
    if (!(await Ask.confirm(`Remove “${p.name}”?`, `It stays on ${esc(svcName(p.service))}.`, 'Remove', true))) return;
    await api(`/api/import/playlist/${encodeURIComponent(p.id)}`, { method: 'DELETE' }).catch(() => {});
    this.list = this.list.filter((x) => x.id !== p.id);
    if (S.source.kind === 'implaylist' && S.source.id === p.id) { if (Tabs.active > 0) Tabs.close(Tabs.active); else Tabs.go({ source: { kind: 'library' }, view: Tabs.cur.libView || 'grid' }); }
    renderSide();
  },
  menu(p, x, y) {
    Menu.show(x, y, [
      { label: 'Get missing songs from Soulseek…', act: () => SlskBatch.open(p) },
      { label: 'Update from ' + svcName(p.service), act: () => this.refresh(p), disabled: !p.url },
      p.url ? { label: (SVC[p.service] || SVC.other).open, act: () => window.open(p.url, '_blank', 'noopener') } : null,
      { label: 'Copy the song list', act: () => copyText(p.tracks.map((t) => `${t.artist} - ${t.title}`).join('\n'), 'Copied the songs') },
      '-', { label: 'Remove playlist', act: () => this.remove(p) },
    ].filter(Boolean));
  },
};

/** "Artist" for a search: the first one named, without "feat." and friends. */
const firstArtist = (a) => String(a || '').split(/,|&|;| feat\.? | ft\.? | featuring | x | with /i)[0].trim();
/** A title or album name as Soulseek searches it: no "(feat. …)", "- Remastered 2011", "[Deluxe]" or punctuation. */
function slWords(s) {
  return String(s || '').replace(/\s[-–—]\s.*\b(remaster(ed)?|version|edit|mix|mono|stereo|live|single|bonus|deluxe|anniversary|expanded)\b.*$/i, '')
    .replace(/[([{][^)\]}]*\b(feat|ft\.|with|remaster|version|edit|deluxe|edition|bonus|explicit|clean|anniversary|expanded|mono|stereo)\b[^)\]}]*[)\]}]/gi, ' ')
    .replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/'/g, '').replace(/\s+/g, ' ').trim();
}

/* Getting a playlist's songs from Soulseek, one after another: each song on its own (the best copy of
   that one file, in the format and quality you asked for), or the whole album each song comes from. */
const SlskBatch = {
  job: null,
  /** `mode` picks songs or albums up front (for one song's row: "get this album"). */
  open(p, mode) {
    if (!SlskTab.status) api('/api/slsk/status').then((st) => { SlskTab.status = st; this.draw(); }).catch(() => {});
    if (this.job && this.job.pid === p.id && this.job.w?.isConnected) return;
    if (this.job && this.job.pid === p.id && (this.job.running || !mode)) return this.draw(this.mount(p));
    if (this.job?.running) { Ask.confirm('Stop the other one?', `Still getting songs from “${esc(this.job.name)}”.`, 'Stop it').then((ok) => { if (ok) { this.stop(); this.job.running = false; this.open(p, mode); } }); return; }
    const idx = Spot.localIndex();
    const tracks = p.tracks.map((t, i) => ({ ...t, i, have: idx.get(Spot.tkey(t.artist, t.title)) || null }));
    const f = { ...LS.get('slBatch', { mode: 'song', fmt: Slsk.filt.fmt === 'mp3' || Slsk.filt.fmt === 'flac' ? Slsk.filt.fmt : 'any', qual: Slsk.filt.qual, missing: true, settle: true }) };
    if (mode) f.mode = mode;
    this.job = { pid: p.id, name: p.name, service: p.service, tracks, opt: f, items: [], running: false, to: null };
    this.build();
    this.draw(this.mount(p));
  },
  /** What will be fetched: songs, or albums (songs grouped by the album they're on). */
  build() {
    const j = this.job, o = j.opt;
    const ts = j.tracks.filter((t) => !(o.missing && t.have));
    if (o.mode === 'song') j.items = ts.map((t) => ({ key: 's' + t.i, kind: 'song', artist: t.artist, title: t.title, album: t.album, ms: t.ms, st: 'wait', note: '' }));
    else {
      const m = new Map();
      for (const t of ts) {
        const k = norm(firstArtist(t.artist)) + '|' + norm(slWords(t.album || ''));
        if (!t.album) { m.set('?' + t.i, { key: 'a?' + t.i, kind: 'album', artist: firstArtist(t.artist), album: '', from: t, songs: [t.title], st: 'wait', note: '' }); continue; }
        if (!m.has(k)) m.set(k, { key: 'a' + k, kind: 'album', artist: firstArtist(t.artist), album: t.album, songs: [], st: 'wait', note: '' });
        m.get(k).songs.push(t.title);
      }
      j.items = [...m.values()];
    }
  },
  mount(p) {
    const j = this.job, o = j.opt;
    const seg = (k, opts) => `<div class="seg" role="group" data-bo="${k}">${opts.map(([v, l]) => `<button data-v="${v}" aria-pressed="${o[k] === v}">${l}</button>`).join('')}</div>`;
    const have = j.tracks.filter((t) => t.have).length;
    const w = Dlg.open(`${Dlg.head(`Get from Soulseek`, `<p class="dlg-sub">${esc(j.name)} · ${j.tracks.length} songs from ${esc(svcName(j.service))}${have ? ` · ${have} already on this computer` : ''}</p>`)}
      <div class="sb">
        <div class="sb-opts">
          <div class="sb-o"><span>Get</span>${seg('mode', [['song', 'Each song'], ['album', 'Whole albums']])}</div>
          <div class="sb-o"><span>Format</span>${seg('fmt', [['any', 'Any'], ['flac', 'FLAC'], ['mp3', 'MP3']])}</div>
          <div class="sb-o"><span>Quality</span>${seg('qual', [['any', 'Any'], ['320', '320 kbps +'], ['lossless', 'Lossless'], ['hires', 'Hi-res']])}</div>
          <label class="check"><input type="checkbox" data-bo="missing" ${o.missing ? 'checked' : ''} ${have ? '' : 'disabled'}> Only songs I don't have${have ? ` (skip ${have})` : ''}</label>
          <label class="check"><input type="checkbox" data-bo="settle" ${o.settle ? 'checked' : ''}> If it's not there in that quality, take the best there is</label>
          <div class="sb-o sb-to"><span>Save to</span><b id="sbTo"></b><button class="bubble small" data-sb="to">Change…</button></div>
        </div>
        <div class="sb-list" id="sbList"></div>
      </div>
      <footer><span class="sb-sum" id="sbSum"></span><span class="spacer"></span><button class="bubble" data-sb="close">Close</button><button class="bubble pink" data-sb="go" id="sbGo">Start</button></footer>`,
    { label: 'Get from Soulseek', width: 760, cls: 'sb-modal', onClose: () => { if (this.job?.running) toast('Still getting them in the background — the playlist’s Soulseek button shows how it’s going'); } });
    j.w = w;
    w.addEventListener('click', async (e) => {
      const sg = e.target.closest('[data-bo] button');
      if (sg && !j.running) { const k = sg.parentElement.dataset.bo; o[k] = sg.dataset.v; LS.set('slBatch', { ...LS.get('slBatch', {}), ...o }); $$('button', sg.parentElement).forEach((b) => b.setAttribute('aria-pressed', b === sg)); if (k === 'mode') { this.build(); } this.draw(w); return; }
      const a = e.target.closest('[data-sb]')?.dataset.sb;
      if (a === 'close') return Dlg.close(w);
      if (a === 'go') return j.running ? this.stop() : this.run();
      if (a === 'to') { const to = await FolderPicker.pick('Save these to…', j.to || FolderPicker.last()); if (to) { j.to = to; this.draw(w); } return; }
      const it = e.target.closest('[data-sbi]'); const item = it && j.items.find((x) => x.key === it.dataset.sbi);
      const ia = e.target.closest('[data-sba]')?.dataset.sba;
      if (item && ia === 'hand') { Dlg.close(w); slskFind(this.query(item)); }
      if (item && ia === 'skip') { item.st = 'skip'; item.note = 'Skipped'; this.draw(w); }
      if (item && ia === 'again' && !j.running) { item.st = 'wait'; item.note = ''; this.run(); }
    });
    w.addEventListener('change', (e) => {
      const k = e.target.dataset.bo; if (!k || j.running) return;
      o[k] = e.target.checked; LS.set('slBatch', { ...LS.get('slBatch', {}), ...o }); if (k === 'missing') this.build(); this.draw(w);
    });
    return w;
  },
  label(it) { return it.kind === 'song' ? `<b>${esc(it.title)}</b><small>${esc(it.artist)}${it.album ? ` · ${esc(it.album)}` : ''}</small>` : `<b>${esc(it.album || it.from?.title || '')}${it.album ? '' : ' <span class="muted">(album not known yet)</span>'}</b><small>${esc(it.artist)} · ${it.songs.length} song${it.songs.length === 1 ? '' : 's'} in the playlist</small>`; },
  draw(w = this.job?.w) {
    const j = this.job; if (!j || !w?.isConnected) { this.badge(); return; }
    const icons = { wait: '', search: '<span class="spin-dot"></span>', got: icon('dl'), none: icon('x'), skip: '–', err: icon('x') };
    $('#sbList', w).innerHTML = j.items.length ? j.items.map((it) => `<div class="sb-i st-${it.st}" data-sbi="${esc(it.key)}"><span class="sb-ic">${icons[it.st] || ''}</span><span class="sb-t">${this.label(it)}</span><span class="sb-n">${esc(it.note || (it.st === 'wait' ? '' : ''))}</span>
      <span class="sb-acts">${it.st === 'none' || it.st === 'err' ? `<button class="bubble small" data-sba="hand" title="Search Soulseek for this yourself">Search by hand</button>${j.running ? '' : '<button class="bubble small ghost" data-sba="again">Try again</button>'}` : it.st === 'wait' && j.running ? '<button class="bubble small ghost" data-sba="skip">Skip</button>' : ''}</span></div>`).join('')
      : `<p class="muted sb-empty">${j.tracks.length ? 'You already have every song in this playlist.' : 'This playlist has no songs.'}</p>`;
    const n = (s) => j.items.filter((x) => x.st === s).length;
    const done = n('got') + n('none') + n('err') + n('skip');
    $('#sbSum', w).textContent = j.items.length ? (j.running ? `${done} of ${j.items.length} · ${n('got')} found` : done ? `${n('got')} found, ${n('none') + n('err')} not found` : `${j.items.length} ${j.opt.mode === 'song' ? 'song' : 'album'}${j.items.length === 1 ? '' : 's'} to look for`) : '';
    const go = $('#sbGo', w); go.textContent = j.running ? 'Stop' : done && done < j.items.length ? 'Carry on' : done ? 'Start again' : 'Start'; go.disabled = !j.items.length;
    const to = j.to || SlskTab.status?.dir || '';
    $('#sbTo', w).textContent = j.to ? j.to : to ? `Your download folder (${to})` : 'Your download folder';
    $$('[data-bo] button, [data-bo]', w).forEach((b) => { if (b.tagName === 'BUTTON' || b.tagName === 'INPUT') b.disabled = j.running || (b.dataset.bo === 'missing' && !j.tracks.some((t) => t.have)); });
    this.badge();
  },
  /** The playlist header shows how a batch is going while its window is closed. */
  badge() {
    const b = $('[data-spl="slsk"] .sb-badge'); if (!b || !this.job) return;
    const j = this.job, done = j.items.filter((x) => x.st !== 'wait' && x.st !== 'search').length;
    b.textContent = j.running ? ` ${done}/${j.items.length}` : '';
  },
  query(it) {
    if (it.kind === 'song') return `${slWords(firstArtist(it.artist))} ${slWords(it.title)}`.trim();
    return `${slWords(firstArtist(it.artist))} ${slWords(it.album)}`.trim();
  },
  stop() { const j = this.job; if (j) j.stop = true; },
  async run() {
    const j = this.job; if (!j || j.running) return;
    if (!SlskTab.ready()) { const st = await api('/api/slsk/status').catch(() => null); if (st) SlskTab.status = st; if (!SlskTab.ready()) return toast(SlskTab.status?.configured ? 'Soulseek is still getting ready — try again in a moment' : 'Set up Soulseek first (the Soulseek tab)'); }
    j.running = true; j.stop = false;
    for (const it of j.items) if (it.st === 'search') it.st = 'wait';
    // albums the service didn't name: looked up first
    const unknown = j.items.filter((x) => x.kind === 'album' && !x.album && x.st === 'wait');
    for (let i = 0; i < unknown.length && !j.stop; i += 25) {
      const part = unknown.slice(i, i + 25);
      part.forEach((x) => { x.note = 'Finding which album…'; }); this.draw();
      try {
        const r = await api('/api/import/album-of', { body: { tracks: part.map((x) => ({ artist: x.from.artist, title: x.from.title })) } });
        part.forEach((x, k) => { x.album = r.albums[k] || ''; x.note = ''; if (!x.album) { x.st = 'none'; x.note = 'Couldn’t tell which album this song is on'; } });
      } catch { part.forEach((x) => { x.st = 'none'; x.note = 'Couldn’t tell which album this song is on'; }); }
    }
    if (j.opt.mode === 'album') { // the same album, found through two songs
      const seen = new Map();
      for (const it of j.items) { if (!it.album) continue; const k = norm(it.artist) + '|' + norm(slWords(it.album)); if (seen.has(k)) { seen.get(k).songs.push(...it.songs); it.st = 'skip'; it.note = 'Same album as above'; } else seen.set(k, it); }
    }
    this.draw();
    const draw = () => { if (this.job === j) this.draw(); };
    const next = () => j.items.find((x) => x.st === 'wait');
    const worker = async () => { for (let it = next(); it && !j.stop; it = next()) { it.st = 'search'; it.note = 'Searching…'; draw(); await this.one(it, j).catch((e) => { it.st = 'err'; it.note = e.message; }); draw(); } };
    await worker(); // one at a time: Soulseek's server bans clients that search too fast
    j.running = false;
    for (const it of j.items) if (it.st === 'search') { it.st = 'wait'; it.note = ''; }
    draw();
    const got = j.items.filter((x) => x.st === 'got').length;
    if (!j.w?.isConnected) toast(`Soulseek: found ${got} of ${j.items.length} from “${j.name}”`);
    if (got) SlskDl.poll?.();
  },
  async one(it, j) {
    const o = j.opt;
    const q = this.query(it);
    if (q.length < 3) { it.st = 'none'; it.note = 'Not enough to search for'; return; }
    const want = it.kind === 'song' ? { kind: 'song', artist: it.artist, title: it.title, album: it.album, ms: it.ms } : { kind: 'album', artist: it.artist, album: it.album, songs: it.songs };
    const got = await SlAuto.find(want, { ...o, stop: () => j.stop });
    if (j.stop) { it.st = 'wait'; it.note = ''; return; }
    if (!got.best) { it.st = 'none'; it.note = got.why; return; }
    await api('/api/slsk/download', { body: { user: got.best.r.user, files: got.best.files.map((f) => ({ filename: f.filename, size: f.size })), to: j.to || null } });
    it.st = 'got';
    it.note = `${slQuality(got.best.r)} · ${got.best.r.user}${got.settled ? ' (best there was)' : ''}`;
  },
};

/* Finding the right thing on Soulseek without asking: a song (title, artist and length must match) or
   an album (its name and artist in the folder name, some of its songs inside), in the format and
   quality asked for (or the best there is), from whoever can send it soonest. */
const SlAuto = {
  /** One search, waited out (a quick one: a few seconds, ended by the server once enough answered). */
  async search(q, stop = () => false) {
    const { id } = await api('/api/slsk/search', { body: { q, quick: true } });
    const t0 = Date.now();
    let d = { albums: [] };
    try {
      while (Date.now() - t0 < 30000 && !stop()) {
        await new Promise((r) => setTimeout(r, 900));
        d = await api(`/api/slsk/search/${id}`);
        if (d.complete) break;
      }
    } finally { api(`/api/slsk/search/${id}`, { method: 'DELETE' }).catch(() => {}); }
    return d.albums.map((r) => Object.assign(r, slParse(r)));
  },
  fits(r, o) {
    if (o.fmt === 'flac' && r.format !== 'FLAC') return false;
    if (o.fmt === 'mp3' && r.format !== 'MP3') return false;
    if (o.qual === '320' && !(r.lossless || r.bitrate >= 300)) return false;
    if (o.qual === 'lossless' && !r.lossless) return false;
    if (o.qual === 'hires' && slTier(r) < 4) return false;
    return true;
  },
  /** How soon it would arrive: a free slot, speed and a short queue. */
  speedScore(r) { return (r.free_slot ? 30 : 0) + Math.min(14, r.speed / 300000) - Math.min(20, r.queue / 2) + (r.buddy ? 10 : 0); },
  query(w) { return `${slWords(firstArtist(w.artist))} ${slWords(w.kind === 'song' ? w.title : w.album)}`.trim(); },
  /** Score every candidate in some results. */
  rank(found, w, o = {}) {
    const artistT = norm(slWords(firstArtist(w.artist))).split(' ').filter(Boolean);
    const has = (hay, toks) => toks.length ? toks.filter((t) => hay.includes(t)).length / toks.length : 1;
    const skip = o.exclude || new Set();
    const picks = [];
    if (w.kind === 'song') {
      const titleT = norm(slWords(w.title)).split(' ').filter(Boolean);
      for (const r of found) {
        if (skip.has(r.user)) continue;
        const dirHay = norm(r.dir);
        for (const f of r.files) {
          const name = norm(f.name.replace(/\.[^.]+$/, '').replace(/^\d+[\s.\-_]+/, ''));
          if (has(name, titleT) < 1) continue;
          if (w.ms && f.length && Math.abs(f.length - w.ms / 1000) > 12) continue;
          if (/\b(instrumental|karaoke|acapella|a cappella|remix|live)\b/i.test(f.name) && !/\b(instrumental|karaoke|acapella|remix|live)\b/i.test(w.title)) continue;
          const am = has(dirHay + ' ' + name, artistT);
          if (am < 0.5) continue;
          const extra = name.split(' ').length - titleT.length;
          picks.push({ r, files: [f], score: am * 20 - Math.max(0, extra) * 2 + this.speedScore(r) + (o.fast && /mp3/i.test(f.ext || f.name) ? 15 : 0), tier: slTier({ ...r, ...f, lossless: r.lossless }) });
        }
      }
    } else {
      const albumT = norm(slWords(w.album)).split(' ').filter(Boolean);
      const songs = w.songs || [];
      for (const r of found) {
        if (skip.has(r.user)) continue;
        const hay = norm(r.dir);
        if (has(hay, albumT) < 1 || has(hay, artistT) < 0.5) continue;
        const songsIn = songs.filter((x) => { const st = norm(slWords(x)).split(' ').filter(Boolean); return r.files.some((f) => has(norm(f.name), st) === 1); }).length;
        if (songs.length && !songsIn) continue;
        if (w.minTracks && r.tracks < w.minTracks) continue;
        picks.push({ r, files: r.files, score: songsIn * 6 + Math.min(20, r.tracks) + this.speedScore(r), tier: slTier(r) });
      }
    }
    return picks;
  },
  choose(picks, o) {
    let pool = picks.filter((p) => this.fits(p.r, o));
    let settled = false;
    if (!pool.length && o.settle !== false && picks.length) { pool = picks; settled = true; }
    if (!pool.length) return { best: null, settled };
    const anyQ = (o.qual || 'any') === 'any' && (o.fmt || 'any') === 'any';
    if (o.fast) pool.sort((a, b) => b.score - a.score);
    else if (anyQ) pool.sort((a, b) => b.score + b.tier * 3 - (a.score + a.tier * 3));
    else pool.sort((a, b) => b.tier - a.tier || b.score - a.score);
    return { best: pool[0], settled, pool };
  },
  /** Search and pick. → { best: {r, files}, settled, why, pool } */
  async find(w, o = {}) {
    const stop = o.stop || (() => false);
    let found = await this.search(this.query(w), stop);
    if (!found.length && w.kind === 'song' && w.album) found = await this.search(`${slWords(firstArtist(w.artist))} ${slWords(w.album)}`, stop);
    const picks = this.rank(found, w, o);
    const c = this.choose(picks, o);
    if (!c.best) c.why = picks.length ? 'Only in other formats' : found.length ? 'No copy that matches' : 'Nobody has it right now';
    return c;
  },
};

/** A link pasted into the Soulseek search: what it points at, as words to search for. */
// =====================================================================
// ALBUM REPAIRS — the same song twice (two copies of one album mixed together), or songs missing
// =====================================================================
/* Completing an album you have: the songs it's missing (from its tracklist online, or the list you
   give) are fetched from the stream, three at a time, straight into the album's own folder, tagged
   with its name, number and album artist — so it's one album again, not two. */
const Fill = {
  busy: new Set(),
  folder(a) { const t = a.tracks.map((id) => S.tracks[id]).find((x) => x?.path); return t ? t.path.replace(/[\\/][^\\/]*$/, '') : ''; },
  missing(a, list) {
    const free = new Set(a.tracks.map((id) => S.tracks[id]).filter(Boolean));
    return list.filter((t) => {
      const hit = [...free].find((x) => sameSong(x.title, t.title)) || [...free].find((x) => t.no && x.track === t.no && (x.disc || 1) === (t.disc || 1) && t.ms && Math.abs((x.duration || 0) - t.ms / 1000) < 3);
      if (hit) { free.delete(hit); return false; }
      return true;
    });
  },
  async album(a, list) {
    if (!a || a.remote || this.busy.has(a.id)) return;
    if (!list) {
      list = (await Missing.list(a)).tracks || [];
    }
    const miss = this.missing(a, list), dir = this.folder(a);
    // tagged the way the album's own songs are, so they group with them (album artist only if they have one)
    const aa = a.tracks.map((id) => S.tracks[id]?.album_artist).find((x) => x) || '';
    if (!miss.length || !dir || miss.length > Math.max(8, a.tracks.length * 2)) return;
    this.busy.add(a.id);
    const job = { id: 'fill:' + a.id, title: a.title, artist: a.artist, n: miss.length, done: 0, failed: 0 };
    Fill.jobs.set(job.id, job); SlskDl.render();
    let i = 0;
    const one = async () => {
      while (i < miss.length) {
        const t = miss[i++];
        try {
          const p = await api('/api/web/play', { body: { artist: t.artist || a.artist, title: t.title, ms: t.ms || 0, src: t.src || '', id: t.id || '', url: t.url || '' } });
          await api('/api/web/keep', { body: { key: p.key, artist: t.artist || a.artist, title: t.title, album: a.title, album_artist: aa, track: t.no || 0, dir } });
          job.done++;
        } catch { job.failed++; }
        SlskDl.render();
      }
    };
    await Promise.all([one(), one(), one()]);
    this.busy.delete(a.id); Fill.jobs.delete(job.id);
    Hist.add(job.failed ? 'fail' : 'dl', `${a.title}: ${job.done} missing song${job.done === 1 ? '' : 's'} added`, job.failed ? `${job.failed} couldn’t be found` : a.artist, a.id);
    Get.rescan(); SlskDl.render();
  },
  jobs: new Map(),
  rowsHtml() { return [...this.jobs.values()].map((j) => Downloads.row({ id: j.id, x: 'data-none', icon: 'dl', title: j.title, sub: `${esc(j.artist)} · completing the album`, pct: ((j.done + j.failed) / j.n) * 100, state: 'active', what: `${j.done} of ${j.n}` })).join(''); },
};
const Repair = {
  /* "Issue resolved": you know this album is right as it is — no more Fix conflict, Find missing or
     faded songs it's supposedly missing (kept by artist and title, so it outlasts a rescan). */
  okKey(a) { return norm(`${a.album_artist || a.artist}|${a.title}`); },
  ok(a) { return !!a && LS.get('tagOk', []).includes(this.okKey(a)); },
  resolved(a) {
    LS.set('tagOk', [...new Set([...LS.get('tagOk', []), this.okKey(a)])]);
    if (Stage.open && Stage.album === a) { $$('.tl-row.missing', Stage.info).forEach((r) => r.remove()); $$('[data-act="fixdup"], [data-act="findmiss"], [data-act="tagok"]', Stage.info).forEach((b) => b.remove()); }
  },
  key(t) { return `${t.disc || 1}|${recWords(t.title || '').join(' ')}`; },
  /** Groups of tracks that are the same recording on the same disc. (v30) A different version (salsa,
      remix, live, acoustic…) isn't a copy, nor is a song of a clearly different length. */
  dupes(a) {
    if (!a || a.remote) return [];
    const by = new Map();
    for (const id of a.tracks) { const t = S.tracks[id]; if (!t) continue; const k = this.key(t); if (k.endsWith('|')) continue; by.set(k, [...(by.get(k) || []), t]); }
    return [...by.values()].flatMap(splitByLength);
  },
  /** The better copy: lossless, then the higher bitrate, then the bigger file. */
  score(t) { const ll = /flac|alac|wav|aiff|ape|wv/i.test(t.format || '') ? 1 : 0; return ll * 1e7 + (t.bit_depth || 0) * 1e5 + (t.bitrate || 0) * 10 + (t.size || 0) / 1e7; },
  /** Looks like songs are missing: gaps in the numbering, fewer songs than the tags say, or the
      catalogue's tracklist (when it's been fetched) has more. */
  gappy(a) {
    if (!a || a.remote || !a.tracks.length) return false;
    const ts = a.tracks.map((id) => S.tracks[id]).filter(Boolean);
    const m = Missing.data.get(a.id);
    if (m?.tracks?.length) { const have = new Set(ts.map((t) => norm(slWords(t.title)))); return m.tracks.some((t) => !have.has(norm(slWords(t.title)))); }
    const tot = Math.max(0, ...ts.map((t) => t.track_total || 0)), nos = ts.map((t) => t.track || 0).filter(Boolean);
    const discs = new Set(ts.map((t) => t.disc || 1)).size;
    if (tot && discs === 1 && new Set(nos).size < tot) return true;
    if (discs === 1 && nos.length && Math.max(...nos) > new Set(nos).size) return true;
    return ts.length <= 2 && Math.max(0, ...nos) > 1;
  },
  conflict(a) {
    const groups = this.dupes(a);
    // the songs the album is missing come too (from the stream, into the album's folder)
    Fill.album(a);
    if (!groups.length) return;
    this.resolve(groups, 'Fix conflict', `${groups.length} song${groups.length === 1 ? '' : 's'} on “${esc(a.title)}” ${groups.length === 1 ? 'is' : 'are'} here twice.`, a);
  },
  /** Pick one copy of each doubled song; the others leave the library (or the disk). */
  resolve(groups, head, note, a) {
    const many = !a;
    const keep = new Map(groups.map((g, gi) => [gi, g.slice().sort((x, y) => this.score(y) - this.score(x))[0].id]));
    const info = (t) => [many ? `<i>${esc(t.album || '')}</i>` : '', (t.format || '').toUpperCase(), t.bitrate ? `${t.bitrate} kbps` : '', t.size ? fmtSize(t.size) : '', t.duration ? fmt(t.duration) : ''].filter(Boolean).join(' · ');
    const draw = () => groups.map((g, gi) => `<div class="fx-g"><b>${esc(g[0].title)}</b>${g.map((t) => `<label class="fx-row${keep.get(gi) === t.id ? ' on' : ''}"><input type="radio" name="fx${gi}" value="${t.id}" ${keep.get(gi) === t.id ? 'checked' : ''}><span>${esc(info(t))}<small>${esc(baseName(t.path) || '')}</small></span>${keep.get(gi) === t.id ? '<em>Keep</em>' : ''}</label>`).join('')}</div>`).join('');
    const w = Dlg.open(`${Dlg.head(head)}<div class="fx"><p class="muted">${note}</p><div class="fx-list">${draw()}</div>
      <div class="ask-btns"><button class="bubble" data-fx="lib">Remove the others from the library</button><button class="bubble danger" data-fx="disk">Delete the others</button></div></div>`, { label: head, width: 560 });
    w.addEventListener('change', (e) => { const r = e.target.closest('input[type=radio]'); if (!r) return; keep.set(+r.name.slice(2), r.value); $('.fx-list', w).innerHTML = draw(); });
    w.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-fx]'); if (!b) return;
      const drop = groups.flatMap((g, gi) => g.filter((t) => t.id !== keep.get(gi)).map((t) => t.id));
      Dlg.close(w);
      if (b.dataset.fx === 'lib') {
        LS.set('removedTracks', [...new Set([...LS.get('removedTracks', []), ...drop])]);
        await loadLibrary(); renderSide(); renderMain(); if (a && Stage.open && Stage.album?.id === a.id) Stage.show(S.albumById.get(a.id) || a);
        Hist.add('tag', a ? `Fixed doubled songs on ${a.title}` : 'Removed doubled songs', `${drop.length} removed from the library`, a?.id);
      } else {
        try { const r = await api('/api/delete', { body: { ids: drop } }); toast(`${r.count} file${r.count === 1 ? '' : 's'} moved to the Recycle Bin`); Hist.add('del', a ? `Fixed doubled songs on ${a.title}` : 'Deleted doubled songs', `${r.count} deleted`, a.id); pollScan(); }
        catch (er) { toast.err(er.message); }
      }
    });
  },
  async missing(a) {
    const w = Dlg.open(`${Dlg.head('Missing songs')}<div class="fx">${Skel.list(6)}</div>`, { label: 'Missing songs', width: 520 });
    const d = await Missing.list(a);
    const miss = d.tracks?.length ? Fill.missing(a, d.tracks) : [];
    const box = $('.fx', w); if (!box) return;
    // (v30) no tracklist online: the gaps in your own numbering, and the album on Soulseek
    const gaps = d.tracks?.length ? [] : compareTracks(a, null).filter((r) => r.st === 'miss').map((r) => r.rel.no);
    if (!d.tracks?.length) { box.innerHTML = `<p class="muted">${gaps.length ? `Song${gaps.length === 1 ? '' : 's'} ${gaps.slice(0, 30).join(', ')}${gaps.length > 30 ? '…' : ''} ${gaps.length === 1 ? 'isn’t' : 'aren’t'} here. The tracklist isn’t on MusicBrainz, iTunes or Deezer.` : 'The tracklist isn’t on MusicBrainz, iTunes or Deezer.'}</p><div class="ask-btns"><button class="bubble pink" data-mx="slsk">Find the album on Soulseek</button></div>`; }
    else if (!miss.length) { box.innerHTML = `<p class="muted">Nothing’s missing — all ${d.tracks.length} songs are here.</p>`; }
    else box.innerHTML = `<div class="art-list fx-miss">${miss.map((t, i) => `<div class="art-row remote" data-mi="${i}"><span class="n">${t.no || ''}</span><span class="thumb"></span><span class="tt2"><b>${esc(t.title)}</b><small>${esc(t.artist || a.artist)}</small></span><span class="al"></span><span class="where"></span><span class="d">${t.ms ? fmt(t.ms / 1000) : ''}</span></div>`).join('')}</div>
      <div class="ask-btns"><button class="bubble" data-mx="play">${icon('play')} Play them</button><button class="bubble" data-mx="slsk">Find the album on Soulseek</button><button class="bubble pink" data-mx="get">${icon('dl')} Download ${miss.length === 1 ? 'it' : `all ${miss.length}`}</button></div>`;
    const song = (t) => ({ artist: t.artist || a.artist, title: t.title, album: a.title, ms: t.ms, image: coverUrl(a, true) });
    box.onclick = (e) => {
      const r = e.target.closest('[data-mi]'); if (r) return Stream.play(miss.map(song), +r.dataset.mi);
      const x = e.target.closest('[data-mx]')?.dataset.mx; if (!x) return;
      if (x === 'play') Stream.play(miss.map(song), 0);
      if (x === 'slsk') { Dlg.close(w); slskFind(`${slWords(firstArtist(a.artist))} ${slWords(a.title)}`); }
      if (x === 'get') { Dlg.close(w); Fill.album(a, d.tracks); }
    };
  },
};

