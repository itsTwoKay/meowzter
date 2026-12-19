// =====================================================================
// (v39) MEOWZTER ON ITS OWN, IN THE BROWSER
// =====================================================================
/* The website works with nothing else running and no account: music you add here (a folder, some files,
   or dropped onto the page) is read right here — its tags, length and cover — and kept by this
   browser. The app asks for /api/… as always; the service worker hands those requests to this page
   (see 00-web.js) and Local answers them from what's kept, so the whole app works as it is. Nothing
   goes to the website: it only sends the page. Signed in with your computer on, the website reaches
   that instead (and "Music from" switches between the two). In the desktop app this file does nothing. */

// ---------------------------------------------------------------- the browser's own storage
const LDB = {
  db: null,
  open() {
    if (this.db) return this.db;
    this.db = new Promise((ok, no) => {
      const r = indexedDB.open('mz-local', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('blobs'); };
      r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
    });
    return this.db;
  },
  async run(store, mode, fn) {
    const db = await this.open();
    return new Promise((ok, no) => { const tx = db.transaction(store, mode), s = tx.objectStore(store); let out; const r = fn(s); if (r) r.onsuccess = () => (out = r.result); tx.oncomplete = () => ok(out); tx.onerror = tx.onabort = () => no(tx.error); });
  },
  get(store, k) { return this.run(store, 'readonly', (s) => s.get(k)); },
  put(store, k, v) { return this.run(store, 'readwrite', (s) => s.put(v, k)); },
  del(store, k) { return this.run(store, 'readwrite', (s) => s.delete(k)); },
  async delMany(store, keys) { const db = await this.open(); return new Promise((ok, no) => { const tx = db.transaction(store, 'readwrite'), s = tx.objectStore(store); for (const k of keys) s.delete(k); tx.oncomplete = ok; tx.onerror = () => no(tx.error); }); },
  clear(store) { return this.run(store, 'readwrite', (s) => s.clear()); },
};

// ---------------------------------------------------------------- reading tags
const GENRES = 'Blues|Classic Rock|Country|Dance|Disco|Funk|Grunge|Hip-Hop|Jazz|Metal|New Age|Oldies|Other|Pop|R&B|Rap|Reggae|Rock|Techno|Industrial|Alternative|Ska|Death Metal|Pranks|Soundtrack|Euro-Techno|Ambient|Trip-Hop|Vocal|Jazz+Funk|Fusion|Trance|Classical|Instrumental|Acid|House|Game|Sound Clip|Gospel|Noise|Alternative Rock|Bass|Soul|Punk|Space|Meditative|Instrumental Pop|Instrumental Rock|Ethnic|Gothic|Darkwave|Techno-Industrial|Electronic|Pop-Folk|Eurodance|Dream|Southern Rock|Comedy|Cult|Gangsta|Top 40|Christian Rap|Pop/Funk|Jungle|Native American|Cabaret|New Wave|Psychedelic|Rave|Showtunes|Trailer|Lo-Fi|Tribal|Acid Punk|Acid Jazz|Polka|Retro|Musical|Rock & Roll|Hard Rock'.split('|');
const AUDIO_EXT = /\.(mp3|flac|m4a|mp4|aac|alac|ogg|oga|opus|wav|wave|aif|aiff|webm|weba)$/i;
const IMG_NAME = /^(cover|folder|front|album|albumart|art|artwork)[^/]*\.(jpe?g|png|webp)$/i;

