// =====================================================================
// DRAWERS: queue + lyrics
// =====================================================================
const Drawers = {
  toggle(id, on) { if (id === 'queueDrawer') return Q.toggle(on); if (id === 'lyricsDrawer') return openLyrics(); },
  renderQueue() { Q.render(); },
};
$('#lyricsBtn').onclick = () => openLyrics();
$('#fullBtn').onclick = () => App.fullscreen();

// =====================================================================
// QUEUE PANEL — now playing + next up, with drag-and-drop from anywhere
// =====================================================================
const Q = {
  /* Unpinned (the default), the queue slides out over the page and goes away when you click anywhere
     else. Pinned (the pin in its header), it's a column of its own that stays. */
  /* (v27) The queue button opens it as a column that pushes the page aside and stays; it only slides out
     over the page by itself while you drag songs toward the left edge with it closed. */
  el: $('#qPanel'), list: $('#qList'), pinned: true, open: LS.get('qOpen', false), peek: false,
  toggle(on = !this.open) { this.open = on; this.peek = false; this.hoverPeek = false; LS.set('qOpen', on); this.sync(); },
  pin() { this.toggle(); },
  sync() {
    const vis = this.open || this.peek, docked = this.open && this.pinned;
    const apply = () => { this.el.classList.toggle('open', vis); document.body.classList.toggle('q-docked', docked); document.body.classList.toggle('q-peek', vis && !docked); };
    // (v38) docking or undocking moves the page: glide instead of laying it out every frame
    if (docked !== document.body.classList.contains('q-docked') && this._synced) Glide.run(() => { apply(); if (vis) this.render(); }); else apply();
    this._synced = true;
    $('#qPin')?.setAttribute('aria-pressed', this.pinned);
    $('#qToggle').setAttribute('aria-pressed', this.open); $('#queueBtn').setAttribute('aria-pressed', this.open);
    if (vis) this.render();
    if (Stage.open) setTimeout(() => Stage.gl?.resize(), 60); // the case area moves with the column
    if (S.view === 'crate') setTimeout(() => { Crate?.resize(); placeCrateFade(); }, 420);
  },
  item(t, qi, now) {
    if (!t) return '';
    const a = S.albumById.get(t.album_id), m = t.meta || {};
    // a streamed song: its own picture, or its album's cover found by name
    const art = a?.has_art ? artCss(a, true) : m.image ? `url("${m.image.startsWith('/') ? m.image : `/api/spotify/img?u=${encodeURIComponent(m.image)}`}")`
      : (t.album || m.album) && t.lazy && this.artBudget-- > 0 ? `url("/api/slsk/art?artist=${encodeURIComponent(firstArtist(t.artist || ''))}&album=${encodeURIComponent(t.album || m.album)}"), ${fallbackArt(a)}` : artCss(a, true);
    return `<div class="q-item${now ? ' now' : ''}${this.sel.has(qi) ? ' sel' : ''}" data-q="${qi}" ${now ? '' : 'draggable="true"'}>
      <div class="q-thumb" style="--art:${esc(art)}"></div>
      <div class="q-text"><b>${now ? WAVE : ''}${esc(t.title)}</b><span>${artistLinks(t.artist)}</span></div>
      <span class="t">${fmt(t.duration)}</span>${now ? '' : `<button class="x" data-rm="${qi}" aria-label="Remove from queue" title="Remove">${icon('x')}</button>`}</div>`;
  },
  /** What the list shows depends on: which songs, in what order, where we are, the selection. */
  sig() {
    // (also what the rows show: a streamed song's length or title arriving, a cover changing)
    const shown = P.queue.slice(Math.max(0, P.idx), P.idx + 52).map((id) => { const t = S.tracks[id]; if (!t) return '-'; const a = t.album_id && S.albumById.get(t.album_id); return `${Math.round(t.duration || 0)}:${t.title}:${t.album_id || ''}:${a?.art_v || ''}:${a?.has_art ? 1 : 0}`; }).join('|');
    return `${P.idx}|${P.soft}|${P.softName || ''}|${P.queue.length}|${P.queue.join(',')}|${[...this.sel].join(',')}|${shown}`;
  },
  render(opts) {
    if (!(this.open || this.peek) || DnD.active) return;
    // (v29) play / pause / buffering don't change the list: nothing to redraw
    const sig = this.sig();
    if (opts?.ifChanged && sig === this.lastSig && this.list.childElementCount) return;
    this.lastSig = sig;
    cancelIdle(this.moreT);
    const cur = P.current(), rest = Math.max(0, P.queue.length - P.idx - 1);
    const next = P.queue.slice(P.idx + 1, P.idx + 1 + 200);
    this.artBudget = 40; // looking a streamed song's cover up by name: only for the first few
    const left = next.reduce((n, id) => n + (S.tracks[id]?.duration || 0), 0);
    const softAt = P.soft >= 0 ? Math.max(0, P.soft - P.idx - 1) : -1;
    const row = (id, k) => (k === softAt ? `<h4 class="q-soft">${icon('radio')} Next from ${esc(P.softName || 'radio')}</h4>` : '') + this.item(S.tracks[id], P.idx + 1 + k);
    this.list.innerHTML = `<h4>Now playing</h4>${cur ? this.item(cur, P.idx, true) : '<p class="q-empty">Nothing playing.</p>'}
      <h4>${softAt === 0 ? '' : 'Next up'} ${rest && softAt !== 0 ? `<span>${rest} song${rest === 1 ? '' : 's'} · ${fmtLong(left)}</span>` : ''}</h4>
      <div class="q-next" id="qNext">${next.slice(0, 50).map(row).join('')}
        <div class="q-drop" id="qDrop">${rest ? 'Drop here' : 'Drop songs or albums here'}</div></div>
      ${rest > next.length ? `<p class="q-empty">+ ${rest - next.length} more</p>` : ''}`;
    // (v29) the first 50 straight away (more than a screen); the rest once the page is idle
    let at = 50;
    const more = () => {
      if (this.lastSig !== sig || at >= next.length) return;
      $('#qDrop', this.list)?.insertAdjacentHTML('beforebegin', next.slice(at, at + 40).map((id, k) => row(id, at + k)).join(''));
      at += 40; this.moreT = idle(more);
    };
    if (next.length > 50) this.moreT = idle(more);
  },
  remove(qi) { this.removeMany([qi]); },
  /** Take several songs out at once (the selection), never the one playing. */
  removeMany(list) {
    const drop = [...new Set(list)].filter((q) => q !== P.idx && q >= 0 && q < P.queue.length).sort((a, b) => b - a);
    for (const qi of drop) {
      P.queue.splice(qi, 1);
      if (qi < P.idx) P.idx--;
      if (P.soft >= 0 && qi < P.soft) P.setSoft(P.soft - 1);
    }
    this.sel.clear(); this.anchor = -1;
    P.saveQ(); this.render();
  },
  sel: new Set(), anchor: -1,
  /** Ctrl-click adds or takes away one; Shift-click takes everything from the last one clicked. */
  pick(qi, e) {
    if (e.shiftKey && this.anchor >= 0) { const [a, b] = [Math.min(this.anchor, qi), Math.max(this.anchor, qi)]; if (!(e.ctrlKey || e.metaKey)) this.sel.clear(); for (let i = a; i <= b; i++) if (i !== P.idx) this.sel.add(i); }
    else { if (this.sel.has(qi)) this.sel.delete(qi); else this.sel.add(qi); this.anchor = qi; }
    for (const el of $$('.q-item', this.list)) el.classList.toggle('sel', this.sel.has(+el.dataset.q));
  },
};
$('#qToggle').onclick = () => Q.toggle();
$('#qPin').onclick = () => Q.pin();
/* Click away and things that float over the page go away: the unpinned queue, the visualizer, the
   equalizer. (A drag that ends somewhere doesn't count — it's not a click.) */
