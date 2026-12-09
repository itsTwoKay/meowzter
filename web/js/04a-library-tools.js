// =====================================================================
// LIBRARY TOOLS — new releases, the year in review, tidying up, identifying by sound, taste match,
// the Ctrl+K palette and updates
// =====================================================================
/* ---------------------------------------------------------------- v26 views */

/** New albums, EPs and singles from the artists in your library (checked once a day). */
const Releases = {
  data: null, fresh: 0, busy: false,
  artists() {
    const n = new Map();
    for (const a of S.albums) if (!a.remote) { const k = firstArtist(a.artist || ''); if (k && !/various/i.test(k)) n.set(k, (n.get(k) || 0) + a.tracks.length); }
    return [...n.entries()].sort((a, b) => b[1] - a[1]).slice(0, 400).map((x) => x[0]);
  },
  async load(force) {
    const day = new Date().toISOString().slice(0, 10);
    if (!force && this.data && this.day === day) return this.data;
    if (this.busy) return this.data; this.busy = true;
    try {
      const d = await api(`/api/releases?days=90&artists=${encodeURIComponent(this.artists().join('|'))}`);
      // only what isn't in your library already
      d.albums = (d.albums || []).filter((x) => !Have.album(x.artist, x.title));
      this.data = d; this.day = day;
      const seen = new Set(LS.get('relSeen', []));
      const fresh = d.albums.filter((x) => !seen.has(String(x.id)));
      if (fresh.length && LS.get('relSeen', null) != null) for (const x of fresh.slice(0, 5)) Hist.add('dl', `New: ${x.title}`, `${x.artist} · ${x.date}`);
      this.fresh = fresh.length;
      if (LS.get('relSeen', null) == null) { LS.set('relSeen', d.albums.map((x) => String(x.id))); this.fresh = 0; }
      renderSide();
    } catch { /* offline */ } finally { this.busy = false; }
    return this.data;
  },
  async render(main) {
    main.innerHTML = headerHtml('New releases', '') + Skel.list(6);
    const d = await this.load(); if (S.source.kind !== 'releases') return;
    LS.set('relSeen', [...new Set([...LS.get('relSeen', []), ...(d?.albums || []).map((x) => String(x.id))])]); this.fresh = 0; renderSide();
    const list = d?.albums || [];
    main.innerHTML = headerHtml('New releases', `${list.length ? `From the last three months, by artists in your library` : ''}`) + (list.length
      ? `<div class="rel-grid">${list.map((x, i) => `<button class="rel-card" data-rel="${i}"><img src="${esc(proxImg(x.cover_big || x.cover))}" alt="" loading="lazy"><b>${esc(x.title)}</b><span>${esc(x.artist)}</span><span class="muted">${esc(x.date || '')}${x.type && x.type !== 'album' ? ` · ${esc(x.type)}` : ''}</span></button>`).join('')}</div>`
      : `<p class="muted">Nothing new from the artists in your library lately.</p>`);
    main.onclick = (e) => { const c = e.target.closest('[data-rel]'); if (!c) return; const x = list[+c.dataset.rel]; WebPl.stage({ id: x.id, title: x.title, artist: x.artist, cover: x.cover_big || x.cover }); };
    main.oncontextmenu = null;
  },
};
function proxImg(u) { return u ? `/api/spotify/img?u=${encodeURIComponent(u)}` : ''; }