const Tagr = {
  async bytes(f, a, n) { return new Uint8Array(await f.slice(a, a + n).arrayBuffer()); },
  latin(u, a = 0, z = u.length) { let s = ''; for (let i = a; i < z; i++) s += String.fromCharCode(u[i]); return s; },
  utf8(u, a = 0, z = u.length) { return new TextDecoder('utf-8').decode(u.subarray(a, z)); },
  be32(u, i) { return ((u[i] << 24) >>> 0) + (u[i + 1] << 16) + (u[i + 2] << 8) + u[i + 3]; },
  le32(u, i) { return u[i] + (u[i + 1] << 8) + (u[i + 2] << 16) + ((u[i + 3] << 24) >>> 0); },
  num(s) { const m = /^\s*(\d+)(?:\s*\/\s*(\d+))?/.exec(s || ''); return m ? [+m[1] || null, m[2] ? +m[2] : null] : [null, null]; },
  year(s) { const m = /(\d{4})/.exec(s || ''); return m ? +m[1] : null; },
  genre(s) { s = String(s || '').trim(); const m = /^\((\d+)\)(.*)$/.exec(s); if (m) return m[2].trim() || GENRES[+m[1]] || ''; if (/^\d+$/.test(s)) return GENRES[+s] || s; return s; },
  /** What a file says about itself: tags, length, quality and its picture. */
  async read(file) {
    const out = { title: '', artist: '', album: '', album_artist: '', genre: '', composer: '', year: null, track: null, track_total: null, disc: null, disc_total: null, duration: 0, bitrate: null, sample_rate: null, bit_depth: null, channels: null, format: '', lyrics: '', pic: null };
    const ext = (/\.([a-z0-9]+)$/i.exec(file.name)?.[1] || '').toLowerCase();
    try {
      const head = await this.bytes(file, 0, 12);
      const sig = this.latin(head, 0, 4);
      let id3 = 0;
      if (sig.startsWith('ID3')) id3 = await this.id3(file, out);
      const at = id3 ? await this.bytes(file, id3, 12) : head;
      const s2 = this.latin(at, 0, 4);
      if (s2 === 'fLaC') await this.flac(file, id3, out);
      else if (sig === 'OggS') await this.ogg(file, out);
      else if (this.latin(head, 4, 8) === 'ftyp') await this.mp4(file, out);
      else if (sig === 'RIFF' && this.latin(head, 8, 12) === 'WAVE') await this.wav(file, out);
      else if (sig === 'FORM') { out.format = 'AIFF'; }
      else if (sig.charCodeAt(0) === 0x1a && sig.charCodeAt(1) === 0x45) { out.format = 'WebM'; }
      else await this.mp3(file, id3, out);
    } catch (e) { console.warn('Meowzter: couldn’t read', file.name, e); }
    if (!out.format) out.format = ext === 'm4a' ? 'AAC' : ext.toUpperCase();
    if (!out.bitrate && out.duration) out.bitrate = Math.round((file.size * 8) / out.duration / 1000);
    return out;
  },
  // ---- ID3v2 (MP3, and sometimes in front of FLAC or inside WAV)
  async id3(file, out, at = 0) {
    const h = await this.bytes(file, at, 10);
    const ver = h[3], flags = h[5], size = ((h[6] & 0x7f) << 21) | ((h[7] & 0x7f) << 14) | ((h[8] & 0x7f) << 7) | (h[9] & 0x7f);
    let u = await this.bytes(file, at + 10, Math.min(size, 24 * 1024 * 1024));
    if (ver < 4 && flags & 0x80) u = this.unsync(u);
    let i = 0;
    if (flags & 0x40) i = ver === 4 ? ((u[0] & 0x7f) << 21) | ((u[1] & 0x7f) << 14) | ((u[2] & 0x7f) << 7) | (u[3] & 0x7f) : this.be32(u, 0) + 4;
    const v22 = ver === 2, picks = [];
    while (i + (v22 ? 6 : 10) <= u.length) {
      const id = this.latin(u, i, i + (v22 ? 3 : 4));
      if (!/^[A-Z0-9]{3,4}$/.test(id)) break;
      let len, fl = 0, hd;
      if (v22) { len = (u[i + 3] << 16) | (u[i + 4] << 8) | u[i + 5]; hd = 6; }
      else { len = ver === 4 ? ((u[i + 4] & 0x7f) << 21) | ((u[i + 5] & 0x7f) << 14) | ((u[i + 6] & 0x7f) << 7) | (u[i + 7] & 0x7f) : this.be32(u, i + 4); fl = u[i + 9]; hd = 10; }
      if (len <= 0 || i + hd + len > u.length) break;
      let d = u.subarray(i + hd, i + hd + len);
      if (ver === 4) { if (fl & 0x01) d = d.subarray(4); if (fl & 0x02) d = this.unsync(d); }
      i += hd + len;
      if (fl & 0x0c) continue; // compressed or encrypted: leave it
      const T = (x) => this.id3text(x);
      switch (id) {
        case 'TIT2': case 'TT2': out.title ||= T(d); break;
        case 'TPE1': case 'TP1': out.artist ||= T(d); break;
        case 'TALB': case 'TAL': out.album ||= T(d); break;
        case 'TPE2': case 'TP2': out.album_artist ||= T(d); break;
        case 'TCON': case 'TCO': out.genre ||= this.genre(T(d)); break;
        case 'TCOM': case 'TCM': out.composer ||= T(d); break;
        case 'TYER': case 'TYE': case 'TDRC': case 'TDOR': out.year ||= this.year(T(d)); break;
        case 'TRCK': case 'TRK': [out.track, out.track_total] = this.num(T(d)); break;
        case 'TPOS': case 'TPA': [out.disc, out.disc_total] = this.num(T(d)); break;
        case 'TLEN': case 'TLE': if (!out.duration) out.duration = (+T(d) || 0) / 1000; break;
        case 'USLT': case 'ULT': if (!out.lyrics) { const enc = d[0]; let j = 4; j = this.skipStr(d, j, enc); out.lyrics = this.dec(d.subarray(j), enc).trim(); } break;
        case 'APIC': case 'PIC': {
          const enc = d[0]; let j = 1, mime;
          if (v22) { mime = this.latin(d, 1, 4).toLowerCase() === 'png' ? 'image/png' : 'image/jpeg'; j = 4; }
          else { const z = d.indexOf(0, 1); mime = this.latin(d, 1, z) || 'image/jpeg'; j = z + 1; }
          const type = d[j]; j = this.skipStr(d, j + 1, enc);
          picks.push({ type, mime: /png/i.test(mime) ? 'image/png' : /webp/i.test(mime) ? 'image/webp' : 'image/jpeg', data: d.slice(j) });
          break;
        }
      }
    }
    if (picks.length) out.pic = picks.find((p) => p.type === 3) || picks[0];
    return 10 + size + (flags & 0x10 ? 10 : 0);
  },
  unsync(u) { const o = new Uint8Array(u.length); let n = 0; for (let i = 0; i < u.length; i++) { o[n++] = u[i]; if (u[i] === 0xff && u[i + 1] === 0) i++; } return o.subarray(0, n); },
  skipStr(d, j, enc) { if (enc === 1 || enc === 2) { while (j + 1 < d.length && !(d[j] === 0 && d[j + 1] === 0)) j += 2; return j + 2; } while (j < d.length && d[j] !== 0) j++; return j + 1; },
  dec(b, enc) {
    try {
      if (enc === 0) return this.latin(b);
      if (enc === 3) return this.utf8(b);
      if (enc === 2) return new TextDecoder('utf-16be').decode(b);
      if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
      if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
      return new TextDecoder('utf-16le').decode(b);
    } catch { return ''; }
  },
  id3text(d) { return this.dec(d.subarray(1), d[0]).split('\u0000').map((x) => x.replace(/^\uFEFF/, '').trim()).filter(Boolean).join('; '); },
  // ---- MP3: length from the Xing/VBRI header, or from the bitrate
  async mp3(file, start, out) {
    out.format = 'MP3';
    const u = await this.bytes(file, start, 64 * 1024);
    let i = 0;
    for (; i + 4 < u.length; i++) if (u[i] === 0xff && (u[i + 1] & 0xe0) === 0xe0 && (u[i + 1] & 0x06) && (u[i + 2] & 0xf0) !== 0xf0 && (u[i + 2] & 0x0c) !== 0x0c) break;
    if (i + 4 >= u.length) return;
    const vb = (u[i + 1] >> 3) & 3, layer = 4 - ((u[i + 1] >> 1) & 3), bri = u[i + 2] >> 4, sri = (u[i + 2] >> 2) & 3, mono = (u[i + 3] >> 6) === 3;
    const v1 = vb === 3, sr = [44100, 48000, 32000][sri] / (v1 ? 1 : vb === 2 ? 2 : 4);
    const T = v1 ? [null, [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448], [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384], [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]]
      : [null, [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256], [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160], [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]];
    const br = T[layer]?.[bri] || 0, spf = layer === 1 ? 384 : layer === 2 || v1 ? 1152 : 576;
    out.sample_rate = sr; out.channels = mono ? 1 : 2;
    const xo = i + 4 + (v1 ? (mono ? 17 : 32) : (mono ? 9 : 17)), tag = this.latin(u, xo, xo + 4);
    let frames = 0;
    if ((tag === 'Xing' || tag === 'Info') && this.be32(u, xo + 4) & 1) frames = this.be32(u, xo + 8);
    else if (this.latin(u, i + 36, i + 40) === 'VBRI') frames = this.be32(u, i + 36 + 14);
    let tail = 0;
    try { if (this.latin(await this.bytes(file, file.size - 128, 3)) === 'TAG') tail = 128; } catch { /* fine */ }
    if (frames) { out.duration = (frames * spf) / sr; out.bitrate = Math.round(((file.size - start - i - tail) * 8) / out.duration / 1000); }
    else if (br) { out.bitrate = br; if (!out.duration) out.duration = ((file.size - start - i - tail) * 8) / (br * 1000); }
    if (!out.title && tail) await this.id3v1(file, out);
  },
  async id3v1(file, out) {
    const u = await this.bytes(file, file.size - 128, 128), s = (a, n) => this.latin(u, a, a + n).replace(/\0.*$/, '').trim();
    out.title ||= s(3, 30); out.artist ||= s(33, 30); out.album ||= s(63, 30); out.year ||= this.year(s(93, 4));
    if (u[125] === 0 && u[126]) out.track ||= u[126];
    if (u[127] < GENRES.length) out.genre ||= GENRES[u[127]];
  },
  // ---- Vorbis comments (FLAC, Ogg Vorbis, Opus)
  vorbis(u, i, out) {
    const vl = this.le32(u, i); i += 4 + vl;
    const n = this.le32(u, i); i += 4;
    for (let k = 0; k < n && i + 4 <= u.length; k++) {
      const l = this.le32(u, i); i += 4; if (i + l > u.length) break;
      const s = this.utf8(u, i, i + l); i += l;
      const eq = s.indexOf('='); if (eq < 0) continue;
      const key = s.slice(0, eq).toUpperCase(), v = s.slice(eq + 1).trim();
      switch (key) {
        case 'TITLE': out.title ||= v; break;
        case 'ARTIST': out.artist = out.artist ? out.artist + '; ' + v : v; break;
        case 'ALBUM': out.album ||= v; break;
        case 'ALBUMARTIST': case 'ALBUM ARTIST': case 'ALBUM_ARTIST': out.album_artist ||= v; break;
        case 'GENRE': out.genre ||= v; break;
        case 'COMPOSER': out.composer ||= v; break;
        case 'DATE': case 'YEAR': case 'ORIGINALDATE': out.year ||= this.year(v); break;
        case 'TRACKNUMBER': { const [a, b] = this.num(v); out.track = a; if (b) out.track_total = b; break; }
        case 'TRACKTOTAL': case 'TOTALTRACKS': out.track_total = +v || out.track_total; break;
        case 'DISCNUMBER': { const [a, b] = this.num(v); out.disc = a; if (b) out.disc_total = b; break; }
        case 'DISCTOTAL': case 'TOTALDISCS': out.disc_total = +v || out.disc_total; break;
        case 'LYRICS': case 'UNSYNCEDLYRICS': out.lyrics ||= v; break;
        case 'METADATA_BLOCK_PICTURE': if (!out.pic) { try { const b = Uint8Array.from(atob(v), (c) => c.charCodeAt(0)); out.pic = this.flacPic(b); } catch { /* broken picture */ } } break;
      }
    }
  },
  flacPic(u) {
    let i = 0; const type = this.be32(u, i); i += 4;
    const ml = this.be32(u, i); i += 4; const mime = this.latin(u, i, i + ml); i += ml;
    const dl = this.be32(u, i); i += 4 + dl + 16;
    const len = this.be32(u, i); i += 4;
    return { type, mime: /png/i.test(mime) ? 'image/png' : 'image/jpeg', data: u.slice(i, i + len) };
  },
  async flac(file, at, out) {
    out.format = 'FLAC';
    let i = at + 4, last = false;
    while (!last && i < file.size) {
      const h = await this.bytes(file, i, 4); last = !!(h[0] & 0x80);
      const type = h[0] & 0x7f, len = (h[1] << 16) | (h[2] << 8) | h[3];
      if (type === 0 || type === 4 || (type === 6 && !out.pic)) {
        const u = await this.bytes(file, i + 4, len);
        if (type === 0) {
          const sr = (u[10] << 12) | (u[11] << 4) | (u[12] >> 4), ch = ((u[12] >> 1) & 7) + 1, bps = (((u[12] & 1) << 4) | (u[13] >> 4)) + 1;
          const total = (u[13] & 0x0f) * 2 ** 32 + this.be32(u, 14);
          Object.assign(out, { sample_rate: sr, channels: ch, bit_depth: bps, duration: sr ? total / sr : 0 });
        } else if (type === 4) this.vorbis(u, 0, out);
        else { const p = this.flacPic(u); if (p.type === 3 || !out.pic) out.pic = p; }
      }
      i += 4 + len;
      if (type === 127 || len < 0) break;
    }
  },
  async ogg(file, out) {
    const u = await this.bytes(file, 0, Math.min(file.size, 4 * 1024 * 1024));
    const packets = []; let cur = [], i = 0;
    while (i + 27 < u.length && packets.length < 2 && this.latin(u, i, i + 4) === 'OggS') {
      const n = u[i + 26], segs = u.subarray(i + 27, i + 27 + n); let p = i + 27 + n;
      for (const s of segs) { cur.push(u.subarray(p, p + s)); p += s; if (s < 255) { const len = cur.reduce((a, b) => a + b.length, 0), pk = new Uint8Array(len); let o = 0; for (const c of cur) { pk.set(c, o); o += c.length; } packets.push(pk); cur = []; if (packets.length >= 2) break; } }
      i = p;
    }
    let rate = 0, skip = 0;
    const [idp, com] = packets;
    if (idp && this.latin(idp, 0, 8) === 'OpusHead') { out.format = 'Opus'; out.channels = idp[9]; skip = idp[10] | (idp[11] << 8); rate = 48000; out.sample_rate = this.le32(idp, 12) || 48000; if (com) this.vorbis(com, 8, out); }
    else if (idp && this.latin(idp, 1, 7) === 'vorbis') { out.format = 'Vorbis'; out.channels = idp[11]; rate = out.sample_rate = this.le32(idp, 12); if (com) this.vorbis(com, 7, out); }
    else if (idp && this.latin(idp, 1, 5) === 'FLAC') { out.format = 'FLAC'; }
    if (!rate) return;
    const tailN = Math.min(file.size, 128 * 1024), t = await this.bytes(file, file.size - tailN, tailN);
    for (let j = t.length - 27; j >= 0; j--) {
      if (t[j] === 0x4f && t[j + 1] === 0x67 && t[j + 2] === 0x67 && t[j + 3] === 0x53) { const g = this.le32(t, j + 6) + this.le32(t, j + 10) * 2 ** 32; out.duration = Math.max(0, g - skip) / rate; break; }
    }
  },
  // ---- MP4 / M4A
  async mp4(file, out) {
    out.format = 'AAC';
    let i = 0, moov = null;
    while (i + 8 <= file.size) {
      const h = await this.bytes(file, i, 16);
      let size = this.be32(h, 0); const type = this.latin(h, 4, 8);
      if (size === 1) size = this.be32(h, 8) * 2 ** 32 + this.be32(h, 12); else if (size === 0) size = file.size - i;
      if (size < 8) break;
      if (type === 'moov') { moov = await this.bytes(file, i, Math.min(size, 96 * 1024 * 1024)); break; }
      i += size;
    }
    if (!moov) return;
    const kids = (u, a, z) => { const o = []; while (a + 8 <= z) { let s = this.be32(u, a); const t = this.latin(u, a + 4, a + 8); if (s === 0) s = z - a; if (s < 8 || a + s > z) break; o.push([t, a + 8, a + s]); a += s; } return o; };
    const find = (u, a, z, path) => { let cur = [a, z]; for (const p of path) { const k = kids(u, cur[0], cur[1]).find(([t]) => t === p); if (!k) return null; cur = [k[1] + (p === 'meta' ? 4 : 0), k[2]]; } return cur; };
    const mv = find(moov, 8, moov.length, ['mvhd']);
    if (mv) { const v = moov[mv[0]], ts = v === 1 ? this.be32(moov, mv[0] + 20) : this.be32(moov, mv[0] + 12), d = v === 1 ? this.be32(moov, mv[0] + 24) * 2 ** 32 + this.be32(moov, mv[0] + 28) : this.be32(moov, mv[0] + 16); if (ts) out.duration = d / ts; }
    for (const [t, a, z] of kids(moov, 8, moov.length)) {
      if (t !== 'trak') continue;
      const sd = find(moov, a, z, ['mdia', 'minf', 'stbl', 'stsd']); if (!sd) continue;
      const e = sd[0] + 8, fmt = this.latin(moov, e + 4, e + 8);
      if (!/^(mp4a|alac|ac-3|ec-3|Opus|fLaC)$/.test(fmt)) continue;
      out.format = fmt === 'alac' ? 'ALAC' : fmt === 'mp4a' ? 'AAC' : fmt === 'fLaC' ? 'FLAC' : fmt.toUpperCase();
      out.channels = (moov[e + 24] << 8) | moov[e + 25]; out.bit_depth = fmt === 'alac' ? (moov[e + 26] << 8) | moov[e + 27] : null; out.sample_rate = (moov[e + 32] << 8) | moov[e + 33];
      break;
    }
    const il = find(moov, 8, moov.length, ['udta', 'meta', 'ilst']); if (!il) return;
    for (const [t, a, z] of kids(moov, il[0], il[1])) {
      const d = kids(moov, a, z).find(([x]) => x === 'data'); if (!d) continue;
      const v = moov.subarray(d[1] + 8, d[2]), s = () => this.utf8(v).trim();
      switch (t) {
        case '\u00a9nam': out.title ||= s(); break;
        case '\u00a9ART': out.artist ||= s(); break;
        case '\u00a9alb': out.album ||= s(); break;
        case 'aART': out.album_artist ||= s(); break;
        case '\u00a9gen': out.genre ||= s(); break;
        case 'gnre': out.genre ||= GENRES[((v[0] << 8) | v[1]) - 1] || ''; break;
        case '\u00a9wrt': out.composer ||= s(); break;
        case '\u00a9day': out.year ||= this.year(s()); break;
        case 'trkn': out.track = ((v[2] << 8) | v[3]) || null; out.track_total = ((v[4] << 8) | v[5]) || null; break;
        case 'disk': out.disc = ((v[2] << 8) | v[3]) || null; out.disc_total = ((v[4] << 8) | v[5]) || null; break;
        case '\u00a9lyr': out.lyrics ||= s(); break;
        case 'covr': if (!out.pic) { const k = this.be32(moov, d[1]) & 0xffffff; out.pic = { type: 3, mime: k === 14 ? 'image/png' : 'image/jpeg', data: v.slice() }; } break;
      }
    }
  },
  async wav(file, out) {
    out.format = 'WAV';
    let i = 12, rate = 0;
    while (i + 8 <= file.size) {
      const h = await this.bytes(file, i, 8), id = this.latin(h, 0, 4), len = this.le32(h, 4);
      if (id === 'fmt ') { const u = await this.bytes(file, i + 8, 16); out.channels = u[2] | (u[3] << 8); out.sample_rate = this.le32(u, 4); rate = this.le32(u, 8); out.bit_depth = u[14] | (u[15] << 8); }
      else if (id === 'data') { if (rate) out.duration = Math.min(len, file.size - i - 8) / rate; }
      else if (id === 'id3 ' || id === 'ID3 ') { const p = out.pic; await this.id3(file, out, i + 8); out.pic ||= p; }
      else if (id === 'LIST') {
        const u = await this.bytes(file, i + 8, Math.min(len, 65536));
        if (this.latin(u, 0, 4) === 'INFO') for (let j = 4; j + 8 <= u.length;) { const k = this.latin(u, j, j + 4), l = this.le32(u, j + 4), v = this.utf8(u, j + 8, j + 8 + l).replace(/\0+$/, '').trim(); ({ INAM: () => (out.title ||= v), IART: () => (out.artist ||= v), IPRD: () => (out.album ||= v), IGNR: () => (out.genre ||= v), ICRD: () => (out.year ||= this.year(v)), ITRK: () => (out.track ||= +v || null) })[k]?.(); j += 8 + l + (l & 1); }
      }
      i += 8 + len + (len & 1);
    }
  },
};

