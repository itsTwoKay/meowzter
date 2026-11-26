//! Library model + scanner. Reads tags with lofty, groups tracks into albums,
//! and keeps a cache keyed by path+mtime so rescans of big libraries are fast.

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use walkdir::WalkDir;

pub const AUDIO_EXT: &[&str] = &[
    "mp3", "flac", "m4a", "mp4", "aac", "ogg", "oga", "opus", "wav", "aif", "aiff", "wv", "ape", "mpc",
];
const ART_NAMES: &[&str] = &["cover", "folder", "front", "album", "albumart", "albumartsmall"];
const ART_EXT: &[&str] = &["jpg", "jpeg", "png", "webp"];

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Track {
    pub id: String,
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: String,
    pub genre: String,
    pub composer: String,
    pub year: Option<u32>,
    pub track: Option<u32>,
    pub track_total: Option<u32>,
    pub disc: Option<u32>,
    pub disc_total: Option<u32>,
    pub duration: f64,
    pub bitrate: Option<u32>,
    pub sample_rate: Option<u32>,
    pub bit_depth: Option<u8>,
    pub channels: Option<u8>,
    pub format: String,
    pub size: u64,
    pub mtime: u64,
    pub added: u64,
    pub art: bool,
    pub lyrics: bool,
    #[serde(default)]
    pub album_id: String,
    /// (v29) on a drive that isn't plugged in: kept from the scan cache (not read again when the drive
    /// comes back), shown faded with a yellow edge
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub off: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "kind", content = "path")]
pub enum ArtRef {
    Embedded(String),
    File(String),
}

#[derive(Serialize, Clone, Debug)]
pub struct Album {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub year: Option<u32>,
    pub genre: String,
    pub tracks: Vec<String>,
    pub duration: f64,
    pub added: u64,
    pub folder: String,
    pub format: String,
    pub has_art: bool,
    /// Changes whenever the cover source changes, so the browser refetches.
    pub art_v: u64,
    /// (v29) every song of it is on a drive that isn't plugged in right now
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub off: bool,
    #[serde(skip)]
    pub art: Option<ArtRef>,
}

#[derive(Default)]
pub struct Library {
    pub tracks: HashMap<String, Track>,
    pub albums: Vec<Album>,
    pub album_index: HashMap<String, usize>,
}

pub fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Stable 64-bit FNV-1a hash rendered as hex — used for ids that persist across runs.
pub fn fnv(s: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

fn mtime_of(m: &std::fs::Metadata) -> u64 {
    m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0)
}

pub fn is_audio(p: &Path) -> bool {
    p.extension()
        .and_then(|e| e.to_str())
        .map(|e| AUDIO_EXT.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

pub struct ScanProgress {
    pub found: AtomicUsize,
    pub done: AtomicUsize,
}

/* Folders being downloaded into: kept out of the library until every song of them is in (or you say to keep
   what came), so an album never shows up with songs missing. */
static HELD: std::sync::OnceLock<std::sync::Mutex<Vec<PathBuf>>> = std::sync::OnceLock::new();
fn held() -> &'static std::sync::Mutex<Vec<PathBuf>> {
    HELD.get_or_init(Default::default)
}
/// Set the folders held back; returns how many were let go since last time (they need a rescan).
pub fn set_held(now: Vec<PathBuf>) -> usize {
    let mut h = held().lock().unwrap_or_else(|e| e.into_inner());
    let freed = h.iter().filter(|p| !now.contains(p)).count();
    *h = now;
    freed
}
pub fn is_held(p: &Path) -> bool {
    held().lock().map(|h| h.iter().any(|d| p.starts_with(d))).unwrap_or(false)
}

/// Walk roots and (re)read only the files whose mtime/size changed.
pub fn scan(roots: &[String], cache: &HashMap<String, Track>, prog: &ScanProgress) -> Vec<Track> {
    let mut files: Vec<(PathBuf, u64, u64, u64)> = Vec::new();
    // (v29) a music folder whose drive isn't plugged in (an SD card, a USB drive): nothing to walk, so
    // its songs stay as the cache has them, marked offline. Before, they dropped out of the library and
    // every one of them was read again when the drive came back.
    let gone: Vec<&String> = roots.iter().filter(|r| !Path::new(r.as_str()).is_dir()).collect();
    let under = |p: &str, r: &str| p.len() > r.len() && p.starts_with(r) && matches!(p.as_bytes()[r.trim_end_matches(['/', '\\']).len()], b'/' | b'\\');
    let kept: Vec<Track> = if gone.is_empty() {
        vec![]
    } else {
        cache.values().filter(|t| gone.iter().any(|r| under(&t.path, r))).map(|t| Track { off: true, ..t.clone() }).collect()
    };
    for root in roots.iter().filter(|r| !gone.contains(r)) {
        for e in WalkDir::new(root).follow_links(true).into_iter().filter_map(|e| e.ok()) {
            if !e.file_type().is_file() || !is_audio(e.path()) || is_held(e.path()) {
                continue;
            }
            if let Ok(m) = e.metadata() {
                let created = m
                    .created()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_secs())
                    .unwrap_or_else(|| mtime_of(&m));
                files.push((e.path().to_path_buf(), mtime_of(&m), m.len(), created));
                prog.found.fetch_add(1, Ordering::Relaxed);
            }
        }
    }
    files
        .par_iter()
        .map(|(p, mtime, size, created)| {
            let key = p.to_string_lossy().to_string();
            let t = match cache.get(&fnv(&key)) {
                Some(t) if t.mtime == *mtime && t.size == *size => t.clone(),
                Some(old) => {
                    let mut t = crate::tags::read_track(p);
                    t.added = old.added;
                    t.mtime = *mtime;
                    t.size = *size;
                    t
                }
                None => {
                    let mut t = crate::tags::read_track(p);
                    t.added = (*created).min(now_secs());
                    t.mtime = *mtime;
                    t.size = *size;
                    t
                }
            };
            prog.done.fetch_add(1, Ordering::Relaxed);
            Track { off: false, ..t } // its drive is here
        })
        .collect::<Vec<Track>>()
        .into_iter()
        .chain(kept)
        .collect()
}