addEventListener('click', (e) => {
  const t = e.target;
  if (!t.isConnected || t.closest('.menu, .modal-wrap, .dlg-wrap, .toast')) return;
  // the click that closes something only closes it (it doesn't also open the album under it)
  let closed = false;
  if (Q.open && !Q.pinned && !t.closest('#qPanel, #qToggle, #queueBtn, #qEdge')) { Q.toggle(false); closed = !t.closest('#dock, .topbar'); }
  else if (Q.peek && !DnD.active && !t.closest('#qPanel, #qEdge')) { Q.peek = false; Q.hoverPeek = false; Q.sync(); }
  if (!eqPop.hidden && !t.closest('#eqPop, #eqBtn, #miniViz')) { toggleEq(false); closed ||= !t.closest('#dock, .topbar'); }
  if (closed) { e.stopPropagation(); e.preventDefault(); }
}, true);
$('#queueBtn').onclick = () => Q.toggle();
$('#qClose').onclick = () => { if (Q.peek) { Q.peek = false; Q.sync(); } else Q.toggle(false); };
$('#qShuffle').onclick = () => P.shuffleUpcoming();
$('#qClear').onclick = () => { P.queue.splice(P.idx + 1); P.unshuffled = null; P.setSoft(-1); P.saveQ(); Q.render(); };
/** The queue as a playlist: your own songs only → a playlist of yours; with songs you don't have → a
    streaming playlist that plays them all. */
$('#qSave').onclick = async () => {
  const ids = P.queue.slice(Math.max(0, P.idx)); if (!ids.length) return;
  const ts = ids.map((id) => S.tracks[id]).filter(Boolean);
  if (ts.every((t) => !t.live)) return newPlaylist(ts.map((t) => t.id));
  const name = await Ask.prompt('New playlist', `Queue ${new Date().toLocaleDateString()}`, { ok: 'Save' });
  if (!name) return;
  try { const p = await api('/api/import/text', { body: { name, text: ts.map((t) => `${t.artist} - ${t.title}`).join('\n') } }); Imports.put(p); toast(`Saved “${p.name}”`); } catch (e) { toast.err(e.message); }
};
Q.list.addEventListener('click', (e) => {
  const rm = e.target.closest('[data-rm]'); if (rm) return Q.sel.has(+rm.dataset.rm) ? Q.removeMany([...Q.sel]) : Q.remove(+rm.dataset.rm);
  const it = e.target.closest('.q-item:not(.now)'); if (!it) return;
  if (e.ctrlKey || e.metaKey || e.shiftKey) { e.preventDefault(); return Q.pick(+it.dataset.q, e); }
  if (Q.sel.size) { Q.sel.clear(); $$('.q-item.sel', Q.list).forEach((x) => x.classList.remove('sel')); }
  P.load(+it.dataset.q, true);
});
Q.list.addEventListener('mousedown', (e) => { if (e.shiftKey && e.target.closest('.q-item')) e.preventDefault(); }); // no text selection
Q.list.addEventListener('contextmenu', (e) => {
  const it = e.target.closest('.q-item'); if (!it) return; e.preventDefault();
  const qi = +it.dataset.q;
  // right-clicking one of the selected songs: the menu is for all of them
  if (Q.sel.has(qi) && Q.sel.size > 1) {
    const qs = [...Q.sel].sort((a, b) => a - b);
    return trackMenu(qs.map((q) => P.queue[q]), e.clientX, e.clientY, { queueIdxs: qs });
  }
  trackMenu([P.queue[qi]], e.clientX, e.clientY, { queueIdx: qi });
});
addEventListener('keydown', (e) => {
  if (!Q.sel.size || !(e.key === 'Delete' || e.key === 'Backspace') || e.target.closest?.('input, textarea, [contenteditable]')) return;
  e.preventDefault(); Q.removeMany([...Q.sel]);
});
Q.list.addEventListener('dragstart', (e) => {
  const it = e.target.closest('.q-item[draggable]'); if (!it) return;
  const qi = +it.dataset.q; DnD.start(e, [P.queue[qi]], S.tracks[P.queue[qi]]?.title || 'Song', qi);
});

