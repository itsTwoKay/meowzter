/* The Meowzter website: one page, a view per address. */
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = $('#view');
let ME = null, CFG = {};

async function api(path, opts = {}) {
  const r = await fetch(path, { method: opts.method || (opts.body ? 'POST' : 'GET'), headers: opts.body ? { 'content-type': 'application/json' } : {}, body: opts.body ? JSON.stringify(opts.body) : undefined, credentials: 'same-origin' });
  let d = {}; try { d = await r.json(); } catch { /* empty */ }
  if (!r.ok) throw Object.assign(new Error(d.error || `Something went wrong (${r.status})`), { status: r.status });
  return d;
}
function go(path) { history.pushState(null, '', path); route(); }
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="/"]');
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey || a.target) return;
  e.preventDefault(); go(a.getAttribute('href'));
});
window.addEventListener('popstate', route);
const next = () => new URLSearchParams(location.search).get('next') || '/account';
const safeNext = () => { const n = next(); return n.startsWith('/') && !n.startsWith('//') ? n : '/account'; };

function nav() {
  const gh = CFG.repo ? `<a class="nav-gh" href="https://github.com/${esc(CFG.repo)}/releases/latest" rel="noopener">Download</a><a class="nav-gh" href="https://github.com/${esc(CFG.repo)}" rel="noopener" aria-label="Meowzter on GitHub">${ghIcon}</a>` : '';
  $('#nav').innerHTML = gh + (ME
    ? `<a href="/open">Open Meowzter</a><a href="/account">${esc(ME.user.username)}</a>`
    : `<a href="/login">Sign in</a><a class="solid" href="/signup">Create account</a>`);
}
function status(el, msg, kind = '') { el.textContent = msg || ''; el.className = 'status' + (kind ? ' ' + kind : ''); }
/** A form: its submit runs `fn`, shows what went wrong, and keeps the button from being pressed twice. */
function form(sel, fn) {
  const f = $(sel), st = $('.status', f), btn = $('button[type=submit]', f);
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); btn.disabled = true; status(st, '');
    try { await fn(Object.fromEntries(new FormData(f)), st); } catch (err) { status(st, err.message, 'err'); }
    btn.disabled = false;
  });
}
async function loadMe() { try { ME = await api('/api/me'); } catch { ME = null; } nav(); }

// ---------------------------------------------------------------- views

const V = {};
/* (v33) The home page is the download page: the build for this computer up front (from the newest
   release on GitHub), the others beside it, and what Meowzter is underneath. */