fn folder_art(dir: &Path) -> Option<PathBuf> {
    let rd = std::fs::read_dir(dir).ok()?;
    let mut images: Vec<PathBuf> = rd
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| {
            p.extension()
                .and_then(|e| e.to_str())
                .map(|e| ART_EXT.contains(&e.to_ascii_lowercase().as_str()))
                .unwrap_or(false)
        })
        .collect();
    images.sort();
    for name in ART_NAMES {
        if let Some(p) = images.iter().find(|p| {
            p.file_stem().and_then(|s| s.to_str()).map(|s| s.eq_ignore_ascii_case(name)).unwrap_or(false)
        }) {
            return Some(p.clone());
        }
    }
    images.into_iter().next()
}

impl Library {
    pub fn from_tracks(tracks: Vec<Track>) -> Library {
        let mut lib = Library::default();
        for t in tracks {
            lib.tracks.insert(t.id.clone(), t);
        }
        lib.rebuild_albums();
        lib
    }

    pub fn rebuild_albums(&mut self) {
        let mut groups: HashMap<String, Vec<String>> = HashMap::new();
        for t in self.tracks.values() {
            let dir = Path::new(&t.path).parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
            let key = if t.album.trim().is_empty() {
                format!("folder:{}", dir.to_lowercase())
            } else if !t.album_artist.trim().is_empty() {
                format!("{}|{}", t.album_artist.trim().to_lowercase(), t.album.trim().to_lowercase())
            } else {
                // No album artist: keep compilations together by grouping per folder.
                format!("{}|{}", t.album.trim().to_lowercase(), dir.to_lowercase())
            };
            groups.entry(key).or_default().push(t.id.clone());
        }

        let mut albums: Vec<Album> = groups
            .into_iter()
            .map(|(key, mut ids)| {
                ids.sort_by(|a, b| {
                    let (ta, tb) = (&self.tracks[a], &self.tracks[b]);
                    (ta.disc.unwrap_or(1), ta.track.unwrap_or(9999), &ta.path).cmp(&(
                        tb.disc.unwrap_or(1),
                        tb.track.unwrap_or(9999),
                        &tb.path,
                    ))
                });
                let ts: Vec<&Track> = ids.iter().map(|i| &self.tracks[i]).collect();
                let first = ts[0];
                let folder = Path::new(&first.path).parent().map(|p| p.to_path_buf()).unwrap_or_default();
                let title = if first.album.trim().is_empty() {
                    folder.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or("Unknown Album".into())
                } else {
                    first.album.trim().to_string()
                };
                let aa = ts.iter().find(|t| !t.album_artist.trim().is_empty()).map(|t| t.album_artist.trim().to_string());
                let artist = aa.unwrap_or_else(|| {
                    let a0 = first.artist.trim();
                    if ts.iter().all(|t| t.artist.trim() == a0) {
                        if a0.is_empty() { "Unknown Artist".into() } else { a0.to_string() }
                    } else {
                        "Various Artists".into()
                    }
                });
                let genre = most_common(ts.iter().map(|t| t.genre.trim()).filter(|g| !g.is_empty()));
                let format = most_common(ts.iter().map(|t| t.format.as_str()));
                let year = ts.iter().filter_map(|t| t.year).min();
                let (art, art_v) = if let Some(t) = ts.iter().find(|t| t.art) {
                    (Some(ArtRef::Embedded(t.path.clone())), t.mtime)
                } else if let Some(p) = folder_art(&folder) {
                    let v = std::fs::metadata(&p).map(|m| mtime_of(&m)).unwrap_or(0);
                    (Some(ArtRef::File(p.to_string_lossy().to_string())), v)
                } else {
                    (None, 0)
                };
                Album {
                    id: fnv(&key),
                    title,
                    artist,
                    year,
                    genre,
                    duration: ts.iter().map(|t| t.duration).sum(),
                    added: ts.iter().map(|t| t.added).max().unwrap_or(0),
                    folder: folder.to_string_lossy().to_string(),
                    format,
                    has_art: art.is_some(),
                    art_v,
                    art,
                    off: !ts.is_empty() && ts.iter().all(|t| t.off),
                    tracks: ids,
                }
            })
            .collect();
        albums.sort_by(|a, b| (a.artist.to_lowercase(), a.year, a.title.to_lowercase()).cmp(&(b.artist.to_lowercase(), b.year, b.title.to_lowercase())));
        self.album_index.clear();
        for (i, a) in albums.iter().enumerate() {
            self.album_index.insert(a.id.clone(), i);
            for tid in &a.tracks {
                if let Some(t) = self.tracks.get_mut(tid) {
                    t.album_id = a.id.clone();
                }
            }
        }
        self.albums = albums;
    }

    pub fn album(&self, id: &str) -> Option<&Album> {
        self.album_index.get(id).map(|i| &self.albums[*i])
    }
}

fn most_common<'a>(it: impl Iterator<Item = &'a str>) -> String {
    let mut m: HashMap<&str, usize> = HashMap::new();
    for s in it {
        *m.entry(s).or_default() += 1;
    }
    m.into_iter().max_by_key(|(_, c)| *c).map(|(s, _)| s.to_string()).unwrap_or_default()
}
