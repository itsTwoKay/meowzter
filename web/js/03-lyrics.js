// =====================================================================
// LYRICS — synced lines that glide into place, Apple Music style
// =====================================================================
const Lyr = {
  trackId: null, data: null, lines: null, idx: -2, loading: false, raf: 0, lastW: -1,
  opts() {
    return { style: LS.get('lyStyle', 'sweep'), align: LS.get('lyAlign', 'left'), blur: LS.get('lyBlur', false), size: LS.get('lySize', 'm') };
  },
  /** Every place lyrics are showing right now: beside the open CD, and/or the full-screen view. */
  hosts() { return [Stage.open && Stage.lyrics ? $('#lyricsView') : null, Fsl.open ? $('#fslBody') : null].filter(Boolean); },
  active() { return (Stage.open && Stage.lyrics) || Fsl.open; },
  async load(t) {
    if (!t) { this.trackId = null; this.data = null; this.lines = null; return this.render(); }
    if (this.trackId === t.id && (this.data || this.loading)) return this.render();
    this.trackId = t.id; this.data = null; this.lines = null; this.idx = -2; this.loading = true; this.render();
    let d;
    try { d = await api(this.url(t)); } catch { d = { found: false }; }
    if (this.trackId !== t.id) return;
    this.use(d, t);
  },
  /** Your songs by id; a streamed one by its name. */
  url(t, refresh) {
    if (t.live || /^[wv]:/.test(t.id)) return `/api/lyrics-for?artist=${encodeURIComponent(firstArtist(t.artist))}&title=${encodeURIComponent(t.title)}&album=${encodeURIComponent(t.album || '')}&dur=${t.duration || 0}${refresh ? '&refresh=true' : ''}`;
    return `/api/lyrics/${t.id}${refresh ? '?refresh=true' : ''}`;
  },
  use(d, t) {
    this.loading = false; this.data = d;
    this.lines = d.found && d.synced ? timeWords(parseLrc(d.text), t?.duration || 0) : null;
    this.render();
  },
  mount() { this.load(P.current()); },
  /** Ctrl + mouse wheel over the lyrics: bigger or smaller text, remembered for every song. */
  scale() { return clamp(+LS.get('lyScale', 1) || 1, 0.6, 2.2); },
  zoom(dir) {
    const v = Math.round(clamp(this.scale() * (dir > 0 ? 1.08 : dir < 0 ? 1 / 1.08 : 1), 0.6, 2.2) * 100) / 100;
    LS.set('lyScale', v);
    for (const box of this.hosts()) box.style.setProperty('--ly-scale', v);
    toast(`Lyrics size ${Math.round(v * 100)}%`);
    this.sync(P.audio.currentTime, true);
  },
  /** Right-click on the lyrics. */
  menu(x, y) {
    const t = P.current(), d = this.data, a = t && S.albumById.get(t.album_id);
    const inFile = d?.found && (d.embedded || d.source === 'Your file');
    Menu.show(x, y, [
      Fsl.open ? { label: 'Exit full-screen lyrics', key: 'Esc', act: () => Fsl.toggle(false) } : { label: 'Full-screen lyrics', key: 'L', act: () => Fsl.toggle(true), disabled: !t },
      '-',
      { label: inFile ? 'Lyrics are already in this file' : 'Embed lyrics in this file', act: () => embedLyrics([t.id]), disabled: !d?.found || inFile },
      { label: 'Embed lyrics in every song of the album', act: () => embedLyrics(a.tracks, a.title), disabled: !a || a.tracks.length < 1 },
      '-',
      { label: 'Bigger text', key: 'Ctrl+Wheel', act: () => this.zoom(1) },
      { label: 'Smaller text', act: () => this.zoom(-1) },
      { label: 'Normal size', act: () => { LS.set('lyScale', 1); this.zoom(0); }, disabled: this.scale() === 1 },
      '-',
      { label: 'Search again', act: () => lyricsAction({ dataset: { ly: 'retry' } }), disabled: !t },
      { label: 'Edit lyrics…', act: () => lyricsAction({ dataset: { ly: 'edit' } }), disabled: !t },
    ], { minWidth: 250 });
  },
  render() {
    const t = P.current(), d = this.data, o = this.opts();
    for (const box of this.hosts()) {
      const fs = box.id === 'fslBody';
      box.dataset.style = o.style; box.dataset.align = o.align; box.dataset.blur = o.blur; box.dataset.size = o.size;
      box.style.setProperty('--ly-scale', this.scale());
      const head = t && !fs ? `<div class="ly-head"><b>${esc(t.title)}</b><span>${esc(t.artist)}</span></div>` : '';
      let html;
      // found online but the file has none: offer to keep them in the file
      const canEmbed = !(t?.lazy || t?.live) && d?.found && (d.embedded === false || (d.embedded === undefined && d.source !== 'Your file'));
      const embedBtn = canEmbed ? ` <button class="ly-embed" data-ly="embed" title="Write these lyrics into the song's file, so they travel with it">${icon('down')} Save to file</button>` : '';
      if (!t) html = `<p class="ly-empty">Play a song to see its lyrics here.</p>`;
      else if (this.loading) html = head + `<p class="ly-empty"><span class="spin-dot"></span> Finding lyrics…</p>`;
      else if (!d?.found) html = fs ? '' : head + `<p class="ly-empty">No lyrics for this song.</p><p class="ly-empty"><button class="bubble" data-ly="retry">Search again</button> <button class="bubble" data-ly="edit">Add lyrics…</button></p>`;
      else if (this.lines) {
        const tr = LyTr.for(t, this.lines.map((l) => l.text || ''));
        html = head + `<div class="ly-scroll${tr ? ' tr' : ''}"><div class="ly-track">${this.lines.map((l, i) => l.text
          ? `<div class="ly-line" data-l="${i}" data-t="${l.t}" data-text="${esc(l.text)}">${l.words.map((w, j) => `<span class="w" data-w="${j}">${esc(w.text)}</span>`).join('')}</div>${tr?.lines?.[i] && norm(tr.lines[i]) !== norm(l.text) ? `<div class="ly-tr" data-for="${i}">${esc(tr.lines[i])}</div>` : ''}`
          : `<div class="ly-line ly-gap" data-l="${i}" data-t="${l.t}"><i></i><i></i><i></i></div>`).join('')}</div></div>`
          + `<div class="ly-src">${d.synced ? 'Synced lyrics' : 'Lyrics'} · ${esc(d.source)}${embedBtn}${LyTr.button(tr)}</div>`;
      } else {
        // (v37) plain lyrics: each line with its translation under it
        const pl = String(d.text || '').split(/\r?\n/), tr = LyTr.for(t, pl);
        const body = tr ? pl.map((x, i) => `${esc(x)}${tr.lines?.[i] && x.trim() && norm(tr.lines[i]) !== norm(x) ? `\n<span class="ly-tr">${esc(tr.lines[i])}</span>` : ''}`).join('\n') : esc(d.text);
        html = head + `<div class="ly-scroll plain"><div class="ly-plain">${body}</div></div><div class="ly-src">Lyrics · ${esc(d.source)}${embedBtn}${LyTr.button(tr)}</div>`;
      }
      if (fs) Fsl.el.classList.toggle('novis', !!t && !this.loading && !d?.found);
      box.innerHTML = html;
    }
    this.idx = -2; this.lastW = -1;
    this.sync(P.audio.currentTime, true);
    this.loop();
  },
  /** Line changes: the whole block of lyrics glides up to the new line on one spring, a moment before
      the line is sung. (One moving block, so lines can never slide over each other.) */
  sync(c, force) {
    if (!this.lines || !this.active()) return;
    let i = -1;
    for (let k = 0; k < this.lines.length && this.lines[k].t <= c + 0.32; k++) i = k;
    if (i === this.idx && !force) return;
    const prev = this.idx; this.idx = i; this.lastW = -1;
    LyFx.line(i, this.lines);
    for (const box of this.hosts()) {
      const scroll = $('.ly-scroll:not(.plain)', box), track = scroll && $('.ly-track', scroll), els = track ? track.children : null;
      if (!els || !els.length) continue;
      let m = this.motion.get(box);
      if (!m || m.track !== track) { m = { track, cur: 0, vel: 0, target: 0 }; this.motion.set(box, m); force = true; }
      for (let k = 0; k < els.length; k++) {
        const el = els[k], d = k - i;
        el.classList.toggle('on', d === 0); el.classList.toggle('past', d < 0); el.classList.toggle('next', d === 1);
        el.classList.toggle('far', Math.abs(d) > 13);
        el.style.setProperty('--d', String(Math.min(4, Math.abs(d))));
        if (d !== 0) for (const w of el.children) { if (w.__p !== undefined) { w.__p = undefined; w.style.removeProperty('--p'); } w.classList.toggle('sung', d < 0); }
      }
      if (m.free) continue; // you're reading ahead (or back): the words stay where you put them
      const on = els[Math.max(0, i)];
      m.target = on ? -Math.max(0, on.offsetTop - scroll.clientHeight * (box.id === 'fslBody' ? 0.36 : 0.3)) : 0;
      // a seek or a jump of several lines goes straight there
      if (force || Math.abs(i - prev) > 3) { m.cur = m.target; m.vel = 0; track.style.transform = `translate3d(0,${m.target.toFixed(1)}px,0)`; }
    }
    if (!force) this.animate();
  },
  motion: new Map(), araf: 0,
  /** Step the scroll spring until it settles (critically damped: smooth, no bounce). */
  animate() {
    if (this.araf) return;
    let last = performance.now();
    const W = 2 * Math.PI / 0.9;
    const tick = (now) => {
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000)); last = now;
      let moving = false;
      for (const [box, m] of this.motion) {
        if (!box.isConnected) { this.motion.delete(box); continue; }
        if (Math.abs(m.cur - m.target) < 0.2 && Math.abs(m.vel) < 2) {
          if (m.cur !== m.target) { m.cur = m.target; m.vel = 0; m.track.style.transform = `translate3d(0,${m.target.toFixed(1)}px,0)`; }
          continue;
        }
        moving = true;
        for (let s = 0; s < 2; s++) { const h = dt / 2; m.vel += (-W * W * (m.cur - m.target) - 2 * W * m.vel) * h; m.cur += m.vel * h; }
        m.track.style.transform = `translate3d(0,${m.cur.toFixed(2)}px,0)`;
      }
      this.araf = moving ? requestAnimationFrame(tick) : 0;
    };
    this.araf = requestAnimationFrame(tick);
  },
  /** Within the line: each word fills (or glows) as it's sung. Runs only while lyrics are on screen. */
  /** The player's clock only moves every few dozen milliseconds; between its ticks, carry it forward
      on the frame clock so a word's fill moves every frame instead of in little jumps. */
  clock() {
    const el = P.audio, c = el.currentTime, n = performance.now(), rate = el.playbackRate || 1;
    if (el.paused || el.seeking || this.ckEl !== el) { this.ck = c; this.ckAt = n; this.ckEl = el; this.ckOut = c; return c; }
    if (c !== this.ck) { this.ck = c; this.ckAt = n; }
    let out = c + Math.min(0.3, (n - this.ckAt) / 1000) * rate;
    // the element's clock lands a little behind or ahead of our estimate each time it ticks: never let
    // the words step backwards for that — hold, and let the real clock catch up (a real seek still jumps)
    if (this.ckOut !== undefined && out < this.ckOut && this.ckOut - out < 0.4) out = this.ckOut;
    this.ckOut = out;
    return out;
  },
  loop() {
    cancelAnimationFrame(this.raf);
    const step = () => {
      if (!this.active() || !this.lines) return;
      const c = this.clock();
      this.sync(c);
      const line = this.lines[this.idx];
      if (line) {
        for (const box of this.hosts()) {
          const el = $(`.ly-line[data-l="${this.idx}"]`, box); if (!el) continue;
          if (!line.text) { const p = Math.round(Math.max(0, Math.min(1, (c - line.t) / Math.max(0.5, (line.end ?? line.t + 3) - line.t))) * 200) / 200; if (el.__p !== p) { el.__p = p; el.style.setProperty('--p', p); } continue; }
          line.words.forEach((w, j) => {
            const p = Math.max(0, Math.min(1, (c - w.a) / Math.max(0.05, w.b - w.a)));
            const span = el.children[j]; if (!span) return;
            const q = Math.round(p * 1000) / 1000; // only touch styles when the fill actually moves
            if (span.__p !== q) { span.__p = q; span.style.setProperty('--p', q); span.classList.toggle('sung', p >= 1); }
          });
        }
      }
      this.raf = P.audio.paused ? 0 : requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  },
};
function parseLrc(txt) {
  const out = [], tag = /\[(\d+):(\d+(?:[.:]\d+)?)\]/g, wtag = /<(\d+):(\d+(?:\.\d+)?)>/g;
  let offset = 0;
  for (const raw of String(txt).split(/\r?\n/)) {
    const off = raw.match(/^\s*\[offset:\s*([+-]?\d+)\s*\]/i); if (off) { offset = +off[1] / 1000; continue; }
    const stamps = []; let m, last = 0;
    tag.lastIndex = 0;
    while ((m = tag.exec(raw)) && m.index === last) { stamps.push(+m[1] * 60 + parseFloat(m[2].replace(':', '.'))); last = tag.lastIndex; }
    if (!stamps.length) continue;
    const body = raw.slice(last);
    // enhanced LRC: <mm:ss.xx> before each word gives real word timings
    const words = []; let wm, wl = 0, wt = null;
    wtag.lastIndex = 0;
    while ((wm = wtag.exec(body))) {
      if (wt != null) { const w = body.slice(wl, wm.index); if (w.trim()) words.push({ t: wt - offset, text: w }); }
      wt = +wm[1] * 60 + parseFloat(wm[2]); wl = wtag.lastIndex;
    }
    if (wt != null) { const w = body.slice(wl); if (w.trim()) words.push({ t: wt - offset, text: w }); }
    const text = body.replace(/<\d+:\d+(?:\.\d+)?>/g, '').trim();
    for (const s of stamps) out.push({ t: Math.max(0, s - offset), text, timed: words.length ? words : null });
  }
  out.sort((a, b) => a.t - b.t);
  // collapse runs of empty lines into one instrumental gap
  return out.filter((l, i) => l.text || !out[i - 1] || out[i - 1].text);
}
/** Give every word a start and end. Real timings when the file has them; otherwise the line's time is
    shared out by word length, leaving a short breath before the next line. */
