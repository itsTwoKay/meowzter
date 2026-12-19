// =====================================================================
// CONTEXT MENUS
// =====================================================================
/* Context menus: items can show a keyboard shortcut on the right and open a submenu (hover, click or
   →), like MusicBee's. */
const Menu = {
  el: null, subs: [], subT: 0,
  build(items, opts = {}, depth = 0) {
    const m = h('div', { class: 'menu' + (opts.cls ? ' ' + opts.cls : '') + (depth ? ' submenu' : ''), role: 'menu' });
    if (opts.minWidth) m.style.minWidth = opts.minWidth + 'px';
    for (const it of items) {
      if (!it) continue;
      if (it === '-') { if (m.lastChild && m.lastChild.tagName !== 'HR') m.append(h('hr')); continue; }
      if (it.label && !it.act && !it.sub) { m.append(h('div', { class: 'sub-label' }, it.label)); continue; }
      const b = h('button', { role: it.check != null ? 'menuitemcheckbox' : it.checked != null ? 'menuitemradio' : 'menuitem', disabled: it.disabled ? '' : null }, h('span', { class: 'ml' }, it.label));
      if (it.key) b.append(h('span', { class: 'mk' }, it.key));
      if (it.cls) b.classList.add(...it.cls.split(' '));
      if (it.icon) { const ic = h('span', { class: 'mi', 'aria-hidden': 'true' }); ic.innerHTML = icon(it.icon); b.prepend(ic); }
      if (it.checked != null) { b.setAttribute('aria-checked', String(!!it.checked)); b.classList.add('radio'); }
      if (it.check != null) { b.setAttribute('aria-checked', String(!!it.check)); b.classList.add('mcheck'); b.prepend(h('span', { class: 'mbox', 'aria-hidden': 'true' })); }
      if (it.sub) {
        b.classList.add('has-sub'); b.setAttribute('aria-haspopup', 'menu'); b.append(h('span', { class: 'ma', 'aria-hidden': 'true' }, '›'));
        b._open = () => this.openSub(b, it.sub, depth);
        b.addEventListener('mouseenter', () => { clearTimeout(this.subT); this.subT = setTimeout(b._open, 110); });
        b.addEventListener('click', (e) => { e.stopPropagation(); clearTimeout(this.subT); b._open(); this.subs[depth]?.querySelector('button')?.focus(); });
      } else {
        b.addEventListener('mouseenter', () => { clearTimeout(this.subT); this.subT = setTimeout(() => this.closeSubs(depth), 110); });
        b.addEventListener('click', () => { this.close(); it.act(); });
      }
      m.append(b);
    }
    if (m.lastChild?.tagName === 'HR') m.lastChild.remove();
    m.addEventListener('keydown', (e) => {
      const bs = [...m.querySelectorAll(':scope > button:not([disabled])')], i = bs.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); bs[(i + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length]?.focus(); }
      else if (e.key === 'ArrowRight' && document.activeElement?._open) { e.preventDefault(); e.stopPropagation(); document.activeElement._open(); this.subs[depth]?.querySelector('button')?.focus(); }
      else if (e.key === 'ArrowLeft' && depth) { e.preventDefault(); e.stopPropagation(); const p = m._parent; this.closeSubs(depth - 1); p?.focus(); }
    });
    return m;
  },
  show(x, y, items, opts = {}) {
    this.close();
    const m = this.build(items, opts);
    document.body.append(m); this.el = m; this.owner = opts.owner || null;
    const r = m.getBoundingClientRect();
    m.style.left = clamp(x, 8, innerWidth - r.width - 8) + 'px';
    m.style.top = clamp(opts.above ? y - r.height : y, 8, innerHeight - r.height - 8) + 'px';
    (m.querySelector('[aria-checked="true"]') || m.querySelector('button'))?.focus();
  },
  /** Open `items` beside the button `btn` (which sits in a menu at `depth`). */
  openSub(btn, items, depth) {
    if (this.subs[depth]?._parent === btn) return;
    this.closeSubs(depth);
    const m = this.build(items, {}, depth + 1); m._parent = btn;
    document.body.append(m); this.subs[depth] = m;
    $$('.has-sub.open', btn.parentElement).forEach((x) => x.classList.remove('open')); btn.classList.add('open');
    const br = btn.getBoundingClientRect(), r = m.getBoundingClientRect();
    const right = br.right + 2, left = br.left - r.width - 2;
    m.style.left = (right + r.width <= innerWidth - 8 ? right : Math.max(8, left)) + 'px';
    m.style.top = clamp(br.top - 3, 8, innerHeight - r.height - 8) + 'px';
  },
  /** Keep the menus up to `depth` levels deep, close the rest. */
  closeSubs(depth) {
    for (const m of this.subs.splice(depth)) { m?._parent?.classList.remove('open'); m?.remove(); }
  },
  close() { clearTimeout(this.subT); this.closeSubs(0); if (this.el) { this.closedAt = performance.now(); this.closedOwner = this.owner; } this.el?.remove(); this.el = null; this.owner = null; },
};
/* Every drop-down list opens as one of our own menus (styled like the rest of the app) instead of the
   system's. The <select> stays the source of truth, so keyboard use and change events still work. */