/** The year in review, from the play log. */
const YearView = {
  async render(main) {
    const year = +(S.source.id || new Date().getFullYear());
    main.innerHTML = headerHtml(`Your ${year || 'all time'}`, '') + Skel.list(4);
    const d = await api(`/api/plays/stats?year=${year}&tz=${-new Date().getTimezoneOffset()}`).catch(() => null);
    if (S.source.kind !== 'year' || !d) return;
    const years = [...new Set([new Date().getFullYear(), ...(d.years || [])])].sort((a, b) => b - a);
    const chips = `<div class="yr-chips">${years.map((y) => `<button class="chip" data-yr="${y}" aria-pressed="${y === year}">${y}</button>`).join('')}<button class="chip" data-yr="0" aria-pressed="${!year}">All time</button>${d.plays ? `<span class="yr-gap"></span><button class="bubble small pink" data-yrshare>Share your year…</button>` : ''}</div>`;
    if (!d.plays) { main.innerHTML = headerHtml(`Your ${year || 'music'}`, '') + chips + `<p class="muted">Nothing played yet${year ? ` in ${year}` : ''}. Songs count once they've played half-way.</p>`; this.wire(main, d); return; }
    const big = (n, l) => `<div class="yr-big"><b>${Number(n).toLocaleString()}</b><span>${l}</span></div>`;
    const maxM = Math.max(1, ...d.months), maxH = Math.max(1, ...d.hours);
    const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const peakH = d.hours.indexOf(Math.max(...d.hours));
    main.innerHTML = headerHtml(`Your ${year || 'music, all time'}`, '') + chips + `
      <div class="yr-row">${big(d.minutes, 'minutes')}${big(d.plays, 'plays')}${big(d.days, 'days with music')}${big(d.streak.days, 'days in a row, at most')}</div>
      <div class="yr-cols">
        <section><h3>Top songs</h3><ol class="yr-list">${d.songs.slice(0, 10).map((x, i) => `<li data-yrsong="${i}"><b>${esc(x.title)}</b><span>${esc(x.artist)}</span><em>${x.plays}</em></li>`).join('')}</ol></section>
        <section><h3>Top artists</h3><ol class="yr-list">${d.artists.slice(0, 10).map((x) => `<li><a class="ar-link" data-artist="${esc(x.artist)}">${esc(x.artist)}</a><em>${x.minutes} min</em></li>`).join('')}</ol></section>
        <section><h3>Top albums</h3><ol class="yr-list">${d.albums.slice(0, 10).map((x, i) => `<li data-yralb="${i}"><b>${esc(x.album)}</b><span>${esc(x.artist)}</span><em>${x.plays}</em></li>`).join('')}</ol></section>
      </div>
      <section class="yr-chart"><h3>Minutes by month</h3><div class="yr-bars">${d.months.map((m, i) => `<div class="yr-bar"><i style="height:${(m / maxM) * 100}%"></i><span>${MON[i]}</span></div>`).join('')}</div></section>
      <section class="yr-chart"><h3>When you listen <span class="muted">· most around ${peakH}:00</span></h3><div class="yr-bars hours">${d.hours.map((h, i) => `<div class="yr-bar"><i style="height:${(h / maxH) * 100}%"></i><span>${i % 6 ? '' : i}</span></div>`).join('')}</div></section>`;
    this.wire(main, d);
  },
  wire(main, d) {
    main.oncontextmenu = null;
    main.onclick = (e) => {
      if (e.target.closest('[data-yrshare]')) return YearCard.open(d, +(S.source.id || new Date().getFullYear()));
      const y = e.target.closest('[data-yr]'); if (y) return Tabs.go({ source: { kind: 'year', id: y.dataset.yr }, view: 'songs' });
      const ar = e.target.closest('[data-artist]'); if (ar) return ArtistPage.open(ar.dataset.artist);
      const sg = e.target.closest('[data-yrsong]'); if (sg) { const ts = d.songs.slice(0, 10).map((x) => { const id = Have.song({ artist: x.artist, title: x.title }); return id || Stream.track({ artist: x.artist, title: x.title }); }); return P.playList(ts, +sg.dataset.yrsong); }
      const al = e.target.closest('[data-yralb]'); if (al) { const x = d.albums[+al.dataset.yralb]; const mine = Have.album(x.artist, x.album); return mine ? Stage.show(mine) : WebPl.stage({ title: x.album, artist: x.artist }); }
    };
  },
};

