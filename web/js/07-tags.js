// =====================================================================
// TAG STUDIO — edit tags, look up releases online, swap cover art
// =====================================================================
const SOURCES = { musicbrainz: 'MusicBrainz', itunes: 'iTunes', deezer: 'Deezer' };
/* The tag editor — a full page in its own tab (or its own window), laid out like Mp3tag:
   the fields for the selected files down the left with the cover under them, every file in a list on
   the right, a toolbar of mass-edit actions on top, a filter and a status line at the bottom.
   Fields that differ across the selection say "< keep >": leave them and each file keeps its own
   value, type to set them all. Nothing is written until you save; saving runs in the background. */
const TAG_FIELDS = [
  ['title', 'Title'], ['artist', 'Artist'], ['album', 'Album'], ['album_artist', 'Album artist'],
  ['year', 'Year', 'n'], ['genre', 'Genre'], ['track', 'Track', 'n'], ['track_total', 'of', 'n'], ['disc', 'Disc', 'n'], ['disc_total', 'of', 'n'],
  ['composer', 'Composer'], ['conductor', 'Conductor'], ['publisher', 'Publisher'], ['grouping', 'Grouping'], ['bpm', 'BPM', 'n'],
  ['comment', 'Comment', 'area'], ['lyrics', 'Lyrics', 'area'],
];
const TEXT_FIELDS = TAG_FIELDS.map((f) => f[0]);
/** Fields the library already knows (so the list fills instantly); the rest come from the files. */
const BASIC_FIELDS = new Set(['title', 'artist', 'album', 'album_artist', 'genre', 'composer', 'year', 'track', 'track_total', 'disc', 'disc_total']);
const TP_COLS = [
  ['file', 'Filename', 230], ['tag', 'Tag', 70], ['title', 'Title', 210], ['artist', 'Artist', 150], ['album', 'Album', 170],
  ['track', 'Track', 56], ['year', 'Year', 52], ['genre', 'Genre', 110], ['album_artist', 'Album artist', 140], ['disc', 'Disc', 46],
  ['composer', 'Composer', 140], ['length', 'Length', 62], ['dir', 'Path', 320],
];
const fmtBytes = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const baseName = (p) => String(p || '').split(/[\\/]/).pop();
const dirName = (p) => { const s = String(p || ''); const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')); return i >= 0 ? s.slice(0, i + 1) : ''; };
const KEEP = '< keep >', BLANK = '< blank >';

const TagPage = {
  el: null, ids: null, label: 'Library', all: [], view: [], sel: new Set(), anchor: null, focus: null,
  full: new Map(), edits: new Map(), applied: new Map(), covers: new Map(),
  sortKey: 'dir', sortDir: 1, filter: '', tool: null, clip: null, ROW: 22, loading: 0,
  colW: LS.get('tpCols', {}), panelW: LS.get('tpPanelW', 330),

  // ---------------------------------------------------------------- data
  basic(id, k) {
    const t = S.tracks[id]; if (!t) return '';
    switch (k) {
      case 'file': return baseName(t.path);
      case 'dir': return dirName(t.path);
      case 'tag': return this.full.get(id)?.tag_type?.replace(/^Id3v2$/i, 'ID3v2') || t.format;
      case 'length': return fmt(t.duration);
      case 'year': case 'track': case 'track_total': case 'disc': case 'disc_total': return t[k] ? String(t[k]) : '';
      default: return t[k] ?? '';
    }
  },
  /** The value shown for a file: unsaved edit, else just-saved value, else the file's tag, else the library's. */
  val(id, k) {
    const e = this.edits.get(id); if (e && k in e) return e[k];
    const a = this.applied.get(id); if (a && k in a) return a[k];
    const f = this.full.get(id);
    if (f && k in f && k !== 'tag') return k === 'compilation' ? !!f[k] : f[k] ?? '';
    return BASIC_FIELDS.has(k) || ['file', 'dir', 'tag', 'length'].includes(k) ? this.basic(id, k) : undefined;
  },
  isEdited(id, k) { const e = this.edits.get(id); return !!e && k in e && e[k] !== this.orig(id, k); },
  orig(id, k) { const f = this.full.get(id); return f && k in f ? (k === 'compilation' ? !!f[k] : f[k] ?? '') : this.basic(id, k); },
  set(ids, k, v) {
    for (const id of ids) {
      const e = this.edits.get(id) || {};
      if (v === this.orig(id, k) && !this.applied.get(id)?.[k]) delete e[k]; else e[k] = v;
      Object.keys(e).length ? this.edits.set(id, e) : this.edits.delete(id);
    }
    this.dirtyUi();
  },
  dirty() { return this.edits.size > 0 || this.covers.size > 0; },
  /** Read the files' full tags (comment, lyrics, artwork details…) for these songs, a batch at a time. */
  async ensureFull(ids) {
    const need = ids.filter((id) => !this.full.has(id) && S.tracks[id]);
    if (!need.length) return;
    this.loading++; this.status(`Reading ${need.length} file${need.length === 1 ? '' : 's'}…`);
    try {
      for (let i = 0; i < need.length; i += 200) {
        const part = need.slice(i, i + 200);
        const got = await api('/api/tags/read', { body: { ids: part } }).catch(() => []);
        for (const f of got) this.full.set(f.id, f);
      }
    } finally { this.loading--; }
    this.status('');
    this.renderPanel(); this.drawRows();
  },

  // ---------------------------------------------------------------- opening
  /** Show these songs (or the whole library) in the editor, with them selected. */
  load(ids, label) {
    this.ids = ids && ids.length ? ids.filter((id) => S.tracks[id]) : null;
    this.label = this.ids ? label || `${this.ids.length} songs` : 'Library';
    this.refreshList();
    this.sel = new Set(this.ids || []); this.anchor = this.focus = this.view[0] || null;
    this.renderAll();
    if (this.ids) this.ensureFull(this.ids);
  },
  async open(ids, opts = {}) {
    ids = (ids || []).filter((id) => S.tracks[id]);
    const a = ids.length && S.tracks[ids[0]] && S.albumById.get(S.tracks[ids[0]].album_id);
    const label = opts.label || (a && ids.every((id) => S.tracks[id]?.album_id === a.id) ? `${a.title} — ${a.artist}` : `${ids.length} songs`);
    if (POP === 'tags' || this.inPop) return this.load(ids, label);
    if (POP) { Win.open('tags', { h: Handoff.put({ ids, label }) }, { w: 1280, h: 820, title: 'Tag editor — Meowzter' }); return; }
    TagTab.show();
    if (this.dirty() && this.ids && !(await Ask.confirm('Discard unsaved tag changes?', '', 'Discard', true))) return;
    this.edits.clear(); this.covers.clear();
    this.load(ids, label);
    if (opts.focus) { this.sel = new Set([opts.focus]); this.anchor = this.focus = opts.focus; this.renderAll(); this.scrollTo(opts.focus); }
    if (opts.field) requestAnimationFrame(() => $(`.tp-panel [data-tf="${opts.field}"]`)?.focus());
  },
  refreshList() {
    const ids = this.ids || Object.keys(S.tracks);
    this.all = ids.filter((id) => S.tracks[id]);
    this.applyView();
  },
  applyView() {
    const toks = norm(this.filter).split(' ').filter(Boolean);
    let v = this.all;
    if (toks.length) v = v.filter((id) => { const t = S.tracks[id]; const hay = norm(`${baseName(t.path)} ${t.title} ${t.artist} ${t.album} ${t.album_artist} ${t.genre} ${t.year || ''} ${t.composer}`); return toks.every((x) => hay.includes(x)); });
    const k = this.sortKey, d = this.sortDir, num = ['track', 'year', 'disc', 'length'].includes(k);
    const key = (id) => (k === 'length' ? S.tracks[id].duration : k === 'dir' ? this.basic(id, 'dir') + baseName(S.tracks[id].path) : num ? +this.val(id, k) || 0 : String(this.val(id, k) ?? '').toLowerCase());
    const keyed = v.map((id) => [key(id), id]);
    keyed.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0) * d);
    this.view = keyed.map((x) => x[1]);
  },

  // ---------------------------------------------------------------- layout
  mount(root) {
    if (this.el === root && root.firstChild) return;
    this.el = root;
    root.innerHTML = `
      <div class="tp-toolbar" role="toolbar" aria-label="Tag tools">
        <button class="tb" data-tp="save" title="Save (Ctrl+S)">${icon('save')}<span>Save</span></button>
        <button class="tb" data-tp="revert" title="Undo all unsaved changes">${icon('undo')}<span>Undo</span></button>
        <span class="tb-sep"></span>
        <button class="tb" data-tool="number" title="Number the selected files 1, 2, 3… (per disc)">${icon('hash')}<span>Auto-number</span></button>
        <button class="tb" data-tool="case" title="Change case">${icon('case')}<span>Case</span></button>
        <button class="tb" data-tool="replace" title="Find and replace">${icon('replace')}<span>Replace</span></button>
        <button class="tb" data-tool="fromfile" title="Filename → Tag">${icon('fromfile')}<span>Filename → Tag</span></button>
        <button class="tb" data-tool="paste" title="Paste a list into a field, one line per file">${icon('list')}<span>Paste list</span></button>
        <span class="tb-sep"></span>
        <button class="tb" data-tool="copy" title="Copy the tags of the first selected file">${icon('copy')}<span>Copy tags</span></button>
        <button class="tb" data-tool="pastetags" title="Paste copied tags onto the selection (not titles or track numbers)">${icon('paste')}<span>Paste tags</span></button>
        <span class="tb-sep"></span>
        <button class="tb" data-tp="autotag" title="Album Auto-Tagger: look the album up online (opens in its own window)">${icon('globe')}<span>Auto-Tagger</span></button>
        <button class="tb" data-tp="artfind" title="Find artwork online (opens in its own window)">${icon('image')}<span>Artwork</span></button>
        <span class="spacer"></span>
        <span class="tp-set" id="tpSet"></span>
        <button class="tb" data-tp="all" title="Show every song in the library">${icon('library')}<span>Whole library</span></button>
        ${POP ? '' : `<button class="tb" data-tp="popout" title="Open the tag editor in its own window">${icon('popout')}<span>Own window</span></button>`}
      </div>
      <div class="tp-toolpane" id="tpTool" hidden></div>
      <div class="tp-main" style="--panel-w:${this.panelW}px">
        <aside class="tp-panel" id="tpPanel"></aside>
        <div class="tp-split" id="tpSplit" title="Drag to resize"></div>
        <div class="tp-listwrap">
          <div class="tp-head" id="tpHead"></div>
          <div class="tp-list" id="tpList" tabindex="0" aria-label="Files"><div class="tp-rows" id="tpRows"></div></div>
        </div>
      </div>
      <div class="tp-filter"><label>Filter:<input id="tpFilter" type="search" spellcheck="false" placeholder="Type to show only matching files"></label></div>
      <div class="tp-status"><span id="tpStatus">Ready</span><span class="spacer"></span><span id="tpSelInfo"></span><span id="tpAllInfo"></span></div>`;
    this.bind();
  },
  renderAll() { if (!this.el) return; this.renderHead(); this.sizeRows(); this.drawRows(true); this.renderPanel(); this.renderInfo(); },
  cols() { return TP_COLS.map(([k, l, w]) => [k, l, this.colW[k] || w]); },
  gridCols() { return this.cols().map((c) => c[2] + 'px').join(' '); },
  renderHead() {
    const h = $('#tpHead', this.el); h.style.gridTemplateColumns = this.gridCols();
    h.innerHTML = this.cols().map(([k, l]) => `<div class="tp-th${this.sortKey === k ? (this.sortDir > 0 ? ' asc' : ' desc') : ''}" data-sort="${k}">${l}<i class="tp-rz" data-rz="${k}"></i></div>`).join('');
    $('#tpSet', this.el).textContent = this.ids ? this.label : '';
    $('[data-tp="all"]', this.el).hidden = !this.ids;
  },
  sizeRows() { $('#tpRows', this.el).style.height = this.view.length * this.ROW + 'px'; $('#tpRows', this.el).style.width = this.cols().reduce((n, c) => n + c[2], 0) + 'px'; },
  drawRows(force) {
    if (!this.el) return;
    const list = $('#tpList', this.el), box = $('#tpRows', this.el);
    if (this.editing) { this.redraw = true; return; } // don't wipe a cell that's being typed in
    const first = Math.max(0, Math.floor(list.scrollTop / this.ROW) - 4), last = Math.min(this.view.length, first + Math.ceil(list.clientHeight / this.ROW) + 10);
    if (!force && this.drawn && this.drawn[0] === first && this.drawn[1] === last && !this.redraw) return;
    this.drawn = [first, last]; this.redraw = false;
    const cols = this.cols(), tmpl = this.gridCols();
    let html = '';
    for (let i = first; i < last; i++) {
      const id = this.view[i];
      const cls = `tp-row${this.sel.has(id) ? ' sel' : ''}${id === this.focus ? ' focus' : ''}${i % 2 ? ' odd' : ''}${this.edits.has(id) || this.covers.has(id) ? ' edited' : ''}${P.current?.()?.id === id ? ' now' : ''}`;
      html += `<div class="${cls}" data-id="${id}" data-i="${i}" style="top:${i * this.ROW}px;grid-template-columns:${tmpl}">${cols.map(([k]) => {
        const v = this.val(id, k), ed = this.isEdited(id, k);
        return `<div class="tp-td${ed ? ' ed' : ''}" data-k="${k}">${v === undefined ? '' : esc(v)}</div>`;
      }).join('')}</div>`;
    }
    box.innerHTML = html;
  },
  dirtyUi() { this.redraw = true; this.drawRows(); this.renderInfo(); this.syncPanelMarks(); },
  scrollTo(id) {
    const i = this.view.indexOf(id), list = $('#tpList', this.el); if (i < 0) return;
    const y = i * this.ROW;
    if (y < list.scrollTop) list.scrollTop = y; else if (y + this.ROW > list.scrollTop + list.clientHeight) list.scrollTop = y + this.ROW - list.clientHeight;
  },
  renderInfo() {
    if (!this.el) return;
    const sum = (ids) => { let d = 0, b = 0; for (const id of ids) { const t = S.tracks[id]; if (t) { d += t.duration || 0; b += t.size || 0; } } return `(${fmt(d)} | ${fmtBytes(b)})`; };
    const sel = this.selIds();
    $('#tpSelInfo', this.el).textContent = sel.length ? `${sel.length} selected ${sum(sel)}` : '';
    $('#tpAllInfo', this.el).textContent = `${this.view.length}${this.view.length !== this.all.length ? ` of ${this.all.length}` : ''} files ${sum(this.view)}`;
    const pend = this.edits.size + [...this.covers.keys()].filter((id) => !this.edits.has(id)).length;
    $('[data-tp="save"]', this.el).classList.toggle('hot', pend > 0);
    $('[data-tp="save"] span', this.el).textContent = pend ? `Save (${pend})` : 'Save';
  },
  status(t) { const s = this.el && $('#tpStatus', this.el); if (s) s.textContent = t || (this.dirty() ? 'Unsaved changes' : 'Ready'); },

  // ---------------------------------------------------------------- the field panel (left)
  selIds() { return this.view.filter((id) => this.sel.has(id)); },
  common(k) {
    const ids = this.selIds(); if (!ids.length) return { v: '', mixed: false, unknown: false };
    let v, mixed = false, unknown = false;
    for (const id of ids) {
      const x = this.val(id, k);
      if (x === undefined) { unknown = true; continue; }
      if (v === undefined) v = x; else if (x !== v) { mixed = true; break; }
    }
    return { v: mixed ? '' : v ?? '', mixed, unknown };
  },
  renderPanel() {
    if (!this.el) return;
    const p = $('#tpPanel', this.el), ids = this.selIds();
    const F = Object.fromEntries(TAG_FIELDS.map((f) => [f[0], f]));
    const field = (k, label, cls = '') => {
      const c = this.common(k), kind = F[k]?.[2];
      const ph = c.mixed ? KEEP : c.unknown && !ids.every((id) => this.full.has(id)) ? '…' : '';
      const ed = ids.some((id) => this.isEdited(id, k));
      const input = kind === 'area'
        ? `<textarea class="field${ed ? ' ed' : ''}" data-tf="${k}" placeholder="${ph}" spellcheck="false"${ids.length ? '' : ' disabled'}>${esc(c.v)}</textarea>`
        : `<input class="field${ed ? ' ed' : ''}" data-tf="${k}" value="${esc(c.v)}" placeholder="${ph}" spellcheck="false"${ids.length ? '' : ' disabled'}>`;
      return `<label class="tp-f ${cls}"><span>${label}</span><div class="tp-combo">${input}${kind === 'area' ? '' : `<button class="tp-dd" data-dd="${k}" tabindex="-1" aria-label="Choose a value"${ids.length ? '' : ' disabled'}>${icon('down')}</button>`}</div></label>`;
    };
    const dir = (() => { const ds = new Set(ids.map((id) => this.basic(id, 'dir'))); return ds.size === 1 ? [...ds][0] : ds.size ? KEEP : ''; })();
    const comp = (() => { const vs = new Set(ids.map((id) => this.val(id, 'compilation'))); return vs.size === 1 ? [...vs][0] : vs.size ? 'mixed' : false; })();
    p.innerHTML = `
      ${field('title', 'Title:')}${field('artist', 'Artist:')}${field('album', 'Album:')}
      <div class="tp-row3">${field('year', 'Year:')}${field('track', 'Track:')}${field('genre', 'Genre:', 'wide')}</div>
      ${field('comment', 'Comment:')}
      <label class="tp-f"><span>Directory:</span><input class="field ro" value="${esc(dir)}" readonly tabindex="-1"></label>
      <div class="tp-gap"></div>
      ${field('album_artist', 'Album Artist')}${field('composer', 'Composer')}
      <div class="tp-row3">${field('disc', 'Discnumber')}${field('disc_total', 'of')}${field('track_total', 'Tracks total')}</div>
      <details class="tp-more"${LS.get('tpMore', false) ? ' open' : ''}><summary>More fields</summary>
        ${field('conductor', 'Conductor')}${field('publisher', 'Publisher')}${field('grouping', 'Grouping')}
        <div class="tp-row3">${field('bpm', 'BPM')}<label class="tp-f tp-check"><input type="checkbox" data-tc="compilation"${comp === true ? ' checked' : ''}${ids.length ? '' : ' disabled'}> Compilation</label></div>
        ${field('lyrics', 'Lyrics')}
      </details>
      <div class="tp-art" id="tpArt" title="Right-click for artwork options · drop or paste (Ctrl+V) an image"></div>`;
    const cb = $('[data-tc="compilation"]', p); if (cb) cb.indeterminate = comp === 'mixed';
    this.renderArt();
    if (ids.length && ids.some((id) => !this.full.has(id)) && ids.length <= 5000) this.ensureFull(ids);
  },
  syncPanelMarks() {
    const ids = this.selIds();
    $$('.tp-panel [data-tf]', this.el).forEach((el) => el.classList.toggle('ed', ids.some((id) => this.isEdited(id, el.dataset.tf))));
  },
  renderArt() {
    const box = $('#tpArt', this.el); if (!box) return;
    const ids = this.selIds();
    if (!ids.length) { box.innerHTML = '<div class="tp-art-img empty"></div><div class="tp-art-meta"></div>'; return; }
    const pend = ids.map((id) => this.covers.get(id));
    const keys = new Set(pend.map((c) => (c ? c.preview || 'remove' : '')));
    let img = '', meta = '';
    if (keys.size === 1 && pend[0]) {
      if (pend[0].remove) { meta = 'Artwork will be removed'; }
      else { img = pend[0].preview; meta = `${pend[0].w ? `${pend[0].w}x${pend[0].h}` : 'new image'}<br>(not saved yet)`; }
    } else if (keys.size > 1) meta = KEEP;
    else {
      const arts = ids.map((id) => this.full.get(id)?.art);
      const sig = new Set(arts.map((a) => (a ? `${a[0]}x${a[1]}|${a[3]}` : '-')));
      const a = arts[0], alb = S.albumById.get(S.tracks[ids[0]]?.album_id);
      if (ids.some((id) => !this.full.has(id))) meta = '…';
      else if (sig.size > 1) meta = KEEP;
      else if (a) { meta = `${esc(a[2])}<br>${a[0]}x${a[1]}<br>${fmtBytes(a[3])}<br>Front Cover`; }
      else meta = alb?.has_art ? 'No embedded cover<br>(using the folder image)' : 'No cover';
      if (sig.size === 1 && alb?.has_art && ids.every((id) => S.tracks[id]?.album_id === alb.id)) img = coverUrl(alb);
    }
    box.innerHTML = `<div class="tp-art-img${img ? '' : ' empty'}"${img ? ` style="background-image:url('${esc(img)}')"` : ''}></div><div class="tp-art-meta">${meta}</div>`;
    if (img && keys.size === 1 && pend[0] && !pend[0].w) {
      const im = new Image(); im.onload = () => { pend[0].w = im.naturalWidth; pend[0].h = im.naturalHeight; this.renderArt(); }; im.src = img;
    }
  },
  setCover(ids, c) { for (const id of ids) c ? this.covers.set(id, c) : this.covers.delete(id); this.renderArt(); this.dirtyUi(); this.status(); },
  coverFromFile(f, ids = this.selIds()) {
    if (!ids.length) return this.status('Select the files to add the artwork to first');
    const rd = new FileReader();
    rd.onload = () => this.setCover(ids, { data_b64: rd.result, preview: rd.result });
    rd.readAsDataURL(f);
  },
  coverFromUrl(u, ids = this.selIds()) { if (ids.length) this.setCover(ids, { url: u, preview: u }); },
  async pasteCover() {
    try {
      for (const item of await navigator.clipboard.read()) {
        const ty = item.types.find((t) => t.startsWith('image/'));
        if (ty) return this.coverFromFile(await item.getType(ty));
        if (item.types.includes('text/plain')) { const t = (await (await item.getType('text/plain')).text()).trim(); if (/^https?:\/\//.test(t)) return this.coverFromUrl(t); }
      }
      this.status('No image on the clipboard');
    } catch { this.status('Press Ctrl+V to paste an image'); }
  },
  artMenu(x, y) {
    const ids = this.selIds(); if (!ids.length) return;
    Menu.show(x, y, [
      { label: 'Add cover…', act: () => { const i = h('input', { type: 'file', accept: 'image/*' }); i.onchange = () => i.files[0] && this.coverFromFile(i.files[0]); i.click(); } },
      { label: 'Paste cover', act: () => this.pasteCover() },
      { label: 'Cover from URL…', act: async () => { const u = await Ask.prompt('Picture address', '', { placeholder: 'https://…', ok: 'Use' }); if (u && /^https?:\/\//.test(u)) this.coverFromUrl(u); } },
      { label: 'Find artwork online…', act: () => ArtFinder.launch(ids) },
      '-',
      { label: 'Remove cover', act: () => this.setCover(ids, { remove: true }) },
      ...(ids.some((id) => this.covers.has(id)) ? [{ label: 'Undo cover change', act: () => this.setCover(ids, null) }] : []),
    ]);
  },
  ddMenu(k, btn) {
    const ids = this.selIds(), vals = new Map();
    for (const id of ids) { const v = this.val(id, k); if (v) vals.set(v, (vals.get(v) || 0) + 1); }
    for (const a of S.albums) { if (vals.size > 40) break; if (k === 'genre' && a.genre) vals.set(a.genre, vals.get(a.genre) || 0); }
    const r = btn.getBoundingClientRect();
    Menu.show(r.left - 220, r.bottom + 2, [
      { label: KEEP, act: () => { for (const id of ids) { const e = this.edits.get(id); if (e) { delete e[k]; if (!Object.keys(e).length) this.edits.delete(id); } } this.renderPanel(); this.dirtyUi(); } },
      { label: BLANK, act: () => { this.set(ids, k, ''); this.renderPanel(); } },
      '-', ...[...vals.keys()].sort((a, b) => (vals.get(b) - vals.get(a)) || String(a).localeCompare(b)).slice(0, 30).map((v) => ({ label: String(v), act: () => { this.set(ids, k, String(v)); this.renderPanel(); } })),
    ], { minWidth: 240, cls: 'dropdown' });
  },

  // ---------------------------------------------------------------- tools
  toolHtml() {
    const fieldSel = (def = 'title') => `<select class="tp-fsel">${TAG_FIELDS.filter((f) => f[2] !== 'area' || f[0] === 'comment').map(([k, l]) => `<option value="${k}"${k === def ? ' selected' : ''}>${l === 'of' ? (k === 'track_total' ? 'Track total' : 'Disc total') : l}</option>`).join('')}</select>`;
    const n = this.sel.size;
    if (this.tool === 'case') return `<b>Case conversion</b><span>Field</span>${fieldSel()}<select id="tlCase"><option value="title">Title Case</option><option value="sentence">Sentence case</option><option value="upper">UPPER CASE</option><option value="lower">lower case</option><option value="words">Capitalise Every Word</option></select><button class="btn default" data-apply="case">Apply to ${n}</button>`;
    if (this.tool === 'replace') return `<b>Replace</b><span>In</span>${fieldSel()}<input class="field" id="tlFind" placeholder="find"><span>with</span><input class="field" id="tlWith" placeholder="(nothing)"><label class="check"><input type="checkbox" id="tlRegex"> Regular expression</label><label class="check"><input type="checkbox" id="tlCaseS"> Match case</label><button class="btn default" data-apply="replace">Apply to ${n}</button>`;
    if (this.tool === 'fromfile') return `<b>Filename → Tag</b><span>Format string</span><input class="field tl-pattern" id="tlPattern" value="${esc(LS.get('tePattern', '%track% - %title%'))}" spellcheck="false"><span class="muted">%title% %artist% %album% %albumartist% %track% %disc% %year% %genre% %dummy%</span><span class="tl-preview muted" id="tlPreview"></span><button class="btn default" data-apply="fromfile">Apply to ${n}</button>`;
    if (this.tool === 'paste') return `<b>Paste list</b><span>Into</span>${fieldSel()}<textarea class="field" id="tlLines" placeholder="One line per selected file, in list order" spellcheck="false"></textarea><button class="btn" data-apply="cliplines">From clipboard</button><button class="btn default" data-apply="paste">Fill ${n} files</button>`;
    return '';
  },
  showTool(t) {
    this.tool = this.tool === t ? null : t;
    const pane = $('#tpTool', this.el);
    pane.hidden = !this.tool; pane.innerHTML = this.tool ? this.toolHtml() + '<button class="tb-x" data-apply="close" aria-label="Close">×</button>' : '';
    $$('[data-tool]', this.el).forEach((b) => b.setAttribute('aria-pressed', b.dataset.tool === this.tool));
    if (this.tool === 'fromfile') this.previewPattern();
  },
  runTool(t) {
    const ids = this.selIds();
    if (!ids.length && t !== 'close') return this.status('Select some files first');
    if (t === 'number') {
      const byDisc = new Map();
      for (const id of ids) { const d = this.val(id, 'disc') || '1'; if (!byDisc.has(d)) byDisc.set(d, []); byDisc.get(d).push(id); }
      for (const list of byDisc.values()) list.forEach((id, i) => { this.set([id], 'track', String(i + 1)); this.set([id], 'track_total', String(list.length)); });
      if (byDisc.size > 1) this.set(ids, 'disc_total', String(byDisc.size));
      this.renderPanel(); this.status(`Numbered ${ids.length} files`); return;
    }
    if (t === 'copy') { const id = ids[0]; this.clip = Object.fromEntries([...TEXT_FIELDS, 'compilation'].map((k) => [k, this.val(id, k)])); this.status(`Copied the tags of ${this.basic(id, 'file')}`); return; }
    if (t === 'pastetags') {
      if (!this.clip) return this.status('Copy tags from a file first');
      for (const k of [...TEXT_FIELDS, 'compilation']) if (!['title', 'track', 'lyrics'].includes(k) && this.clip[k] !== undefined) this.set(ids, k, this.clip[k]);
      this.renderPanel(); this.status(`Pasted tags onto ${ids.length} files`); return;
    }
    this.showTool(t);
  },
  patternRe(pat) {
    const names = [];
    const re = pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%(\w+)%/g, (_, n) => { names.push(n.toLowerCase()); return /^(track|disc)$/i.test(n) ? '(\\d+)' : '(.+?)'; });
    return { re: new RegExp('^' + re + '$', 'i'), names };
  },
  matchFile(id, pat) {
    const { re, names } = this.patternRe(pat), m = this.basic(id, 'file').replace(/\.[^.]+$/, '').match(re);
    if (!m) return null;
    const map = { albumartist: 'album_artist' }, out = {};
    names.forEach((n, j) => { if (n !== 'dummy') out[map[n] || n] = n === 'track' || n === 'disc' ? String(+m[j + 1]) : m[j + 1].trim(); });
    return out;
  },
  previewPattern() {
    const el = $('#tlPreview', this.el), pat = $('#tlPattern', this.el)?.value || '', id = this.selIds()[0]; if (!el || !id) return;
    const m = this.matchFile(id, pat);
    el.textContent = m ? `→ ${Object.entries(m).map(([k, v]) => `${k}: ${v}`).join(' · ')}` : '→ doesn’t match the first file name';
  },
  apply(kind) {
    const ids = this.selIds(), pane = $('#tpTool', this.el);
    if (kind === 'close') return this.showTool(this.tool);
    if (kind === 'cliplines') { navigator.clipboard?.readText().then((t) => { $('#tlLines', pane).value = t; }).catch(() => this.status('Paste into the box with Ctrl+V')); return; }
    const k = $('.tp-fsel', pane)?.value;
    if (kind === 'case') {
      const mode = $('#tlCase', pane).value;
      const conv = { title: titleCase, upper: (x) => x.toUpperCase(), lower: (x) => x.toLowerCase(),
        sentence: (x) => x.toLowerCase().replace(/(^\s*\p{L}|[.!?]\s+\p{L})/gu, (c) => c.toUpperCase()),
        words: (x) => x.replace(/(^|[\s\-("'])(\p{L})/gu, (_, p, c) => p + c.toUpperCase()) }[mode];
      for (const id of ids) this.set([id], k, conv(String(this.val(id, k) || '')));
    } else if (kind === 'replace') {
      const find = $('#tlFind', pane).value, rep = $('#tlWith', pane).value;
      if (!find) return this.status('Type what to replace');
      let re;
      try { re = new RegExp($('#tlRegex', pane).checked ? find : find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $('#tlCaseS', pane).checked ? 'g' : 'gi'); }
      catch (er) { return this.status(`That pattern isn't valid: ${er.message}`); }
      let n = 0;
      for (const id of ids) { const old = String(this.val(id, k) || ''), v = old.replace(re, rep); if (v !== old) { this.set([id], k, v); n++; } }
      this.status(`Changed ${n} file${n === 1 ? '' : 's'}`);
    } else if (kind === 'fromfile') {
      const pat = $('#tlPattern', pane).value; LS.set('tePattern', pat); let n = 0;
      for (const id of ids) { const m = this.matchFile(id, pat); if (m) { for (const [f, v] of Object.entries(m)) this.set([id], f, v); n++; } }
      this.status(`Filled ${n} of ${ids.length} from file names`);
    } else if (kind === 'paste') {
      const lines = $('#tlLines', pane).value.replace(/\r/g, '').split('\n'); if (lines.at(-1) === '') lines.pop();
      ids.forEach((id, i) => { if (lines[i] != null) this.set([id], k, lines[i].trim()); });
      this.status(`Filled ${Math.min(lines.length, ids.length)} files`);
    }
    this.renderPanel();
  },

  // ---------------------------------------------------------------- inline cell editing (double-click / F2)
  editCell(id, k) {
    if (!['title', 'artist', 'album', 'track', 'year', 'genre', 'album_artist', 'disc', 'composer'].includes(k)) k = 'title';
    this.scrollTo(id);
    const row = $(`.tp-row[data-id="${id}"]`, this.el), cell = row && $(`[data-k="${k}"]`, row); if (!cell) return;
    const inp = h('input', { class: 'tp-cell-edit', value: this.val(id, k) ?? '', spellcheck: 'false' });
    cell.textContent = ''; cell.append(inp); inp.focus(); inp.select();
    this.editing = true;
    let done = false;
    const finish = (save, move) => {
      if (done) return; done = true; this.editing = false;
      if (save) this.set([id], k, inp.value);
      this.redraw = true; this.drawRows(); this.renderPanel();
      if (move) { const i = this.view.indexOf(id) + move, nid = this.view[i]; if (nid) { this.selectOnly(nid); this.editCell(nid, k); } }
      else $('#tpList', this.el).focus();
    };
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true, e.shiftKey ? -1 : 0); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); finish(true, e.key === 'ArrowDown' ? 1 : -1); }
    });
    inp.addEventListener('blur', () => finish(true));
  },
  selectOnly(id) { this.sel = new Set([id]); this.anchor = this.focus = id; this.paintSel(); this.renderPanel(); this.renderInfo(); },
  /** Selection changes only restyle the rows on screen (rebuilding them would break double-clicks). */
  paintSel() { for (const r of $$('.tp-row', this.el)) { r.classList.toggle('sel', this.sel.has(r.dataset.id)); r.classList.toggle('focus', r.dataset.id === this.focus); } },

  // ---------------------------------------------------------------- events
  bind() {
    const el = this.el, list = $('#tpList', el);
    list.addEventListener('scroll', () => { $('#tpHead', el).scrollLeft = list.scrollLeft; this.drawRows(); }, { passive: true });
    new ResizeObserver(() => this.drawRows(true)).observe(list);
    list.addEventListener('mousedown', (e) => {
      const row = e.target.closest('.tp-row'); if (!row || e.button > 2) return;
      if (e.target.closest('.tp-cell-edit')) return;
      const id = row.dataset.id;
      if (e.button === 2 && this.sel.has(id)) return;
      if (e.shiftKey && this.anchor) {
        const a = this.view.indexOf(this.anchor), b = this.view.indexOf(id);
        if (!e.ctrlKey) this.sel.clear();
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) this.sel.add(this.view[i]);
      } else if (e.ctrlKey || e.metaKey) { this.sel.has(id) ? this.sel.delete(id) : this.sel.add(id); this.anchor = id; }
      else { this.sel = new Set([id]); this.anchor = id; }
      this.focus = id; this.paintSel(); this.renderPanel(); this.renderInfo();
    });
    list.addEventListener('dblclick', (e) => { const row = e.target.closest('.tp-row'), cell = e.target.closest('[data-k]'); if (row) this.editCell(row.dataset.id, cell?.dataset.k); });
    list.addEventListener('contextmenu', (e) => {
      const row = e.target.closest('.tp-row'); if (!row) return; e.preventDefault();
      const ids = this.selIds(), id = row.dataset.id;
      Menu.show(e.clientX, e.clientY, [
        { label: 'Edit title  (F2)', act: () => this.editCell(id, 'title') },
        (() => { const al = S.albumById.get(S.tracks[id]?.album_id); const only = al && this.ids && this.ids.length === al.tracks.length && al.tracks.every((x) => this.ids.includes(x));
          return al && !only ? { label: 'Edit album', icon: 'disc', act: async () => { await this.open(al.tracks, { focus: id }); this.sel = new Set(this.view.length ? this.view : al.tracks); this.anchor = this.focus = id; this.renderAll(); } } : null; })(),
        { label: 'Play', act: () => P.playList(ids.length ? ids : [id], 0) },
        { label: 'Play next', act: () => P.playNext(ids) },
        '-',
        { label: 'Album Auto-Tagger…', act: () => AutoTagger.launch(ids) },
        { label: 'Find artwork online…', act: () => ArtFinder.launch(ids) },
        { label: 'Copy tags', act: () => this.runTool('copy') }, { label: 'Paste tags', act: () => this.runTool('pastetags') },
        '-',
        { label: 'Undo changes to these files', act: () => { for (const x of ids) { this.edits.delete(x); this.covers.delete(x); } this.renderPanel(); this.dirtyUi(); } },
        { label: 'Show in folder', act: () => api(`/api/reveal/${id}`, { method: 'POST' }).catch(() => {}) },
      ]);
    });
    list.addEventListener('keydown', (e) => {
      e.stopPropagation();
      const i = this.view.indexOf(this.focus);
      const page = Math.max(1, Math.floor(list.clientHeight / this.ROW) - 1);
      const to = { ArrowDown: i + 1, ArrowUp: i - 1, PageDown: i + page, PageUp: i - page, Home: 0, End: this.view.length - 1 }[e.key];
      if (to !== undefined) {
        e.preventDefault();
        const ni = clamp(to, 0, this.view.length - 1), id = this.view[ni]; if (!id) return;
        if (e.shiftKey && this.anchor) { this.sel.clear(); const a = this.view.indexOf(this.anchor); for (let k = Math.min(a, ni); k <= Math.max(a, ni); k++) this.sel.add(this.view[k]); }
        else { this.sel = new Set([id]); this.anchor = id; }
        this.focus = id; this.scrollTo(id); this.drawRows(); this.paintSel(); this.renderPanel(); this.renderInfo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); this.sel = new Set(this.view); this.paintSel(); this.renderPanel(); this.renderInfo(); }
      else if (e.key === 'F2' || e.key === 'Enter') { e.preventDefault(); if (this.focus) this.editCell(this.focus, 'title'); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); this.save(); }
    });
    // header: sort by clicking, resize by dragging the edge
    $('#tpHead', el).addEventListener('pointerdown', (e) => {
      const rz = e.target.closest('[data-rz]');
      if (rz) {
        e.preventDefault(); e.stopPropagation();
        const k = rz.dataset.rz, x0 = e.clientX, w0 = this.cols().find((c) => c[0] === k)[2];
        const move = (ev) => { this.colW[k] = Math.max(36, Math.round(w0 + ev.clientX - x0)); this.renderHead(); this.sizeRows(); this.drawRows(true); };
        const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); LS.set('tpCols', this.colW); };
        addEventListener('pointermove', move); addEventListener('pointerup', up);
        return;
      }
      const th = e.target.closest('[data-sort]'); if (!th) return;
      const k = th.dataset.sort;
      this.sortDir = this.sortKey === k ? -this.sortDir : 1; this.sortKey = k;
      this.applyView(); this.renderHead(); this.drawRows(true);
    });
    // the splitter between the fields and the list
    $('#tpSplit', el).addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const main = $('.tp-main', el), x0 = e.clientX, w0 = this.panelW;
      const move = (ev) => { this.panelW = clamp(w0 + ev.clientX - x0, 240, 640); main.style.setProperty('--panel-w', this.panelW + 'px'); };
      const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); LS.set('tpPanelW', this.panelW); };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    });
    // fields
    el.addEventListener('input', (e) => {
      const t = e.target;
      if (t.dataset.tf) { this.set(this.selIds(), t.dataset.tf, t.value); t.placeholder = ''; }
      else if (t.id === 'tpFilter') { this.filter = t.value; clearTimeout(this.ft); this.ft = setTimeout(() => { this.applyView(); this.sizeRows(); $('#tpList', el).scrollTop = 0; this.drawRows(true); this.renderInfo(); }, 120); }
      else if (t.id === 'tlPattern') this.previewPattern();
    });
    el.addEventListener('change', (e) => { if (e.target.dataset.tc === 'compilation') this.set(this.selIds(), 'compilation', e.target.checked); });
    el.addEventListener('toggle', (e) => { if (e.target.classList?.contains('tp-more')) LS.set('tpMore', e.target.open); }, true);
    el.addEventListener('keydown', (e) => {
      if (e.target.closest('.tp-panel, .tp-toolpane, .tp-filter')) e.stopPropagation();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); this.save(); }
      if (e.key === 'Enter' && e.target.matches('.tp-panel input[data-tf]')) { e.preventDefault(); e.target.blur(); }
    });
    el.addEventListener('click', (e) => {
      const tp = e.target.closest('[data-tp]')?.dataset.tp;
      if (tp === 'save') return this.save();
      if (tp === 'revert') { Promise.resolve(!this.dirty() || Ask.confirm('Undo every unsaved change?', '', 'Undo all', true)).then((ok) => { if (!ok) return; this.edits.clear(); this.covers.clear(); this.renderPanel(); this.dirtyUi(); this.status(); }); return; }
      if (tp === 'autotag') return AutoTagger.launch(this.selIds().length ? this.selIds() : this.view.slice(0, 1));
      if (tp === 'artfind') return ArtFinder.launch(this.selIds());
      if (tp === 'all') { Promise.resolve(!this.dirty() || Ask.confirm('Discard unsaved tag changes?', '', 'Discard', true)).then((ok) => { if (ok) { this.edits.clear(); this.covers.clear(); this.load(null); } }); return; }
      if (tp === 'popout') return this.popout();
      const tool = e.target.closest('[data-tool]')?.dataset.tool; if (tool) return this.runTool(tool);
      const ap = e.target.closest('[data-apply]')?.dataset.apply; if (ap) return this.apply(ap);
      const dd = e.target.closest('[data-dd]'); if (dd) { e.preventDefault(); return this.ddMenu(dd.dataset.dd, dd); }
    });
    el.addEventListener('contextmenu', (e) => { if (e.target.closest('#tpArt')) { e.preventDefault(); this.artMenu(e.clientX, e.clientY); } });
    el.addEventListener('paste', (e) => {
      const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/'));
      if (f && !e.target.closest('input, textarea')) { e.preventDefault(); this.coverFromFile(f); }
    });
    el.addEventListener('dragover', (e) => { if (e.target.closest('#tpArt') && [...e.dataTransfer.types].some((t) => t === 'Files' || t === 'text/uri-list')) { e.preventDefault(); $('#tpArt', el).classList.add('drop'); } });
    el.addEventListener('dragleave', (e) => { if (e.target.closest('#tpArt')) $('#tpArt', el)?.classList.remove('drop'); });
    el.addEventListener('drop', (e) => {
      if (!e.target.closest('#tpArt')) return;
      e.preventDefault(); $('#tpArt', el).classList.remove('drop');
      const f = [...(e.dataTransfer.files || [])].find((x) => x.type.startsWith('image/'));
      const u = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '').trim();
      if (f) this.coverFromFile(f); else if (/^https?:\/\//.test(u)) this.coverFromUrl(u);
    });
  },
  async popout() {
    if (this.dirty() && !(await Ask.confirm('Open in its own window?', 'Unsaved changes stay in this tab.', 'Open'))) return;
    const k = Handoff.put({ ids: this.ids, label: this.label });
    if (Win.open('tags', { h: k }, { w: 1280, h: 820, title: 'Tag editor — Meowzter', fallback: POP ? null : () => TagTab.show() })) { if (!POP) TagTab.hide(); }
  },

  // ---------------------------------------------------------------- saving (in the background)
  async save() {
    // songs that stream (no file yet): the new details are kept with the song, and go into the file
    // when it's downloaded
    for (const id of [...this.edits.keys()].filter((x) => S.tracks[x]?.lazy)) {
      const e = this.edits.get(id), t = S.tracks[id];
      for (const k of ['title', 'artist', 'album', 'year', 'genre', 'track', 'disc', 'album_artist', 'composer']) if (k in e) t[k] = /^(year|track|disc)$/.test(k) ? (+e[k] || 0) : e[k];
      const m = Stream.metas.get(id); if (m) { for (const k of ['title', 'artist', 'album']) if (k in e) m[k] = e[k]; t.meta = m; }
      this.edits.delete(id); Stream.save();
    }
    const ids = new Set([...this.edits.keys(), ...this.covers.keys()].filter((x) => !S.tracks[x]?.lazy));
    if (!ids.size) { this.dirtyUi(); this.redraw = true; this.drawRows(); this.renderPanel(); return this.status('Saved'); }
    const groups = new Map(); // one request per artwork choice
    for (const id of ids) {
      const c = this.covers.get(id), key = c ? (c.remove ? 'remove' : c.url || c.data_b64) : '';
      if (!groups.has(key)) groups.set(key, { cover: c, items: [] });
      groups.get(key).items.push(id);
    }
    let queued = 0;
    try {
      for (const { cover, items } of groups.values()) {
        const edits = items.map((id) => ({ id, ...(this.edits.get(id) || {}), ...(cover?.remove ? { remove_art: true } : {}) }));
        const body = { edits, embed_art: LS.get('embedArt', true), folder_art: LS.get('folderArt', false) };
        if (cover && !cover.remove) body.cover = cover.data_b64 ? { data_b64: cover.data_b64 } : { url: cover.url };
        const r = await api('/api/tags', { method: 'PUT', body });
        if (body.cover) ArtNow.set(items, body.cover.data_b64 || body.cover.url);
        queued += r.queued || 0;
      }
    } catch (e) { return this.status(`Couldn't save: ${e.message}`); }
    for (const id of ids) { const e = this.edits.get(id); if (e) this.applied.set(id, { ...(this.applied.get(id) || {}), ...e }); }
    this.edits.clear(); this.covers.clear();
    this.dirtyUi(); this.renderPanel();
    this.status(`Saving ${queued} file${queued === 1 ? '' : 's'} in the background…`);
    Jobs.expect = true; Jobs.watch(); Remote.post({ type: 'jobs' });
  },
  /** After the files have been written and the library reloaded: show what's really in them now. */
  afterWrite() {
    if (!this.el) return;
    for (const id of this.applied.keys()) this.full.delete(id);
    this.applied.clear();
    this.refreshList(); this.sizeRows(); this.redraw = true; this.drawRows(true); this.renderPanel(); this.renderInfo(); this.status();
  },
};

