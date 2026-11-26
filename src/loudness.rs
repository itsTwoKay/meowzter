//! How loud each song is, for evening out the volume between songs and albums.
//!
//! A song's ReplayGain tag is used when it has one; otherwise the song is measured once (EBU R128
//! integrated loudness: K-weighted, 400 ms blocks, gated) in a background thread and remembered in
//! `loudness.json`. Gains aim at −18 LUFS, ReplayGain 2's reference level. An album's loudness is its
//! songs' loudness taken together, so a quiet interlude stays quieter than the songs around it.

use lofty::prelude::*;
use parking_lot::{Condvar, Mutex};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

pub const TARGET: f64 = -18.0;

#[derive(Serialize, Deserialize, Clone, Copy)]
pub struct Measured {
    pub mtime: u64,
    pub size: u64,
    /// integrated loudness (LUFS); None when the file couldn't be read
    pub lufs: Option<f64>,
    /// the album gain its tags carry (dB), if any
    #[serde(default)]
    pub album_rg: Option<f64>,
    /// how long the song is (s), to weigh it in its album
    #[serde(default)]
    pub secs: f64,
}

struct State {
    dir: PathBuf,
    known: HashMap<String, Measured>,
    queue: VecDeque<(String, PathBuf, u64, u64)>,
    dirty: bool,
}
static ST: OnceLock<(Mutex<State>, Condvar)> = OnceLock::new();

fn st() -> &'static (Mutex<State>, Condvar) {
    ST.get().expect("loudness::init first")
}

