// =====================================================================
// KEYBOARD
// =====================================================================
addEventListener('keydown', (e) => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) && document.activeElement.type !== 'range' && document.activeElement.type !== 'checkbox';
  if (e.key === 'F11') { e.preventDefault(); return App.fullscreen(); }
  if (e.key === 'Escape') {
    if (Menu.el) return Menu.close();
    if (Dlg.stack.length) return Dlg.close();
    if (document.body.classList.contains('is-fullscreen') && !$('#modalRoot').innerHTML) { App.fullscreen(false); if (!Fsl.open) return; }
    if (Fsl.open && !$('#modalRoot').innerHTML) return Fsl.toggle(false);
    if ($('#modalRoot').innerHTML) return ($('#setWrap') ? Settings.close() : ($('#modalRoot').innerHTML = ''));
    if (!eqPop.hidden) return toggleEq(false);
    if ($('.drawer.open')) return $$('.drawer.open').forEach((d) => Drawers.toggle(d.id, false));
    if (Stage.open && TlSel.set.size && !typing) return TlSel.clear();
    if (Stage.open) return Stage.hide();
    if (AlbumSel.ids.size && !typing) return AlbumSel.clear();
    if (Q.open || Q.peek) return Q.toggle(false);
    if (typing) document.activeElement.blur();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A') && !typing && Stage.open && !Stage.album?.remote && !$('#modalRoot').innerHTML && !Dlg.stack.length) { e.preventDefault(); return TlSel.all(); }
  if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A') && !typing && S.view === 'grid' && S.source.kind === 'library' && VGrid.host?.isConnected && !Stage.open && !$('#modalRoot').innerHTML && !TagTab.on && !SlskTab.on) {
    e.preventDefault(); return AlbumSel.all();
  }
  // (v36) Ctrl + / Ctrl − / Ctrl 0: the whole interface bigger or smaller (UI scale);
  // with Shift as well: album size
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (['=', '+', '-', '_', '0', ')'].includes(e.key) || ['NumpadAdd', 'NumpadSubtract', 'Numpad0', 'Equal', 'Minus', 'Digit0'].includes(e.code))) {
    e.preventDefault();
    const k = /Add|Equal/.test(e.code) || e.key === '=' || e.key === '+' ? '+' : /Subtract|Minus/.test(e.code) || e.key === '-' || e.key === '_' ? '-' : '0';
    const d = k === '0' ? 0 : k === '-' ? -1 : 1;
    return e.shiftKey ? Density.step(d) : UiScale.step(d);
  }
  if ((e.ctrlKey || e.metaKey) && (e.key === 'e' || e.key === 'E') && !POP) { e.preventDefault(); return TagTab.on ? Tabs.switch(Tabs.active) : TagTab.show(); }
  // tabs work even while typing in the search box
  if ((e.ctrlKey || e.metaKey) && (e.key === 't' || e.key === 'T')) { e.preventDefault(); return Tabs.add(); }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'k' || e.key === 'K') && !POP) { e.preventDefault(); return Palette.open(); }
  if ((e.ctrlKey || e.metaKey) && (e.key === 'w' || e.key === 'W') && Tabs.list.length > 1) { e.preventDefault(); return Tabs.close(Tabs.active); }
  if (e.ctrlKey && e.key === 'Tab') { e.preventDefault(); return Tabs.switch((Tabs.active + (e.shiftKey ? -1 : 1) + Tabs.list.length) % Tabs.list.length); }
  if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); return Tabs.step(e.key === 'ArrowLeft' ? -1 : 1); }
  if (TagTab.on && (e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) { e.preventDefault(); return TagPage.save(); }
  // Delete with songs picked (in an open album, or the songs list): ask what to do with them
  if (e.key === 'Delete' && !typing && !TagTab.on && !SlskTab.on && !Dlg.stack.length) {
    if (Stage.open && TlSel.set.size) { e.preventDefault(); return deleteTracks(TlSel.ids(), TlSel.set.size > 1 ? `${TlSel.set.size} songs` : 'this song'); }
    if (!Stage.open && S.selected.size && $('#songsBody')) { e.preventDefault(); const ids = [...S.selected].map((i) => S.songs[i]?.id).filter(Boolean); return deleteTracks(ids, ids.length > 1 ? `${ids.length} songs` : 'this song'); }
  }
  if (!typing && !TagTab.on && !SlskTab.on && !$('#modalRoot').innerHTML) {
    const al = (e.key === 'Enter' || e.key === 'Delete' || ((e.key === 't' || e.key === 'T') && e.ctrlKey && e.shiftKey)) ? shortcutAlbum() : null;
    if (al && !al.remote) {
      const ids = al.tracks, k = e.key, c = e.ctrlKey || e.metaKey;
      const run = (f) => { e.preventDefault(); e.stopPropagation(); f(); };
      if (k === 'Enter' && e.altKey) return run(() => P.playList(ids, 0));
      if (k === 'Enter' && c && e.shiftKey) return run(() => { P.playNext(ids); toast(`${al.title} plays next`); });
      if (k === 'Enter' && c) return run(() => { P.enqueue(ids); toast(`Queued ${al.title}`); });
      if (k === 'Enter' && e.shiftKey) return run(() => TagStudio.open(al.id));
      if (k === 'Delete') return run(() => deleteAlbum(al));
      if ((k === 't' || k === 'T') && c && e.shiftKey) return run(() => AutoTagger.launch(ids));
    }
  }
  if (typing || $('#modalRoot').innerHTML) return;
  const k = e.key;
  if ((TagTab.on || SlskTab.on || POP) && !e.ctrlKey && !e.metaKey && k.length === 1 && k !== ' ') return; // letters are for typing here, not shortcuts
  if (k === ' ' && !e.target.closest('button')) { e.preventDefault(); P.toggle(); }
  else if ((e.ctrlKey || e.metaKey) && (k === 'ArrowRight' || k === 'ArrowLeft')) { e.preventDefault(); k === 'ArrowRight' ? P.next(true) : P.prev(); }
  else if (k === 'ArrowLeft' || k === 'ArrowRight') {
    const dir = k === 'ArrowRight' ? 1 : -1;
    if (Stage.open) stageStep(dir);
    else if (S.view === 'crate' && Crate && crateEl?.isConnected) Crate.go(Crate.index + dir, dir * 2);
    else P.seek(P.audio.currentTime + dir * 5);
    e.preventDefault();
  } else if ((k === 'ArrowUp' || k === 'ArrowDown') && !Stage.open && S.view === 'crate' && Crate && crateEl?.isConnected) { e.preventDefault(); Crate.goRow(Crate.rowIndex + (k === 'ArrowDown' ? 1 : -1), 0.5);
  } else if ((k === 'ArrowUp' || k === 'ArrowDown') && Stage.open) { e.preventDefault(); Stage.gl?.turn(k === 'ArrowUp' ? 1 : -1);
  } else if ((k === 'ArrowUp' || k === 'ArrowDown') && !$('#songsBody')) { e.preventDefault(); Vol.nudge(k === 'ArrowUp' ? 0.05 : -0.05); }
  else if (!e.ctrlKey && !e.metaKey && !e.altKey && (k === '+' || k === '=' || k === '-' || k === '_')) { e.preventDefault(); Vol.nudge(k === '-' || k === '_' ? -0.05 : 0.05); toast(`Volume ${Math.round(Vol.pos * 100)}%`); }
  else if (k === 'f') App.fullscreen();
  else if (k === 'Enter' && Stage.open && !e.target.closest('button, .tl-row')) Stage.toggleLid();
  else if (k === 'Enter' && S.view === 'crate' && Crate && crateEl?.isConnected && crateAlbum()) Stage.show(crateAlbum(), null, Crate.centerRect());
  else if (k === 'Enter' && $('#songsBody') && S.selected.size) { const i = Math.min(...S.selected); P.playList(S.songs.map((t) => t.id), i); }
  else if (k === '/') { e.preventDefault(); $('#search').focus(); }
  else if (k === 'e' && Stage.open) TagStudio.open(Stage.album.id);
  else if (k === 'q') Drawers.toggle('queueDrawer');
  else if (k === 'l') openLyrics();
  else if (k === 'v') toggleEq(undefined, $('#miniViz'));
  else if (k === 's') { P.setShuffle(!P.shuffle); toast(P.shuffle ? 'Shuffle on' : 'Shuffle off'); }
  else if (k === 'r') P.cycleRepeat();
  else if (k === 'm') $('#muteBtn').click();
  // (v38) practice: loop start/end/none, slower/faster, the panel
  else if (k === '[' ) Practice.setA();
  else if (k === ']') Practice.setB();
  else if (k === '\\') Practice.clear();
  else if (k === '<' || k === '>') Practice.setRate(Practice.rate + (k === '>' ? 0.05 : -0.05));
  else if (k === 'p') Practice.open($('#dock-practice') && !$('#dock-practice').hidden ? $('#dock-practice') : null);
  else if ($('#songsBody') && (e.ctrlKey || e.metaKey) && k === 'a') { e.preventDefault(); S.songs.forEach((_, i) => S.selected.add(i)); drawSongRows(true); }
});


/* (v36) UI scale: the whole interface bigger or smaller, remembered. In the desktop app the window's
   own zoom does it (crisp, everything stays in proportion); in a browser the page is zoomed. */
const UiScale = {
  STEPS: [0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2],
  get v() { return +LS.get('uiScale', 1) || 1; },
  set(v) {
    v = clamp(Math.round(v * 100) / 100, 0.5, 2.5); LS.set('uiScale', v);
    if (window.ipc && window.__cdshelfDesktop) { window.ipc.postMessage('zoom:' + v); document.documentElement.style.zoom = ''; } else document.documentElement.style.zoom = v === 1 ? '' : v;
    const b = $('#uiScaleVal'); if (b) b.textContent = Math.round(v * 100) + '%';
  },
  step(d) {
    if (!d) return this.set(1);
    const i = this.STEPS.findIndex((x) => x >= this.v - 0.001), cur = i < 0 ? this.STEPS.length - 1 : i;
    this.set(this.STEPS[clamp(cur + d, 0, this.STEPS.length - 1)]);
  },
};
if (UiScale.v !== 1) UiScale.set(UiScale.v);