/* Drag and drop into the queue. While a drag hovers the list, the songs below the pointer
   slide down to open a gap exactly where the drop will land. */
/* Drag a song up or down a list to move it: every playlist, radio and streaming playlist. A line
   shows where it will land; dropping it anywhere else (a sidebar playlist, the queue) works as before. */
const ListSort = {
  cur: null,
  /** el: the list; o.index(row) → its place; o.rows() → the rows; o.move(fromList, to) */
  attach(el, o) {
    if (!el || el._sort) return; el._sort = o;
    el.addEventListener('dragstart', (e) => {
      const row = e.target.closest(o.sel); if (!row || !el.contains(row)) return;
      const i = o.index(row), from = o.picked ? o.picked(i) : [i];
      this.cur = { el, o, from, at: -1 };
    });
    el.addEventListener('dragover', (e) => {
      const c = this.cur; if (!c || c.el !== el || (o.ok && !o.ok())) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'move';
      const k = o.slot ? o.slot(e) : this.slot(el, o, e);
      if (k !== c.at) { c.at = k; this.line(el, o, k); }
    });
    el.addEventListener('dragleave', (e) => { if (this.cur?.el === el && !el.contains(e.relatedTarget)) { this.cur.at = -1; this.line(el, o, -1); } });
    el.addEventListener('drop', (e) => {
      const c = this.cur; if (!c || c.el !== el || c.at < 0) return;
      e.preventDefault(); e.stopPropagation();
      const { from, at } = c; this.end();
      if (!(from.length === 1 && (at === from[0] || at === from[0] + 1))) o.move(from, at);
    });
    el.addEventListener('dragend', () => this.end());
  },
  slot(el, o, e) {
    const rows = o.rows();
    for (let i = 0; i < rows.length; i++) { const r = rows[i].getBoundingClientRect(); if (e.clientY < r.top + r.height / 2) return o.index(rows[i]); }
    return rows.length ? o.index(rows.at(-1)) + 1 : 0;
  },
  line(el, o, k) {
    let ln = el.querySelector(':scope > .sort-line');
    if (k < 0) { ln?.remove(); return; }
    if (!ln) { ln = document.createElement('i'); ln.className = 'sort-line'; el.append(ln); }
    ln.style.top = `${o.y ? o.y(k) : this.y(el, o, k)}px`;
  },
  y(el, o, k) {
    const rows = o.rows(), r = rows.find((x) => o.index(x) === k) || null, box = el.getBoundingClientRect();
    if (r) return r.getBoundingClientRect().top - box.top + el.scrollTop - 1;
    const last = rows.at(-1); return last ? last.getBoundingClientRect().bottom - box.top + el.scrollTop - 1 : 0;
  },
  end() { const c = this.cur; this.cur = null; if (c) c.el.querySelector(':scope > .sort-line')?.remove(); },
  /** The list with the picked places moved to `at` (a place in the old list). */
  moved(list, from, at) {
    const pick = new Set(from), moving = from.map((i) => list[i]);
    const before = list.slice(0, at).filter((_, i) => !pick.has(i)).length;
    const rest = list.filter((_, i) => !pick.has(i));
    rest.splice(before, 0, ...moving);
    return rest;
  },
};
/* Your own order for the songs of a list you can't change at its service (Spotify playlists, Liked
   Songs): kept here and laid over theirs. */