function timeWords(lines, dur) {
  lines.forEach((l, i) => {
    const next = lines[i + 1]?.t ?? (dur || l.t + 6);
    l.end = next;
    if (!l.text) { l.words = []; return; }
    if (l.timed) {
      l.words = l.timed.map((w, j) => ({ text: w.text.replace(/\s+$/, ' '), a: w.t, b: l.timed[j + 1]?.t ?? Math.min(next, w.t + 1.2) }));
      return;
    }
    const parts = l.text.split(/(?<=\s)/);
    const span = Math.max(0.6, Math.min(next - l.t - 0.15, 0.32 + l.text.length * 0.075));
    const total = parts.reduce((n, w) => n + w.trim().length + 1, 0);
    let at = l.t;
    l.words = parts.map((w) => { const len = (w.trim().length + 1) / total * span; const r = { text: w, a: at, b: at + len }; at += len; return r; });
  });
  return lines;
}
/** Find lyrics for these songs (the file's own, else online) and write them into the files that don't
    have them yet — one song, or a whole album at once. */
async function embedLyrics(ids, albumName) {
  ids = ids.filter((id) => S.tracks[id]);
  if (!ids.length) return;
  const many = ids.length > 1;
  if (many) toast(`Looking up lyrics for ${ids.length} songs of ${albumName || 'the album'}…`);
  const edits = []; let had = 0, none = 0;
  for (let i = 0; i < ids.length; i += 4) {
    const got = await Promise.all(ids.slice(i, i + 4).map((id) => (id === Lyr.trackId && Lyr.data ? Promise.resolve(Lyr.data) : api(`/api/lyrics/${id}`).catch(() => null))));
    got.forEach((d, k) => {
      const id = ids[i + k];
      if (!d?.found || !d.text) none++;
      else if (d.embedded || d.source === 'Your file') had++;
      else edits.push({ id, lyrics: d.text });
    });
  }
  if (!edits.length) return toast(many ? `Nothing to save — ${had} already have lyrics, ${none} found none` : had ? 'The lyrics are already in this file' : 'No lyrics found to save');
  try {
    await api('/api/tags', { method: 'PUT', body: { edits } });
    Jobs.expect = true; Jobs.watch();
    if (edits.some((e) => e.id === Lyr.trackId) && Lyr.data) { Lyr.data.embedded = true; Lyr.data.source = 'Your file'; Lyr.render(); }
    toast(many ? `Saving lyrics into ${edits.length} file${edits.length === 1 ? '' : 's'}${had ? ` (${had} already had them)` : ''}${none ? ` · none found for ${none}` : ''}` : 'Saving the lyrics into the file');
  } catch (e) { toast.err(`Couldn't save: ${e.message}`); }
}
function lyricsAction(b) {
  const t = P.current(); if (!t) return;
  if (b.dataset.ly === 'tr') return LyTr.toggle();
  if (b.dataset.ly === 'trto') return LyTr.pickLang(b);
  if (b.dataset.ly === 'edit') return TagEditor.open([t.id], { focus: t.id, field: 'lyrics' });
  if (b.dataset.ly === 'embed') {
    const d = Lyr.data; if (!d?.text) return;
    b.disabled = true; b.innerHTML = '<span class="spin-dot"></span> Saving…';
    api('/api/tags', { method: 'PUT', body: { edits: [{ id: t.id, lyrics: d.text }] } })
      .then(() => { d.embedded = true; d.source = 'Your file'; Jobs.expect = true; Jobs.watch(); toast('Saving the lyrics into the file'); setTimeout(() => b.closest('.ly-src') && (b.outerHTML = ' · saved to file'), 300); })
      .catch((e) => { b.disabled = false; b.textContent = 'Save to file'; toast.err(`Couldn't save: ${e.message}`); });
    return;
  }
  Lyr.trackId = null; Lyr.loading = true; Lyr.render();
  api(Lyr.url(t, true)).then((d) => { Lyr.trackId = t.id; Lyr.use(d, t); }).catch(() => {});
}
Stage.info.addEventListener('click', (e) => { const b = e.target.closest('[data-ly]'); if (b) lyricsAction(b); });
for (const host of [Stage.info, $('#fslBody')]) host.addEventListener('contextmenu', (e) => { if (!e.target.closest('#lyricsView, #fslBody')) return; e.preventDefault(); e.stopPropagation(); Lyr.menu(e.clientX, e.clientY); });