/// Load what's been measured before and start the worker.
pub fn init(dir: &Path) {
    let known = std::fs::read(dir.join("loudness.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    if ST.set((Mutex::new(State { dir: dir.to_path_buf(), known, queue: VecDeque::new(), dirty: false }), Condvar::new())).is_err() {
        return;
    }
    let _ = std::thread::Builder::new().name("loudness".into()).spawn(worker);
}

fn worker() {
    let (m, cv) = st();
    let mut since_save = std::time::Instant::now();
    loop {
        let job = {
            let mut s = m.lock();
            while s.queue.is_empty() {
                if s.dirty {
                    save(&mut s);
                }
                cv.wait(&mut s);
            }
            s.queue.pop_front()
        };
        let Some((id, path, mtime, size)) = job else { continue };
        if m.lock().known.get(&id).is_some_and(|k| k.mtime == mtime && k.size == size) {
            continue;
        }
        let r = measure(&path);
        let mut s = m.lock();
        s.known.insert(id, Measured { mtime, size, lufs: r.0, album_rg: r.1, secs: r.2 });
        s.dirty = true;
        if since_save.elapsed().as_secs() > 20 {
            save(&mut s);
            since_save = std::time::Instant::now();
        }
    }
}
fn save(s: &mut State) {
    let p = s.dir.join("loudness.json");
    let tmp = p.with_extension("json.tmp");
    if std::fs::write(&tmp, serde_json::to_vec(&s.known).unwrap_or_default()).is_ok() {
        let _ = std::fs::rename(&tmp, &p);
    }
    s.dirty = false;
}

/// What's known about these songs ((id, path, mtime, size) each); the rest are queued for measuring —
/// at the front of the queue when `urgent` (the album that's playing).
pub fn lookup(songs: &[(String, String, u64, u64)], urgent: bool) -> HashMap<String, Measured> {
    let (m, cv) = st();
    let mut s = m.lock();
    let mut out = HashMap::new();
    let mut add = vec![];
    for (id, path, mtime, size) in songs {
        match s.known.get(id) {
            Some(k) if k.mtime == *mtime && k.size == *size => {
                out.insert(id.clone(), *k);
            }
            _ => {
                if !s.queue.iter().any(|q| &q.0 == id) {
                    add.push((id.clone(), PathBuf::from(path), *mtime, *size));
                }
            }
        }
    }
    if !add.is_empty() {
        if urgent {
            for j in add.into_iter().rev() {
                s.queue.push_front(j);
            }
        } else {
            s.queue.extend(add);
        }
        cv.notify_one();
    }
    out
}

/// "−6.53 dB" → −6.53
fn parse_db(s: &str) -> Option<f64> {
    s.trim().trim_end_matches(|c: char| c.is_alphabetic() || c.is_whitespace()).trim().replace('−', "-").replace('+', "").parse().ok()
}

/// (loudness, the album gain from its tags, length in seconds)
fn measure(path: &Path) -> (Option<f64>, Option<f64>, f64) {
    // tags first: a ReplayGain track gain says it all
    let mut album_rg = None;
    let mut secs = 0.0;
    if let Ok(tf) = lofty::read_from_path(path) {
        secs = tf.properties().duration().as_secs_f64();
        if let Some(tag) = tf.primary_tag().or_else(|| tf.first_tag()) {
            album_rg = tag.get_string(ItemKey::ReplayGainAlbumGain).and_then(parse_db);
            if let Some(g) = tag.get_string(ItemKey::ReplayGainTrackGain).and_then(parse_db) {
                return (Some(TARGET - g), album_rg, secs);
            }
        }
    }
    (integrated(path).ok().flatten(), album_rg, secs)
}

/// One biquad, direct form I.
#[derive(Clone, Copy, Default)]
struct Bq {
    b: [f64; 3],
    a: [f64; 2],
    x: [f64; 2],
    y: [f64; 2],
}
impl Bq {
    fn run(&mut self, x: f64) -> f64 {
        let y = self.b[0] * x + self.b[1] * self.x[0] + self.b[2] * self.x[1] - self.a[0] * self.y[0] - self.a[1] * self.y[1];
        self.x = [x, self.x[0]];
        self.y = [y, self.y[0]];
        y
    }
}
/// The two K-weighting filters (a high shelf for the head, a high pass) at any sample rate.
fn k_weighting(fs: f64) -> (Bq, Bq) {
    let (f0, g, q) = (1681.974450955533, 3.999843853973347, 0.7071752369554196);
    let k = (std::f64::consts::PI * f0 / fs).tan();
    let vh = 10f64.powf(g / 20.0);
    let vb = vh.powf(0.4996667741545416);
    let a0 = 1.0 + k / q + k * k;
    let shelf = Bq { b: [(vh + vb * k / q + k * k) / a0, 2.0 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0], a: [2.0 * (k * k - 1.0) / a0, (1.0 - k / q + k * k) / a0], ..Default::default() };
    let (f0, q) = (38.13547087602444, 0.5003270373238773);
    let k = (std::f64::consts::PI * f0 / fs).tan();
    let d = 1.0 + k / q + k * k;
    let hp = Bq { b: [1.0, -2.0, 1.0], a: [2.0 * (k * k - 1.0) / d, (1.0 - k / q + k * k) / d], ..Default::default() };
    (shelf, hp)
}

/// Integrated loudness of a file (EBU R128 / ITU-R BS.1770), first two channels.
fn integrated(path: &Path) -> anyhow::Result<Option<f64>> {
    let file = std::fs::File::open(path)?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(e) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(e);
    }
    let probed = symphonia::default::get_probe().format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default())?;
    let mut format = probed.format;
    let track = format.default_track().ok_or_else(|| anyhow::anyhow!("no audio"))?.clone();
    let mut dec = symphonia::default::get_codecs().make(&track.codec_params, &DecoderOptions::default())?;
    let fs = track.codec_params.sample_rate.unwrap_or(44_100) as f64;
    let (s0, h0) = k_weighting(fs);
    let mut filt = [(s0, h0), (s0, h0)];
    // 100 ms sub-blocks of summed squares; 400 ms blocks are four in a row
    let step = (fs / 10.0).round() as usize;
    let mut subs: Vec<f64> = vec![];
    let (mut acc, mut n) = (0.0f64, 0usize);
    let mut buf: Option<SampleBuffer<f32>> = None;
    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(symphonia::core::errors::Error::IoError(_)) => break,
            Err(symphonia::core::errors::Error::ResetRequired) => break,
            Err(e) => return Err(e.into()),
        };
        if packet.track_id() != track.id {
            continue;
        }
        let decoded = match dec.decode(&packet) {
            Ok(d) => d,
            Err(symphonia::core::errors::Error::DecodeError(_)) => continue,
            Err(e) => return Err(e.into()),
        };
        let spec = *decoded.spec();
        let ch = spec.channels.count().max(1);
        let b = buf.get_or_insert_with(|| SampleBuffer::new(decoded.capacity() as u64, spec));
        if b.capacity() < decoded.capacity() * ch {
            *b = SampleBuffer::new(decoded.capacity() as u64, spec);
        }
        b.copy_interleaved_ref(decoded);
        for frame in b.samples().chunks(ch) {
            let mut e = 0.0;
            for (c, f) in filt.iter_mut().enumerate().take(ch.min(2)) {
                let y = f.1.run(f.0.run(frame[c] as f64));
                e += y * y;
            }
            if ch == 1 {
                e *= 2.0; // a mono file plays from both speakers
            }
            acc += e;
            n += 1;
            if n == step {
                subs.push(acc / step as f64);
                acc = 0.0;
                n = 0;
            }
        }
    }
    if subs.len() < 4 {
        return Ok(None);
    }
    let blocks: Vec<f64> = subs.windows(4).map(|w| w.iter().sum::<f64>() / 4.0).collect();
    let lufs = |z: f64| -0.691 + 10.0 * z.log10();
    let abs: Vec<f64> = blocks.iter().copied().filter(|z| *z > 0.0 && lufs(*z) > -70.0).collect();
    if abs.is_empty() {
        return Ok(None);
    }
    let rel = lufs(abs.iter().sum::<f64>() / abs.len() as f64) - 10.0;
    let gated: Vec<f64> = abs.into_iter().filter(|z| lufs(*z) > rel).collect();
    if gated.is_empty() {
        return Ok(None);
    }
    Ok(Some(lufs(gated.iter().sum::<f64>() / gated.len() as f64)))
}