const TrackOrder = {
  key: (t) => norm(`${t.artist}|${t.title}`),
  apply(id, tracks) {
    const o = LS.get('trackOrder', {})[id]; if (!o?.length) return tracks;
    const pos = new Map(o.map((k, i) => [k, i]));
    return tracks.map((t, i) => [t, pos.has(this.key(t)) ? pos.get(this.key(t)) : 1e6 + i]).sort((a, b) => a[1] - b[1]).map((x) => x[0]);
  },
  set(id, tracks) { LS.set('trackOrder', { ...LS.get('trackOrder', {}), [id]: tracks.map((t) => this.key(t)) }); },
};
const DnD = {
  ids: null, fromQ: null, active: false, peeked: false, gapAt: -1,
  /** (v33) What follows the pointer: a small label right by it (the browser's own picture of a whole
      row drifts away from the pointer on scaled screens). */
  ghost(e, label) {
    const g = h('div', { class: 'drag-ghost' }, h('span', { class: 'drag-ghost-disc' }), label);
    document.body.append(g); e.dataTransfer.setDragImage(g, 18, 18); setTimeout(() => g.remove(), 0);
  },
  start(e, ids, label, fromQ = null) {
    this.ids = ids; this.fromQ = fromQ; this.active = true; this.gapAt = -1;
    e.dataTransfer.setData('text/x-tracks', JSON.stringify(ids));
    e.dataTransfer.effectAllowed = fromQ != null ? 'move' : 'copyMove';
    this.ghost(e, label);
    document.body.classList.add('dragging-tracks');
    if (fromQ != null) setTimeout(() => Q.list.querySelector(`[data-q="${fromQ}"]`)?.classList.add('lifted'), 0);
  },
  end() {
    setTimeout(() => { this.laterAlbum = null; }, 0);
    if (!this.active) return;
    this.clearGap(); this.active = false; this.ids = null; this.fromQ = null;
    document.body.classList.remove('dragging-tracks');
    Q.list.querySelector('.lifted')?.classList.remove('lifted');
    if (this.peeked) { this.peeked = false; setTimeout(() => { if (!DnD.active) { Q.peek = false; Q.sync(); } }, 700); }
    Q.render();
  },
  over(e) {
    const box = $('#qNext'); if (!box) return;
    const y = e.clientY - box.getBoundingClientRect().top;
    const items = $$('.q-item', box).filter((el) => !el.classList.contains('lifted'));
    let k = items.findIndex((el) => y < el.offsetTop + el.offsetHeight / 2);
    if (k < 0) k = items.length;
    if (k === this.gapAt) return;
    this.gapAt = k;
    const gap = (items[0]?.offsetHeight || 56) + 4;
    items.forEach((el, i) => { el.style.transform = i >= k ? `translateY(${gap}px)` : ''; });
    $('#qDrop').style.transform = `translateY(${gap}px)`;
    const slot = items[k] ? items[k].offsetTop : (items.length ? items[items.length - 1].offsetTop + items[items.length - 1].offsetHeight + 4 : 0);
    box.style.setProperty('--slot', slot + 'px'); box.style.setProperty('--gap', (gap - 4) + 'px');
    box.classList.add('gapping');
  },
  clearGap() {
    this.gapAt = -1;
    const box = $('#qNext'); if (!box) return;
    box.classList.remove('gapping');
    $$('.q-item', box).forEach((el) => { el.style.transform = ''; });
    const d = $('#qDrop'); if (d) d.style.transform = '';
  },
  async drop(e) {
    let ids = this.ids;
    // an album that isn't here yet (a search result): its songs are looked up as it lands
    if (this.later) { const f = this.later, k0 = this.gapAt; this.later = null; ids = await f().catch(() => []); this.gapAt = k0; }
    if (!ids) { try { ids = JSON.parse(e.dataTransfer.getData('text/x-tracks') || '[]'); } catch { ids = []; } }
    ids = ids.filter((id) => S.tracks[id]); if (!ids.length) { this.clearGap(); return; }
    const items = $$('#qNext .q-item').filter((el) => !el.classList.contains('lifted'));
    const k = this.gapAt < 0 ? items.length : this.gapAt;
    // translate the visual slot into a queue position
    const target = items[k] ? +items[k].dataset.q : P.queue.length;
    let landed;
    if (this.fromQ != null) {
      const from = this.fromQ, [m] = P.queue.splice(from, 1);
      const at = target > from ? target - 1 : target;
      P.queue.splice(at, 0, m); landed = [at, 1];
    } else if (!P.queue.length || P.idx < 0) {
      P.queue = ids.slice(); landed = [0, ids.length]; P.load(0, true);
    } else {
      P.queue.splice(target, 0, ...ids); landed = [target, ids.length];
      toast(ids.length === 1 ? `Queued “${S.tracks[ids[0]].title}”` : `Queued ${ids.length} songs`);
    }
    this.clearGap(); this.active = false; this.ids = null; this.fromQ = null;
    P.saveQ(); Q.sync();
    if (this.peeked) { this.peeked = false; setTimeout(() => { Q.peek = false; Q.sync(); }, 900); } // tuck it away again
    for (let i = landed[0]; i < landed[0] + landed[1]; i++) Q.list.querySelector(`[data-q="${i}"]`)?.classList.add('landed');
  },
};
Q.el.addEventListener('dragover', (e) => {
  if (!e.dataTransfer.types.includes('text/x-tracks')) return;
  e.preventDefault(); e.dataTransfer.dropEffect = DnD.fromQ != null ? 'move' : 'copy';
  DnD.over(e);
});
Q.el.addEventListener('dragleave', (e) => { if (!Q.el.contains(e.relatedTarget)) DnD.clearGap(); });
Q.el.addEventListener('drop', (e) => { e.preventDefault(); DnD.drop(e); });
// hidden queue: dragging over the left edge (or the queue button) slides it out
const peekQueue = () => { if (DnD.active && !Q.open && !Q.peek) { DnD.peeked = true; Q.peek = true; Q.sync(); } };
$('#qEdge').addEventListener('dragenter', peekQueue);
$('#qEdge').addEventListener('dragover', (e) => { if (DnD.active) e.preventDefault(); });
$('#qToggle').addEventListener('dragenter', peekQueue);
// …and plain hovering at the far-left edge peeks it too; moving away tucks it back
let hoverPeekT = 0;
// (v30) no strip and no hover: the left edge only opens the queue for something being dragged to it
// (and a drag that ended outside the window doesn't leave the app thinking it's still dragging)
addEventListener('mousemove', (e) => { if (DnD.active && e.buttons === 0) DnD.end(); }, { passive: true });
addEventListener('drop', () => setTimeout(() => { if (DnD.active) DnD.end(); }, 0));
$('#qEdge').addEventListener('mouseleave', () => clearTimeout(hoverPeekT));
// once you move away from the peeking panel, it tucks itself away again
addEventListener('pointermove', (e) => {
  if (!Q.hoverPeek || DnD.active) return;
  const away = e.clientX > Q.el.getBoundingClientRect().right + 24 && !document.querySelector('.menu');
  if (!away) { clearTimeout(Q.awayT); Q.awayT = 0; return; }
  if (!Q.awayT) Q.awayT = setTimeout(() => { Q.awayT = 0; if (Q.hoverPeek) { Q.peek = false; Q.hoverPeek = false; Q.sync(); } }, 350);
}, { passive: true });
Q.el.addEventListener('dragleave', (e) => {
  if (Q.peek && DnD.active && !Q.el.contains(e.relatedTarget) && e.clientX > Q.el.getBoundingClientRect().right) { Q.peek = false; DnD.peeked = false; Q.sync(); }
});
addEventListener('dragend', () => DnD.end());

// =====================================================================
// VISUALIZER — radial spectrum around the spinning disc
// =====================================================================
const Viz = { on: false, setTrack() {}, toggle() {}, resize() {} };
$('#miniViz').onclick = () => toggleEq(undefined, $('#miniViz'));
/* (v35) Back to the top of whatever you're looking at — or, from a playlist, back to your albums the way
   you last had them. (Was the Meowzter name's click; now *Go home* in its menu.) */