/** Tidying the library: songs you have twice (anywhere), albums worth a better copy, songs with no tags. */
const Tidy = {
  dupes() {
    const by = new Map();
    for (const t of Object.values(S.tracks)) {
      if (!t || t.lazy || t.live || !t.path) continue;
      const k = norm(firstArtist(t.artist || '')) + '|' + recWords(t.title || '').join(' ');
      if (k.endsWith('|')) continue;
      by.set(k, [...(by.get(k) || []), t]);
    }
    const out = [];
    for (const g of by.values()) {
      if (g.length < 2) continue;
      out.push(...splitByLength(g));
    }
    return out;
  },
  lossy(a) { const ts = a.tracks.map((id) => S.tracks[id]).filter(Boolean); if (!ts.length || ts.some((t) => /flac|alac|wav|aiff|ape|wv/i.test(t.format || ''))) return 0; const br = ts.reduce((s, t) => s + (t.bitrate || 0), 0) / ts.length; return br && br < 256 ? Math.round(br) : 0; },
  upgrades() { return S.albums.filter((a) => !a.remote && this.lossy(a)).sort((a, b) => this.lossy(a) - this.lossy(b)); },
  untagged() { return Object.values(S.tracks).filter((t) => t && !t.lazy && !t.live && t.path && (!t.artist || /^unknown/i.test(t.artist) || !t.album || /^track\s*\d+$/i.test(t.title || ''))); },
  /* (v29) Album by album: every album with something to fix, one at a time, with arrows (and ← →) to
     go from one to the next, like the Auto-Tagger. Each shows what's wrong with it and a button for
     each fix; "Looks right" marks it as fine (it isn't shown again) and moves on. */
  walk: null,
  context() {
    const cross = new Map(), untagged = new Map();
    for (const g of this.dupes()) { if (new Set(g.map((t) => t.album_id)).size < 2) continue; for (const t of g) cross.set(t.album_id, [...(cross.get(t.album_id) || []), g]); }
    for (const t of this.untagged()) untagged.set(t.album_id, [...(untagged.get(t.album_id) || []), t.id]);
    this.ctx = { cross, untagged };
  },
  issues(a) {
    const out = [], c = this.ctx || (this.context(), this.ctx), pl = (n, one, many) => `${n} song${n === 1 ? one : many}`;
    const d = Repair.dupes(a); if (d.length) out.push({ k: 'dup', t: `${pl(d.length, ' is', 's are')} on it twice`, b: 'Keep the best copy' });
    const x = c.cross.get(a.id); if (x?.length) out.push({ k: 'cross', t: `${pl(x.length, ' is', 's are')} on other albums too`, b: 'Choose which to keep' });
    if (Repair.gappy(a)) out.push({ k: 'gap', t: 'Songs look to be missing', b: 'Find missing' });
    const kb = this.lossy(a); if (kb) out.push({ k: 'lossy', t: `MP3s at ${kb} kbps`, b: 'Find FLAC' });
    const u = c.untagged.get(a.id); if (u?.length) out.push({ k: 'untagged', t: `${pl(u.length, '', 's')} without proper tags`, b: 'Recognise by sound' });
    if (!a.has_art) out.push({ k: 'art', t: 'No cover', b: 'Find artwork' });
    return out;
  },
  todo() { this.context(); return S.albums.filter((a) => !a.remote && !a.off && !Repair.ok(a) && this.issues(a).length).map((a) => a.id); },
  start() { this.walk = { ids: this.todo(), i: 0 }; renderMain(true); },
  go(d) { const w = this.walk; if (!w) return; const i = clamp(w.i + d, 0, w.ids.length - 1); if (i === w.i) return; w.i = i; this.renderWalk($('#main'), d); },
  renderWalk(main, dir = 0) {
    const w = this.walk;
    w.ids = w.ids.filter((id) => S.albumById.has(id));
    if (!w.ids.length) {
      main.innerHTML = headerHtml('Tidy up', '') + `<div class="tw"><p class="muted">Nothing left to tidy.</p><button class="bubble" data-tw="done">Back</button></div>`;
      main.onclick = (e) => { if (e.target.closest('[data-tw="done"]')) { this.walk = null; renderMain(true); } };
      return;
    }
    w.i = clamp(w.i, 0, w.ids.length - 1);
    this.context();
    const a = S.albumById.get(w.ids[w.i]), iss = this.issues(a);
    main.innerHTML = headerHtml('Tidy up', '') + `<div class="tw">
      <div class="tw-nav"><button class="icon-btn" data-tw="prev" aria-label="Previous album" ${w.i ? '' : 'disabled'}>${icon('left')}</button>
        <span class="tw-count"><b>${w.i + 1}</b> of ${w.ids.length}</span>
        <button class="icon-btn" data-tw="next" aria-label="Next album" ${w.i < w.ids.length - 1 ? '' : 'disabled'}>${icon('right')}</button>
        <span class="spacer"></span><button class="bubble ghost" data-tw="done">Back to Tidy up</button></div>
      <div class="tw-card" style="--dir:${dir}">
        <div class="tw-art" style="--art:${esc(artCss(a, 'large'))}"></div>
        <div class="tw-info">
          <h2>${esc(a.title)}</h2>
          <p class="muted">${artistLinks(a.artist)}${a.year ? ' · ' + a.year : ''} · ${a.tracks.length} song${a.tracks.length === 1 ? '' : 's'}${a.format ? ' · ' + esc(a.format) : ''}</p>
          <div class="tw-issues">${iss.length ? iss.map((x) => `<div class="tw-issue"><span>${esc(x.t)}</span><button class="bubble" data-twfix="${x.k}">${esc(x.b)}</button></div>`).join('') : '<p class="muted">Nothing left to fix on this one.</p>'}</div>
          <div class="tw-actions"><button class="bubble" data-tw="tags">${icon('tag')} Edit tags</button><button class="bubble" data-tw="autotag">Auto-tag</button><button class="bubble" data-tw="open">Open</button><button class="bubble pink" data-tw="ok">${icon('check')} Looks right</button></div>
        </div>
      </div>
      <div class="tw-cmp" id="twCmp"><div class="tw-chead"><span>#</span><span>On the release</span><span></span><span>#</span><span>Yours</span><span></span><span></span></div>${Skel.rows(Math.min(8, a.tracks.length + 1))}</div></div>`;
    this.compare(a);
    main.onclick = (e) => {
      const b = e.target.closest('[data-tw]'), f = e.target.closest('[data-twfix]');
      if (b) {
        const k = b.dataset.tw;
        if (k === 'prev') return this.go(-1);
        if (k === 'next') return this.go(1);
        if (k === 'done') { this.walk = null; return renderMain(true); }
        if (k === 'tags') return TagStudio.open(a.id);
        if (k === 'autotag') return AutoTagger.launch(a.tracks);
        if (k === 'open') return Stage.show(a);
        if (k === 'ok') { Repair.resolved(a); w.ids.splice(w.i, 1); return this.renderWalk(main, 1); }
      }
      if (f) {
        const k = f.dataset.twfix;
        if (k === 'dup') return Repair.conflict(a);
        if (k === 'cross') return Repair.resolve(this.ctx.cross.get(a.id) || [], 'Songs you have twice', 'Keep one copy of each — the best is picked for you.', null);
        if (k === 'gap') return Repair.missing(a);
        if (k === 'lossy') { f.textContent = 'Looking…'; f.disabled = true; return QuickGet.start({ kind: 'album', artist: firstArtist(a.artist), album: a.title }, { play: false, prefs: { fmt: 'flac', qual: 'any' } }); }
        if (k === 'untagged') return Identify.open(this.ctx.untagged.get(a.id) || []);
        if (k === 'art') return ArtFinder.launch(a.tracks);
      }
    };
  },
  /** (v30) Your songs beside the release's, like the Auto-Tagger: what's missing, there twice, in the
      wrong place or not on the release at all. */
  async compare(a) {
    const d = await Missing.list(a);
    const box = $('#twCmp'); if (!box || this.walk?.ids[this.walk.i] !== a.id) return;
    const rows = compareTracks(a, d.tracks), rel = !!d.tracks?.length;
    const n = (k) => rows.filter((r) => r.st === k).length;
    const LAB = { miss: 'Missing', twice: 'Twice', order: rel ? 'Out of place' : 'No number', extra: 'Not on the release', ok: '' };
    const sum = [['miss', 'missing'], ['twice', 'there twice'], ['order', rel ? 'out of place' : 'without a number'], ['extra', 'not on the release']].filter(([k]) => n(k)).map(([k, w]) => `<span class="tw-s ${k}">${n(k)} ${w}</span>`).join('');
    const cell = (t) => t ? `<span class="n">${t.disc > 1 ? t.disc + '-' : ''}${t.track || ''}</span><span class="tt" title="${esc(baseName(t.path || ''))}">${esc(t.title)}</span><span class="d">${fmt(t.duration)}</span>` : '<span></span><span></span><span></span>';
    box.innerHTML = `<p class="tw-sum">${rel ? `Compared with ${esc(d.title || a.title)}${d.year ? ` (${esc(String(d.year))})` : ''}, ${d.tracks.length} songs` : 'No tracklist online: by your song numbers'}${sum ? ' · ' + sum : ' · everything lines up'}</p>
      <div class="tw-chead"><span>#</span><span>On the release</span><span></span><span>#</span><span>Yours</span><span></span><span></span></div>
      ${rows.map((r) => (r.mine.length ? r.mine : [null]).map((t, j) => `<div class="tw-cr ${r.st}${j ? ' more' : ''}">
        <span class="n">${r.rel && !j ? `${(r.rel.disc || 1) > 1 ? r.rel.disc + '-' : ''}${r.rel.no || ''}` : ''}</span><span class="tt">${r.rel && !j ? esc(r.rel.title || '') : ''}</span><span class="d">${r.rel?.ms && !j ? fmt(r.rel.ms / 1000) : ''}</span>
        ${cell(t)}<span class="st">${LAB[r.st]}</span></div>`).join('')).join('')}`;
    box.classList.add('fade-in');
  },
  render(main) {
    // a library reload (after a fix) redraws the album you're on with what's still left on it
    if (this.walk) return this.renderWalk(main);
    const d = this.dupes(), u = this.upgrades(), n = this.untagged(), todo = this.todo();
    main.innerHTML = headerHtml('Tidy up', '') + `<div class="tidy">
      <section><h3>Album by album</h3><p class="muted">${todo.length ? `${todo.length} album${todo.length === 1 ? '' : 's'} to look at, one at a time` : 'Nothing to fix'}</p>${todo.length ? '<button class="bubble pink" data-tidy="walk">Start</button>' : ''}</section>
      <section><h3>Songs you have twice</h3><p class="muted">${d.length ? `${d.length} song${d.length === 1 ? '' : 's'} in your library more than once (on different albums too)` : 'None'}</p>${d.length ? '<button class="bubble" data-tidy="dupes">Choose which to keep…</button>' : ''}</section>
      <section><h3>Better copies</h3><p class="muted">${u.length ? `${u.length} album${u.length === 1 ? ' is' : 's are'} only here as MP3s under 256 kbps` : 'Every album is lossless or a good MP3'}</p>
        ${u.length ? `<div class="tidy-list">${u.slice(0, 60).map((a) => `<div class="tidy-row"><span><b>${esc(a.title)}</b> <span class="muted">${esc(a.artist)} · ${this.lossy(a)} kbps</span></span><button class="linkish" data-tidyup="${esc(a.id)}">Find FLAC</button></div>`).join('')}</div>` : ''}</section>
      <section><h3>Songs without proper tags</h3><p class="muted">${n.length ? `${n.length} song${n.length === 1 ? '' : 's'} with no artist, album or real title — they can be recognised by how they sound` : 'None'}</p>${n.length ? '<button class="bubble" data-tidy="identify">Identify by sound…</button>' : ''}</section>
    </div>`;
    main.oncontextmenu = null;
    main.onclick = (e) => {
      const b = e.target.closest('[data-tidy]');
      if (b?.dataset.tidy === 'walk') return this.start();
      if (b?.dataset.tidy === 'dupes') return Repair.resolve(this.dupes(), 'Songs you have twice', 'Keep one copy of each — the best is picked for you.', null);
      if (b?.dataset.tidy === 'identify') return Identify.open(this.untagged().map((t) => t.id));
      const up = e.target.closest('[data-tidyup]'); if (up) { const a = S.albumById.get(up.dataset.tidyup); if (a) { up.textContent = 'Looking…'; QuickGet.start({ kind: 'album', artist: firstArtist(a.artist), album: a.title }, { play: false, prefs: { fmt: 'flac', qual: 'any' } }); } }
    };
  },
};