/* Full-screen lyrics, like Spotify's: the song's words big and bold over its own blurred cover.
   The player bar stays underneath; F11 (or the button) takes the whole screen. */
const Fsl = {
  el: $('#fsl'), open: false,
  toggle(on = !this.open) {
    if (on === this.open) return;
    this.open = on;
    $('#lyricsBtn').setAttribute('aria-pressed', on);
    if (on) {
      this.el.hidden = false; document.body.classList.add('fsl-open');
      requestAnimationFrame(() => this.el.classList.add('on'));
      const t = P.current(); this.track(t, t && S.albumById.get(t.album_id));
      Lyr.trackId = null; Lyr.load(t);
      $('#fsl .fsl-bg').style.transform = '';
      LyFx.chorus = false; this.el.classList.remove('chorus'); LyFx.start();
      // once the lyrics cover the screen, the 3D case and crate behind them stop drawing
      clearTimeout(this.coverT); this.coverT = setTimeout(() => { if (this.open) { Stage._gl?.setPaused(true); } }, 450);
    } else {
      clearTimeout(this.coverT); Stage._gl?.setPaused(false);
      this.el.classList.remove('on'); document.body.classList.remove('fsl-open');
      setTimeout(() => { if (!this.open) this.el.hidden = true; }, 420);
    }
  },
  async track(t, a) {
    if (!this.open) return;
    $('#fslTitle').textContent = t ? t.title : 'Nothing playing';
    $('#fslArtist').textContent = t ? t.artist : '';
    $('#fslCover').style.setProperty('--art', a ? artCss(a, true) : 'var(--fill)');
    Motion.swap($('.fsl-meta'));
    const url = await Blur.get(a), css = url ? `url("${url}")` : 'none';
    if (!this.open || css === this.css) return;
    // cross-fade to the new song's colours rather than switching
    this.css = css; this.layer = this.layer === 'A' ? 'B' : 'A';
    const next = $('#fslArt' + this.layer), prev = $('#fslArt' + (this.layer === 'A' ? 'B' : 'A'));
    // the new one fades in over the old, which stays put until it's covered (no dip, no snap)
    clearTimeout(this.ft);
    prev.style.zIndex = '1'; next.style.zIndex = '2';
    next.style.setProperty('--blur', css); next.classList.remove('on'); void next.offsetWidth; next.classList.add('on');
    this.ft = setTimeout(() => prev.classList.remove('on'), 1000);
  },
};
$('#fslClose').onclick = () => Fsl.toggle(false);
/* While the lyrics are up: the bar at the top steps away when the mouse rests, and a click on empty
   space (not a line, not a button) closes them. */
{
  const el = $('#fsl'); let t = 0;
  const wake = () => {
    el.classList.remove('idle'); document.body.classList.remove('fsl-idle'); clearTimeout(t);
    t = setTimeout(() => { if (Fsl.open && !el.querySelector('.fsl-head:hover, .ly-tools:hover') && !$('#dock:hover')) { el.classList.add('idle'); document.body.classList.add('fsl-idle'); } }, 2200);
  };
  el.addEventListener('mousemove', wake); el.addEventListener('mousedown', wake);
  $('#dock').addEventListener('mousemove', () => { if (Fsl.open) wake(); });
  el.addEventListener('click', (e) => {
    if (e.button !== 0 || getSelection()?.toString()) return;
    if (e.target.closest('.ly-line, button, a, input, select, .fsl-head, .ly-tools, .ly-bar, [data-ly], .menu')) return;
    Fsl.toggle(false);
  });
}
/* Full-screen lyrics, livened up: a few soft specks of light drifting up through the background,
   stirred by the bass, and when the chorus comes round (lines that recur) the colours lift a little
   and the specks brighten — then settle back for the verses. */