/** The Tags tab: pinned at the end of the tab strip, it swaps the library for the full-page editor. */
const TagTab = {
  on: false,
  show() {
    // (v30) from an open album (Edit tags) or the lyrics: they're put away, so you land on the Tags tab
    if (Stage.open) Stage.hide();
    if (Fsl.open) Fsl.toggle(false);
    if (this.on) return;
    if (!POP && !SlskTab.on) Tabs.save();
    SlskTab.hide();
    this.on = true;
    document.body.classList.add('tags-mode');
    const root = $('#tagPage'); root.hidden = false;
    TagPage.mount(root);
    if (!TagPage.all.length) TagPage.load(TagPage.ids);
    else { TagPage.refreshList(); TagPage.renderAll(); }
    Tabs.render();
    requestAnimationFrame(() => $('#tpList')?.focus());
  },
  hide() {
    if (!this.on) return;
    this.on = false;
    document.body.classList.remove('tags-mode');
    $('#tagPage').hidden = true;
    Tabs.render();
  },
};

/* Album Auto-Tagger, MusicBee style, in its own window: search an album on MusicBrainz, iTunes and
   Deezer, pick a release, tick what to take from it, check how its tracks line up with your files,
   then Apply (written in the background). */
const AutoTagger = {
  launch(ids) {
    ids = (ids || []).filter((id) => S.tracks[id]);
    if (!ids.length) return toast('Select some songs first');
    // a whole album: take every song of the album(s) the selection touches
    const albums = new Set(ids.map((id) => S.tracks[id].album_id));
    // one song: everything in its folder is listed (to match against the release), only that one ticked
    let only = null;
    if (ids.length === 1) {
      only = ids[0];
      const dir = (p) => String(p || '').replace(/[\\/][^\\/]*$/, '');
      const d0 = dir(S.tracks[only].path);
      const folder = Object.values(S.tracks).filter((t) => t && !t.lazy && !t.live && t.path && dir(t.path) === d0).map((t) => t.id);
      ids = folder.length ? folder : [...albums].flatMap((a) => S.albumById.get(a)?.tracks || []);
    } else if (albums.size === 1) ids = [...albums].flatMap((a) => S.albumById.get(a)?.tracks || []);
    const k = Handoff.put({ ids, only });
    const here = () => this.mount(this.modalRoot(), ids, only);
    if (!Win.open('autotag', { h: k }, { w: 980, h: 780, title: 'Album Auto-Tagger', fallback: here })) here();
  },
  modalRoot() {
    $('#modalRoot').innerHTML = `<div class="modal-wrap" id="atWrap"><div class="modal win-modal" role="dialog" aria-label="Album Auto-Tagger"><header class="win-title"><h2>Album Auto-Tagger</h2><button class="icon-btn" data-at="x" aria-label="Close">${icon('x')}</button></header><div class="win-body" id="atRoot"></div></div></div>`;
    $('#atWrap').addEventListener('click', (e) => { if (e.target.closest('[data-at="x"]')) $('#modalRoot').innerHTML = ''; });
    return $('#atRoot');
  },
  /* Everything here can be edited by hand — with or without a release found online: tick a field to
     write it (typing in one ticks it), edit any song's number, artist or title, and choose the cover on
     its own — keep the one you have, take one found online (‹ › to look through them), or use a file.
     So good tags with a blurry cover, or a good cover with wrong tags, are both one click to fix. */
  FIELDS: [['album_artist', 'album artist'], ['album', 'album'], ['year', 'year'], ['genre', 'genre'], ['composer', 'composer'], ['publisher', 'publisher']],
  async mount(root, ids, only) {
    this.root = root; this.ids = ids.filter((id) => S.tracks[id]); this.only = only || null;
    this.ids.sort((a, b) => ((S.tracks[a].disc || 1) - (S.tracks[b].disc || 1)) || ((S.tracks[a].track || 0) - (S.tracks[b].track || 0)));
    const t0 = S.tracks[this.ids[0]] || {};
    this.results = null; this.rel = null; this.pick = -1; this.arts = []; this.artI = 0; this.artMode = 'keep'; this.artFile = null; this.skip = new Set(this.only ? this.ids.filter((x) => x !== this.only) : []);
    this.write = new Set(); this.titles = false; this.rows = new Map(); this.cur = new Map();
    this.on = LS.get('atFields2', { album_artist: true, album: true, year: true, genre: true, publisher: true, disc: true, composer: false, artwork: true, titles: true });
    const al = S.albumById.get(t0.album_id);
    root.innerHTML = `<div class="at">
      <div class="at-search">
        <label>album artist:<input class="field" id="atArtist" value="${esc(t0.album_artist || t0.artist || '')}"></label>
        <label>track on album:<input class="field" id="atTrack" placeholder="(optional)"></label>
        <label class="n">disc #<input class="field" id="atDisc" value="${esc(t0.disc || '')}"></label>
        <label>album:<input class="field" id="atAlbum" value="${esc(t0.album || '')}"></label>
        <label class="n">tracks on disc:<input class="field" id="atCount" value="${this.ids.length}" readonly></label>
        <div class="at-btns"><button class="btn default" data-at="find">Find</button><button class="btn" data-at="cancel">Cancel</button></div>
      </div>
      <div class="at-results"><div class="at-rhead"><span>type</span><span>country</span><span>year</span><span>album</span><span>album artist</span><span>publisher</span><span>tracks</span><span>source</span></div><div class="at-rlist" id="atList"><div class="at-msg">Press Find to search MusicBrainz, iTunes and Deezer — or just edit the tags below.</div></div></div>
      <div class="at-mid">
        <div class="at-art">
          <div class="at-art-img" id="atArt"><button class="icon-btn at-prev" data-at="artprev" aria-label="Previous cover" hidden>${icon('left')}</button><button class="icon-btn at-next" data-at="artnext" aria-label="Next cover" hidden>${icon('right')}</button></div>
          <div class="at-art-size muted" id="atArtSize"></div>
          <div class="seg at-artmode" role="radiogroup" aria-label="Cover">
            <button data-artmode="keep" aria-pressed="true">Keep</button><button data-artmode="found" aria-pressed="false" disabled>Found</button><button data-artmode="file" aria-pressed="false">File…</button>
          </div>
          <p class="muted at-art-tip">Drop or paste an image here too.</p>
          <input type="file" id="atArtFile" accept="image/*" hidden>
        </div>
        <div class="at-fields" id="atFields"></div>
        <div class="at-apply"><button class="btn default" data-at="apply" disabled>Apply</button><button class="btn" data-at="reset">Reset</button><span class="muted" id="atNote"></span></div>
      </div>
      <div class="at-tracks"><div class="at-thead"><span><input type="checkbox" id="atTitlesOn" title="Write song numbers, artists and titles" aria-label="Write song numbers, artists and titles"></span><span>#</span><span>artist</span><span>title</span><span>time</span><span>original title</span><span>time</span><span>filename</span></div><div class="at-tlist" id="atTracks"></div></div>
    </div>`;
    this.curArt = al?.has_art ? coverUrl(al, 'large') : null;
    root.addEventListener('click', (e) => this.onClick(e));
    root.addEventListener('change', (e) => this.onChange(e));
    root.addEventListener('input', (e) => this.onInput(e));
    root.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && e.target.closest('.at-search')) this.find(); });
    root.addEventListener('dragover', (e) => { if (e.target.closest('.at-art')) e.preventDefault(); });
    root.addEventListener('drop', (e) => {
      if (!e.target.closest('.at-art')) return;
      e.preventDefault();
      const f = [...(e.dataTransfer.files || [])].find((x) => x.type.startsWith('image/'));
      const u = (e.dataTransfer.getData('text/uri-list') || '').trim();
      if (f) this.useFile(f); else if (/^https?:\/\//.test(u)) { this.arts.unshift({ url: u }); this.artI = 0; this.setArtMode('found'); }
    });
    root.addEventListener('paste', (e) => {
      if (e.target.closest('input, textarea')) return;
      const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/')); if (f) { e.preventDefault(); this.useFile(f); }
    });
    // what the files say now
    try { for (const f of await api('/api/tags/read', { body: { ids: this.ids } })) this.cur.set(f.id, f); } catch {}
    for (const id of this.ids) { const c = this.cur.get(id) || S.tracks[id]; this.rows.set(id, { no: String(c.track ?? ''), artist: c.artist || '', title: c.title || '' }); }
    this.renderFields(); this.renderTracks(); this.renderArt();
    if (t0.album) this.find();
  },
  /** The files' current value of a field: the shared one, or null when they differ. */
  curVal(k) {
    const vs = new Set(this.ids.map((id) => String((this.cur.get(id) || S.tracks[id] || {})[k] ?? '')));
    return vs.size === 1 ? [...vs][0] : null;
  },
  relVal(k) { const r = this.rel; if (!r) return null; return { album_artist: r.artist, album: r.title, year: (r.date || '').slice(0, 4), genre: r.genre || '', publisher: r.label || '', composer: null }[k] ?? null; },
  renderFields() {
    const r = this.rel, row = (k, label) => {
      const cur = this.curVal(k), v = this.fv?.[k] ?? (r && this.relVal(k) != null ? this.relVal(k) : cur ?? '');
      const changed = this.write.has(k);
      return `<label class="check"><input type="checkbox" data-w="${k}"${changed ? ' checked' : ''}> ${label}:</label><input class="field${changed ? ' ed' : ''}" data-av="${k}" value="${esc(v)}" placeholder="${cur == null ? '‹ different in each file ›' : ''}" title="${cur == null ? 'The files have different values' : `Now: ${esc(cur || '(empty)')}`}">`;
    };
    const discs = r ? Math.max(1, ...(r.tracks || []).map((t) => t.disc || 1)) : this.curVal('disc_total') || '';
    const dw = this.write.has('disc');
    $('#atFields', this.root).innerHTML = this.FIELDS.map(([k, l]) => row(k, l)).join('')
      + `<label class="check"><input type="checkbox" data-w="disc"${dw ? ' checked' : ''}> disc number:</label><span class="at-of"><input class="field${dw ? ' ed' : ''}" data-av="disc" value="${esc(this.fv?.disc ?? (r ? this.discNo() : this.curVal('disc') ?? ''))}"> of <input class="field${dw ? ' ed' : ''}" data-av="disc_total" value="${esc(this.fv?.disc_total ?? discs)}"></span>`;
    this.syncApply();
  },
  discNo() { return $('#atDisc', this.root)?.value || ''; },
  /** Pair the release's tracks with your files: by disc and track number when you have them, else in order. */
  pairs() {
    const remote = (this.rel?.tracks || []).slice(), disc = +this.discNo() || 0;
    const pool = disc ? remote.filter((t) => (t.disc || 1) === disc) : remote;
    const byNo = new Map(pool.map((t) => [`${t.disc || 1}-${t.no}`, t]));
    const numbered = this.ids.every((id) => S.tracks[id].track);
    return this.ids.map((id, i) => {
      const t = S.tracks[id];
      const m = !pool.length ? null : pool.length === this.ids.length ? pool[i] : numbered ? byNo.get(`${disc || t.disc || 1}-${t.track}`) || pool[i] : pool[i];
      return [id, m || null];
    });
  },
  renderTracks() {
    $('#atTitlesOn', this.root).checked = this.titles;
    $('#atTracks', this.root).innerHTML = this.pairs().map(([id, m], i) => {
      const t = S.tracks[id], row = this.rows.get(id), off = m && m.length_ms && Math.abs(m.length_ms / 1000 - t.duration) > 8;
      return `<div class="at-tr${i % 2 ? ' odd' : ''}${off ? ' off' : ''}${this.skip.has(id) ? ' skip' : ''}"><input type="checkbox" data-tk="${id}"${this.skip.has(id) ? '' : ' checked'} aria-label="Change this song">
        <input class="field at-cell n" data-tc="no" data-id="${id}" value="${esc(row.no)}" aria-label="Track number"><input class="field at-cell" data-tc="artist" data-id="${id}" value="${esc(row.artist)}" aria-label="Artist"><input class="field at-cell" data-tc="title" data-id="${id}" value="${esc(row.title)}" aria-label="Title">
        <span>${m?.length_ms ? fmt(m.length_ms / 1000) : ''}</span>
        <span title="${esc(t.title)}">${esc(t.title)}</span><span>${fmt(t.duration)}</span><span title="${esc(baseName(t.path))}">${esc(baseName(t.path))}</span></div>`;
    }).join('');
  },
  // ---------------------------------------------------------------- the cover
  renderArt() {
    const box = $('#atArt', this.root), size = $('#atArtSize', this.root);
    let url = null, label = '';
    if (this.artMode === 'keep') { url = this.curArt; const a = this.cur.get(this.ids[0])?.art; label = url ? `Current cover${a ? ` · ${a[0]} × ${a[1]} px` : ''}` : 'No cover now'; }
    else if (this.artMode === 'found') { const c = this.arts[this.artI]; url = c?.url; label = c ? `${c.w ? `${c.w} × ${c.h} px` : 'Loading…'}${this.arts.length > 1 ? ` · ${this.artI + 1} of ${this.arts.length}` : ''}${c.from ? ` · ${c.from}` : ''}` : ''; }
    else if (this.artMode === 'file') { url = this.artFile?.data; label = this.artFile ? `${this.artFile.name}${this.artFile.w ? ` · ${this.artFile.w} × ${this.artFile.h} px` : ''}` : 'Pick an image file'; }
    box.style.backgroundImage = url ? `url("${url}")` : '';
    box.classList.toggle('empty', !url);
    size.textContent = label;
    $('[data-at="artprev"]', this.root).hidden = $('[data-at="artnext"]', this.root).hidden = !(this.artMode === 'found' && this.arts.length > 1);
    $$('[data-artmode]', this.root).forEach((b) => b.setAttribute('aria-pressed', b.dataset.artmode === this.artMode));
    $('[data-artmode="found"]', this.root).disabled = !this.arts.length;
    this.syncApply();
  },
  setArtMode(m) { this.artMode = m; this.renderArt(); },
  /** Collect every cover the release and the other results have, and measure each one. */
  async gatherArts(i) {
    const urls = [];
    const add = (u, from) => { if (u && !urls.some((x) => x.url === u)) urls.push({ url: u, from }); };
    add(this.rel?.cover_full, SOURCES[this.results?.[i]?.source]); for (const u of this.rel?.cover_alts || []) add(u, SOURCES[this.results?.[i]?.source]);
    for (const r of this.results || []) add(r.cover_full, SOURCES[r.source]);
    this.arts = urls; this.artI = 0;
    if (this.on.artwork && urls.length && this.artMode === 'keep' && !this.touchedArt) this.artMode = 'found';
    this.renderArt();
    await Promise.all(urls.map((c) => new Promise((res) => { const im = new Image(); im.onload = () => { c.w = im.naturalWidth; c.h = im.naturalHeight; res(); }; im.onerror = () => { c.bad = true; res(); }; im.src = c.url; })));
    if (this.pick !== i) return;
    this.arts = urls.filter((c) => !c.bad && c.w > 50).sort((a, b) => (urls.indexOf(a) === 0 ? -1 : urls.indexOf(b) === 0 ? 1 : b.w - a.w));
    this.artI = 0;
    if (!this.arts.length && this.artMode === 'found') this.artMode = 'keep';
    this.renderArt();
  },
  useFile(f) {
    const rd = new FileReader();
    rd.onload = () => { const im = new Image(); im.onload = () => { this.artFile = { name: f.name || 'Pasted image', data: rd.result, w: im.naturalWidth, h: im.naturalHeight }; this.touchedArt = true; this.setArtMode('file'); }; im.src = rd.result; };
    rd.readAsDataURL(f);
  },
  // ---------------------------------------------------------------- results
  async find() {
    const artist = $('#atArtist', this.root).value, album = $('#atAlbum', this.root).value, track = $('#atTrack', this.root).value;
    const list = $('#atList', this.root);
    list.innerHTML = '<div class="at-msg">searching…</div>';
    const q = `artist=${encodeURIComponent(artist)}&album=${encodeURIComponent(album || track)}`;
    const all = await Promise.all(Object.keys(SOURCES).map((s) => api(`/api/lookup/search?source=${s}&${q}`).catch(() => null)));
    const failed = all.filter((x) => x === null).length;
    this.results = all.flatMap((x) => x || []);
    const n = this.ids.length;
    this.results.sort((a, b) => (Math.abs((a.track_count ?? 99) - n) - Math.abs((b.track_count ?? 99) - n)));
    if (!this.results.length) { list.innerHTML = `<div class="at-msg">${failed === 3 ? 'Couldn\'t reach MusicBrainz, iTunes or Deezer. Check your internet connection — you can still edit the tags and cover by hand.' : 'No releases found. Try a shorter album name — or edit the tags below by hand.'}</div>`; return; }
    list.innerHTML = this.results.map((r, i) => `<div class="at-r${i % 2 ? ' odd' : ''}${r.track_count === n ? ' match' : ''}" data-r="${i}"><span>${esc(r.format || 'Album')}</span><span>${esc(r.country || '')}</span><span>${esc((r.date || '').slice(0, 4))}</span><span>${esc(r.title)}</span><span>${esc(r.artist)}</span><span>${esc(r.label || '')}</span><span>${r.track_count ?? ''}</span><span>${SOURCES[r.source]}</span></div>`).join('');
    this.choose(0);
  },
  async choose(i) {
    const hit = this.results?.[i]; if (!hit) return;
    this.pick = i;
    $$('.at-r', this.root).forEach((r) => r.classList.toggle('sel', +r.dataset.r === i));
    $('#atNote', this.root).textContent = 'Loading the release…';
    try { this.rel = await api(`/api/lookup/release?source=${hit.source}&id=${encodeURIComponent(hit.id)}`); }
    catch (e) { $('#atNote', this.root).textContent = `Couldn't load it: ${e.message}`; return; }
    if (this.pick !== i) return;
    $('#atNote', this.root).textContent = this.rel.tracks?.length !== this.ids.length ? `It has ${this.rel.tracks?.length || 0} tracks, you have ${this.ids.length} — check the pairing below.` : '';
    // the release fills the boxes; the fields you usually take are ticked (the ones you've typed in stay yours)
    this.fv = Object.fromEntries(Object.entries(this.fv || {}).filter(([k]) => this.typed?.has(k)));
    for (const [k] of this.FIELDS) if (!this.typed?.has(k) && this.relVal(k) != null) { if (this.on[k] && this.relVal(k) !== '' && this.relVal(k) !== this.curVal(k)) this.write.add(k); else this.write.delete(k); }
    if (this.on.disc && !this.typed?.has('disc')) { this.write.add('disc'); }
    for (const [id, m] of this.pairs()) if (m && !this.typedRows?.has(id)) this.rows.set(id, { no: String(m.no ?? ''), artist: m.artist || S.tracks[id].artist || '', title: m.title || '' });
    if (this.on.titles) this.titles = true;
    this.renderFields(); this.renderTracks();
    this.gatherArts(i);
  },
  // ---------------------------------------------------------------- editing
  onInput(e) {
    const av = e.target.dataset.av;
    if (av) {
      const k = av === 'disc_total' ? 'disc' : av;
      (this.fv ||= {})[av] = e.target.value; (this.typed ||= new Set()).add(k); this.write.add(k);
      const box = $(`[data-w="${k}"]`, this.root); if (box) box.checked = true;
      $$(`[data-av="${av}"]`, this.root).forEach((x) => x.classList.add('ed'));
      return this.syncApply();
    }
    const tc = e.target.dataset.tc;
    if (tc) {
      const id = e.target.dataset.id, row = this.rows.get(id); row[tc] = e.target.value;
      (this.typedRows ||= new Set()).add(id); this.titles = true; $('#atTitlesOn', this.root).checked = true;
      e.target.classList.add('ed'); this.syncApply();
    }
  },
  onChange(e) {
    const w = e.target.dataset.w;
    if (w) { if (e.target.checked) this.write.add(w); else this.write.delete(w); this.on[w] = e.target.checked; LS.set('atFields2', this.on); return this.syncApply(); }
    if (e.target.id === 'atTitlesOn') { this.titles = e.target.checked; this.on.titles = this.titles; LS.set('atFields2', this.on); return this.syncApply(); }
    if (e.target.id === 'atArtFile') { const f = e.target.files?.[0]; if (f) this.useFile(f); e.target.value = ''; }
  },
  changes() { return this.write.size + (this.titles ? 1 : 0) + (this.artMode !== 'keep' && (this.artMode !== 'file' || this.artFile) && (this.artMode !== 'found' || this.arts[this.artI]) ? 1 : 0); },
  syncApply() {
    const n = this.changes(), b = $('[data-at="apply"]', this.root); if (!b) return;
    b.disabled = !n;
    const parts = [...this.write].map((k) => (this.FIELDS.find((f) => f[0] === k)?.[1] || 'disc number'));
    if (this.titles) parts.push('songs');
    if (this.artMode !== 'keep' && n) parts.push('cover');
    b.title = n ? `Write: ${parts.join(', ')}` : 'Nothing to change yet';
  },
  onClick(e) {
    const r = e.target.closest('[data-r]'); if (r) return this.choose(+r.dataset.r);
    const tk = e.target.closest('[data-tk]'); if (tk) { tk.checked ? this.skip.delete(tk.dataset.tk) : this.skip.add(tk.dataset.tk); tk.closest('.at-tr').classList.toggle('skip', !tk.checked); return; }
    const am = e.target.closest('[data-artmode]');
    if (am) { this.touchedArt = true; this.on.artwork = am.dataset.artmode !== 'keep'; LS.set('atFields2', this.on); if (am.dataset.artmode === 'file') { $('#atArtFile', this.root).click(); if (!this.artFile) return; } return this.setArtMode(am.dataset.artmode); }
    const a = e.target.closest('[data-at]')?.dataset.at;
    if (a === 'artprev' || a === 'artnext') { const n = this.arts.length; this.artI = (this.artI + (a === 'artnext' ? 1 : -1) + n) % n; return this.renderArt(); }
    if (a === 'find') this.find();
    else if (a === 'cancel') POP ? closeWin() : ($('#modalRoot').innerHTML = '');
    else if (a === 'reset') { this.write.clear(); this.titles = false; this.fv = null; this.typed = null; this.typedRows = null; this.rel = null; this.artMode = 'keep'; this.touchedArt = false; for (const id of this.ids) { const c = this.cur.get(id) || S.tracks[id]; this.rows.set(id, { no: String(c.track ?? ''), artist: c.artist || '', title: c.title || '' }); } $$('.at-r.sel', this.root).forEach((x) => x.classList.remove('sel')); this.renderFields(); this.renderTracks(); this.renderArt(); }
    else if (a === 'apply') this.applyRelease();
  },
  async applyRelease() {
    if (!this.changes()) return;
    const v = (k) => $(`[data-av="${k}"]`, this.root)?.value ?? '';
    const common = {};
    for (const [k] of this.FIELDS) if (this.write.has(k)) common[k] = v(k);
    if (this.write.has('disc') && (v('disc') || this.typed?.has('disc'))) { common.disc = v('disc'); common.disc_total = v('disc_total'); }
    const edits = [];
    for (const [id, m] of this.pairs()) {
      if (this.skip.has(id)) continue;
      const e = { id, ...common };
      if (this.titles) {
        const row = this.rows.get(id);
        e.title = row.title; e.artist = row.artist; e.track = row.no;
        if (m && this.rel) {
          e.track_total = String((this.rel.tracks || []).filter((t) => (t.disc || 1) === (m.disc || 1)).length);
          if (!this.write.has('disc') && (this.rel.tracks || []).some((t) => (t.disc || 1) > 1)) e.disc = String(m.disc || 1);
        }
      }
      edits.push(e);
    }
    if (!edits.length) return toast('Every song is unticked');
    const body = { edits, embed_art: LS.get('embedArt', true), folder_art: LS.get('folderArt', false) };
    if (this.artMode === 'found' && this.arts[this.artI]) body.cover = { url: this.arts[this.artI].url };
    if (this.artMode === 'file' && this.artFile) body.cover = { data_b64: this.artFile.data };
    $('[data-at="apply"]', this.root).disabled = true;
    try {
      const r = await api('/api/tags', { method: 'PUT', body });
      if (body.cover) ArtNow.set(edits.map((x) => x.id), body.cover.data_b64 || body.cover.url);
      $('#atNote', this.root).textContent = `Writing ${r.queued} files in the background.`;
      Jobs.expect = true; Jobs.watch(); Remote.post({ type: 'jobs' });
      if (POP) setTimeout(() => closeWin(), 900); else setTimeout(() => { $('#modalRoot').innerHTML = ''; }, 900);
    } catch (e) { $('#atNote', this.root).textContent = `Couldn't apply: ${e.message}`; this.syncApply(); }
  },
};