const OS = (() => { const u = navigator.userAgent; return /Windows/i.test(u) ? 'win' : /Mac OS X|Macintosh/i.test(u) ? 'mac' : /Linux|X11/i.test(u) ? 'linux' : 'win'; })();
const BUILDS = { win: ['Windows', 'meowzter-setup-windows-x64.exe', 'Windows 10 and 11, 64-bit'], winzip: ['Windows (portable zip)', 'cdshelf-windows-x64.zip', 'No install'], mac: ['macOS', 'cdshelf-macos-arm64.zip', 'Apple silicon'], linux: ['Linux', 'cdshelf-linux-x64.zip', 'x86-64'] };
const dlUrl = (k) => (CFG.repo ? `https://github.com/${CFG.repo}/releases/latest/download/${BUILDS[k][1]}` : CFG.download || '');
const ghUrl = (path = '') => (CFG.repo ? `https://github.com/${CFG.repo}${path}` : '');
const ghIcon = '<svg viewBox="0 0 16 16" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>';
const FEATS = [
  ['M4 5h16v14H4zM4 9h16', 'Your library, beautifully', 'Albums as covers, a crate to flip through, colours that follow the record you open. Everything stays on your computer.'],
  ['M8 17V6l11-2v11M8 17a3 3 0 1 1-3-3 3 3 0 0 1 3 3zm11-2a3 3 0 1 1-3-3 3 3 0 0 1 3 3z', 'Lyrics that keep time', 'Synced lyrics, word by word, full screen over the album’s own colours. Save them into your files with one click.'],
  ['M17 20v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2M10 10a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM21 20v-2a4 4 0 0 0-3-3.87M16 2.13a4 4 0 0 1 0 7.75', 'Friends by username', 'Add friends with a name, see what they’re playing, and play songs from each other’s libraries.'],
  ['M3 20 8 4l6 12 4-6 3 10', 'Listening parties', 'Share one link and everyone hears the same song at the same moment, wherever they are.'],
  ['M12 3v12m-5-5 5 5 5-5M5 21h14', 'Fills the gaps', 'Missing songs on an album, covers that never were, tags that are wrong: Meowzter finds them and fixes them.'],
  ['M20 7h-9M14 17H5M17 20a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM7 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'Made to be yours', 'Tabs, smart lists, an equalizer, a phone remote, scrobbling, light and dark. Free and open source.'],
];
V['/'] = async () => {
  const has = !!(CFG.repo || CFG.download);
  const others = Object.keys(BUILDS).filter((k) => k !== OS && !(OS !== 'win' && k === 'winzip'));
  const dlBtns = (cls = '') => has ? `<a class="btn solid big ${cls}" href="${esc(dlUrl(OS))}" rel="noopener">${dlIcon}<span>Download for ${BUILDS[OS][0]}</span></a>${CFG.repo ? `<a class="btn ghost big" href="${esc(ghUrl('/releases/latest'))}" rel="noopener">${ghIcon}<span>Download from GitHub</span></a>` : ''}` : '';
  document.body.classList.add('is-home');
  view.innerHTML = `
  <section class="h-hero">
    <div class="h-glow" aria-hidden="true"><i></i><i></i><i></i></div>
    <div class="h-copy">
      <p class="h-kick">Free and open source · Windows · macOS · Linux</p>
      <h1>Your music.<br>Your friends.<br><span>The same moment.</span></h1>
      <p class="h-sub">Meowzter plays the music on your computer beautifully, fills in what’s missing, and lets you listen along with friends.</p>
      <div class="actions h-dl">${dlBtns()}</div>
      ${has ? `<p class="dl-meta" id="dlMeta">${BUILDS[OS][2]}</p>
      ${CFG.repo ? `<p class="dl-other">Also for ${others.map((k) => `<a href="${esc(dlUrl(k))}" rel="noopener">${BUILDS[k][0]}</a>`).join(' · ')} · <a href="${esc(ghUrl('/releases'))}" rel="noopener">All versions</a></p>` : ''}` : '<p class="dl-meta">Downloads aren’t set up on this Hub yet.</p>'}
    </div>
    <figure class="h-shot"><div class="h-win"><span></span><span></span><span></span></div><img src="/img/grid.webp" width="1440" height="900" alt="Meowzter showing a library of album covers"></figure>
  </section>
  <section class="h-feats">
    ${FEATS.map(([d, t, x], i) => `<div class="h-feat" style="--i:${i}"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg><b>${t}</b><span>${x}</span></div>`).join('')}
  </section>
  <section class="h-pair">
    <figure><img src="/img/album.webp" width="1440" height="900" alt="An album open in Meowzter" loading="lazy"><figcaption><b>Open a record.</b> The whole screen takes on its colours.</figcaption></figure>
    <figure><img src="/img/lyrics.webp" width="1440" height="900" alt="Synced lyrics in Meowzter" loading="lazy"><figcaption><b>Sing along.</b> Lyrics fill in word by word, right on time.</figcaption></figure>
  </section>
  <section class="h-steps">
    <div><b>1</b><span>${OS === 'win' ? 'Run the setup program. No admin rights needed unless you install for everyone.' : 'Download it, unzip it, and open the app inside.'}</span></div>
    <div><b>2</b><span>Point it at your music folder. Nothing is uploaded anywhere.</span></div>
    <div><b>3</b><span>${ME ? 'Sign in from the Meowzter menu → Friends → Account.' : '<a href="/signup">Create an account</a> and find your friends by username.'}</span></div>
  </section>
  <section class="h-end">
    <h2>Give your music a nicer home.</h2>
    <div class="actions">${dlBtns()}</div>
    <p class="dl-other"><a href="/open">Already have it? Open Meowzter</a>${CFG.repo ? ` · <a href="${esc(ghUrl())}" rel="noopener">Source code</a> · <a href="${esc(ghUrl('/issues'))}" rel="noopener">Report a problem</a>` : ''}</p>
  </section>`;
  // the newest version, how big it is, and when it came out
  if (CFG.repo) {
    try {
      const r = await (await fetch(`https://api.github.com/repos/${CFG.repo}/releases/latest`)).json();
      const a = (r.assets || []).find((x) => x.name === BUILDS[OS][1]);
      const m = $('#dlMeta'); if (m && r.tag_name) m.textContent = `${r.tag_name} · ${BUILDS[OS][2]}${a ? ` · ${(a.size / 1048576).toFixed(0)} MB` : ''} · ${new Date(r.published_at).toLocaleDateString()}`;
    } catch { /* the plain line stays */ }
  }
};
const dlIcon = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/></svg>';

V['/signup'] = () => {
  let withEmail = true;
  view.innerHTML = `
  <form class="card" id="f">
    <h1>Create account</h1>
    <div class="seg"><button type="button" class="on" data-m="1">With email</button><button type="button" data-m="0">Username only</button></div>
    <label class="field"><span>Username</span><input name="username" autocomplete="username" required minlength="3" maxlength="24" pattern="[A-Za-z0-9][A-Za-z0-9_.\\-]{2,23}" autofocus></label>
    <label class="field" id="em"><span>Email</span><input name="email" type="email" autocomplete="email"><small>Only for resetting your password. Any address works.</small></label>
    <label class="field"><span>Password</span><input name="password" type="password" autocomplete="new-password" required minlength="8"><small id="pwnote">At least 8 characters.</small></label>
    <button class="btn solid" type="submit">Create account</button>
    <p class="status"></p>
    <div class="alt"><span>Have one? <a href="/login${location.search}">Sign in</a></span></div>
  </form>`;
  for (const b of view.querySelectorAll('.seg button')) b.onclick = () => {
    withEmail = b.dataset.m === '1';
    view.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('on', x === b));
    $('#em').hidden = !withEmail; $('#em input').value = '';
    $('#pwnote').textContent = withEmail ? 'At least 8 characters.' : "At least 8 characters. Without an email it can't be reset, so keep it safe.";
  };
  form('#f', async (d) => {
    await api('/api/signup', { body: { username: d.username, email: withEmail ? d.email : '', password: d.password } });
    await loadMe(); go(safeNext());
  });
};