// ---------------------------------------------------------------- ids
function hid(s) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57, h3 = 0x9e3779b9, h4 = 0x85ebca6b;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); h3 = Math.imul(h3 ^ c, 2246822507); h4 = Math.imul(h4 ^ c, 3266489909); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  h3 = Math.imul(h3 ^ (h3 >>> 16), 2246822507) ^ Math.imul(h4 ^ (h4 >>> 13), 3266489909);
  return [h1, h2, h3].map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('').slice(0, 16);
}
const lnorm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

// ---------------------------------------------------------------- the library kept here
const Local = {
  on: false, lib: null, roots: [], dirs: new Map(), need: [], st: { scanning: false, found: 0, done: 0, gen: 1 },
  get ok() { return WEB && 'indexedDB' in window; },
  empty() { return { tracks: {}, albums: [], ratings: {}, plays: {}, skips: {}, last_played: {}, playlists: [], log: [], files: {}, lyrics: {}, settings: {}, gen: 1 }; },
  async load() {
    if (this.lib) return this.lib;
    try { this.lib = { ...this.empty(), ...((await LDB.get('kv', 'lib')) || {}) }; this.roots = (await LDB.get('kv', 'roots')) || []; } catch (e) { console.warn('Meowzter: no storage here', e); this.lib = this.empty(); }
    this.st.gen = this.lib.gen || 1;
    return this.lib;
  },
  async start() {
    this.on = true; document.documentElement.classList.add('local');
    await this.load();
    navigator.storage?.persist?.().catch(() => {});
    // a folder chosen last time asks again to be read (the browser forgets between visits)
    for (const r of this.roots) { try { if ((await r.handle.queryPermission?.({ mode: 'read' })) !== 'granted') this.need.push(r); } catch { this.need.push(r); } }
    this.dropZone();
    setTimeout(() => { this.askAgain(); this.fillLengths(); }, 1500);
  },
  save: (() => { let t = 0; return function (now) { clearTimeout(t); const go = () => LDB.put('kv', 'lib', this.lib).catch((e) => console.warn('Meowzter: couldn’t save', e)); if (now) return go(); t = setTimeout(go, 400); }; })(),
  bump() { this.lib.gen = ++this.st.gen; },

  // ---- adding music
  /** Choose a folder (read in place where the browser lets us; otherwise copied in). */
  async pickFolder() {
    if (window.showDirectoryPicker) {
      let h; try { h = await showDirectoryPicker({ id: 'mz-music', mode: 'read' }); } catch { return; }
      const ex = await (async () => { for (const r of this.roots) if (await r.handle.isSameEntry?.(h).catch(() => false)) return r; return null; })();
      const root = ex || { id: hid('root:' + h.name + Date.now()), name: h.name, handle: h };
      if (!ex) { this.roots.push(root); await LDB.put('kv', 'roots', this.roots); }
      return this.scanRoot(root);
    }
    return this.pickFiles(true);
  },
  pickFiles(dir) {
    const inp = document.createElement('input'); inp.type = 'file'; inp.multiple = true;
    if (dir) inp.webkitdirectory = true; else inp.accept = 'audio/*,.flac,.m4a,.opus,.ogg,.wav,.aiff,image/*';
    inp.onchange = () => this.addFiles([...inp.files].map((f) => ({ file: f, path: f.webkitRelativePath || f.name })));
    inp.click();
  },
  /** Every audio file under a folder handle, and the cover pictures beside them. */
  async walk(dir, pre, list) {
    for await (const [name, h] of dir.entries()) {
      if (name.startsWith('.')) continue;
      const p = pre ? `${pre}/${name}` : name;
      if (h.kind === 'directory') await this.walk(h, p, list);
      else if (AUDIO_EXT.test(name) || IMG_NAME.test(name)) list.push({ handle: h, path: p });
    }
    return list;
  },
  async scanRoot(root) {
    this.need = this.need.filter((r) => r !== root);
    this.st = { ...this.st, scanning: true, found: 0, done: 0 };
    pollScan();
    const list = await this.walk(root.handle, root.name, []).catch(() => []);
    // what's gone from the folder goes from the library
    const here = new Set(list.map((x) => x.path));
    const gone = Object.values(this.lib.tracks).filter((t) => t.root === root.id && !here.has(t.path)).map((t) => t.id);
    if (gone.length) this.forget(gone);
    return this.addFiles(list.map((x) => ({ ...x, root: root.id })));
  },
  /** Files from a drop or a picker (copied into this browser), or from a folder (read where they are). */
  async addFiles(items) {
    if (!items.length) return;
    await this.load();
    const imgs = new Map(), audio = [];
    for (const it of items) { const name = it.path.split('/').pop(); if (IMG_NAME.test(name)) imgs.set(it.path.slice(0, -name.length - 1), it); else if (AUDIO_EXT.test(name)) audio.push(it); }
    this.st = { ...this.st, scanning: true, found: audio.length, done: 0 };
    pollScan();
    const now = Math.floor(Date.now() / 1000), touched = new Set(), pics = new Map();
    let n = 0;
    const one = async (it) => {
      try {
        const f = it.file || (await it.handle.getFile());
        const id = hid(`${it.root || 'copy'}:${it.path}:${f.size}`);
        const old = this.lib.tracks[id];
        if (old && old.mtime === Math.floor(f.lastModified / 1000)) { this.st.done++; return; }
        const m = await Tagr.read(f);
        const folder = it.path.includes('/') ? it.path.slice(0, it.path.lastIndexOf('/')) : '';
        const base = it.path.split('/').pop().replace(/\.[^.]+$/, '');
        const t = {
          id, path: it.path, root: it.root || '', title: m.title || base.replace(/^\d+[\s.\-_]+/, '') || base, artist: m.artist || m.album_artist || 'Unknown artist', album: m.album || (folder.split('/').pop() || 'Unknown album'),
          album_artist: m.album_artist, genre: m.genre, composer: m.composer, year: m.year, track: m.track || (+/^(\d{1,3})/.exec(base)?.[1] || null), track_total: m.track_total, disc: m.disc, disc_total: m.disc_total,
          duration: Math.round((m.duration || 0) * 1000) / 1000, bitrate: m.bitrate, sample_rate: m.sample_rate, bit_depth: m.bit_depth, channels: m.channels, format: m.format, size: f.size,
          mtime: Math.floor(f.lastModified / 1000), added: old?.added || now, art: !!m.pic, lyrics: !!m.lyrics, folder, type: f.type,
        };
        if (!it.root) await LDB.put('blobs', 'f:' + id, f); // copied in: the browser keeps it
        if (m.lyrics) this.lib.lyrics[id] = { found: true, source: 'Your file', synced: /^\s*\[\d+:\d+/m.test(m.lyrics), text: m.lyrics, embedded: true, checked: now };
        if (m.pic && !pics.has(folder + '|' + t.album)) pics.set(folder + '|' + t.album, m.pic);
        this.lib.tracks[id] = t; touched.add(id);
      } catch (e) { console.warn('Meowzter: skipped', it.path, e); }
      this.st.done++;
      if (++n % 200 === 0) { this.group(); this.save(); }
    };
    const q = [...audio]; await Promise.all(Array.from({ length: 3 }, async () => { while (q.length) await one(q.shift()); }));
    this.group();
    // covers: the picture in the songs, or one beside them in the folder
    for (const a of this.lib.albums) {
      if (!a.tracks.some((id) => touched.has(id))) continue;
      const t0 = this.lib.tracks[a.tracks[0]], pic = pics.get(t0.folder + '|' + t0.album), side = imgs.get(t0.folder);
      let blob = null;
      if (pic) blob = new Blob([pic.data], { type: pic.mime });
      else if (side) blob = side.file || (await side.handle.getFile().catch(() => null));
      if (blob) await this.setCover(a, blob);
    }
    this.group(); this.bump(); await this.save(true);
    this.st = { ...this.st, scanning: false };
    pollScan();
    this.fillLengths();
  },
  async setCover(a, blob) {
    try {
      await LDB.put('blobs', 'c:' + a.id, blob);
      const bm = await createImageBitmap(blob), k = Math.min(1, 360 / Math.max(bm.width, bm.height));
      const c = document.createElement('canvas'); c.width = Math.round(bm.width * k); c.height = Math.round(bm.height * k);
      c.getContext('2d').drawImage(bm, 0, 0, c.width, c.height);
      const th = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.86));
      if (th) await LDB.put('blobs', 'm:' + a.id, th);
      this.lib.covers = { ...(this.lib.covers || {}), [a.id]: Date.now() };
    } catch (e) { console.warn('Meowzter: that cover didn’t read', e); }
  },
  /** Songs into albums: the same album name and album artist (or, with neither, the same folder). */
  group() {
    const by = new Map();
    for (const t of Object.values(this.lib.tracks)) {
      const key = t.album_artist ? `${lnorm(t.album)}|${lnorm(t.album_artist)}` : `${lnorm(t.album)}|~${t.root}|${t.folder}`;
      (by.get(key) || by.set(key, []).get(key)).push(t);
    }
    const covers = this.lib.covers || {};
    this.lib.albums = [...by.entries()].map(([key, ts]) => {
      ts.sort((x, y) => (x.disc || 1) - (y.disc || 1) || (x.track || 999) - (y.track || 999) || x.path.localeCompare(y.path));
      const id = hid('album:' + key), arts = new Map();
      for (const t of ts) { t.album_id = id; arts.set(t.artist, (arts.get(t.artist) || 0) + 1); }
      const artist = ts[0].album_artist || (arts.size === 1 ? ts[0].artist : arts.size > 3 ? 'Various Artists' : [...arts.entries()].sort((x, y) => y[1] - x[1])[0][0]);
      return { id, title: ts[0].album, artist, year: ts.find((t) => t.year)?.year || null, genre: ts.find((t) => t.genre)?.genre || '', tracks: ts.map((t) => t.id), duration: ts.reduce((n, t) => n + (t.duration || 0), 0), added: Math.min(...ts.map((t) => t.added)), folder: ts[0].folder, format: ts[0].format, has_art: !!covers[id], art_v: covers[id] || 0 };
    });
  },
  forget(ids) {
    const set = new Set(ids);
    for (const id of ids) { const t = this.lib.tracks[id]; if (t && !t.root) LDB.del('blobs', 'f:' + id).catch(() => {}); delete this.lib.tracks[id]; delete this.lib.lyrics[id]; }
    for (const p of this.lib.playlists) p.tracks = p.tracks.filter((x) => !set.has(x));
    const before = new Set(this.lib.albums.map((a) => a.id)); this.group();
    const after = new Set(this.lib.albums.map((a) => a.id));
    for (const id of before) if (!after.has(id)) { LDB.delMany('blobs', ['c:' + id, 'm:' + id]).catch(() => {}); delete (this.lib.covers || {})[id]; }
    this.bump(); this.save();
  },
  async removeRoot(id) {
    this.forget(Object.values(this.lib.tracks).filter((t) => t.root === id).map((t) => t.id));
    this.roots = this.roots.filter((r) => r.id !== id); this.need = this.need.filter((r) => r.id !== id);
    await LDB.put('kv', 'roots', this.roots); await this.save(true); pollScan(); this.draw();
  },
  async removeAll() {
    this.lib = { ...this.empty(), settings: this.lib.settings, gen: this.st.gen + 1 }; this.st.gen++; this.roots = []; this.need = [];
    await LDB.clear('blobs'); await LDB.put('kv', 'roots', []); await this.save(true); pollScan(); this.draw();
  },
  async rescan() { for (const r of this.roots) { if ((await r.handle.queryPermission?.({ mode: 'read' }).catch(() => 'denied')) === 'granted') await this.scanRoot(r); } },
  /** Lengths the tags didn't give: the browser works them out, quietly, a few at a time. */
  async fillLengths() {
    if (this._filling) return; this._filling = true;
    const todo = Object.values(this.lib.tracks).filter((t) => !t.duration && !t.noLen).slice(0, 400);
    for (const t of todo) {
      const f = await this.file(t.id).catch(() => null); if (!f) continue;
      const u = URL.createObjectURL(f), a = new Audio();
      const d = await new Promise((r) => { a.preload = 'metadata'; a.onloadedmetadata = () => r(a.duration); a.onerror = () => r(0); setTimeout(() => r(0), 8000); a.src = u; });
      URL.revokeObjectURL(u);
      if (isFinite(d) && d > 0) t.duration = Math.round(d * 1000) / 1000; else t.noLen = true;
    }
    if (todo.length) { this.group(); this.bump(); this.save(); }
    this._filling = false;
  },

  // ---- getting at a song's file
  async dirOf(root, parts) {
    let h = root.handle;
    for (let i = 1; i < parts.length - 1; i++) { const k = root.id + '/' + parts.slice(1, i + 1).join('/'); h = this.dirs.get(k) || (await h.getDirectoryHandle(parts[i])); this.dirs.set(k, h); }
    return h;
  },
  async file(id) {
    const t = this.lib.tracks[id]; if (!t) throw Object.assign(new Error('Not in this library'), { status: 404 });
    if (!t.root) { const b = await LDB.get('blobs', 'f:' + id); if (!b) throw Object.assign(new Error('That song isn’t in this browser any more'), { status: 404 }); return b; }
    const root = this.roots.find((r) => r.id === t.root); if (!root) throw Object.assign(new Error('Its folder was removed'), { status: 404 });
    if (this.need.includes(root)) { this.askAgain(); throw Object.assign(new Error(`Allow Meowzter to read “${root.name}” again`), { status: 403 }); }
    const parts = t.path.split('/');
    try { return await (await (await this.dirOf(root, parts)).getFileHandle(parts[parts.length - 1])).getFile(); }
    catch (e) {
      if (e.name === 'NotAllowedError' || e.name === 'SecurityError') { if (!this.need.includes(root)) this.need.push(root); this.askAgain(); throw Object.assign(new Error(`Allow Meowzter to read “${root.name}” again`), { status: 403 }); }
      throw Object.assign(new Error('That file isn’t there any more'), { status: 404 });
    }
  },
  /** The folders the browser forgot: one press lets it read them again. */
  askAgain() {
    if (!this.need.length) { document.getElementById('localAsk')?.remove(); return; }
    if (document.getElementById('localAsk')) return;
    const b = document.createElement('span'); b.id = 'localAsk'; b.className = 'scan-pill fs-pill';
    b.innerHTML = `<button class="linkish" type="button">Allow reading ${esc(this.need.map((r) => r.name).join(', '))}</button>`;
    b.querySelector('button').onclick = async () => {
      for (const r of [...this.need]) { try { if ((await r.handle.requestPermission({ mode: 'read' })) === 'granted') { this.need = this.need.filter((x) => x !== r); this.dirs.clear(); } } catch { /* asked too fast */ } }
      if (!this.need.length) { b.remove(); this.rescan(); }
    };
    (document.getElementById('tbStatus') || document.body).append(b);
  },

  // ---- dropping music on the page
  dropZone() {
    if (this._dz) return; this._dz = true;
    const has = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    let n = 0;
    addEventListener('dragenter', (e) => { if (!has(e)) return; n++; document.documentElement.classList.add('local-drop'); });
    addEventListener('dragleave', (e) => { if (!has(e)) return; if (--n <= 0) { n = 0; document.documentElement.classList.remove('local-drop'); } });
    addEventListener('dragover', (e) => { if (has(e)) e.preventDefault(); });
    addEventListener('drop', async (e) => {
      if (!has(e)) return; e.preventDefault(); n = 0; document.documentElement.classList.remove('local-drop');
      const items = [...e.dataTransfer.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean), out = [];
      const walk = async (en, pre) => {
        if (en.isFile) { const f = await new Promise((r) => en.file(r, () => r(null))); if (f) out.push({ file: f, path: pre ? `${pre}/${en.name}` : en.name }); return; }
        const rd = en.createReader(); let batch;
        do { batch = await new Promise((r) => rd.readEntries(r, () => r([]))); for (const x of batch) await walk(x, pre ? `${pre}/${en.name}` : en.name); } while (batch.length);
      };
      if (items.length) for (const en of items) await walk(en, ''); else out.push(...[...e.dataTransfer.files].map((f) => ({ file: f, path: f.name })));
      this.addFiles(out);
    });
  },

  // ---- Settings: the music in this browser
  draw() {
    const box = document.getElementById('localBox'); if (!box) return;
    const ts = Object.values(this.lib?.tracks || {}), copied = ts.filter((t) => !t.root), bytes = copied.reduce((n, t) => n + (t.size || 0), 0);
    box.innerHTML = `${this.roots.length ? `<div class="keep-list">${this.roots.map((r) => `<div class="keep-row"><span><b>${esc(r.name)}</b><small>${ts.filter((t) => t.root === r.id).length} songs${this.need.includes(r) ? ' · needs your OK to read' : ''}</small></span><button class="linkish" data-lroot="${esc(r.id)}">Remove</button></div>`).join('')}</div>` : ''}
      ${copied.length ? `<p class="muted set-note">${copied.length} song${copied.length === 1 ? '' : 's'} copied into this browser · ${keepBytes(bytes)}</p>` : ''}
      ${!ts.length ? '<p class="muted set-note">Nothing yet. Choose a folder, pick some songs, or drop them on the page.</p>' : ''}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><button class="bubble pink" data-ladd="dir">Add a folder</button><button class="bubble ghost" data-ladd="files">Add songs</button>${this.roots.length ? '<button class="bubble ghost" data-ladd="rescan">Look again</button>' : ''}${ts.length ? '<button class="bubble ghost" data-ladd="clear">Remove everything</button>' : ''}</div>`;
    box.onclick = async (e) => {
      const r = e.target.closest('[data-lroot]'); if (r) return this.removeRoot(r.dataset.lroot);
      const k = e.target.closest('[data-ladd]')?.dataset.ladd;
      if (k === 'dir') this.pickFolder(); else if (k === 'files') this.pickFiles(false); else if (k === 'rescan') this.rescan();
      else if (k === 'clear' && (await Ask.confirm('Remove all the music from this browser?', 'Songs read from a folder stay where they are.', 'Remove', true))) this.removeAll();
    };
  },

  // ---- answering the app (by way of the service worker)
  async answer(req, port) {
    const json = (s, v) => { const b = new TextEncoder().encode(JSON.stringify(v)).buffer; port.postMessage({ t: 'head', s, h: { 'content-type': 'application/json', 'content-length': String(b.byteLength) } }); port.postMessage({ t: 'data', b }, [b]); port.postMessage({ t: 'end' }); };
    const blob = (b, type, cache) => this.sendBlob(req, port, b, type || b.type || 'application/octet-stream', cache);
    const no = (msg = 'This needs Meowzter on a computer', s = 501) => json(s, { error: msg });
    try {
      await this.load();
      const u = new URL(req.u, location.origin), p = u.pathname, m = req.m, body = () => { try { return JSON.parse(new TextDecoder().decode(req.b || new ArrayBuffer(0)) || '{}'); } catch { return {}; } };
      const L = this.lib, seg = p.split('/');
      if (p === '/api/library') {
        // what's kept from your computer (v37) plays here too
        const kt = Keep.meta.tracks || {}, ka = Object.values(Keep.meta.albums || {}).filter((a) => !L.albums.some((x) => x.id === a.id));
        return json(200, { tracks: { ...kt, ...L.tracks }, albums: [...L.albums, ...ka], ratings: L.ratings, plays: L.plays, skips: L.skips, last_played: L.last_played, playlists: L.playlists, roots: [], thumbs3d: [], default_root: '' });
      }
      if (p === '/api/status') return json(200, { albums: L.albums.length + Object.keys(Keep.meta.albums || {}).length, done: this.st.done, found: this.st.found, gen: this.st.gen, scanning: this.st.scanning });
      if (p === '/api/settings') { if (m === 'PATCH' || m === 'POST') { Object.assign(L.settings, body()); this.save(); return json(200, { ok: true }); } return json(200, L.settings); }
      if (seg[2] === 'stream' && seg[3]) return blob(await this.file(decodeURIComponent(seg[3])), L.tracks[seg[3]]?.type || 'audio/mpeg');
      if (seg[2] === 'cover' && seg[3]) {
        const id = decodeURIComponent(seg[3]), thumb = u.searchParams.get('size') === 'thumb';
        const b = (thumb && (await LDB.get('blobs', 'm:' + id))) || (await LDB.get('blobs', 'c:' + id));
        return b ? blob(b, b.type || 'image/jpeg', true) : no('No cover', 404);
      }
      if (seg[2] === 'rate' && seg[3]) { const n = +body().rating || 0; if (n) L.ratings[seg[3]] = n; else delete L.ratings[seg[3]]; this.save(); return json(200, { ok: true }); }
      if (seg[2] === 'played' && seg[3]) { L.plays[seg[3]] = (L.plays[seg[3]] || 0) + 1; L.last_played[seg[3]] = Math.floor(Date.now() / 1000); this.save(); return json(200, { ok: true }); }
      if (seg[2] === 'skipped' && seg[3]) { L.skips[seg[3]] = (L.skips[seg[3]] || 0) + 1; this.save(); return json(200, { ok: true }); }
      if (p === '/api/plays/log') { L.log.push(body()); if (L.log.length > 20000) L.log.splice(0, L.log.length - 20000); this.save(); return json(200, { ok: true }); }
      if (p === '/api/plays/stats') return json(200, this.stats(u.searchParams.has('year') ? +u.searchParams.get('year') : new Date().getFullYear(), +u.searchParams.get('tz') || 0));
      if (p === '/api/playlists' && m === 'POST') { const b = body(), pl = { id: hid('pl:' + Date.now() + Math.random()), name: b.name || 'Playlist', tracks: b.tracks || [], created: Math.floor(Date.now() / 1000) }; L.playlists.push(pl); this.save(); return json(200, pl); }
      if (seg[2] === 'playlists' && seg[3]) {
        const i = L.playlists.findIndex((x) => x.id === seg[3]); if (i < 0) return no('No such playlist', 404);
        if (m === 'DELETE') { L.playlists.splice(i, 1); this.save(); return json(200, { ok: true }); }
        const b = body(); if (b.name != null) L.playlists[i].name = b.name; if (b.tracks) L.playlists[i].tracks = b.tracks; this.save(); return json(200, L.playlists[i]);
      }
      if (seg[2] === 'lyrics' && seg[3]) return json(200, await this.lyricsOf(decodeURIComponent(seg[3]), u.searchParams.get('refresh') === 'true'));
      if (p === '/api/rescan') { this.rescan(); return json(200, { ok: true }); }
      if (p === '/api/colors') return json(200, {});
      if (p === '/api/datadir') return json(200, { dir: 'This browser' });
      return no();
    } catch (e) { return json(e.status || 500, { error: e.message || String(e) }); }
  },
  /** A file, as a server would send it: the part asked for, so songs seek. */
  sendBlob(req, port, b, type, cache) {
    const n = b.size, m = /^bytes=(\d*)-(\d*)$/.exec(req.h?.range || '');
    const go = async (s, part, h) => {
      port.postMessage({ t: 'head', s, h: { 'content-type': type, 'content-length': String(part.size), 'accept-ranges': 'bytes', ...(cache ? { 'cache-control': 'max-age=86400' } : {}), ...h } });
      if (req.m !== 'HEAD') { const rd = part.stream().getReader(); for (;;) { const { done, value } = await rd.read(); if (done) break; const c = value.slice().buffer; port.postMessage({ t: 'data', b: c }, [c]); } }
      port.postMessage({ t: 'end' });
    };
    if (!m) return go(200, b, {});
    const a = m[1] === '' ? Math.max(0, n - +m[2]) : +m[1], z = m[1] === '' || m[2] === '' ? n - 1 : Math.min(+m[2], n - 1);
    if (a >= n) { port.postMessage({ t: 'head', s: 416, h: { 'content-range': `bytes */${n}` } }); port.postMessage({ t: 'end' }); return; }
    return go(206, b.slice(a, z + 1), { 'content-range': `bytes ${a}-${z}/${n}` });
  },
  /** Words for a song: in the file, else from LRCLIB (asked from this browser, kept here). */
  async lyricsOf(id, again) {
    const L = this.lib, t = L.tracks[id] || Keep.meta.tracks?.[id];
    if (!t) return { found: false };
    const had = L.lyrics[id];
    if (had && (had.found || !again) && (had.found || Date.now() / 1000 - had.checked < 7 * 86400)) return had;
    let out = { found: false, checked: Math.floor(Date.now() / 1000) };
    try {
      const q = new URLSearchParams({ artist_name: t.artist || '', track_name: t.title || '', album_name: t.album || '', duration: String(Math.round(t.duration || 0)) });
      let r = await fetch('https://lrclib.net/api/get?' + q, { headers: { accept: 'application/json' } });
      let d = r.ok ? await r.json() : null;
      if (!d || !(d.syncedLyrics || d.plainLyrics)) {
        r = await fetch('https://lrclib.net/api/search?' + new URLSearchParams({ artist_name: t.artist || '', track_name: t.title || '' }));
        const list = r.ok ? await r.json() : [];
        d = list.find((x) => x.syncedLyrics && Math.abs((x.duration || 0) - (t.duration || 0)) < 4) || list.find((x) => x.syncedLyrics || x.plainLyrics);
      }
      if (d && (d.syncedLyrics || d.plainLyrics)) out = { found: true, source: 'LRCLIB', synced: !!d.syncedLyrics, text: d.syncedLyrics || d.plainLyrics, embedded: false, checked: out.checked };
    } catch { return had || { found: false }; } // offline: ask again another time
    L.lyrics[id] = out; this.save();
    return out;
  },
  /** The Year card's numbers, from the plays logged here. */
  stats(year, tz) {
    const yOf = (x) => new Date((x.ts + tz * 60) * 1000).getUTCFullYear();
    const years = [...new Set(this.lib.log.map(yOf))].sort((a, b) => b - a);
    const log = year ? this.lib.log.filter((x) => yOf(x) === year) : this.lib.log;
    const add = (m, k, ms, extra) => { const o = m.get(k) || { ...extra, plays: 0, ms: 0 }; o.plays++; o.ms += ms || 0; m.set(k, o); };
    const songs = new Map(), artists = new Map(), albums = new Map(), months = Array(12).fill(0), hours = Array(24).fill(0), days = new Map();
    for (const x of log) {
      const d = new Date((x.ts + tz * 60) * 1000), day = Math.floor((x.ts + tz * 60) / 86400);
      add(songs, `${x.title}|${x.artist}`, x.ms, { title: x.title, artist: x.artist });
      add(artists, x.artist || '', x.ms, { artist: x.artist });
      add(albums, `${x.album}|${x.album_artist || x.artist}`, x.ms, { album: x.album, artist: x.album_artist || x.artist });
      months[d.getUTCMonth()] += x.ms || 0; hours[d.getUTCHours()]++; days.set(day, (days.get(day) || 0) + 1);
    }
    const top = (m) => [...m.values()].sort((a, b) => b.plays - a.plays || b.ms - a.ms).slice(0, 25).map(({ ms, ...o }) => ({ ...o, minutes: Math.floor(ms / 60000) }));
    const ds = [...days.keys()].sort((a, b) => a - b); let run = 0, best = 0, end = 0;
    ds.forEach((d, i) => { run = i && ds[i - 1] === d - 1 ? run + 1 : 1; if (run > best) { best = run; end = d; } });
    const busy = [...days.entries()].sort((a, b) => b[1] - a[1])[0];
    return { year, years, plays: log.length, minutes: Math.floor(log.reduce((n, x) => n + (x.ms || 0), 0) / 60000), days: days.size, songs: top(songs), artists: top(artists), albums: top(albums), streak: { days: best, until: end * 86400 }, busiest: busy ? { day: busy[0] * 86400, plays: busy[1] } : null, months: months.map((m) => Math.floor(m / 60000)), hours };
  },
};

Keep.load();
WebLink.init();
if (WEB) WebLink.banner();