/** Identify songs by their sound (AcoustID), then write what was found into their tags. */
const Identify = {
  async open(ids) {
    ids = ids.slice(0, 100);
    const w = Dlg.open(`${Dlg.head('Identify by sound')}<div class="fx" id="idBody"><p class="muted"><span class="spin-dot"></span> Listening to ${ids.length} song${ids.length === 1 ? '' : 's'}…</p></div>`, { label: 'Identify by sound', width: 620 });
    const body = $('#idBody', w);
    let d;
    try { d = await api('/api/identify', { body: { ids } }); }
    catch (e) {
      if (/needs-key/.test(e.message)) {
        body.innerHTML = `<p>AcoustID needs a key for each app (free, at acoustid.org/new-application).</p><form class="imp-row" id="idKey"><input class="field" id="idKeyIn" placeholder="AcoustID API key" autocomplete="off" spellcheck="false"><button class="bubble">Save and identify</button></form>`;
        $('#idKey', w).onsubmit = async (ev) => { ev.preventDefault(); await api('/api/identify/key', { body: { key: $('#idKeyIn', w).value } }); Dlg.close(w); this.open(ids); };
        return;
      }
      body.innerHTML = `<p class="muted">${esc(e.message)}</p>`; return;
    }
    const found = d.results.filter((r) => !r.error);
    body.innerHTML = `<p class="muted">${found.length} of ${d.results.length} recognised.</p><div class="fx-list">${d.results.map((r, i) => { const t = S.tracks[r.id]; return `<label class="fx-row${r.error ? ' off' : ' on'}"><input type="checkbox" data-idr="${i}" ${r.error ? 'disabled' : 'checked'}><span><span class="muted">${esc(baseName(t?.path || ''))}</span><br>${r.error ? esc(r.error) : `<b>${esc(r.title)}</b> — ${esc(r.artist)}${r.album ? ` · <i>${esc(r.album)}</i>` : ''}`}</span></label>`; }).join('')}</div>
      <div class="ask-btns"><button class="bubble" data-idgo ${found.length ? '' : 'disabled'}>Write these tags</button></div>`;
    w.addEventListener('click', async (e) => {
      if (!e.target.closest('[data-idgo]')) return;
      const edits = $$('[data-idr]:checked', w).map((c) => d.results[+c.dataset.idr]).map((r) => ({ id: r.id, edit: { title: r.title, artist: r.artist, album_artist: r.artist.split(', ')[0], ...(r.album ? { album: r.album } : {}) } }));
      Dlg.close(w);
      await api('/api/tags', { method: 'PUT', body: { edits, embed_art: false } }).catch((er) => toast.err(er.message));
      Jobs.expect = true; Jobs.watch();
    });
  },
};