V['/login'] = () => {
  view.innerHTML = `
  <form class="card" id="f">
    <h1>Sign in</h1>
    <label class="field"><span>Username or email</span><input name="login" autocomplete="username" required autofocus></label>
    <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required></label>
    <button class="btn solid" type="submit">Sign in</button>
    <p class="status"></p>
    <div class="alt"><a href="/forgot">Forgot password</a><span>New here? <a href="/signup${location.search}">Create account</a></span></div>
  </form>`;
  form('#f', async (d) => { await api('/api/login', { body: d }); await loadMe(); go(safeNext()); });
};

V['/forgot'] = () => {
  view.innerHTML = `
  <form class="card" id="f">
    <h1>Reset password</h1>
    <label class="field"><span>Email</span><input name="email" type="email" required autofocus></label>
    <button class="btn solid" type="submit">Send link</button>
    <p class="status"></p>
    <div class="alt"><a href="/login">Back to sign in</a></div>
  </form>`;
  form('#f', async (d, st) => { await api('/api/forgot', { body: d }); status(st, 'If that email has an account, a link is on its way.', 'ok'); });
};

V['/reset'] = () => {
  const token = location.hash.slice(1);
  view.innerHTML = `
  <form class="card" id="f">
    <h1>New password</h1>
    <label class="field"><span>Password</span><input name="password" type="password" autocomplete="new-password" required minlength="8" autofocus></label>
    <button class="btn solid" type="submit">Save</button>
    <p class="status"></p>
  </form>`;
  form('#f', async (d, st) => {
    await api('/api/reset', { body: { token, password: d.password } });
    status(st, 'Saved.', 'ok'); setTimeout(() => go('/login'), 900);
  });
};

V['/verify'] = async () => {
  view.innerHTML = `<div class="card"><h1>Email</h1><p class="status">Confirming…</p></div>`;
  const st = $('.status', view);
  try { await api('/api/verify', { body: { token: location.hash.slice(1) } }); status(st, 'Confirmed.', 'ok'); }
  catch (e) { status(st, e.message, 'err'); }
};