const LyFx = {
  cv: null, raf: 0, ps: [], chorus: false, k: 0, set: null, of: null,
  ensure() {
    if (this.cv) return;
    this.cv = h('canvas', { class: 'fsl-fx', 'aria-hidden': 'true' });
    $('#fsl .fsl-bg .sbg-vig').before(this.cv);
    this.bg = $('#fsl .fsl-bg'); this.veil = $('#fsl .fsl-veil');
  },
  /** Which lines are the chorus: the same words sung three or more times, or twice as part of a run. */
  mark(lines) {
    if (this.of === lines) return; this.of = lines; this.set = new Set();
    if (!lines?.length) return;
    const key = (l) => norm(String(l.text || (l.words || []).map((w) => w.w || w.text || '').join(' '))).replace(/\s+/g, ' ').trim();
    const ks = lines.map(key), count = new Map();
    for (const k of ks) if (k.length > 3) count.set(k, (count.get(k) || 0) + 1);
    ks.forEach((k, i) => { const c = count.get(k) || 0; if (c >= 3 || (c >= 2 && ((count.get(ks[i - 1]) || 0) >= 2 || (count.get(ks[i + 1]) || 0) >= 2))) this.set.add(i); });
  },
  line(i, lines) {
    if (!Fsl.open) return;
    this.mark(lines);
    const ch = this.set?.has(i) || false;
    if (ch !== this.chorus) { this.chorus = ch; $('#fsl').classList.toggle('chorus', ch); if (ch) this.burst(26); }
  },
  start() {
    if (LS.get('lyFx', true) === false) return;
    this.ensure(); cancelAnimationFrame(this.raf);
    const step = () => { if (!Fsl.open) { this.raf = 0; return; } this.draw(); this.raf = requestAnimationFrame(step); };
    this.raf = requestAnimationFrame(step);
  },
  burst(n) { if (!P.audio.paused) for (let i = 0; i < n; i++) this.spawn(true); },
  spawn(burst) {
    const W = innerWidth, H = innerHeight, F = this.f;
    this.ps.push({ x: Math.random() * W, y: burst ? H * (0.45 + Math.random() * 0.55) : H + 8, r: 0.45 + Math.random() * 1.3,
      vy: -(0.12 + Math.random() * 0.4) * (burst ? 1.8 : 1), vx: (Math.random() - 0.5) * 0.22, life: 0, max: 380 + Math.random() * 420, warm: F ? F.c : 0.4 });
  },
  /* Breathing light, not spotlights: a few large, soft glows in the cover's own colours drift slowly
     behind the words and swell with the music, lifting the blurred cover beneath them (it brightens
     and leans in a little on the loud parts). Quiet passages barely move; the big parts come alive; a
     breakdown cools and settles; the last bars dim. Paused, nothing new appears and the light just
     breathes. A song without lyrics gets the same, stronger: the screen becomes the visualizer. */
  palette() {
    const cs = getComputedStyle(document.documentElement);
    const parse = (v) => { const m = String(v).match(/(\d+(?:\.\d+)?)[ ,]+(\d+(?:\.\d+)?)[ ,]+(\d+(?:\.\d+)?)/); return m ? [+m[1], +m[2], +m[3]] : null; };
    const pick = ['--accent', '--acc-2', '--live', '--acc-hi'].map((k) => parse(cs.getPropertyValue(k))).filter(Boolean);
    const lift = ([r, g, b]) => { const mx = Math.max(r, g, b, 1), k = Math.max(1, 200 / mx); return [Math.min(255, r * k), Math.min(255, g * k), Math.min(255, b * k)]; };
    this.cols = (pick.length ? pick : [[140, 170, 255], [255, 140, 200], [120, 220, 200]]).map(lift);
    while (this.cols.length < 4) this.cols.push(this.cols[this.cols.length % Math.max(1, this.cols.length)]);
  },
  draw() {
    // half size, stretched by the GPU: soft light loses nothing, and it's a quarter of the pixels to fill
    const cv = this.cv, r = 0.5, W = innerWidth, H = innerHeight;
    if (cv.width !== Math.round(W * r)) { cv.width = Math.round(W * r); cv.height = Math.round(H * r); }
    const g = cv.getContext('2d'); g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, W, H);
    const playing = !!P.analyser && !P.audio.paused, now = performance.now();
    let bass = 0, energy = 0, cent = 0;
    if (playing) {
      const d = this.buf && this.buf.length === P.analyser.frequencyBinCount ? this.buf : (this.buf = new Uint8Array(P.analyser.frequencyBinCount));
      P.analyser.getByteFrequencyData(d);
      let b = 0, m = 0, hi = 0, num = 0, den = 0;
      for (let i = 1; i < 400; i++) { const v = d[i]; if (i < 9) b += v; else if (i < 90) m += v; else hi += v; num += i * v; den += v; }
      bass = b / (8 * 255); energy = bass * 0.45 + (m / (81 * 255)) * 0.4 + (hi / (310 * 255)) * 0.15; cent = den ? Math.min(1, num / den / 120) : 0;
    }
    const F = this.f ||= { e: 0, slow: 0, b: 0, bAvg: 0.2, c: 0.4, mood: 0, pulse: 0, hit: 0, t0: now };
    if (!this.cols || now - (this.colAt || 0) > 2500) { this.palette(); this.colAt = now; }
    const k = playing ? 1 : 0.25;
    F.e += (energy - F.e) * 0.1 * k; F.slow += (energy - F.slow) * 0.003 * k; F.b += (bass - F.b) * 0.22 * k; F.c += (cent - F.c) * 0.015 * k;
    if (playing && bass > F.bAvg * 1.3 && bass > 0.32 && now - F.hit > 260) { F.hit = now; F.pulse = Math.min(1, F.pulse + 0.45); }
    F.bAvg += (bass - F.bAvg) * 0.04; F.pulse *= 0.955;
    const lift = Math.max(-1, Math.min(1, (F.e - F.slow) * 5));
    const loud = Math.max(0, Math.min(1, (F.e - 0.18) * 2.2));
    F.mood += (Math.min(1, (this.chorus ? 0.5 : 0) + Math.max(0, lift) * 0.45 + loud * 0.55) - F.mood) * (playing ? 0.012 : 0.02);
    const dur = P.audio.duration || 0, prog = dur ? P.audio.currentTime / dur : 0;
    const dim = 1 - Math.max(0, Math.min(1, (prog - 0.93) / 0.07)) * 0.6, calm = lift < -0.25 ? Math.min(1, -lift) : 0;
    const vis = Fsl.el.classList.contains('novis') ? 1.6 : 1;
    const t = (now - F.t0) / 1000, breathe = 0.5 + 0.5 * Math.sin(t * 0.55);
    // the cover underneath leans in and brightens with the music
    const amp = Math.min(1, (F.mood * 0.7 + F.pulse * 0.3) * vis) * dim;
    // (v35) the cover underneath stays still: zooming that whole screen-sized layer every frame left
    // parts of it half-drawn on some graphics cards (a seam, pieces popping); only the light changes
    if (this.veil) this.veil.style.opacity = (0.04 + amp * 0.32 + breathe * 0.03).toFixed(3);
    g.globalCompositeOperation = 'screen';
    // the glows: big, soft, slow; each its own colour from the cover
    const n = 4, base = Math.max(W, H);
    for (let i = 0; i < n; i++) {
      const [cr, cg, cb] = this.cols[i % this.cols.length];
      const sp = 0.035 + i * 0.011;
      const x = W * (0.5 + 0.16 * Math.sin(t * sp * 0.6 + i * 1.7)), y = H * (0.5 + 0.12 * Math.cos(t * sp * 0.8 + i * 2.3)); // (v35) they wander a little, slowly
      const rad = base * (0.32 + 0.06 * Math.sin(t * 0.21 + i) + amp * 0.1 + F.pulse * 0.03);
      const a = (0.075 + amp * 0.3 + breathe * 0.022) * (1 - calm * 0.4) * Math.min(1.4, vis);
      if (a < 0.004) continue;
      const gr = g.createRadialGradient(x, y, 0, x, y, rad);
      gr.addColorStop(0, `rgba(${cr | 0},${cg | 0},${cb | 0},${a.toFixed(3)})`);
      gr.addColorStop(0.5, `rgba(${cr | 0},${cg | 0},${cb | 0},${(a * 0.38).toFixed(3)})`);
      gr.addColorStop(1, `rgba(${cr | 0},${cg | 0},${cb | 0},0)`);
      g.fillStyle = gr; g.fillRect(0, 0, W, H);
    }
    // a few small motes, rising with the song; none new while paused
    const want = Math.round((8 + F.mood * 18 * vis) * dim * (1 - calm * 0.5));
    if (playing && this.ps.length < want && Math.random() < 0.12 + F.mood * 0.2) this.spawn();
    const speed = (0.5 + F.mood * 0.8 + F.b * 1.1) * (1 - calm * 0.45) * (playing ? 1 : 0.5);
    const [mr, mg, mb] = this.cols[0];
    for (const p of this.ps) {
      p.life++; p.x += p.vx + Math.sin((p.life + p.r * 40) / 70) * 0.14; p.y += p.vy * speed;
      if (!playing) p.max = Math.min(p.max, p.life + 120);
      const fade = Math.min(1, p.life / 70, (p.max - p.life) / 90);
      const a = Math.max(0, fade) * (0.08 + F.mood * 0.1) * dim;
      if (a <= 0.002) continue;
      const rad = p.r * (1 + F.b * 0.4) * 2.6;
      const gr = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad);
      gr.addColorStop(0, `rgba(${(mr + 255) / 2 | 0},${(mg + 255) / 2 | 0},${(mb + 255) / 2 | 0},${a.toFixed(3)})`); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.beginPath(); g.arc(p.x, p.y, rad, 0, Math.PI * 2); g.fill();
    }
    this.ps = this.ps.filter((p) => p.life < p.max && p.y > -20);
  },
};
/* Scrolling the lyrics yourself: the words go where you scroll them and the song plays on; a "Sync
   lyrics" button brings them back to the line being sung. */