/** How alike two shelves are: artists in common, weighted by how much of each you both have. */
const Taste = {
  of(d) {
    const mine = new Map(), theirs = new Map();
    for (const a of S.albums) if (!a.remote) { const k = norm(firstArtist(a.artist || '')); if (k) mine.set(k, (mine.get(k) || 0) + a.tracks.length); }
    for (const a of d.albums || []) { const k = norm(firstArtist(a.artist || '')); if (k) theirs.set(k, (theirs.get(k) || 0) + (a.n || a.tracks?.length || 1)); }
    let dot = 0, m2 = 0, t2 = 0;
    for (const [k, v] of mine) { m2 += Math.sqrt(v) ** 2; if (theirs.has(k)) dot += Math.sqrt(v) * Math.sqrt(theirs.get(k)); }
    for (const v of theirs.values()) t2 += Math.sqrt(v) ** 2;
    const cos = m2 && t2 ? dot / Math.sqrt(m2 * t2) : 0;
    // cosine of artist profiles is low even for similar people: stretch it onto a friendlier scale
    const pct = Math.round(Math.min(1, Math.sqrt(cos) * 1.15) * 100);
    const both = (d.albums || []).filter((a) => Have.album(a.artist, a.title));
    const like = (d.albums || []).filter((a) => !Have.album(a.artist, a.title) && mine.has(norm(firstArtist(a.artist || ''))));
    const shared = [...mine.keys()].filter((k) => theirs.has(k)).length;
    return { pct, both, like, shared };
  },
  html(t, fid) {
    if (!t) return '';
    const card = (a) => { const i = Buddies.cur_lib.albums.indexOf(a); return `<div class="sr-card" data-fral="${i}" tabindex="0" role="button"><div class="sr-pic">${a.has_art ? `<img src="/api/buddy/f/${fid}/cover/${a.id}" alt="" loading="lazy">` : `<i class="sr-fa" style="background:${esc(fallbackArt({ id: a.id }))}"></i>`}</div><b>${esc(a.title)}</b><span>${esc(a.artist)}</span></div>`; };
    return `<section class="sr-part taste"><h3 class="sr-h">Taste match <b class="taste-pct">${t.pct}%</b> <small class="muted">${t.shared} artist${t.shared === 1 ? '' : 's'} in common</small></h3>
      ${t.both.length ? `<h4 class="taste-h">Albums you both have</h4><div class="sr-row">${t.both.slice(0, 12).map(card).join('')}</div>` : ''}
      ${t.like.length ? `<h4 class="taste-h">Theirs you'd probably like</h4><div class="sr-row">${t.like.slice(0, 12).map(card).join('')}</div>` : ''}</section>`;
  },
};
/* Ctrl+K: one box to jump anywhere — albums, artists, songs, playlists, friends, settings and actions. */
const Palette = {
  w: null, items: [], sel: 0,
  actions() {
    const go = (kind, id) => () => { if (SlskTab.on) SlskTab.hide(); if (TagTab.on) TagTab.hide(); if (Stage.open) Stage.hide(); Tabs.go({ source: { kind, ...(id ? { id } : {}) }, view: 'songs' }); };
    const go2 = go;
    return [
      ['Play / pause', 'play', () => P.toggle()], ['Next song', 'next', () => P.next(true)], ['Previous song', 'prev', () => P.prev()],
      ['Shuffle on / off', 'shuffle', () => P.setShuffle(!P.shuffle)], ['Queue', 'queue', () => Q.toggle()],
      ['Search everywhere', 'search', () => SlskTab.show()], ['Tags', 'tag', () => TagTab.show()],
      ['Discover', 'flame', () => Discover.open()], ['New releases', 'bolt', go('releases')], ['Year in review', 'timer', go('year')], ['Tidy up', 'library', go('tidy')],
      ['Your profile', 'user', () => Buddies.openProfile('me')], ['Add a friend', 'user', () => Social.addFriend()],
      [Party.hosting() ? 'End the listening party' : 'Start a listening party', 'party', () => Party.click({ currentTarget: $('#partyBtn'), target: $('#partyBtn') })],
      ['Settings', 'gear', () => Settings.open()], ['Phone remote', 'gear', () => Settings.open('remote')], ['Scrobbling', 'gear', () => Settings.open('scrobble')],
      ['Practice: speed and loop', 'speed', () => Practice.open()], ['Library radio from this song', 'radio', () => P.current() && LibRadio.start(P.current())], ['Rediscover: old favourites', 'heart', go2('smart', 'rediscover')], ['Helper tools (yt-dlp…)', 'gear', () => Settings.open('downloads')],
      ['Light / dark', 'gear', () => Theme.toggle()], ['New tab', 'plus', () => Tabs.add()], ['Rescan the music folders', 'disc', () => api('/api/rescan', { method: 'POST' }).then(pollScan)],
    ].map(([label, ic, act]) => ({ kind: 'Action', label, ic, act }));
  },
  open() {
    if (this.w) return this.close();
    this.w = document.createElement('div'); this.w.className = 'pal-wrap';
    this.w.innerHTML = `<div class="pal" role="dialog" aria-label="Go to"><input class="pal-in" placeholder="Go to an album, artist, song, playlist, friend or action…" spellcheck="false" autocomplete="off"><div class="pal-list" role="listbox"></div></div>`;
    document.body.appendChild(this.w);
    const inp = $('.pal-in', this.w);
    inp.addEventListener('input', () => this.find(inp.value));
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); this.sel = clamp(this.sel + (e.key === 'ArrowDown' ? 1 : -1), 0, this.items.length - 1); this.draw(); }
      else if (e.key === 'Enter') { e.preventDefault(); this.run(this.sel); }
      else if (e.key === 'Escape') { e.preventDefault(); this.close(); }
    });
    this.w.addEventListener('mousedown', (e) => { if (e.target === this.w) this.close(); });
    this.w.addEventListener('click', (e) => { const r = e.target.closest('[data-pi]'); if (r) this.run(+r.dataset.pi); });
    this.find(''); inp.focus();
  },
  close() { this.w?.remove(); this.w = null; },
  run(i) { const x = this.items[i]; if (!x) return; this.close(); x.act(); },
  /** Scores: the whole query at the start beats at a word's start beats anywhere. */
  score(q, s) { s = norm(s); if (!q) return 1; if (s.startsWith(q)) return 3; if (s.includes(' ' + q)) return 2; if (s.includes(q)) return 1; const ws = q.split(' ').filter(Boolean); return ws.length > 1 && ws.every((w) => s.includes(w)) ? 0.8 : 0; },
  find(qRaw) {
    const q = norm(qRaw.trim()), out = [];
    const add = (x, sc) => { if (sc > 0) out.push({ ...x, sc }); };
    for (const a of this.actions()) add(a, this.score(q, a.label) + (q ? 0.5 : 0));
    if (q) {
      const arts = new Map();
      for (const a of S.albums) {
        if (a.remote) continue;
        add({ kind: 'Album', label: a.title, sub: a.artist, art: a.has_art ? coverUrl(a, true) : '', act: () => Stage.show(a) }, Math.max(this.score(q, a.title), this.score(q, `${a.artist} ${a.title}`) * 0.9));
        const ar = firstArtist(a.artist || ''); if (ar && !arts.has(norm(ar))) arts.set(norm(ar), ar);
      }
      for (const ar of arts.values()) add({ kind: 'Artist', label: ar, ic: 'user', act: () => ArtistPage.open(ar) }, this.score(q, ar) + 0.2);
      for (const p of S.playlists) add({ kind: 'Playlist', label: p.name, ic: 'queue', act: () => Tabs.go({ source: { kind: 'playlist', id: p.id }, view: 'songs' }) }, this.score(q, p.name));
      for (const f of Buddies.st?.friends || []) add({ kind: 'Friend', label: f.name, ic: 'user', act: () => Buddies.openProfile(f.id) }, this.score(q, f.name));
      let n = 0;
      if (q.length > 1) for (const t of Object.values(S.tracks)) {
        if (!t || t.lazy || t.live) continue;
        const sc = this.score(q, t.title); if (!sc) continue;
        add({ kind: 'Song', label: t.title, sub: t.artist, ic: 'play', act: () => P.playList([t.id], 0) }, sc * 0.85);
        if (++n > 400) break;
      }
    }
    out.sort((a, b) => b.sc - a.sc);
    this.items = out.slice(0, q ? 40 : 19); this.sel = 0; this.draw();
  },
  draw() {
    const list = $('.pal-list', this.w); if (!list) return;
    list.innerHTML = this.items.length ? this.items.map((x, i) => `<div class="pal-row${i === this.sel ? ' on' : ''}" data-pi="${i}" role="option" aria-selected="${i === this.sel}">
      <span class="pal-ic">${x.art ? `<img src="${x.art}" alt="">` : icon(x.ic || 'disc')}</span><span class="pal-t"><b>${esc(x.label)}</b>${x.sub ? `<small>${esc(x.sub)}</small>` : ''}</span><span class="pal-k">${x.kind}</span></div>`).join('')
      : '<p class="muted pal-none">Nothing by that name.</p>';
    list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  },
};