V['/account'] = async () => {
  await loadMe();
  if (!ME) return go('/login?next=/account');
  const u = ME.user, ago = (t) => { const s = Date.now() / 1000 - t; return s < 120 ? 'now' : s < 7200 ? Math.round(s / 60) + ' min ago' : s < 172800 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' days ago'; };
  view.innerHTML = `
  <div class="acct">
    <h1>${esc(u.username)} <small>since ${new Date(u.created * 1000).toLocaleDateString()}</small></h1>
    <div class="box wide"><div><b>Your library, in this browser</b><div class="muted">Opens the Meowzter running on this computer.</div></div><a class="btn solid" href="/open">Open Meowzter</a></div>
    <div class="box"><h2>Friends</h2>
      ${ME.friends.length ? ME.friends.map((f) => `<div class="row"><span class="dot ${f.online ? 'on' : ''}"></span><span class="grow">${esc(f.username)}</span><span class="muted">${f.online ? 'online' : ''}</span></div>`).join('') : '<div class="muted">Add friends in Meowzter by their username.</div>'}
      ${ME.incoming.length ? `<h2 style="margin-top:20px">Asking to be friends</h2>${ME.incoming.map((r) => `<div class="row"><span class="grow">${esc(r.username)}</span><span class="muted">answer in Meowzter</span></div>`).join('')}` : ''}
      ${ME.outgoing.length ? `<h2 style="margin-top:20px">Waiting on</h2>${ME.outgoing.map((r) => `<div class="row"><span class="grow">${esc(r.username)}</span></div>`).join('')}` : ''}
    </div>
    <div class="box"><h2>Computers</h2>
      ${ME.devices.length ? ME.devices.map((d) => `<div class="row"><span class="dot ${d.online ? 'on' : ''}"></span><span class="grow">${esc(d.name)}</span><span class="muted">${d.online ? 'online' : ago(d.seen)}</span><button class="link-btn" data-rm="${esc(d.id)}">Sign out</button></div>`).join('') : '<div class="muted">None signed in yet.</div>'}
    </div>
    <div class="box"><h2>Email</h2>
      <div class="row"><span class="grow">${u.email ? esc(u.email) : '<span class="muted">None</span>'}</span>${u.email ? (u.verified ? '<span class="muted">confirmed</span>' : '<button class="link-btn" id="resend">Confirm</button>') : ''}</div>
      <form class="inline" id="emf"><input name="email" type="email" placeholder="${u.email ? 'New email' : 'Add an email'}"><button class="btn" type="submit">${u.email ? 'Change' : 'Add'}</button></form>
      ${u.email ? '<button class="link-btn" id="noem">Remove email</button>' : ''}
      <p class="status" id="ems"></p>
    </div>
    <div class="box"><h2>Password</h2>
      <form id="pwf"><label class="field"><span>Current</span><input name="old" type="password" autocomplete="current-password" required></label>
      <label class="field"><span>New</span><input name="new" type="password" autocomplete="new-password" minlength="8" required></label>
      <button class="btn" type="submit">Change</button><p class="status"></p></form>
    </div>
    <div class="box wide"><button class="btn" id="out">Sign out</button><button class="link-btn" id="del">Delete account</button></div>
  </div>`;
  const ems = $('#ems');
  view.querySelectorAll('[data-rm]').forEach((b) => b.onclick = async () => { await api('/api/devices/' + encodeURIComponent(b.dataset.rm), { method: 'DELETE' }); V['/account'](); });
  $('#resend')?.addEventListener('click', async () => { try { await api('/api/verify/send', { method: 'POST' }); status(ems, 'Sent. Check your inbox.', 'ok'); } catch (e) { status(ems, e.message, 'err'); } });
  $('#emf').addEventListener('submit', async (e) => { e.preventDefault(); try { await api('/api/email', { body: { email: e.target.email.value } }); V['/account'](); } catch (err) { status(ems, err.message, 'err'); } });
  $('#noem')?.addEventListener('click', async () => { if (!confirm("Remove your email? You won't be able to reset your password.")) return; await api('/api/email', { body: { email: '' } }); V['/account'](); });
  form('#pwf', async (d, st) => { await api('/api/password', { body: d }); status(st, 'Changed.', 'ok'); $('#pwf').reset(); });
  $('#out').onclick = async () => { await api('/api/logout', { method: 'POST' }); ME = null; nav(); go('/'); };
  $('#del').onclick = async () => {
    const pw = prompt('Type your password to delete your account. Your music stays on your computer.');
    if (!pw) return;
    try { await api('/api/me', { method: 'DELETE', body: { password: pw } }); ME = null; nav(); go('/'); } catch (e) { alert(e.message); }
  };
};