/// Several songs' loudness together, weighted by length.
pub fn combined(parts: &[(f64, f64)]) -> Option<f64> {
    let total: f64 = parts.iter().map(|(_, s)| s.max(1.0)).sum();
    if parts.is_empty() || total <= 0.0 {
        return None;
    }
    let e: f64 = parts.iter().map(|(l, s)| 10f64.powf(l / 10.0) * s.max(1.0)).sum::<f64>() / total;
    Some(10.0 * e.log10())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filters_and_parsing() {
        assert_eq!(parse_db("-6.53 dB"), Some(-6.53));
        assert_eq!(parse_db("+1.20 dB"), Some(1.2));
        // a 1 kHz tone is barely touched by K-weighting (+0.69 dB, cancelled by the −0.691 offset)
        let (mut s, mut h) = k_weighting(48_000.0);
        let mut e = 0.0;
        let n = 48_000;
        for i in 0..n {
            let x = (2.0 * std::f64::consts::PI * 1000.0 * i as f64 / 48_000.0).sin() * 0.5;
            let y = h.run(s.run(x));
            if i > 4800 {
                e += y * y;
            }
        }
        let l = -0.691 + 10.0 * (e / (n - 4801) as f64).log10();
        // a 0.5-amplitude sine in one channel: mean square 0.125 → −9.03 dB, about −9 LUFS
        assert!((l - -9.03).abs() < 0.3, "{l}");
        let c = combined(&[(-10.0, 100.0), (-20.0, 100.0)]).unwrap();
        assert!(c > -13.0 && c < -12.0);
    }
}