/** Updates: checked once a day; Settings → About shows the version and the button. */
const Update = {
  st: null,
  async check(quiet) {
    this.st = await api('/api/update/check').catch((e) => ({ error: e.message }));
    if (quiet && this.st?.available && LS.get('updSeen', '') !== this.st.latest) { LS.set('updSeen', this.st.latest); Hist.add('dl', `Meowzter ${this.st.latest} is out`, 'Settings → About to update'); }
    return this.st;
  },
  async draw(box) {
    if (!box) return;
    const d = this.st || (await this.check());
    box.innerHTML = `<p>Meowzter ${esc(d.current || '')}${d.tag ? ` (${esc(d.tag)})` : ''}</p>
      ${d.error ? `<p class="muted">${esc(d.error)}</p>` : d.repo === false ? `<p class="muted">This copy was built by hand, so it doesn't know where updates come from.</p>` : d.available ? `<p><b>${esc(d.latest)}</b> is out. <button class="bubble" data-upd="go">Update</button></p>` : `<p class="muted">Up to date${d.latest ? ` (${esc(d.latest)})` : ''}.</p>`}
      <form class="imp-row" id="updRepo" style="margin-top:8px"><input class="field" id="updRepoIn" placeholder="Updates from (GitHub owner/repo)" spellcheck="false" autocomplete="off"><button class="bubble">Save</button></form><p class="muted set-note" id="updMsg"></p>`;
    $('#updRepo', box).onsubmit = async (e) => { e.preventDefault(); await api('/api/update/repo', { body: { repo: $('#updRepoIn', box).value } }); this.st = null; this.draw(box); };
    box.onclick = async (e) => {
      if (!e.target.closest('[data-upd]')) return;
      $('#updMsg', box).innerHTML = '<span class="spin-dot"></span> Downloading…';
      try { const r = await api('/api/update/apply', { method: 'POST' }); $('#updMsg', box).textContent = r.installer ? `Installing ${r.to}. Meowzter closes and opens again by itself.` : `Updated to ${r.to}. Close and open Meowzter to finish.`; }
      catch (er) { $('#updMsg', box).textContent = er.message; }
    };
  },
};


/* (v29) ← and → step through Tidy up's albums (ahead of the seek keys) while it's showing */
addEventListener('keydown', (e) => {
  if (!Tidy.walk || S.source.kind !== 'tidy' || Stage.open || SlskTab.on || TagTab.on || $('.dlg') || e.target.closest?.('input, textarea, select, [contenteditable]') || e.ctrlKey || e.altKey || e.metaKey) return;
  const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (!d) return;
  e.preventDefault(); e.stopImmediatePropagation(); Tidy.go(d);
}, true);

/* (v37) Your year as a picture to share: a tall card (the shape of a phone story) with your minutes,
   the album you played most (its cover), your top artists and songs — in that album's colours. Save
   it (Pictures → Meowzter), copy it, or share it straight to an app. */
const YearCard = {
  async make(d, year) {
    const W = 1080, H = 1920, c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d');
    const topAlb = d.albums[0] && Have.album(d.albums[0].artist, d.albums[0].album);
    const img = topAlb?.has_art ? await new Promise((r) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => r(i); i.onerror = () => r(null); i.src = coverUrl(topAlb); }) : null;
    // the colours: from the top album's cover, else Meowzter's own
    let [c1, c2] = ['#ff8a6b', '#8a4dff'];
    if (img) { try { const s = document.createElement('canvas'); s.width = s.height = 8; const sg = s.getContext('2d'); sg.drawImage(img, 0, 0, 8, 8); const px = sg.getImageData(0, 0, 8, 8).data; const at = (i) => `rgb(${px[i]},${px[i + 1]},${px[i + 2]})`; c1 = at(0); c2 = at((8 * 8 - 1) * 4); } catch { /* the default colours */ } }
    const bg = g.createLinearGradient(0, 0, W, H); bg.addColorStop(0, c1); bg.addColorStop(1, c2); g.fillStyle = bg; g.fillRect(0, 0, W, H);
    g.fillStyle = 'rgba(10,10,12,.62)'; g.fillRect(0, 0, W, H);
    const F = (w, s) => `${w} ${s}px Inter, system-ui, sans-serif`;
    g.fillStyle = '#fff'; g.textBaseline = 'alphabetic';
    g.font = F(600, 40); g.globalAlpha = .75; g.fillText('MEOWZTER', 90, 150); g.globalAlpha = 1;
    g.font = F(800, 120); g.fillText(year ? String(year) : 'All time', 84, 290);
    g.font = F(800, 150); g.fillText(Number(d.minutes).toLocaleString(), 84, 500);
    g.font = F(500, 44); g.globalAlpha = .8; g.fillText('minutes of music', 90, 565); g.globalAlpha = 1;
    const S0 = 440, coverX = W - S0 - 90;
    if (img) { const x = coverX, y = 660; g.save(); g.shadowColor = 'rgba(0,0,0,.45)'; g.shadowBlur = 60; g.shadowOffsetY = 24; g.drawImage(img, x, y, S0, S0); g.restore(); }
    const list = (title, rows, y) => {
      g.font = F(700, 38); g.globalAlpha = .7; g.fillText(title.toUpperCase(), 90, y); g.globalAlpha = 1;
      rows.slice(0, 5).forEach((r, i) => {
        const yy = y + 80 + i * 92;
        g.font = F(800, 52); g.globalAlpha = .45; g.fillText(String(i + 1), 90, yy); g.globalAlpha = 1;
        const room = img && y < 1180 ? coverX - 160 - 28 : 840; // beside the cover, the names stop short of it
        g.font = F(700, 46); g.fillText(this.fit(g, r[0], room), 160, yy);
        if (r[1]) { g.font = F(400, 32); g.globalAlpha = .7; g.fillText(this.fit(g, r[1], room), 160, yy + 40); g.globalAlpha = 1; }
      });
    };
    list('Top artists', d.artists.map((x) => [x.artist]), 700);
    list('Top songs', d.songs.map((x) => [x.title, x.artist]), 1240);
    g.font = F(500, 34); g.globalAlpha = .7;
    g.fillText(`${Number(d.plays).toLocaleString()} plays · ${d.days} days with music${topAlb ? ` · most played: ${this.fit(g, d.albums[0].album, 420)}` : ''}`, 90, H - 110);
    return new Promise((r) => c.toBlob(r, 'image/png'));
  },
  fit(g, s, w) { s = String(s || ''); if (g.measureText(s).width <= w) return s; while (s.length > 1 && g.measureText(s + '…').width > w) s = s.slice(0, -1); return s + '…'; },
  async open(d, year) {
    const blob = await this.make(d, year), url = URL.createObjectURL(blob), name = `Meowzter ${year || 'all time'}`;
    const canShare = !!(navigator.canShare && navigator.canShare({ files: [new File([blob], name + '.png', { type: 'image/png' })] }));
    const w = Dlg.open(`${Dlg.head('Share your year')}<div class="yc"><img class="yc-img" src="${url}" alt="Your year in Meowzter"><div class="btn-row">
      <button class="bubble pink" data-yc="save">${icon('dl')} Save</button><button class="bubble" data-yc="copy">${icon('copy')} Copy</button>${canShare ? `<button class="bubble" data-yc="share">Share…</button>` : ''}</div><p class="muted yc-msg"></p></div>`, { width: 440, label: 'Share your year', onClose: () => URL.revokeObjectURL(url) });
    const msg = (t) => ($('.yc-msg', w).textContent = t);
    w.addEventListener('click', async (e) => {
      const k = e.target.closest('[data-yc]')?.dataset.yc; if (!k) return;
      try {
        if (k === 'save') {
          if (WEB) { const a = h('a', { href: url, download: name + '.png' }); document.body.append(a); a.click(); a.remove(); return msg('Saved to your downloads.'); }
          const r = await (await fetch(`/api/save-image?show=true&name=${encodeURIComponent(name)}`, { method: 'POST', body: blob })).json();
          msg(r.path ? `Saved: ${r.path}` : r.error || 'Couldn’t save it');
        } else if (k === 'copy') { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); msg('Copied. Paste it anywhere.'); }
        else if (k === 'share') await navigator.share({ files: [new File([blob], name + '.png', { type: 'image/png' })], title: name });
      } catch (er) { if (er.name !== 'AbortError') msg(er.message); }
    });
  },
};