function goHome() {
  if (Stage.open) Stage.hide();
  if (SlskTab.on) { $('#slResults')?.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  if (TagTab.on) { $('#tpList, .tp-list')?.scrollTo?.({ top: 0, behavior: 'smooth' }); return; }
  if (Tabs.active !== 0) { Tabs.home(); return; }
  if (S.source.kind !== 'library') { Tabs.go({ source: { kind: 'library' }, view: Tabs.cur.libView || 'grid' }); return; }
  if (S.view === 'crate' && Crate) { Crate.goRow(0, 0.6); Crate.go?.(0); return; }
  $('#main').scrollTo({ top: 0, behavior: 'smooth' });
}
/* A little live spectrum in the player bar, beside the song, in the text colour so it always shows.
   Click it for the equalizer. It only draws while something is playing. */
const MiniViz = {
  cv: $('#miniViz canvas'), raf: 0, lv: new Float32Array(12),
  start() { if (!this.raf) this.raf = requestAnimationFrame(() => this.draw()); },
  draw() {
    this.raf = 0;
    const cv = this.cv, g = cv.getContext('2d'), r = devicePixelRatio || 1, W = 72, H = 24;
    if (cv.width !== W * r) { cv.width = W * r; cv.height = H * r; }
    g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, W, H);
    const playing = !P.audio.paused, an = P.analyser, n = this.lv.length;
    let data = null;
    if (an && playing) { data = new Uint8Array(an.frequencyBinCount); an.getByteFrequencyData(data); }
    g.fillStyle = getComputedStyle(cv).color;
    let alive = false;
    for (let i = 0; i < n; i++) {
      let v = 0;
      if (data) { const a = Math.floor(Math.pow(i / n, 1.8) * 180) + 2, b = Math.floor(Math.pow((i + 1) / n, 1.8) * 180) + 3; for (let k = a; k < b; k++) v = Math.max(v, data[k]); v /= 255; }
      this.lv[i] += (v - this.lv[i]) * (v > this.lv[i] ? 0.55 : 0.18);
      if (this.lv[i] > 0.01) alive = true;
      const hgt = Math.max(2, this.lv[i] * (H - 2));
      g.fillRect(i * 6, H - hgt, 4, hgt);
    }
    if (playing || alive) this.start();
  },
};
/* (v30) The bars beside the playing song (tracklist, songs list, queue, covers) move with the music
   itself — four bands of the sound, bass to treble — instead of a fixed loop (which Windows' "animation
   effects" setting froze). Only the few bars on screen are touched, about 30 times a second. */
const NowBars = {
  els: document.getElementsByClassName('wave'), lv: [0.3, 0.3, 0.3, 0.3], raf: 0, last: 0, data: null,
  BANDS: [[1, 5], [5, 18], [18, 60], [60, 200]],
  start() { if (!this.raf) this.raf = requestAnimationFrame((t) => this.tick(t)); },
  tick(t) {
    this.raf = 0;
    const playing = !P.audio.paused, an = P.analyser;
    if (t - this.last >= 32) {
      this.last = t;
      if (an && playing) { if (!this.data || this.data.length !== an.frequencyBinCount) this.data = new Uint8Array(an.frequencyBinCount); an.getByteFrequencyData(this.data); }
      for (let b = 0; b < 4; b++) {
        let v = 0.18;
        if (playing && an) { const [x, y] = this.BANDS[b]; let m = 0; for (let k = x; k < y; k++) m = Math.max(m, this.data[k]); v = Math.max(0.15, Math.min(1, Math.pow(m / 255, 1.6) * (1 + b * 0.25))); }
        else if (playing) v = 0.35 + 0.45 * Math.abs(Math.sin(t / (260 + b * 70) + b)); // no audio graph: a stand-in
        this.lv[b] += (v - this.lv[b]) * (v > this.lv[b] ? 0.6 : 0.22);
      }
      for (const w of this.els) { const k = w.children; if (k.length !== 4 || !w.offsetParent) continue; for (let b = 0; b < 4; b++) k[b].style.transform = `scaleY(${this.lv[b].toFixed(3)})`; }
    }
    if (playing || this.lv.some((x) => x > 0.2)) this.start();
  },
};
['play', 'playing'].forEach((ev) => P.els?.forEach?.((el) => el.addEventListener(ev, () => { MiniViz.start(); NowBars.start(); })));
setInterval(() => { if (!P.audio.paused) NowBars.start(); }, 1000);
setInterval(() => { if (!P.audio.paused) MiniViz.start(); }, 1000);
MiniViz.start();


/* (v36) Now Playing is the queue itself: drag songs up and down that list to reorder what plays next
   (a line shows where they'll land); the queue panel follows, and the song that's playing keeps playing. */