document.addEventListener('mousedown', (e) => {
  const sel = e.target.closest('select');
  if (!sel || sel.multiple || sel.disabled || e.button !== 0) return;
  e.preventDefault();
  if (Menu.closedOwner === sel && performance.now() - Menu.closedAt < 250) return; // a second click closes it
  sel.focus();
  const r = sel.getBoundingClientRect();
  Menu.show(r.left, r.bottom + 4, [...sel.options].map((o) => ({
    label: o.text, checked: o.selected,
    act: () => { if (sel.value !== o.value) { sel.value = o.value; sel.dispatchEvent(new Event('input', { bubbles: true })); sel.dispatchEvent(new Event('change', { bubbles: true })); } sel.focus(); },
  })), { minWidth: Math.max(r.width, 160), cls: 'dropdown', owner: sel });
}, true);
addEventListener('pointerdown', (e) => { if (Menu.el && !e.target.closest('.menu')) Menu.close(); });
/* No browser context menu (Save image as / Copy image / Back / Reload…) anywhere in the app: places
   with something to offer show our own menus; text boxes keep the usual cut / copy / paste. */
addEventListener('contextmenu', (e) => {
  if (e.defaultPrevented || e.target.closest('input, textarea, [contenteditable="true"]')) return;
  e.preventDefault();
});
addEventListener('blur', () => Menu.close());