const LyFree = {
  host(el) { return Lyr.hosts().find((b) => b.contains(el)); },
  move(box, dy) {
    const m = Lyr.motion.get(box), sc = $('.ly-scroll:not(.plain)', box); if (!m || !sc) return;
    const lo = -(m.track.scrollHeight - sc.clientHeight * 0.4), hi = sc.clientHeight * 0.3;
    m.free = true; m.vel = 0; m.cur = clamp(m.cur - dy, Math.min(lo, 0), hi); m.target = m.cur;
    m.track.style.transform = `translate3d(0,${m.cur.toFixed(1)}px,0)`;
    if (!$('.ly-resync', box)) { const b = h('button', { class: 'bubble ly-resync', type: 'button' }, 'Sync lyrics'); b.onclick = () => this.back(box); box.append(b); }
  },
  back(box) {
    const m = Lyr.motion.get(box); if (m) m.free = false;
    $('.ly-resync', box)?.remove();
    Lyr.idx -= 1; Lyr.sync(P.audio.currentTime || 0); // a step away, so the words glide back rather than jump
  },
};
addEventListener('wheel', (e) => {
  if (e.ctrlKey) return;
  const sc = e.target.closest?.('.ly-scroll:not(.plain)'); if (!sc) return;
  const box = LyFree.host(sc); if (!box) return;
  e.preventDefault(); LyFree.move(box, e.deltaY);
}, { passive: false });
{
  let drag = null;
  addEventListener('pointerdown', (e) => { const sc = e.target.closest?.('.ly-scroll:not(.plain)'); const box = sc && LyFree.host(sc); if (box && e.pointerType !== 'mouse') drag = { box, y: e.clientY }; });
  addEventListener('pointermove', (e) => { if (!drag) return; LyFree.move(drag.box, drag.y - e.clientY); drag.y = e.clientY; }, { passive: true });
  addEventListener('pointerup', () => { drag = null; });
}
$('#fslFull').onclick = () => App.fullscreen();
$('#fslBody').addEventListener('click', (e) => {
  const b = e.target.closest('[data-ly]'); if (b) return lyricsAction(b);
  const l = e.target.closest('.ly-line[data-t]'); if (l) { P.seek(+l.dataset.t); if (P.audio.paused) P.play(); }
});
/** The lyrics button and L: full-screen lyrics. (The open CD has its own Lyrics button too.) */
function openLyrics() { Fsl.toggle(); }