const NpOrder = {
  from: null, at: -1,
  on: () => S.source.kind === 'nowplaying' && !!$('#songsBody'),
  move(positions, target) {
    const tag = P.queue.map((id, i) => ({ id, cur: i === P.idx, pick: positions.includes(i) }));
    const picked = tag.filter((x) => x.pick), rest = tag.filter((x) => !x.pick);
    const before = tag.slice(0, target).filter((x) => !x.pick).length;
    rest.splice(before, 0, ...picked);
    P.queue = rest.map((x) => x.id); P.idx = rest.findIndex((x) => x.cur);
    P.unshuffled = null; P.saveQ(); Q.sync(); Q.render?.();
  },
  line(k) {
    const body = $('#songsBody'); if (!body) return;
    let ln = $('#npLine'); if (!ln) { ln = h('div', { id: 'npLine', class: 'np-line' }); body.append(ln); }
    ln.style.top = k * rowH() + 'px'; this.at = k;
  },
  clear() { $('#npLine')?.remove(); this.at = -1; },
};
$('#main').addEventListener('dragstart', (e) => {
  NpOrder.from = null;
  if (!NpOrder.on()) return;
  const row = e.target.closest('.song'); if (!row) return;
  const idxs = S.selected.has(+row.dataset.i) ? [...S.selected] : [+row.dataset.i];
  NpOrder.from = idxs.map((i) => S.songs[i]?._pos).filter((p) => p != null);
});
$('#main').addEventListener('dragover', (e) => {
  if (!NpOrder.from || !NpOrder.on()) return;
  const body = $('#songsBody'), r = body.getBoundingClientRect();
  if (e.clientY < r.top - 20 || e.clientY > r.bottom + 20) return NpOrder.clear();
  e.preventDefault(); e.dataTransfer.dropEffect = 'move';
  NpOrder.line(clamp(Math.round((e.clientY - r.top) / rowH()), 0, S.songs.length));
});
$('#main').addEventListener('drop', (e) => {
  if (!NpOrder.from || NpOrder.at < 0 || !NpOrder.on()) return;
  e.preventDefault(); e.stopPropagation();
  const songAt = S.songs[NpOrder.at], target = songAt ? songAt._pos : P.queue.length;
  NpOrder.move(NpOrder.from, target);
  NpOrder.clear(); NpOrder.from = null; DnD.end(); S.selected.clear();
  renderMain();
});
addEventListener('dragend', () => { NpOrder.clear(); NpOrder.from = null; });

/* (v36) The player bar's buttons on the right are yours to arrange: Settings → Player bar shows them
   all — turn any on or off and drag them into the order you like. Besides the usual ones there are
   extras (another device, love this song, song radio, add to a playlist, go to the album, downloads,
   history). The equalizer opens from the spectrum, so its own button starts hidden. */