function playlistItems(ids) {
  return [{ label: 'Add to playlist' }, ...S.playlists.map((p) => ({ label: `  ${p.name}`, act: () => addToPlaylist(p.id, ids) })), { label: '  New playlist…', act: () => newPlaylist(ids) }, ...Buddies.menuItems(ids)];
}
/* The album menu, laid out like MusicBee's. */
function albumMenu(a, x, y, opts = {}) {
  if (!a) return;
  if (a.remote) return Spot.menu(a, x, y);
  const find = opts.fromStage ? [{ label: 'Find in library', act: () => findInLibrary(a) }, { label: `Go to ${firstArtist(a.artist)}`, act: () => ArtistPage.open(firstArtist(a.artist)) }, '-'] : [];
  Menu.show(x, y, [...find, ...albumMenuItems(a)], { minWidth: 250 });
}
/** Close the open album and show it in the library, wherever it is. */
function findInLibrary(a) {
  if (Stage.open) Stage.hide();
  $('#search').value = '';
  Tabs.go({ source: { kind: 'library' }, view: 'grid', q: '' });
  requestAnimationFrame(() => requestAnimationFrame(() => {
    VGrid.reveal(a.id, 'center');
    setTimeout(() => { const el = $(`.tile[data-a="${CSS.escape(a.id)}"]`); if (el) { el.classList.remove('found'); void el.offsetWidth; el.classList.add('found'); el.focus({ preventScroll: true }); } }, 350);
  }));
}
function albumMenuItems(a) {
  const ids = a.tracks, q = (s) => encodeURIComponent(s), what = `${a.artist === 'Various Artists' ? '' : a.artist + ' '}${a.title}`.trim();
  const web = (u) => window.open(u, '_blank', 'noopener');
  const byArtist = S.albums.filter((b) => !b.remote && b.artist === a.artist).sort((x, y) => (x.year || 0) - (y.year || 0)).flatMap((b) => b.tracks);
  const byGenre = a.genre ? Object.values(S.tracks).filter((t) => t.genre === a.genre).map((t) => t.id) : [];
  return [
    { label: 'Play Now', key: 'Alt+Enter', act: () => P.playList(ids, 0) },
    { label: 'Queue Next', key: 'Ctrl+Shift+Enter', act: () => { P.playNext(ids); toast(`${a.title} plays next`); } },
    { label: 'Queue Last', key: 'Ctrl+Enter', act: () => { P.enqueue(ids); toast(`Queued ${a.title}`); } },
    { label: 'Play More', sub: [
      { label: 'Shuffle this album', act: () => P.playList(ids, 0, true) },
      { label: `All albums by ${a.artist}`, act: () => P.playList(byArtist, 0) },
      { label: `Shuffle everything by ${a.artist}`, act: () => P.playList(byArtist, 0, true) },
      byGenre.length > ids.length ? { label: `Shuffle all ${a.genre}`, act: () => P.playList(byGenre, 0, true) } : null,
    ] },
    '-',
    { label: 'Edit', key: 'Shift+Enter', act: () => TagStudio.open(a.id) },
    { label: 'Paste Artwork', act: () => pasteArtwork(a) },
    { label: 'Search for Image Online…', act: () => ArtFinder.launch(ids) },
    { label: 'Include in Playlist', sub: [...S.playlists.map((p) => ({ label: p.name, act: () => addToPlaylist(p.id, ids) })), '-', { label: 'New playlist…', act: () => newPlaylist(ids) }] },
    { label: 'Send To', sub: [
      { label: 'Folder (show in Explorer)', act: () => api(`/api/reveal/${a.id}`, { method: 'POST' }).catch((e) => toast.err(e.message)) },
      { label: 'Queue', act: () => { P.enqueue(ids); toast(`Queued ${a.title}`); } },
      { label: 'Clipboard — file paths', act: () => copyText(ids.map((id) => S.tracks[id]?.path).filter(Boolean).join('\n'), 'File paths copied') },
      { label: 'Clipboard — artist and album', act: () => copyText(`${a.artist} - ${a.title}`, 'Copied') },
    ] },
    { label: 'Create album radio', cls: 'radio-item', icon: 'radio', act: () => Radio.open({ artist: a.artist, album: a.title, image: coverUrl(a, true) }) },
    { label: 'Library radio', icon: 'radio', act: () => { const t = S.tracks[a.tracks?.[0]]; if (t) LibRadio.start(t); } },
    Keep.item(a),
    Share.item({ kind: 'album', artist: a.artist, album: a.title, title: a.title }),
    { label: 'Pin to my profile', icon: 'pinned', act: () => Buddies.pin({ artist: a.artist, title: a.title, album: a }) },
    Norm.menu(a),
    Repair.dupes(a).length ? { label: 'Fix conflict…', act: () => Repair.conflict(a) } : null,
    Repair.gappy(a) ? { label: 'Find missing…', act: () => Repair.missing(a) } : null,
    { label: 'Hide', act: () => hideAlbums([a]) },
    { label: 'Delete…', key: 'Del', act: () => deleteAlbum(a) },
    { label: 'Delete and replace…', act: () => Replace.open(a) },
    '-',
    { label: 'Auto-Tag by Album', key: 'Ctrl+Shift+T', act: () => AutoTagger.launch(ids) },
    { label: 'Auto-Tag by Track', sub: [
      { label: 'Titles and numbers from file names…', act: () => tagTool(ids, 'fromfile') },
      { label: 'Number the tracks…', act: () => tagTool(ids, 'number') },
      { label: 'Look up the album online…', act: () => AutoTagger.launch(ids) },
      { label: 'Identify by sound…', act: () => Identify.open(ids) },
    ] },
    '-',
    { label: 'Search', sub: [
      { label: 'Cover images on the web', act: () => web(`https://www.google.com/search?tbm=isch&q=${q(what + ' album cover')}`) },
      { label: 'Google', act: () => web(`https://www.google.com/search?q=${q(what + ' album')}`) },
      { label: 'Discogs', act: () => web(`https://www.discogs.com/search/?q=${q(what)}&type=all`) },
      { label: 'MusicBrainz', act: () => web(`https://musicbrainz.org/search?query=${q(a.title)}&type=release`) },
      { label: 'Wikipedia', act: () => web(`https://en.wikipedia.org/w/index.php?search=${q(what + ' album')}`) },
      { label: 'YouTube', act: () => web(`https://www.youtube.com/results?search_query=${q(what)}`) },
      { label: 'Lyrics (Genius)', act: () => web(`https://genius.com/search?q=${q(what)}`) },
      '-', { label: `More by ${a.artist} in your library`, act: () => { Stage.hide(); Tabs.go({ q: a.artist, source: { kind: 'library' } }); } },
    ] },
    { label: 'Additional Tagging & Reporting Tools', sub: [
      { label: 'Case conversion…', act: () => tagTool(ids, 'case') },
      { label: 'Find and replace…', act: () => tagTool(ids, 'replace') },
      { label: 'Tags from file names…', act: () => tagTool(ids, 'fromfile') },
      { label: 'Auto-number…', act: () => tagTool(ids, 'number') },
      '-',
      { label: 'Find artwork online…', act: () => ArtFinder.launch(ids) },
      FLAT ? null : { label: 'Add booklet…', act: () => Booklet.open(a) },
      { label: 'Copy album report', act: () => copyText(albumReport(a), 'Album report copied') },
    ] },
  ];
}
function copyText(t, msg) { navigator.clipboard?.writeText(t).then(() => toast(msg), () => toast.err("Couldn't reach the clipboard")); }
/** Open the tag editor on these songs with one of its tools showing. */
function tagTool(ids, tool) {
  Stage.hide(); TagPage.open(ids);
  requestAnimationFrame(() => { if (TagPage.tool !== tool) TagPage.showTool(tool); });
}
/** A plain-text summary of an album: what MusicBee's reporting tools give you, in short. */
function albumReport(a) {
  const ts = a.tracks.map((id) => S.tracks[id]).filter(Boolean);
  const size = ts.reduce((n, t) => n + (t.size || 0), 0);
  return [`${a.artist} — ${a.title}${a.year ? ` (${a.year})` : ''}`, [a.genre, a.format, `${ts.length} tracks`, fmtLong(a.duration), size ? fmtSize(size) : ''].filter(Boolean).join(' · '), a.folder, '',
    ...ts.map((t) => `${String(t.track ?? '').padStart(2, '0')}. ${t.title}${t.artist !== a.artist ? ` — ${t.artist}` : ''}  [${fmt(t.duration)}${t.bitrate ? `, ${t.bitrate} kbps` : ''}]`)].join('\n');
}
/** Paste Artwork: the picture on the clipboard becomes the album's cover (saved in the background). */
async function pasteArtwork(a) {
  let blob = null;
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((t) => t.startsWith('image/'));
      if (type) { blob = await item.getType(type); break; }
    }
  } catch { /* no permission, or nothing there */ }
  if (!blob) return toast('Copy a picture first, then paste it here');
  const data = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); });
  try {
    await api('/api/tags', { method: 'PUT', body: { edits: a.tracks.map((id) => ({ id })), cover: { data_b64: data }, embed_art: LS.get('embedArt', true), folder_art: LS.get('folderArt', false) } });
    ArtNow.set(a.tracks, data);
    toast(`Saving the new cover for ${a.title}`); Hist.add('art', `New cover for ${a.title}`, a.artist, a.id); Jobs.expect = true; Jobs.watch();
  } catch (e) { toast.err(e.message); }
}
/* Deleting: from the library only (the files stay where they are; Settings → Hidden & removed brings
   them back) or from the computer (the files go to the Recycle Bin). */