/** Whole-window fullscreen: the desktop app resizes its own window; in a browser, the Fullscreen API. */
const App = {
  desktop: !!window.ipc,
  fullscreen(on) {
    if (window.ipc) return window.ipc.postMessage(on == null ? 'fullscreen:toggle' : on ? 'fullscreen:on' : 'fullscreen:off');
    const is = !!document.fullscreenElement;
    if (on ?? !is) document.documentElement.requestFullscreen?.().catch(() => {});
    else if (is) document.exitFullscreen?.();
  },
  setFull(on) { document.body.classList.toggle('is-fullscreen', on); $('#fullBtn')?.setAttribute('aria-pressed', on); $('#fslFull')?.setAttribute('aria-pressed', on); },
};
window.__cdshelfFullscreen = (on) => App.setFull(on);
/* The desktop app has no system title bar: the top bar is the window's — drag it to move, double-click
   to maximise, and minimise / maximise / close sit at its right end, as in Spotify. The window's edges
   resize it. */
if (window.__cdshelfFrameless && window.ipc) {
  const bar = $('.topbar');
  document.documentElement.classList.add('frameless');
  const svg = (d) => `<svg viewBox="0 0 12 12" aria-hidden="true"><path d="${d}"/></svg>`;
  const ctrls = h('div', { class: 'win-ctrls' });
  ctrls.innerHTML = `<button class="wc" data-wc="min" aria-label="Minimise">${svg('M2 6.5h8')}</button><button class="wc" data-wc="max" aria-label="Maximise">${svg('M2.5 2.5h7v7h-7z')}</button><button class="wc wc-x" data-wc="close" aria-label="Close">${svg('M2.5 2.5l7 7M9.5 2.5l-7 7')}</button>`;
  bar.append(ctrls);
  ctrls.addEventListener('click', (e) => { const b = e.target.closest('[data-wc]'); if (b) window.ipc.postMessage('win:' + b.dataset.wc); });
  window.__cdshelfMax = (max) => {
    document.documentElement.classList.toggle('win-max', !!max);
    const b = $('[data-wc="max"]', ctrls); b.innerHTML = max ? svg('M3.5 1.5h7v7M1.5 3.5h7v7h-7z') : svg('M2.5 2.5h7v7h-7z'); b.setAttribute('aria-label', max ? 'Restore' : 'Maximise');
  };
  const empty = (t) => !t.closest('button, a, input, select, textarea, .tab, [role="button"], [draggable="true"], .search, .scan-pill, .tb-msg, .win-ctrls, .menu');
  bar.addEventListener('mousedown', (e) => { if (e.button === 0 && e.detail === 1 && empty(e.target)) window.ipc.postMessage('win:drag'); });
  bar.addEventListener('dblclick', (e) => { if (empty(e.target)) window.ipc.postMessage('win:max'); });
  for (const d of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
    const z = h('div', { class: `win-edge we-${d}` });
    z.addEventListener('mousedown', (e) => { if (e.button === 0 && !document.documentElement.classList.contains('win-max')) { e.preventDefault(); window.ipc.postMessage('win:resize:' + d); } });
    document.body.append(z);
  }
}
document.addEventListener('fullscreenchange', () => App.setFull(!!document.fullscreenElement));