const DockBtns = {
  ITEMS: [
    { k: 'party', l: 'Listening party', sel: '#partyBtn', icon: 'party' },
    { k: 'lyrics', l: 'Lyrics', sel: '#lyricsBtn', icon: 'lyrics' },
    { k: 'queue', l: 'Queue', sel: '#queueBtn', icon: 'queue' },
    { k: 'devices', l: 'Play on another device', icon: 'cast', act: (b) => Devices.pick(b) },
    { k: 'eq', l: 'Equalizer', sel: '#eqBtn', icon: 'eq' },
    { k: 'sleep', l: 'Sleep timer', sel: '#sleepBtn', icon: 'timer' },
    { k: 'love', l: 'Love this song', icon: 'heart', act: () => { const t = P.current(); if (!t || t.remote) return; rateTrack(t.id, (S.ratings[t.id] || 0) >= 5 ? 0 : 5).then(() => DockBtns.sync()); } },
    { k: 'radio', l: 'Library radio', icon: 'radio', act: () => { const t = P.current(); if (t && !t.remote && !t.lazy) LibRadio.start(t); else if (t) Radio.open({ artist: t.artist, title: t.title, image: coverUrl(S.albumById.get(t.album_id), true) }); } },
    { k: 'addpl', l: 'Add to a playlist', icon: 'plus', act: (b) => { const t = P.current(); if (!t) return; const r = b.getBoundingClientRect(); Menu.show(r.left, r.top - 8, [...S.playlists.map((p) => ({ label: p.name, act: () => addToPlaylist(p.id, [t.id]) })), '-', { label: 'New playlist…', act: () => newPlaylist([t.id]) }], { minWidth: 200, up: true }); } },
    { k: 'album', l: 'Go to the album', icon: 'disc', act: () => { const a = S.albumById.get(P.current()?.album_id); if (a) Stage.show(a); } },
    { k: 'downloads', l: 'Downloads', icon: 'dl', act: () => { SlskTab.show(); $('#slskPage')?.classList.remove('side-off'); } },
    { k: 'history', l: 'History', icon: 'history', act: () => Hist.toggle() },
    { k: 'practice', l: 'Practice: speed and loop', icon: 'speed', act: (b) => Practice.open(b) },
    { k: 'vol', l: 'Volume', sel: '.dock-tools .vol-wrap', icon: 'vol' },
    { k: 'full', l: 'Full screen', sel: '#fullBtn', icon: 'full' },
  ],
  DEFAULT: ['party', 'lyrics', 'queue', 'devices', 'sleep', 'vol', 'full'],
  get order() { const o = LS.get('dockOrder', null); const all = this.ITEMS.map((x) => x.k); return o ? [...o.filter((k) => all.includes(k)), ...all.filter((k) => !o.includes(k))] : [...this.DEFAULT, ...all.filter((k) => !this.DEFAULT.includes(k))]; },
  get shown() { return new Set(LS.get('dockShown', null) || this.DEFAULT); },
  item(k) { return this.ITEMS.find((x) => x.k === k); },
  el(it) {
    if (it.sel) return $(it.sel);
    let b = $(`#dock-${it.k}`);
    if (!b) { b = h('button', { class: 'icon-btn dock-x', id: `dock-${it.k}`, 'aria-label': it.l, title: it.l }); b.innerHTML = icon(it.icon); b.addEventListener('click', (e) => it.act(e.currentTarget)); }
    return b;
  },
  apply() {
    const box = $('#dock .dock-tools'), shown = this.shown;
    for (const k of this.order) { const it = this.item(k), el = this.el(it); if (!el) continue; box.append(el); el.hidden = !shown.has(k); el.style.display = shown.has(k) ? '' : 'none'; }
    this.sync();
  },
  set(order, shown) { if (order) LS.set('dockOrder', order); if (shown) LS.set('dockShown', [...shown]); this.apply(); },
  /** The love button shows whether this song is loved. */
  sync() { const b = $('#dock-love'), t = P.current(); if (b) b.setAttribute('aria-pressed', String(!!t && (S.ratings[t.id] || 0) >= 5)); },
  /** Settings → Player bar */
  settingsHtml() {
    const shown = this.shown;
    return `<ul class="dock-set" id="dockSet">${this.order.map((k) => { const it = this.item(k); return `<li class="dock-set-i" draggable="true" data-dk="${k}"><span class="grip" aria-hidden="true">${icon('drag')}</span><span class="dk-ic">${icon(it.icon)}</span><span class="dk-l">${esc(it.l)}</span><label class="switch"><input type="checkbox" data-dkon="${k}" ${shown.has(k) ? 'checked' : ''}><span class="sr-only">Show</span></label></li>`; }).join('')}</ul>
      <div class="btn-row"><button class="bubble ghost" data-dkreset>Back to the usual buttons</button></div>`;
  },
  wire(box) {
    box.addEventListener('change', (e) => { const k = e.target.dataset?.dkon; if (!k) return; const s = this.shown; if (e.target.checked) s.add(k); else s.delete(k); this.set(null, s); });
    box.addEventListener('click', (e) => { if (!e.target.closest('[data-dkreset]')) return; LS.del?.('dockOrder'); LS.set('dockOrder', null); LS.set('dockShown', null); this.apply(); $('#dockSetBox').innerHTML = this.settingsHtml(); });
    let drag = null;
    box.addEventListener('dragstart', (e) => { drag = e.target.closest('.dock-set-i'); if (!drag) return; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', drag.dataset.dk); drag.classList.add('lifted'); });
    box.addEventListener('dragover', (e) => {
      if (!drag) return; e.preventDefault();
      const over = e.target.closest('.dock-set-i'); if (!over || over === drag) return;
      const r = over.getBoundingClientRect(); over.parentNode.insertBefore(drag, e.clientY > r.top + r.height / 2 ? over.nextSibling : over);
    });
    box.addEventListener('dragend', () => { if (!drag) return; drag.classList.remove('lifted'); drag = null; this.set($$('.dock-set-i', box).map((x) => x.dataset.dk)); });
  },
};
DockBtns.apply();
$('#dock').addEventListener('contextmenu', (e) => {
  if (!e.target.closest('.dock-tools') || e.target.closest('input')) return;
  e.preventDefault(); e.stopImmediatePropagation();
  Menu.show(e.clientX, e.clientY, [{ label: 'Player bar buttons…', act: () => Settings.open('dock') }, '-', { label: 'Player bar', sub: [['bottom', 'At the bottom'], ['top', 'At the top'], ['left', 'On the left'], ['right', 'On the right']].map(([k, l]) => ({ label: l, checked: Layout.p.dock === k, act: () => Layout.set('dock', k) })) }], { minWidth: 200 });
}, true);

/* (v38) Dragging inside Meowzter is Meowzter's own: no system drag (which on Windows mistook songs for
   links, put up the "drop the link" cover and wouldn't let go). A press-and-move on anything you can drag
   picks it up; the same drop places as before answer (the queue, playlists, friends…), told by
   Meowzter itself. What you carry follows the pointer as a little fanned stack of covers that leans as
   you move, brightens over somewhere it can land, and either drops in with a ripple or flies home. */
const PDrag = {
  pend: null, on: false, src: null, dt: null, over: null, ok: false, g: null, label: '',
  pos: { x: 0, y: 0 }, at: { x: 0, y: 0 }, vx: 0, tilt: 0, raf: 0, scrollEl: null,
  init() {
    // the system's own drag never starts from inside the app (files and links from outside still drop in)
    document.addEventListener('dragstart', (e) => { if (e.isTrusted && e.target instanceof Element && !e.target.closest('input, textarea, [contenteditable="true"]')) e.preventDefault(); }, true);
    document.addEventListener('pointerdown', (e) => this.down(e), true);
    this.mv = (e) => this.move(e); this.upH = (e) => this.up(e); this.esc = (e) => { if (e.key === 'Escape' && this.on) { e.preventDefault(); this.finish(null); } };
    const g0 = DnD.ghost.bind(DnD);
    DnD.ghost = (e, label) => { if (!e.isTrusted) { this.label = label || ''; return; } return g0(e, label); };
  },
  down(e) {
    if (e.button !== 0 || e.pointerType === 'touch' || this.on) return;
    const src = e.target.closest?.('[draggable="true"]');
    if (!src || e.target.closest('input, textarea, select, [contenteditable="true"], .dlg input')) return;
    this.pend = { src, x: e.clientX, y: e.clientY };
    addEventListener('pointermove', this.mv, true); addEventListener('pointerup', this.upH, true); addEventListener('pointercancel', this.upH, true);
  },
  fire(el, type, e, rel = null) {
    const ev = new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, relatedTarget: rel, dataTransfer: this.dt });
    return el.dispatchEvent(ev);
  },
  move(e) {
    if (this.pend && !this.on) { if (Math.hypot(e.clientX - this.pend.x, e.clientY - this.pend.y) < 6) return; this.begin(e); if (!this.on) return; }
    if (!this.on) return;
    e.preventDefault();
    this.pos = { x: e.clientX, y: e.clientY }; this.last = e;
    this.hover(e);
  },
  begin(e) {
    const src = this.pend.src; this.pend = null;
    this.dt = new DataTransfer(); this.label = '';
    const go = this.fire(src, 'dragstart', e);
    if (!go || !this.dt.types.length) { this.dt = null; this.stopListening(); return; }
    this.on = true; this.src = src; this.over = null; this.ok = false;
    getSelection()?.removeAllRanges();
    document.body.classList.add('pdrag'); src.classList.add('pd-src');
    addEventListener('keydown', this.esc, true);
    this.r0 = src.getBoundingClientRect();
    this.pos = this.at = { x: e.clientX, y: e.clientY };
    this.makeGhost();
    this.raf = requestAnimationFrame((t) => this.frame(t));
  },
  /** What's being carried: up to three covers, fanned, with how many and what. */
  makeGhost() {
    const ids = DnD.ids || [];
    const arts = [], seen = new Set();
    for (const id of ids) {
      const t = S.tracks[id], a = t && S.albumById.get(t.album_id);
      const u = a?.has_art ? coverUrl(a, true) : t?.meta?.image || '';
      const k = a?.id || u; if (!u || seen.has(k)) continue; seen.add(k); arts.push(u); if (arts.length === 3) break;
    }
    if (!arts.length) { const im = this.src.querySelector('img'); if (im?.src) arts.push(im.src); }
    const n = ids.length, g = document.createElement('div');
    g.className = 'pd-ghost';
    if (arts.length) {
      g.innerHTML = `<div class="pd-stack">${arts.map((u, i) => `<i style="background-image:url('${u.replace(/'/g, '%27')}');--k:${i - (arts.length - 1) / 2}"></i>`).join('')}${n > 1 ? `<b class="pd-n">${n}</b>` : ''}</div>${this.label ? `<span class="pd-label">${esc(this.label)}</span>` : ''}`;
    } else {
      const c = this.src.cloneNode(true); c.removeAttribute('id'); c.classList.remove('pd-src', 'sel', 'lifted');
      c.style.width = Math.min(this.r0.width, 360) + 'px'; c.style.margin = '0';
      g.classList.add('pd-clone'); g.append(c);
    }
    document.body.append(g); this.g = g;
  },
  frame(t) {
    if (!this.on || !this.g) return;
    const k = 0.32, ax = this.at.x + (this.pos.x - this.at.x) * k, ay = this.at.y + (this.pos.y - this.at.y) * k;
    this.vx = this.vx * 0.7 + (ax - this.at.x) * 0.3; this.at = { x: ax, y: ay };
    this.tilt += (clamp(this.vx * 0.9, -12, 12) - this.tilt) * 0.2;
    this.g.style.transform = `translate(${ax}px, ${ay}px) rotate(${this.tilt.toFixed(2)}deg)`;
    this.autoscroll();
    this.raf = requestAnimationFrame((tt) => this.frame(tt));
  },
  hover(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY) || document.body;
    if (el !== this.over) { if (this.over?.isConnected) this.fire(this.over, 'dragleave', e, el); this.fire(el, 'dragenter', e, this.over); this.over = el; }
    this.ok = !this.fire(el, 'dragover', e);
    this.g?.classList.toggle('ok', this.ok);
    this.scrollEl = this.scrollerOf(el);
  },
  scrollerOf(el) {
    for (let x = el; x && x !== document.body; x = x.parentElement) {
      const cs = getComputedStyle(x);
      if (/(auto|scroll)/.test(cs.overflowY) && x.scrollHeight > x.clientHeight + 4) return x;
    }
    return null;
  },
  /** Near the top or bottom of a list, it scrolls (faster the closer you get). */
  autoscroll() {
    const s = this.scrollEl; if (!s) return;
    const r = s.getBoundingClientRect(), y = this.pos.y, edge = 56;
    const d = y < r.top + edge ? -(r.top + edge - y) : y > r.bottom - edge ? y - (r.bottom - edge) : 0;
    if (d) { s.scrollTop += clamp(d * 0.35, -22, 22); if (this.last) this.hover(this.last); }
  },
  up(e) {
    if (!this.on) { this.pend = null; this.stopListening(); return; }
    e.preventDefault(); e.stopPropagation();
    // the click that ends a drag isn't also a click on what's underneath
    const eat = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    addEventListener('click', eat, true); setTimeout(() => removeEventListener('click', eat, true), 0);
    this.hover(e);
    let landed = false;
    if (this.ok && this.over) { this.dt.dropEffect = this.dt.effectAllowed === 'move' ? 'move' : 'copy'; this.fire(this.over, 'drop', e); landed = true; }
    this.finish(landed ? e : null);
  },
  finish(e) {
    const g = this.g, src = this.src;
    if (!e && this.over?.isConnected && this.last) this.fire(this.over, 'dragleave', this.last, null);
    if (this.dt && !e) this.dt.dropEffect = 'none';
    if (src?.isConnected) this.fire(src, 'dragend', e || this.last || { clientX: 0, clientY: 0 });
    else document.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: this.dt }));
    cancelAnimationFrame(this.raf);
    this.on = false; this.dt = null; this.over = null; this.ok = false; this.scrollEl = null;
    document.body.classList.remove('pdrag'); src?.classList.remove('pd-src');
    removeEventListener('keydown', this.esc, true); this.stopListening();
    if (!g) return;
    const from = g.style.transform, ease = 'cubic-bezier(.16, 1, .3, 1)';
    if (e) {
      // in it goes, with a ripple where it landed
      g.animate([{ transform: from, opacity: 1 }, { transform: `translate(${e.clientX}px, ${e.clientY}px) rotate(0deg) scale(.25)`, opacity: 0 }], { duration: 260, easing: ease, fill: 'forwards' }).finished.finally(() => g.remove());
      const rp = h('i', { class: 'pd-ripple' }); rp.style.left = e.clientX + 'px'; rp.style.top = e.clientY + 'px';
      document.body.append(rp); rp.animate([{ transform: 'translate(-50%, -50%) scale(.2)', opacity: .9 }, { transform: 'translate(-50%, -50%) scale(2.4)', opacity: 0 }], { duration: 520, easing: ease }).finished.finally(() => rp.remove());
    } else {
      // nowhere to land: back where it came from
      const r = src?.isConnected ? src.getBoundingClientRect() : this.r0;
      g.animate([{ transform: from, opacity: 1 }, { transform: `translate(${r.left + r.width / 2}px, ${r.top + r.height / 2}px) rotate(0deg) scale(.6)`, opacity: 0 }], { duration: 340, easing: ease, fill: 'forwards' }).finished.finally(() => g.remove());
    }
    this.g = null; this.src = null;
  },
  stopListening() { removeEventListener('pointermove', this.mv, true); removeEventListener('pointerup', this.upH, true); removeEventListener('pointercancel', this.upH, true); },
};
PDrag.init();