async function deleteTracks(ids, what) {
  ids = ids.filter((id) => S.tracks[id]);
  if (!ids.length) return false;
  const n = ids.length;
  const v = await Ask.choose({ title: `Delete ${what}?`, text: `${n} song${n === 1 ? '' : 's'}`, options: [{ v: 'lib', label: 'Remove from library' }, { v: 'disk', label: 'Delete from computer', danger: true }] });
  if (!v) return false;
  if (Stage.open && Stage.album && Stage.album.tracks.every((id) => ids.includes(id))) Stage.hide();
  if (v === 'lib') {
    LS.set('removedTracks', [...new Set([...LS.get('removedTracks', []), ...ids])]);
    AlbumSel.clear?.(); TlSel.clear?.();
    await loadLibrary(); renderSide(); renderMain();
    toast(`Removed ${what} from the library`); Hist.add('del', `Removed ${what}`, '');
    return true;
  }
  // the song playing right now stays until it's done (or you move on), then goes too
  const cur = P.current()?.id, later = ids.includes(cur) ? cur : null;
  const now = ids.filter((id) => id !== later);
  if (later) DeleteLater.add(later);
  try {
    const r = now.length ? await api('/api/delete', { body: { ids: now } }) : { count: 0 };
    AlbumSel.clear?.(); TlSel.clear?.();
    Hist.add('del', `Deleted ${what}`, `${r.count} file${r.count === 1 ? '' : 's'} moved to the Recycle Bin${later ? ' — the one playing goes when it ends' : ''}`);
    pollScan();
    return true;
  } catch (e) { toast.err(e.message); return false; }
}
/** Songs to delete once they stop playing. */
const DeleteLater = {
  ids: new Set(LS.get('deleteLater', [])),
  add(id) { this.ids.add(id); LS.set('deleteLater', [...this.ids]); },
  check() {
    const cur = P.current()?.id, go = [...this.ids].filter((id) => id !== cur && S.tracks[id]);
    for (const id of [...this.ids]) if (!S.tracks[id]) this.ids.delete(id);
    if (!go.length) { LS.set('deleteLater', [...this.ids]); return; }
    go.forEach((id) => this.ids.delete(id)); LS.set('deleteLater', [...this.ids]);
    // (out of the queue too, so it isn't played again)
    const qs = go.map((id) => P.queue.indexOf(id)).filter((q) => q >= 0); if (qs.length) Q.removeMany(qs);
    api('/api/delete', { body: { ids: go } }).then(() => pollScan()).catch(() => {});
  },
};
const deleteAlbum = (a) => deleteTracks(a.tracks.slice(), `“${a.title}”`);
/** Hide an album: it stays on disk and in the library, just out of sight (Settings lists them). */
async function hideAlbums(list) {
  list = list.filter((a) => !a.remote); if (!list.length) return;
  LS.set('hiddenAlbums', [...new Set([...LS.get('hiddenAlbums', []), ...list.map((a) => a.id)])]);
  if (Stage.open && list.includes(Stage.album)) Stage.hide();
  AlbumSel.clear?.();
  await loadLibrary(); renderSide(); renderMain();
  toast(list.length === 1 ? `Hid “${list[0].title}”` : `Hid ${list.length} albums`);
}
/** Right-click on a selection of albums. */
function albumsMenu(list, x, y) {
  const local = list.filter((a) => !a.remote), ids = local.flatMap((a) => a.tracks), n = list.length;
  const names = local.map((a) => `${a.artist} - ${a.title}`).join('\n');
  Menu.show(x, y, [
    { label: `${n} albums selected`, head: true },
    { label: 'Play Now', key: 'Alt+Enter', act: () => P.playList(ids, 0), disabled: !ids.length },
    { label: 'Shuffle', act: () => P.playList(ids, 0, true), disabled: !ids.length },
    { label: 'Queue Next', act: () => { P.playNext(ids); toast(`${local.length} albums play next`); }, disabled: !ids.length },
    { label: 'Queue Last', act: () => { P.enqueue(ids); toast(`Queued ${local.length} albums`); }, disabled: !ids.length },
    '-',
    { label: 'Edit Tags', act: () => { Stage.hide(); TagPage.open(ids); }, disabled: !ids.length },
    { label: 'Include in Playlist', sub: [...S.playlists.map((p) => ({ label: p.name, act: () => addToPlaylist(p.id, ids) })), '-', { label: 'New playlist…', act: () => newPlaylist(ids) }] },
    { label: 'Send To', sub: [
      { label: 'Queue', act: () => { P.enqueue(ids); toast(`Queued ${local.length} albums`); } },
      { label: 'Clipboard — file paths', act: () => copyText(ids.map((id) => S.tracks[id]?.path).filter(Boolean).join('\n'), 'File paths copied') },
      { label: 'Clipboard — artists and albums', act: () => copyText(names, 'Copied') },
    ] },
    { label: 'Hide', act: () => hideAlbums(local), disabled: !local.length },
    { label: 'Delete…', key: 'Del', act: () => deleteAlbums(local), disabled: !local.length },
    '-',
    { label: 'Select All', key: 'Ctrl+A', act: () => AlbumSel.all() },
    { label: 'Clear Selection', key: 'Esc', act: () => AlbumSel.clear() },
  ], { minWidth: 240 });
}
async function deleteAlbums(list) {
  if (!list.length) return;
  if (list.length === 1) return deleteAlbum(list[0]);
  return deleteTracks(list.flatMap((a) => a.tracks), `${list.length} albums`);
}
/** The album these MusicBee shortcuts act on: the open one, or the focused tile / crate front CD. */
function shortcutAlbum() {
  if (Stage.open) return Stage.album;
  const t = document.activeElement?.closest?.('.tile'); if (t) return S.albumById.get(t.dataset.a);
  if (S.view === 'crate' && Crate && document.activeElement?.closest?.('.crate')) return crateAlbum();
  return null;
}
function trackMenu(ids, x, y, opts = {}) {
  const t = S.tracks[ids[0]];
  if (t?.live) { // a song you don't have (streamed)
    const m = t.meta || t, more = opts.queueIdxs ? [{ label: `Remove ${opts.queueIdxs.length} from queue`, act: () => Q.removeMany(opts.queueIdxs) }, '-'] : opts.queueIdx != null ? [{ label: 'Remove from queue', act: () => Q.remove(opts.queueIdx) }] : [];
    return Menu.show(x, y, [...more, ...Want.song({ artist: m.artist, title: m.title, album: m.album, ms: m.ms, image: m.image, src: m.src, id: m.wid, url: m.url })], { above: opts.above });
  }
  const items = [
    ...(opts.extra ? [...opts.extra, '-'] : []),
    { label: ids.length > 1 ? `Play ${ids.length} songs` : 'Play now', act: () => (ids.length > 1 ? P.playList(ids, 0) : P.playNow(ids[0])) },
    { label: 'Play next', act: () => P.playNext(ids) },
    { label: 'Add to queue', act: () => { P.enqueue(ids); toast(`Queued ${ids.length} song${ids.length > 1 ? 's' : ''}`); } },
    ids.length === 1 ? { label: 'Create song radio', cls: 'radio-item', icon: 'radio', act: () => Radio.open({ artist: t.artist, title: t.title, image: coverUrl(S.albumById.get(t.album_id), true) }) } : null,
    ids.length === 1 && !t.remote && !t.lazy ? { label: 'Library radio', icon: 'radio', act: () => LibRadio.start(t) } : null,
    ids.length === 1 ? { label: 'Go to artist', act: () => goArtist(t) } : null,
    ids.length === 1 ? Share.item(ids[0]) : null,
    '-', ...playlistItems(ids),
  ].filter(Boolean);
  if (opts.queueIdx != null) items.splice(1, 0, { label: 'Remove from queue', act: () => Q.remove(opts.queueIdx) });
  if (opts.queueIdxs) items.splice(1, 0, { label: `Remove ${opts.queueIdxs.length} from queue`, key: 'Del', act: () => Q.removeMany(opts.queueIdxs) });
  if (S.source.kind === 'playlist' && opts.listIdx) {
    const p = S.playlists.find((x) => x.id === S.source.id);
    items.push({ label: 'Remove from this playlist', act: () => { const pos = new Set(opts.listIdx.map((i) => S.songs[i]._pos)); savePlaylistTracks(p, p.tracks.filter((_, i) => !pos.has(i))); S.selected.clear(); } });
  }
  items.push('-',
    { label: 'Go to album', act: () => goAlbum(t) },
    { label: ids.length > 1 ? `Edit tags of ${ids.length} songs…` : 'Edit tags…', act: () => (ids.length > 1 ? TagEditor.open(ids) : TagStudio.open(t.album_id, { detail: t.id })) },
    { label: 'Send to the Tags tab', act: () => { Stage.hide(); TagPage.open(ids); } },
    { label: 'Auto-Tagger…', act: () => AutoTagger.launch(ids) },
    { label: 'Identify by sound…', act: () => Identify.open(ids) },
    { label: 'Copy', sub: [
      { label: ids.length > 1 ? 'Artists and titles' : 'Artist and title', act: () => copyText(ids.map((id) => `${S.tracks[id].artist} - ${S.tracks[id].title}`).join('\n'), 'Copied') },
      { label: ids.length > 1 ? 'File paths' : 'File path', act: () => copyText(ids.map((id) => S.tracks[id].path).join('\n'), 'Copied') },
    ] },
    { label: 'Show in folder', act: () => api(`/api/reveal/${t.id}`, { method: 'POST' }).catch((e) => toast.err(e.message)) },
    '-', { label: ids.length > 1 ? `Delete ${ids.length} songs…` : 'Delete…', key: 'Del', act: () => deleteTracks(ids, ids.length > 1 ? `${ids.length} songs` : `“${t.title}”`) });
  if (ids.length > 1 && Stage.open && opts.queueIdx == null) items.push('-', { label: 'Select all songs', key: 'Ctrl+A', act: () => TlSel.all() }, { label: 'Clear selection', key: 'Esc', act: () => TlSel.clear() });
  Menu.show(x, y, items, { above: opts.above });
}