/** Small motion helpers: a soft fade-up for text that changes, and an entrance for new views. */
const Motion = {
  ease: 'cubic-bezier(.2,.9,.25,1)',
  ok: () => !lessMotion(),
  // (v36) switching tabs or pages only fades: no sliding up
  swap(el) { if (el && this.ok()) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: 'cubic-bezier(.16, 1, .3, 1)' }); },
  enter(el) { if (el && this.ok()) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: 'cubic-bezier(.16, 1, .3, 1)' }); },
};

function stageStep(dir) {
  const list = S.view === 'crate' && crateRows.length ? crateRows[Crate?.rowIndex ?? 0].items : S.list.length ? S.list : S.albums;
  const i = list.indexOf(Stage.album);
  if (i >= 0 && list[i + dir]) Stage.switchTo(list[i + dir], dir);
}


/* (v37) Lyrics in your language: "Translate" under the lyrics puts each line's translation under it
   (Google's free translator, kept so a song is only translated once). Into English by default; lyrics
   already in English go into Spanish instead — both can be changed (the language after "Translated"). */
const LyTr = {
  LANGS: [['en', 'English'], ['es', 'Spanish'], ['pt', 'Portuguese'], ['fr', 'French'], ['it', 'Italian'], ['de', 'German'], ['ja', 'Japanese'], ['ko', 'Korean'], ['zh-CN', 'Chinese'], ['ru', 'Russian'], ['ar', 'Arabic'], ['hi', 'Hindi']],
  get on() { return !!LS.get('lyTr', false); },
  get to() { return LS.get('lyTo', (navigator.language || 'en').split('-')[0] === 'es' ? 'es' : 'en'); },
  get alt() { return LS.get('lyAlt', this.to === 'es' ? 'en' : 'es'); },
  name(c) { return this.LANGS.find(([k]) => k === c || k.split('-')[0] === String(c).split('-')[0])?.[1] || c; },
  cache: new Map(), busy: new Set(),
  key(t) { return `${t?.id}|${this.to}|${this.alt}`; },
  /** The translation for this song, if it's on and ready (and asks for it if it isn't yet). */
  for(t, lines) {
    if (!this.on || !t || !lines.some((x) => x.trim())) return null;
    const k = this.key(t);
    if (this.cache.has(k)) return this.cache.get(k);
    if (!this.busy.has(k)) {
      this.busy.add(k);
      api('/api/translate', { body: { lines, to: this.to, alt: this.alt } })
        .then((v) => { this.cache.set(k, v); }).catch((e) => { this.cache.set(k, { error: e.message }); })
        .finally(() => { this.busy.delete(k); if (Lyr.trackId === t.id) Lyr.render(); });
    }
    return { pending: true };
  },
  button(tr) {
    if (!this.on) return ` <button class="ly-embed" data-ly="tr">${icon('lang')} Translate</button>`;
    if (tr?.pending) return ` · <span class="spin-dot"></span> Translating…`;
    if (tr?.error) return ` · <span class="err">${esc(tr.error)}</span> <button class="ly-embed" data-ly="tr">Original only</button>`;
    return ` · <button class="ly-embed" data-ly="trto">Translated${tr?.from ? ` from ${esc(this.name(tr.from))}` : ''} into ${esc(this.name(tr?.to || this.to))}</button> <button class="ly-embed" data-ly="tr">Original only</button>`;
  },
  toggle() { LS.set('lyTr', !this.on); Lyr.render(); },
  pickLang(b) {
    const r = b.getBoundingClientRect();
    Menu.show(r.left, r.top - 6, [
      { label: 'Translate into' },
      ...this.LANGS.map(([k, n]) => ({ label: n, checked: this.to === k, act: () => { LS.set('lyTo', k); if (this.alt === k) LS.set('lyAlt', k === 'en' ? 'es' : 'en'); Lyr.render(); } })),
      '-', { label: `When they’re already in ${this.name(this.to)}`, sub: this.LANGS.filter(([k]) => k !== this.to).map(([k, n]) => ({ label: n, checked: this.alt === k, act: () => { LS.set('lyAlt', k); Lyr.render(); } })) },
    ], { minWidth: 200 });
  },
};