/* Opening the Meowzter on this computer: it answers on one of a few ports on 127.0.0.1. Signed in,
   the address carries a one-time code that signs the app in to this account too. */
const PORTS = [7790, 7791, 7792, 7793, 7794, 7795, 7777, 7778, 7779, 7780];
async function findLocal(extra) {
  const list = extra ? [extra, ...PORTS] : PORTS;
  const probe = (p) => new Promise((res) => {
    const c = new AbortController(), t = setTimeout(() => { c.abort(); res(null); }, 1500);
    fetch(`http://127.0.0.1:${p}/api/hub/ping`, { mode: 'no-cors', signal: c.signal, cache: 'no-store' }).then(() => { clearTimeout(t); res(p); }, () => { clearTimeout(t); res(null); });
  });
  const found = await Promise.all(list.map(probe));
  return found.find(Boolean) || null;
}
async function openLocal(port, party) {
  let hash = 'hub=' + encodeURIComponent(location.origin);
  if (ME) { try { hash += '&link=' + (await api('/api/link', { method: 'POST' })).code; } catch { /* opens without signing in */ } }
  if (party) hash += '&party=' + encodeURIComponent(party);
  location.href = `http://127.0.0.1:${port}/#${hash}`;
}
V['/open'] = async () => {
  const pid = new URLSearchParams(location.search).get('party');
  let party = null;
  if (pid) { try { party = (await api('/api/party/' + encodeURIComponent(pid))).code; } catch { /* ended */ } }
  view.innerHTML = `<div class="launch"><div class="ring"></div><h1>Opening Meowzter</h1><p>Looking for it on this computer.</p></div>`;
  const port = await findLocal(+localStorage.getItem('mzPort') || 0);
  if (port) { localStorage.setItem('mzPort', port); return openLocal(port, party); }
  view.innerHTML = `
  <div class="launch">
    <h1>Meowzter isn't running</h1>
    <p>Start it on this computer, then try again.</p>
    <div class="actions"><button class="btn solid" id="again">Try again</button>${CFG.download ? `<a class="btn" href="${esc(CFG.download)}" rel="noopener">Download</a>` : ''}</div>
    <form class="port" id="pf">Running on another port? <input name="p" inputmode="numeric" placeholder="7790"><button class="btn" type="submit">Open</button></form>
  </div>`;
  $('#again').onclick = () => V['/open']();
  $('#pf').addEventListener('submit', (e) => { e.preventDefault(); const p = +e.target.p.value; if (p > 1023 && p < 65536) { localStorage.setItem('mzPort', p); openLocal(p, party); } });
};

V['/p'] = async (id) => {
  view.innerHTML = `<div class="launch"><div class="ring"></div></div>`;
  let p;
  try { p = await api('/api/party/' + encodeURIComponent(id)); }
  catch (e) { view.innerHTML = `<div class="launch"><h1>This party has ended</h1><div class="actions"><a class="btn" href="/">Meowzter</a></div></div>`; return; }
  view.innerHTML = `
  <div class="launch">
    <div class="stack" style="width:160px;margin:0 auto" aria-hidden="true"><div class="cd"></div><div class="cd"></div></div>
    <h1>${esc(p.host)}'s listening party</h1>
    <p>${p.online ? 'Playing now.' : 'The host is offline right now.'}</p>
    <div class="actions">${ME ? `<a class="btn solid" href="/open?party=${encodeURIComponent(id)}">Join in Meowzter</a>` : `<a class="btn solid" href="/login?next=${encodeURIComponent('/p/' + id)}">Sign in to join</a><a class="btn" href="/signup?next=${encodeURIComponent('/p/' + id)}">Create account</a>`}</div>
  </div>`;
};

async function route() {
  const path = location.pathname.replace(/\/+$/, '') || '/';
  window.scrollTo(0, 0);
  document.body.classList.remove('is-home');
  view.style.animation = 'none'; void view.offsetWidth; view.style.animation = '';
  if (path.startsWith('/p/')) return V['/p'](decodeURIComponent(path.slice(3)));
  (V[path] || V['/'])();
}

(async () => {
  try { CFG = await api('/api/config'); } catch { /* defaults */ }
  await loadMe();
  route();
})();