/* (v35) The Meowzter name, top left: the app's own menu, like MusicBee's (File, Edit, View, …, each
   with its keyboard shortcut). Settings live here now instead of behind a gear button. */
const APP_REPO = 'https://github.com/itsTwoKay/meowzter';
const AppMenu = {
  btn: $('#appMenu'),
  open() {
    const r = this.btn.getBoundingClientRect();
    const away = () => { if (Stage.open) Stage.hide(); if (SlskTab.on) SlskTab.hide(); if (TagTab.on) TagTab.hide(); if (Fsl.open) Fsl.toggle(false); };
    const go = (kind) => () => { away(); Tabs.go({ source: { kind }, view: 'songs' }); };
    const set = (sec) => () => Settings.open(sec);
    const desktop = !!(window.ipc && window.__cdshelfDesktop);
    const hub = async (path) => { const s = await HubUI.load(); const u = (s?.url || s?.default_url || '').replace(/\/$/, ''); if (u) window.open(u + path, '_blank', 'noopener'); else Settings.open('account'); };
    Menu.show(r.left, r.bottom + 4, [
      { label: 'File', sub: [
        { label: 'New tab', key: 'Ctrl+T', act: () => Tabs.add() },
        { label: 'Close tab', key: 'Ctrl+W', disabled: Tabs.list.length < 2, act: () => Tabs.close(Tabs.active) },
        '-',
        Local.on ? { label: 'Add a music folder…', act: () => Local.pickFolder() } : { label: 'Add a music folder…', act: set('folders') },
        Local.on ? { label: 'Add songs…', act: () => Local.pickFiles(false) } : null,
        { label: 'Rescan the music folders', act: () => api('/api/rescan', { method: 'POST' }).then(pollScan).catch(() => {}) },
        { label: 'New playlist…', act: () => newPlaylist([]) },
        '-',
        { label: 'Back up your settings…', act: set('backup') },
        Install.can ? '-' : null,
        Install.can ? { label: 'Install Meowzter on this device…', act: () => Install.go() } : null,
        desktop ? '-' : null,
        desktop ? { label: 'Quit', key: 'Alt+F4', act: () => closeWin() } : null,
      ] },
      { label: 'Edit', sub: [
        { label: 'Find', key: '/', act: () => { away(); $('#search').focus(); } },
        { label: 'Go to…', key: 'Ctrl+K', act: () => Palette.open() },
        { label: 'Select all albums', key: 'Ctrl+A', act: () => { away(); if (S.source.kind !== 'library' || S.view !== 'grid') Tabs.go({ source: { kind: 'library' }, view: 'grid' }); requestAnimationFrame(() => AlbumSel.all()); } },
        '-',
        { label: 'Edit tags', key: 'Ctrl+E', act: () => TagTab.show() },
        { label: 'History', act: () => Hist.toggle() },
        '-',
        { label: 'Settings', key: 'Ctrl+,', act: () => Settings.open() },
      ] },
      { label: 'View', sub: [
        { label: 'Go home', act: () => goHome() },
        '-',
        { label: 'Library sidebar', check: !!S.side, act: () => $('#sideToggle').click() },
        { label: 'Queue', key: 'Q', check: !!Q.open, act: () => $('#qToggle').click() },
        { label: 'Lyrics', key: 'L', check: Fsl.open, act: () => openLyrics() },
        { label: 'Equalizer', key: 'V', act: () => toggleEq(undefined, $('#miniViz')) },
        '-',
        { label: 'Interface size', sub: [
          { label: 'Bigger', key: 'Ctrl++', act: () => UiScale.step(1) },
          { label: 'Smaller', key: 'Ctrl+−', act: () => UiScale.step(-1) },
          { label: `Usual (now ${Math.round(UiScale.v * 100)}%)`, key: 'Ctrl+0', act: () => UiScale.step(0) },
        ] },
        { label: 'Album size', sub: [
          { label: 'Bigger albums', key: 'Ctrl+Shift++', act: () => Density.step(1) },
          { label: 'Smaller albums', key: 'Ctrl+Shift+−', act: () => Density.step(-1) },
          { label: 'Fit the window', key: 'Ctrl+Shift+0', act: () => Density.step(0) },
        ] },
        '-',
        { label: 'Dark', check: Theme.dark, act: () => Theme.toggle() },
        { label: 'Less motion', check: lessMotion(), act: () => { const on = !lessMotion(); LS.set('lessMotion', on); document.documentElement.classList.toggle('less-motion', on); } },
        { label: 'Full screen', key: 'F11', act: () => App.fullscreen() },
      ] },
      { label: 'Controls', sub: [
        { label: P.audio.paused ? 'Play' : 'Pause', key: 'Space', act: () => P.toggle() },
        { label: 'Next', key: 'Ctrl+→', act: () => P.next(true) },
        { label: 'Previous', key: 'Ctrl+←', act: () => P.prev() },
        '-',
        { label: 'Shuffle', key: 'S', check: !!P.shuffle, act: () => P.setShuffle(!P.shuffle) },
        { label: 'Repeat', key: 'R', act: () => P.cycleRepeat() },
        { label: 'Library radio from this song', disabled: !P.current() || P.current().remote, act: () => LibRadio.start(P.current()) },
        '-',
        { label: 'Volume up', key: '+', act: () => Vol.nudge(0.05) },
        { label: 'Volume down', key: '−', act: () => Vol.nudge(-0.05) },
        { label: 'Mute', key: 'M', act: () => $('#muteBtn').click() },
        { label: 'Sleep timer…', act: () => $('#sleepBtn').click() },
        { label: 'Practice: speed and loop…', key: 'P', act: () => Practice.open() },
      ] },
      { label: 'Tools', sub: [
        { label: 'Search everywhere', act: () => SlskTab.show() },
        { label: 'Downloads', act: () => { SlskTab.show(); $('#slskPage').classList.remove('side-off'); } },
        '-',
        { label: 'Discover', act: () => { away(); Discover.open(); } },
        { label: 'New releases', act: go('releases') },
        { label: 'Year in review', act: go('year') },
        { label: 'Tidy up', act: go('tidy') },
        '-',
        { label: 'Phone remote…', act: set('remote') },
        { label: 'Scrobbling…', act: set('scrobble') },
        { label: 'Soulseek…', act: set('slsk') },
      ] },
      { label: 'Friends', sub: [
        { label: 'Friends and messages', act: () => Social.toggle(true) },
        { label: 'Your profile', act: () => Buddies.openProfile('me') },
        { label: 'Add a friend…', act: () => Social.addFriend() },
        '-',
        { label: Party.hosting() ? 'End the listening party' : 'Start a listening party', act: () => Party.click({ currentTarget: $('#partyBtn'), target: $('#partyBtn') }) },
        '-',
        { label: 'Account…', act: set('account') },
      ] },
      { label: 'Help', sub: [
        { label: 'Keyboard shortcuts', act: set('keyboard') },
        { label: 'Check for updates', act: set('about') },
        '-',
        { label: 'Meowzter website', act: () => hub('/') },
        { label: 'Meowzter on GitHub', act: () => window.open(APP_REPO, '_blank', 'noopener') },
        { label: 'Report a problem', act: () => window.open(APP_REPO + '/issues', '_blank', 'noopener') },
        '-',
        { label: 'About Meowzter', act: set('about') },
      ] },
    ], { minWidth: 170, cls: 'app-menu', owner: this.btn });
    this.btn.setAttribute('aria-expanded', 'true'); Menu.owner = this.btn;
  },
};
AppMenu.btn.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  if (Menu.el && Menu.owner === AppMenu.btn) return Menu.close();
  AppMenu.open();
});
AppMenu.btn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') { e.preventDefault(); AppMenu.open(); } });
addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === ',') { e.preventDefault(); Settings.open(); } });
{ // the button looks pressed while its menu is open
  const close = Menu.close.bind(Menu);
  Menu.close = function () { close(); Menu.owner = null; AppMenu.btn.setAttribute('aria-expanded', 'false'); };
}