/* Artwork finder, in its own window: every cover MusicBrainz, iTunes and Deezer have for the album,
   at full size, labelled with its real pixel size, biggest first. Pick one to save it. */
const ArtFinder = {
  launch(ids) {
    ids = (ids || []).filter((id) => S.tracks[id]);
    if (!ids.length) return toast('Select some songs first');
    const k = Handoff.put({ ids });
    const here = () => this.mount(AutoTagger.modalRoot(), ids);
    if (!Win.open('art', { h: k }, { w: 900, h: 720, title: 'Find artwork', fallback: here })) here();
  },
  mount(root, ids) {
    this.root = root; this.ids = ids.filter((id) => S.tracks[id]); this.sizes = {}; this.results = null;
    const t0 = S.tracks[this.ids[0]] || {};
    root.innerHTML = `<div class="af">
      <div class="at-search"><label>artist:<input class="field" id="afArtist" value="${esc(t0.album_artist || t0.artist || '')}"></label><label>album:<input class="field" id="afAlbum" value="${esc(t0.album || '')}"></label><div class="at-btns"><button class="btn default" data-af="find">Search</button></div></div>
      <p class="muted af-note">Full-size images from MusicBrainz, iTunes and Deezer, biggest first. Applies to ${this.ids.length} file${this.ids.length === 1 ? '' : 's'}. You can also drop an image here.</p>
      <div class="af-grid" id="afGrid"></div></div>`;
    root.addEventListener('click', (e) => {
      if (e.target.closest('[data-af="find"]')) return this.find();
      const c = e.target.closest('[data-pick]'); if (c) this.use(this.results[+c.dataset.pick].cover_full);
    });
    root.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') this.find(); });
    root.addEventListener('dragover', (e) => e.preventDefault());
    root.addEventListener('drop', (e) => {
      e.preventDefault();
      const f = [...(e.dataTransfer.files || [])].find((x) => x.type.startsWith('image/'));
      const u = (e.dataTransfer.getData('text/uri-list') || '').trim();
      if (f) { const rd = new FileReader(); rd.onload = () => this.use(null, rd.result); rd.readAsDataURL(f); } else if (/^https?:\/\//.test(u)) this.use(u);
    });
    this.find();
  },
  async find() {
    const g = $('#afGrid', this.root);
    g.innerHTML = '<p class="muted">Looking on MusicBrainz, iTunes and Deezer…</p>';
    const q = `artist=${encodeURIComponent($('#afArtist', this.root).value)}&album=${encodeURIComponent($('#afAlbum', this.root).value)}`;
    const all = await Promise.all(Object.keys(SOURCES).map((s) => api(`/api/lookup/search?source=${s}&${q}`).catch(() => null)));
    const seen = new Set(); this.results = [];
    // (v36) everything each source offers (not just its first 8), whether or not it looks like the same album
    for (let i = 0; i < 20; i++) for (const list of all) { const r = list?.[i]; const u = r?.cover_full || r?.cover_thumb; if (u && !seen.has(u)) { seen.add(u); this.results.push(r); } }
    if (!this.results.length) { g.innerHTML = `<p class="muted">${all.every((x) => x === null) ? 'Couldn\'t reach the artwork sources. Check your internet connection.' : 'No artwork found. Try a shorter album name.'}</p>`; return; }
    // (v30) drawn once; each picture's size arrives from the server (which reads only the start of the
    // file) and is written into its card, and the cards are put biggest first once they're all in —
    // moved, not redrawn, so nothing loads again or blinks away
    this.render();
    let left = this.results.length;
    const done = () => { if (--left === 0) this.sort(); };
    const gen = (this.gen = (this.gen || 0) + 1);
    for (const r of this.results) {
      api(`/api/lookup/imgsize?u=${encodeURIComponent(r.cover_full)}`)
        .then((d) => { this.sizes[r.cover_full] = [d.w, d.h]; }, () => { this.sizes[r.cover_full] = null; })
        .finally(() => { if (gen !== this.gen) return; this.label(r); done(); });
    }
    setTimeout(() => { if (gen === this.gen) this.sort(); }, 6000);
  },
  render() {
    const g = $('#afGrid', this.root);
    g.innerHTML = this.results.map((r, i) => `<button class="af-c" data-pick="${i}"><span class="af-size">…</span><img src="${esc(r.cover_thumb || r.cover_full)}" alt="" decoding="async"><b>${esc(r.title)}</b><span>${esc(r.artist)}${r.date ? ' · ' + esc(r.date.slice(0, 4)) : ''} · ${esc(SOURCES[r.source] || r.source)}</span></button>`).join('');
    // (v36) a small preview that won't load isn't a reason to drop the cover: try the full-size picture,
    // and if that won't show either, the card stays (marked) as long as the picture itself exists
    for (const img of $$('img', g)) img.addEventListener('error', () => {
      const c = img.closest('.af-c'), r = this.results[+c.dataset.pick];
      if (r.cover_full && img.src !== r.cover_full && !img.dataset.full) { img.dataset.full = 1; img.src = r.cover_full; return; }
      c.classList.add('noprev'); if (this.sizes[r.cover_full] === null) c.hidden = true;
    });
  },
  label(r) {
    const i = this.results.indexOf(r), el = $(`#afGrid [data-pick="${i}"] .af-size`, this.root); if (!el) return;
    const sz = this.sizes[r.cover_full];
    el.textContent = sz ? `${sz[0]} × ${sz[1]}` : '?'; el.classList.toggle('hi', !!sz && sz[0] >= 1000);
    if (sz === null && el.closest('.af-c')?.classList.contains('noprev')) el.closest('.af-c').hidden = true; // no picture there at all
  },
  sort() {
    const g = $('#afGrid', this.root); if (!g) return;
    const w = (el) => this.sizes[this.results[+el.dataset.pick]?.cover_full]?.[0] || 0;
    const cards = [...g.children].sort((a, b) => w(b) - w(a));
    if (cards.every((c, k) => g.children[k] === c)) return;
    g.append(...cards);
  },
  async use(url, data) {
    const body = { edits: this.ids.map((id) => ({ id })), embed_art: LS.get('embedArt', true), folder_art: LS.get('folderArt', false), cover: data ? { data_b64: data } : { url } };
    try {
      const r = await api('/api/tags', { method: 'PUT', body });
      ArtNow.set(this.ids, data || url);
      toast(`Saving the artwork to ${r.queued} files`);
      Jobs.expect = true; Jobs.watch(); Remote.post({ type: 'jobs' });
      if (POP) setTimeout(() => closeWin(), 700); else $('#modalRoot').innerHTML = '';
    } catch (e) { toast.err(`Couldn't save: ${e.message}`); }
  },
};

/** Old entry points (album menus, the open CD, lyrics, songs) now open the Tags tab. */
const TagEditor = {
  open: (ids, opts) => TagPage.open(ids, opts),
  openAlbum(albumId, opts = {}) {
    const a = S.albumById.get(albumId); if (!a) return;
    if (opts.tab === 'art') return ArtFinder.launch(a.tracks);
    if (opts.tab === 'lookup') return AutoTagger.launch(a.tracks);
    TagPage.open(a.tracks, { ...opts, focus: opts.detail });
  },
  close() {}, tryClose() {},
};
const TagStudio = { open: (albumId, opts = {}) => TagEditor.openAlbum(albumId, opts), close: () => {} };

/* Booklets: decorate the inside of the case. "Inside the lid" is the page you see when the case
   opens; "Under the disc" is the tray card. Scans in the album folder (booklet.jpg, inside.jpg,
   tray.jpg, back.jpg — or a Scans folder) are picked up on their own. */
const BOOKLET_SLOTS = [['inside', 'Inside the lid', 'The page you see when the case opens'], ['tray', 'Under the disc', 'The tray card beneath the disc']];
const Booklet = {
  info: new Map(),
  async get(a, fresh) {
    if (!fresh && this.info.has(a.id)) return this.info.get(a.id);
    const v = await api(`/api/booklet/${a.id}`).catch(() => ({}));
    this.info.set(a.id, v); return v;
  },
  urls(a, v) { const u = {}; for (const [k] of BOOKLET_SLOTS) u[k] = v?.[k] ? `/api/booklet/${a.id}/${k}?v=${v[k].v}` : null; return u; },
  /** Put an album's booklet into the 3D case (if the case is showing that album). */
  async dress(a, fresh) {
    if (!Stage.gl || !a) return;
    const v = a.remote ? {} : await this.get(a, fresh);
    Stage.gl.setBooklet(a.id, this.urls(a, v));
  },
  async open(a) {
    this.a = a; this.slot = 'inside';
    $('#modalRoot').innerHTML = `<div class="modal-wrap" id="bkWrap"><div class="modal bk-modal" role="dialog" aria-modal="true" aria-label="Booklet">
      <header><h2>Booklet — ${esc(a.title)}</h2><button class="icon-btn" data-bk="close" aria-label="Close">${icon('x')}</button></header>
      <div class="pane"><p class="muted" style="margin:0 0 16px">Decorate the inside of the case with scans or any picture. Drop an image on a slot, paste one (Ctrl+V), or choose a file. Scans named <i>booklet</i>, <i>inside</i>, <i>tray</i> or <i>back</i> in the album's folder are used automatically.</p>
      <div class="bk-slots" id="bkSlots"></div></div>
      <footer><span class="muted" id="bkStatus"></span><span class="spacer"></span><button class="bubble pink" data-bk="close">Done</button></footer></div></div>`;
    const w = $('#bkWrap');
    w.addEventListener('click', (e) => this.onClick(e));
    w.addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) this.upload(e.target.dataset.slot, f); });
    w.addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/')); if (f) { e.preventDefault(); this.upload(this.slot, f); } });
    w.addEventListener('dragover', (e) => { const c = e.target.closest('.bk-slot'); if (c) { e.preventDefault(); $$('.bk-slot').forEach((x) => x.classList.toggle('drop', x === c)); } });
    w.addEventListener('dragleave', (e) => { if (!w.contains(e.relatedTarget)) $$('.bk-slot').forEach((x) => x.classList.remove('drop')); });
    w.addEventListener('drop', (e) => {
      const c = e.target.closest('.bk-slot'); if (!c) return;
      e.preventDefault(); $$('.bk-slot').forEach((x) => x.classList.remove('drop'));
      const f = [...(e.dataTransfer.files || [])].find((x) => x.type.startsWith('image/'));
      const url = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '').trim();
      if (f) this.upload(c.dataset.slot, f); else if (/^https?:\/\//.test(url)) this.send(c.dataset.slot, { url });
    });
    this.render(await this.get(a, true));
  },
  close() { $('#modalRoot').innerHTML = ''; },
  status(t) { const s = $('#bkStatus'); if (s) s.textContent = t; },
  render(v) {
    const a = this.a, u = this.urls(a, v);
    $('#bkSlots').innerHTML = BOOKLET_SLOTS.map(([k, label, hint]) => {
      const it = v?.[k];
      return `<div class="bk-slot${this.slot === k ? ' sel' : ''}${it ? ' has' : ''}" data-slot="${k}" tabindex="0">
        <div class="bk-img" style="${it ? `background-image:url('${u[k]}')` : ''}">${it ? '' : `<span>${icon('book')}<br>Drop a picture here</span>`}</div>
        <div class="bk-meta"><b>${label}</b><span class="muted">${it ? `${it.w} × ${it.h} px · ${it.source === 'folder' ? `from the album folder (${esc(it.file)})` : 'added by you'}` : hint}</span></div>
        <div class="bk-btns"><label class="bubble small" style="cursor:pointer">Choose…<input type="file" accept="image/*" data-slot="${k}" hidden></label>
          <button class="bubble small" data-bk="paste" data-slot="${k}">Paste</button><button class="bubble small" data-bk="url" data-slot="${k}">URL…</button>
          ${it ? `<button class="bubble small ghost" data-bk="remove" data-slot="${k}">Remove</button>` : ''}</div></div>`;
    }).join('');
  },
  onClick(e) {
    const slot = e.target.closest('.bk-slot');
    if (slot && slot.dataset.slot !== this.slot) { this.slot = slot.dataset.slot; $$('.bk-slot').forEach((x) => x.classList.toggle('sel', x === slot)); }
    const b = e.target.closest('[data-bk]'); if (!b) { if (e.target.id === 'bkWrap') this.close(); return; }
    const k = b.dataset.slot, act = b.dataset.bk;
    if (act === 'close') this.close();
    else if (act === 'remove') api(`/api/booklet/${this.a.id}/${k}`, { method: 'DELETE' }).then(() => this.changed('Removed'));
    else if (act === 'url') Ask.prompt('Picture address', '', { placeholder: 'https://…', ok: 'Use' }).then((u) => { if (u && /^https?:\/\//.test(u)) this.send(k, { url: u }); });
    else if (act === 'paste') (async () => {
      try { for (const item of await navigator.clipboard.read()) { const ty = item.types.find((t) => t.startsWith('image/')); if (ty) return this.upload(k, await item.getType(ty)); } this.status('No picture on the clipboard'); }
      catch { this.status('Press Ctrl+V to paste a picture'); }
    })();
  },
  upload(slot, file) { const rd = new FileReader(); rd.onload = () => this.send(slot, { data_b64: rd.result }); rd.readAsDataURL(file); },
  async send(slot, body) {
    this.status('Saving…');
    try { await api(`/api/booklet/${this.a.id}/${slot}`, { method: 'PUT', body }); this.changed('Saved — open the case to see it'); }
    catch (e) { this.status(`Couldn't use that picture: ${e.message}`); }
  },
  async changed(msg) {
    const v = await this.get(this.a, true);
    if ($('#bkSlots')) this.render(v);
    this.status(msg);
    if (Stage.open && Stage.album?.id === this.a.id) { await this.dress(this.a); if (!Stage.gl?.lidOpen) Stage.gl?.toggleLid(); }
  },
};

/* The update queue: a small button in the top bar while files are being written. Click it for the list.
   When the queue empties the library reloads, so the new tags show everywhere. */
const Jobs = {
  btn: null, pop: null, timer: 0, pending: 0, version: -1, wasBusy: false, items: [],
  init() {
    this.btn = h('button', { class: 'icon-btn jobs-btn', id: 'jobsBtn', hidden: '', title: 'Tag updates', 'aria-label': 'Tag updates' });
    $('#tbStatus').append(this.btn); // status icons gather left of the search, so the search never moves
    this.btn.onclick = () => this.toggle();
    addEventListener('beforeunload', (e) => { if (this.pending > 0 && !window.ipc) { e.preventDefault(); e.returnValue = ''; } });
    this.watch();
  },
  watch() { clearTimeout(this.timer); this.poll(); },
  /** Into the history: which albums were just updated (and which files didn't take). */
  log(items) {
    this.reported ||= new Set();
    const by = new Map();
    for (const i of items) {
      if (this.reported.has(i.id) || !['done', 'failed'].includes(i.state)) continue;
      this.reported.add(i.id);
      const k = i.album || 'Songs'; const g = by.get(k) || { ok: 0, bad: 0 }; g[i.state === 'done' ? 'ok' : 'bad']++; by.set(k, g);
    }
    for (const [al, g] of [...by].slice(0, 8)) Hist.add(g.ok ? 'tag' : 'fail', `Updated ${al}`, `${g.ok} file${g.ok === 1 ? '' : 's'}${g.bad ? ` · ${g.bad} failed` : ''}`, S.albums.find((a) => a.title === al)?.id || null);
  },
  async poll() {
    let j;
    try { j = await api('/api/jobs'); } catch { this.timer = setTimeout(() => this.poll(), 2000); return; }
    this.pending = j.pending; this.items = j.items;
    const busy = j.busy;
    this.btn.hidden = !busy && !j.failed && !this.pop;
    this.btn.classList.toggle('busy', busy);
    this.btn.classList.toggle('failed', !busy && j.failed > 0);
    this.btn.innerHTML = busy ? `<span class="jobs-ring"></span><span class="jobs-n">${j.pending || ''}</span>` : j.failed ? '!' : icon('tag');
    this.btn.title = busy ? `Updating tags: ${j.pending} file${j.pending === 1 ? '' : 's'} left` : j.failed ? `${j.failed} file${j.failed === 1 ? '' : 's'} couldn't be updated` : 'Tag updates';
    if (this.pop) this.renderPop();
    if ((this.wasBusy || this.expect) && !busy) { this.expect = false; await afterTagWrite(null, Stage.album?.id); toast(j.failed ? `Tags saved — ${j.failed} file${j.failed === 1 ? '' : 's'} failed` : 'Tags saved'); this.log(j.items); }
    else if (!this.reported) this.reported = new Set(j.items.map((i) => i.id));
    this.wasBusy = busy;
    if (busy || this.pop) this.timer = setTimeout(() => this.poll(), busy ? 600 : 1500);
  },
  toggle() {
    if (this.pop) { this.pop.remove(); this.pop = null; return; }
    this.pop = h('div', { class: 'pop jobs-pop', role: 'dialog', 'aria-label': 'Tag updates' });
    document.body.append(this.pop);
    const r = this.btn.getBoundingClientRect();
    const w = Math.min(380, innerWidth - 24);
    this.pop.style.top = r.bottom + 8 + 'px'; this.pop.style.left = Math.max(12, Math.min(innerWidth - w - 12, r.right - w + 8)) + 'px';
    this.pop.addEventListener('click', async (e) => { if (e.target.closest('[data-jobs="clear"]')) { await api('/api/jobs/clear', { method: 'POST' }).catch(() => {}); this.watch(); } });
    this.pop.addEventListener('contextmenu', (e) => {
      const j = e.target.closest('.job.failed[data-job]'); e.preventDefault(); if (!j) return;
      const act = (action, ids) => api('/api/downloads/act', { body: { action, ids } }).then(() => this.watch()).catch(() => {});
      const nf = this.items.filter((i) => i.state === 'failed').length;
      Menu.show(e.clientX, e.clientY, [
        { label: 'Retry', act: () => act('retry', [+j.dataset.job]) }, { label: 'Ignore', act: () => act('ignore', [+j.dataset.job]) },
        ...(nf > 1 ? ['-', { label: `Retry all ${nf}`, act: () => act('retry', []) }, { label: `Ignore all ${nf}`, act: () => act('ignore', []) }] : []),
      ]);
    });
    this.renderPop(); this.watch();
  },
  renderPop() {
    const st = { queued: 'Waiting', writing: 'Writing…', done: 'Saved', failed: 'Failed', cancelled: 'Skipped' };
    this.pop.innerHTML = `<div class="jobs-head"><b>Tag updates</b><span class="muted">${this.pending ? `${this.pending} left` : 'All done'}</span><button class="bubble small ghost" data-jobs="clear">Clear finished</button></div>
      <div class="jobs-list">${this.items.length ? this.items.map((i) => `<div class="job ${i.state}" data-job="${i.id}" title="${esc(i.error || '')}"><span class="job-dot"></span><span class="job-t"><b>${esc(i.title)}</b><span>${esc(i.album)}</span></span><span class="job-s">${st[i.state] || i.state}${i.error ? ` — ${esc(i.error.slice(0, 60))}` : ''}</span></div>`).join('') : '<p class="muted" style="padding:10px 4px">Nothing here.</p>'}</div>`;
  },
};
addEventListener('pointerdown', (e) => { if (Jobs.pop && !Jobs.pop.contains(e.target) && !e.target.closest('#jobsBtn')) { Jobs.pop.remove(); Jobs.pop = null; } });
/** Quitting the desktop app while tags are still being written: say so, and let them choose. */
window.__cdshelfConfirmExit = () => {
  const n = Jobs.pending || 1;
  $('#modalRoot').innerHTML = `<div class="modal-wrap" id="exitWrap"><div class="modal" role="alertdialog" aria-modal="true" style="width:min(460px,100%)">
    <header><h2>Still saving tags</h2></header>
    <div class="pane"><p style="margin:0 0 6px">${n} song${n === 1 ? ' is' : 's are'} still being updated.</p>
    <p class="muted" style="margin:0">If you quit now, the song being written is finished first, then Meowzter closes. Songs still waiting won’t be changed.</p></div>
    <footer><span class="spacer"></span><button class="bubble ghost" data-exit="stay">Keep Meowzter open</button><button class="bubble pink" data-exit="quit">Quit anyway</button></footer></div></div>`;
  $('#exitWrap').addEventListener('click', (e) => {
    const b = e.target.closest('[data-exit]')?.dataset.exit;
    if (b === 'quit') window.ipc?.postMessage('exit:force');
    if (b || e.target.id === 'exitWrap') $('#modalRoot').innerHTML = '';
  });
};
function titleCase(s) {
  const small = /^(a|an|and|as|at|but|by|for|in|of|on|or|the|to|vs?\.?|via|feat\.?)$/i;
  return s.toLowerCase().split(' ').map((w, i, arr) => (i && i < arr.length - 1 && small.test(w) ? w : w.replace(/(^|[-("'])(\p{L})/gu, (m, p, c) => p + c.toUpperCase()))).join(' ');
}
function imageLoads(url) {
  return new Promise((res) => { const im = new Image(); const t = setTimeout(() => res(false), 9000); im.onload = () => { clearTimeout(t); res(im.naturalWidth > 50); }; im.onerror = () => { clearTimeout(t); res(false); }; im.src = url; });
}
async function afterTagWrite(newAlbumIds, oldAlbumId) {
  await loadLibrary(); ArtNow.clear(); renderSide(); if (!TagTab.on) renderMain();
  TagPage.afterWrite();
  Remote.post({ type: 'library' });
  if (Stage.open) {
    const a = S.albumById.get(Stage.album.id) || S.albumById.get(newAlbumIds?.[0]) || S.albumById.get(oldAlbumId);
    if (a) Stage.setAlbum(a);
  }
}