/* (v36) The web page's own right-click menu (Back, Refresh, Save as, Print…) never shows: anywhere
   Meowzter has no menu of its own, right-click does nothing — except in text, which gets Cut, Copy,
   Paste and Select all, and selected words, which can be copied. */
addEventListener('contextmenu', (e) => {
  if (e.defaultPrevented) return;
  e.preventDefault();
  const f = e.target.closest?.('input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=color]), textarea, [contenteditable=""], [contenteditable="true"]');
  const sel = String(getSelection?.() || '');
  if (f) {
    f.focus();
    const ro = f.readOnly || f.disabled, has = f.selectionStart !== f.selectionEnd || (f.isContentEditable && sel);
    const put = async () => { try { const t = await navigator.clipboard.readText(); if (t) document.execCommand('insertText', false, t); } catch { document.execCommand('paste'); } };
    Menu.show(e.clientX, e.clientY, [
      { label: 'Cut', key: 'Ctrl+X', disabled: ro || !has, act: () => document.execCommand('cut') },
      { label: 'Copy', key: 'Ctrl+C', disabled: !has, act: () => document.execCommand('copy') },
      { label: 'Paste', key: 'Ctrl+V', disabled: ro, act: put },
      '-',
      { label: 'Select all', key: 'Ctrl+A', act: () => (f.select ? f.select() : document.execCommand('selectAll')) },
    ], { minWidth: 160 });
  } else if (sel.trim()) {
    Menu.show(e.clientX, e.clientY, [{ label: 'Copy', key: 'Ctrl+C', act: () => navigator.clipboard.writeText(sel).catch(() => document.execCommand('copy')) }], { minWidth: 140 });
  }
});
