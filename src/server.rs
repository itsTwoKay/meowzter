//! Meowzter's local server: library scanning, streaming, tags, lookups, settings — and the embedded UI.
//! Both front ends use it: `cdshelf` (opens in your browser) and `cdshelf-desktop` (its own window).

use crate::{colors, library, lookup, online, store, tags};

use axum::{
    body::Body,
    extract::{Path as AxPath, Query, Request, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post, put},
    Json, Router,
};
use base64::Engine;
use library::{ArtRef, Library, ScanProgress, Track};
use parking_lot::{Mutex, RwLock};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use store::{Playlist, Store};
use tags::TagEdit;
use tower::ServiceExt;
use tower_http::services::ServeFile;

struct App {
    jobs: Arc<Jobs>,
    lib: RwLock<Library>,
    store: Mutex<Store>,
    scanning: AtomicBool,
    progress: ScanProgress,
    web_dir: Option<PathBuf>,
}
type S = State<Arc<App>>;

#[path = "loudness.rs"]
mod loudness;
#[path = "remote.rs"]
mod remote;
#[path = "identify.rs"]
mod identify;
#[path = "update.rs"]
mod update;
#[path = "buddies.rs"]
mod buddies;
#[path = "hub.rs"]
mod hub;
#[path = "hubsetup.rs"]
mod hubsetup;
#[path = "weblink.rs"]
mod weblink;
#[path = "homeserver.rs"]
pub mod homeserver;

#[derive(Deserialize, Default)]
struct LoudQ {
    #[serde(default)]
    urgent: Option<u8>,
}
/// How much to turn each of an album's songs up or down (dB), by song and for the album as a whole.
/// Songs not measured yet are measured in the background; `done` says whether all of them are in.
async fn loudness_album(State(app): S, AxPath(id): AxPath<String>, Query(q): Query<LoudQ>) -> Response {
    let songs: Vec<(String, String, u64, u64)> = {
        let lib = app.lib.read();
        let Some(a) = lib.album(&id) else { return StatusCode::NOT_FOUND.into_response() };
        a.tracks.iter().filter_map(|t| lib.tracks.get(t)).map(|t| (t.id.clone(), t.path.clone(), t.mtime, t.size)).collect()
    };
    let known = loudness::lookup(&songs, q.urgent.is_some());
    let mut tracks = serde_json::Map::new();
    let mut parts = vec![];
    let mut rgs = vec![];
    for (sid, ..) in &songs {
        if let Some(m) = known.get(sid) {
            if let Some(l) = m.lufs {
                tracks.insert(sid.clone(), json!(((loudness::TARGET - l) * 100.0).round() / 100.0));
                parts.push((l, m.secs));
            }
            rgs.push(m.album_rg);
        }
    }
    let done = known.len() == songs.len();
    // the album's own ReplayGain, when every song carries the same one; else worked out from the songs
    let album = match rgs.first() {
        Some(Some(g)) if done && rgs.iter().all(|x| x.is_some_and(|y| (y - g).abs() < 0.05)) => Some(*g),
        _ => loudness::combined(&parts).map(|l| loudness::TARGET - l),
    }
    .map(|g| (g * 100.0).round() / 100.0);
    Json(json!({ "tracks": tracks, "album": album, "done": done })).into_response()
}

fn err(code: StatusCode, msg: impl ToString) -> Response {
    (code, Json(json!({ "error": msg.to_string() }))).into_response()
}

// ---------- settings (kept in the data folder, not the browser) + backup / restore ----------

async fn settings_get(State(app): S) -> Json<Value> {
    Json(app.store.lock().settings.clone())
}
async fn settings_put(State(app): S, Json(v): Json<Value>) -> Response {
    if !v.is_object() {
        return err(StatusCode::BAD_REQUEST, "settings must be an object");
    }
    let mut st = app.store.lock();
    st.settings = v;
    st.save_settings();
    Json(json!({ "ok": true })).into_response()
}
/// Change just some settings (each window sends only what it changed, so two windows never undo each
/// other's changes). A null value removes the key.
async fn settings_patch(State(app): S, Json(v): Json<Value>) -> Response {
    let Some(changes) = v.as_object() else { return err(StatusCode::BAD_REQUEST, "settings must be an object") };
    let mut st = app.store.lock();
    if !st.settings.is_object() {
        st.settings = json!({});
    }
    if let Some(cur) = st.settings.as_object_mut() {
        for (k, val) in changes {
            if val.is_null() { cur.remove(k); } else { cur.insert(k.clone(), val.clone()); }
        }
    }
    st.save_settings();
    Json(json!({ "ok": true })).into_response()
}
/// Everything that's yours in one file: app settings, folders, ratings, plays, skips, playlists.
async fn backup_export(State(app): S) -> Response {
    let st = app.store.lock();
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let body = json!({
        "app": "Meowzter",
        "kind": "backup",
        "version": 1,
        "exported": stamp,
        "settings": st.settings,
        "user": st.user,
    });
    let bytes = serde_json::to_vec_pretty(&body).unwrap_or_default();
    (
        [
            (header::CONTENT_TYPE, "application/json".to_string()),
            (header::CONTENT_DISPOSITION, format!("attachment; filename=\"meowzter-backup-{stamp}.json\"")),
        ],
        bytes,
    )
        .into_response()
}
async fn backup_import(State(app): S, Json(v): Json<Value>) -> Response {
    if !matches!(v.get("app").and_then(|a| a.as_str()), Some("Meowzter") | Some("CD Shelf")) {
        return err(StatusCode::BAD_REQUEST, "That isn't a Meowzter backup file.");
    }
    let user: Option<store::UserData> = v.get("user").and_then(|u| serde_json::from_value(u.clone()).ok());
    let roots_changed;
    {
        let mut st = app.store.lock();
        if let Some(s) = v.get("settings").filter(|s| s.is_object()) {
            st.settings = s.clone();
            st.save_settings();
        }
        match user {
            Some(u) => {
                roots_changed = u.roots != st.user.roots;
                st.user = u;
                st.save();
            }
            None => roots_changed = false,
        }
    }
    if roots_changed {
        start_scan(app.clone());
    }
    Json(json!({ "ok": true, "rescan": roots_changed })).into_response()
}
async fn datadir_info(State(app): S) -> Json<Value> {
    Json(json!({ "path": app.store.lock().dir.to_string_lossy() }))
}
async fn datadir_open(State(app): S) -> Json<Value> {
    let dir = app.store.lock().dir.clone();
    let _ = open::that_detached(dir);
    Json(json!({ "ok": true }))
}

// ---------- static web assets (embedded; CDSHELF_WEB_DIR overrides for live editing) ----------

const INDEX: &str = include_str!("../web/index.html");
const CSS: &str = include_str!("../web/app.css");
/// The app's script, kept as several files in web/js/ (read in name order) and served as one module.
const JS: &str = concat!(
    include_str!("../web/js/00-web.js"),
    include_str!("../web/js/00b-local.js"),
    include_str!("../web/js/01-core.js"),
    include_str!("../web/js/02-stage.js"),
    include_str!("../web/js/03-lyrics.js"),
    include_str!("../web/js/04-player.js"),
    include_str!("../web/js/04a-library-tools.js"),
    include_str!("../web/js/05-queue.js"),
    include_str!("../web/js/06-menus.js"),
    include_str!("../web/js/07-tags.js"),
    include_str!("../web/js/08-soulseek.js"),
    include_str!("../web/js/09-imports.js"),
    include_str!("../web/js/10-search.js"),
    include_str!("../web/js/11-downloads.js"),
    include_str!("../web/js/12-streaming.js"),
    include_str!("../web/js/13-friends.js"),
    include_str!("../web/js/14-social.js"),
    include_str!("../web/js/15-pages.js"),
    include_str!("../web/js/16-settings.js"),
    include_str!("../web/js/17-keyboard.js"),
    include_str!("../web/js/18-windows.js"),
    include_str!("../web/js/19-boot.js")
);

/// Extra embedded web files, served at "/<name>". The vendored three.js is MIT-licensed (see web/vendor/THREE-LICENSE.txt).
const FILES: &[(&str, &str, &str)] = &[
    ("case3d.js", include_str!("../web/case3d.js"), "text/javascript; charset=utf-8"),
    ("thumbworker.js", include_str!("../web/thumbworker.js"), "text/javascript; charset=utf-8"),
    ("vendor/three.module.min.js", include_str!("../web/vendor/three.module.min.js"), "text/javascript; charset=utf-8"),
    ("vendor/three.core.min.js", include_str!("../web/vendor/three.core.min.js"), "text/javascript; charset=utf-8"),
    ("vendor/RoomEnvironment.js", include_str!("../web/vendor/RoomEnvironment.js"), "text/javascript; charset=utf-8"),
    ("vendor/RoundedBoxGeometry.js", include_str!("../web/vendor/RoundedBoxGeometry.js"), "text/javascript; charset=utf-8"),
    ("vendor/THREE-LICENSE.txt", include_str!("../web/vendor/THREE-LICENSE.txt"), "text/plain; charset=utf-8"),
    ("fonts/INTER-LICENSE.txt", include_str!("../web/fonts/INTER-LICENSE.txt"), "text/plain; charset=utf-8"),
];

/// Inter (SIL Open Font License, see web/fonts/INTER-LICENSE.txt), so the app looks the same on every computer.
const FONTS: &[(&str, &[u8])] = &[
    ("fonts/inter-latin.woff2", include_bytes!("../web/fonts/inter-latin.woff2")),
    ("fonts/inter-latin-ext.woff2", include_bytes!("../web/fonts/inter-latin-ext.woff2")),
    ("fonts/inter-cyrillic.woff2", include_bytes!("../web/fonts/inter-cyrillic.woff2")),
    ("fonts/inter-cyrillic-ext.woff2", include_bytes!("../web/fonts/inter-cyrillic-ext.woff2")),
    ("fonts/inter-greek.woff2", include_bytes!("../web/fonts/inter-greek.woff2")),
    ("fonts/inter-greek-ext.woff2", include_bytes!("../web/fonts/inter-greek-ext.woff2")),
    ("fonts/inter-vietnamese.woff2", include_bytes!("../web/fonts/inter-vietnamese.woff2")),
];

async fn web_file(State(app): S, AxPath(name): AxPath<String>, headers: axum::http::HeaderMap) -> Response {
    if let Some((_, body)) = FONTS.iter().find(|(n, _)| *n == name) {
        return ([(header::CONTENT_TYPE, "font/woff2"), (header::CACHE_CONTROL, "public, max-age=31536000, immutable")], *body).into_response();
    }
    match FILES.iter().find(|(n, _, _)| *n == name) {
        Some((n, body, mime)) => asset(&app, n, body, mime, &headers),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

/// Serve a web file with an ETag. The browser revalidates (cheap 304) instead of downloading again,
/// and — because the response is cacheable — keeps its compiled JavaScript between launches, so
/// three.js and the app aren't re-parsed every start.
fn asset(app: &App, name: &str, embedded: &'static str, mime: &str, headers: &axum::http::HeaderMap) -> Response {
    let live = app.web_dir.as_ref().and_then(|d| {
        if name == "app.js" {
            // working on the app: the parts as they are on disk now, joined
            let mut parts: Vec<_> = std::fs::read_dir(d.join("js")).ok()?.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "js")).collect();
            parts.sort();
            Some(parts.iter().filter_map(|p| std::fs::read_to_string(p).ok()).collect::<String>())
        } else {
            std::fs::read_to_string(d.join(name)).ok()
        }
    });
    let body: std::borrow::Cow<'static, str> = match live { Some(b) => b.into(), None => embedded.into() };
    let mut h: u64 = 0xcbf29ce484222325;
    for b in body.as_bytes() {
        h = (h ^ *b as u64).wrapping_mul(0x100000001b3);
    }
    let etag = format!("\"{h:016x}\"");
    if headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()) == Some(etag.as_str()) {
        return (StatusCode::NOT_MODIFIED, [(header::ETAG, etag)]).into_response();
    }
    ([(header::CONTENT_TYPE, mime.to_string()), (header::CACHE_CONTROL, "no-cache".to_string()), (header::ETAG, etag)], body.into_owned()).into_response()
}

// ---------- scanning ----------

/// Goes up after every scan, so the window can tell the library changed (a scan it didn't ask for).
static LIB_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/* Watching the music folders: anything added, removed or renamed in them (a download finishing, files
   copied in from elsewhere) brings a rescan a few seconds after things go quiet — only changed files
   are read again, so it's quick. */
fn watch_folders(app: Arc<App>, rt: tokio::runtime::Handle) {
    use notify::{RecursiveMode, Watcher};
    std::thread::Builder::new()
        .name("watch".into())
        .spawn(move || {
            let last = Arc::new(Mutex::new(None::<std::time::Instant>));
            let mut watched: Vec<String> = vec![];
            // (v29) which music folders are there right now: a drive plugged in or pulled out shows
            // here (it sends no file events), and the folders are watched again when it comes back
            let mut here: Vec<bool> = vec![];
            #[allow(unused_assignments)]
            let mut w: Option<notify::RecommendedWatcher> = None;
            loop {
                let roots = app.store.lock().user.roots.clone();
                let now_here: Vec<bool> = roots.iter().map(|r| Path::new(r).is_dir()).collect();
                let drive_changed = roots == watched && now_here != here;
                if drive_changed {
                    *last.lock() = Some(std::time::Instant::now() - std::time::Duration::from_secs(5));
                }
                here = now_here;
                if roots != watched || drive_changed {
                    let l2 = last.clone();
                    w = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
                        let Ok(e) = res else { return };
                        if matches!(e.kind, notify::EventKind::Access(_)) {
                            return;
                        }
                        let audio = e.paths.iter().any(|p| {
                            let s = p.to_string_lossy().to_lowercase();
                            p.extension().is_none() || [".mp3", ".flac", ".m4a", ".ogg", ".opus", ".wav", ".aac", ".alac", ".wma", ".aiff", ".ape", ".wv", ".jpg", ".png"].iter().any(|x| s.ends_with(x))
                        });
                        if audio {
                            *l2.lock() = Some(std::time::Instant::now());
                        }
                    })
                    .ok();
                    if let Some(w) = w.as_mut() {
                        for r in &roots {
                            let _ = w.watch(Path::new(r), RecursiveMode::Recursive);
                        }
                    }
                    watched = roots;
                }
                std::thread::sleep(std::time::Duration::from_secs(2));
                let due = last.lock().is_some_and(|t| t.elapsed() > std::time::Duration::from_secs(4));
                if due && !app.scanning.load(Ordering::SeqCst) {
                    *last.lock() = None;
                    let _g = rt.enter();
                    start_scan(app.clone());
                }
            }
        })
        .ok();
}

fn start_scan(app: Arc<App>) {
    if app.scanning.swap(true, Ordering::SeqCst) {
        return;
    }
    app.progress.found.store(0, Ordering::Relaxed);
    app.progress.done.store(0, Ordering::Relaxed);
    tokio::task::spawn_blocking(move || {
        let roots = app.store.lock().user.roots.clone();
        let cache: HashMap<String, Track> = app.lib.read().tracks.clone();
        let t0 = std::time::Instant::now();
        let tracks = library::scan(&roots, &cache, &app.progress);
        let lib = Library::from_tracks(tracks);
        println!("  scanned {} tracks / {} albums in {:.1?}", lib.tracks.len(), lib.albums.len(), t0.elapsed());
        app.store.lock().save_cache(&lib.tracks.values().collect::<Vec<_>>());
        *app.lib.write() = lib;
        app.scanning.store(false, Ordering::SeqCst);
        LIB_GEN.fetch_add(1, Ordering::SeqCst);
        warm_thumbs(app);
    });
}

async fn status(State(app): S) -> Json<Value> {
    Json(json!({
        "scanning": app.scanning.load(Ordering::Relaxed),
        "found": app.progress.found.load(Ordering::Relaxed),
        "done": app.progress.done.load(Ordering::Relaxed),
        "albums": app.lib.read().albums.len(),
        "gen": LIB_GEN.load(Ordering::Relaxed),
    }))
}

#[derive(Deserialize)]
struct RootsReq {
    roots: Vec<String>,
}
async fn set_roots(State(app): S, Json(r): Json<RootsReq>) -> Response {
    let mut roots = vec![];
    // (v29) a folder already in the list whose drive is out right now can stay in it
    let had = app.store.lock().user.roots.clone();
    for p in r.roots.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if !Path::new(p).is_dir() && !had.iter().any(|h| h == p) {
            return err(StatusCode::BAD_REQUEST, format!("Folder not found: {p}"));
        }
        roots.push(p.to_string());
    }
    {
        let mut st = app.store.lock();
        st.user.roots = roots.clone();
        st.save();
    }
    online::engine::set_roots(roots);
    start_scan(app.clone());
    Json(json!({"ok": true})).into_response()
}
async fn rescan(State(app): S) -> Json<Value> {
    start_scan(app.clone());
    Json(json!({"ok": true}))
}

/// The whole library in one response. Written straight from the in-memory data into the response
/// bytes (no intermediate copy of every album and track), on a blocking thread.
async fn library_json(State(app): S) -> Response {
    let res = tokio::task::spawn_blocking(move || -> serde_json::Result<Vec<u8>> {
        let thumbs = thumb_keys(&app.store.lock().dir);
        let lib = app.lib.read();
        let st = app.store.lock();
        let mut out = Vec::with_capacity(lib.tracks.len() * 640 + 4096);
        let field = |out: &mut Vec<u8>, name: &str, first: bool| {
            out.extend_from_slice(if first { b"{\"" } else { b",\"" });
            out.extend_from_slice(name.as_bytes());
            out.extend_from_slice(b"\":");
        };
        // (v38) an album on a drive that isn't plugged in keeps the cover it had (kept from before)
        if lib.albums.iter().any(|a| a.off && !a.has_art) {
            let kept = kept_covers(&st.dir);
            let mut al = lib.albums.clone();
            for a in al.iter_mut().filter(|a| a.off && !a.has_art) {
                if let Some(v) = kept.get(&a.id) {
                    a.has_art = true;
                    a.art_v = *v;
                }
            }
            field(&mut out, "albums", true);
            serde_json::to_writer(&mut out, &al)?;
        } else {
            field(&mut out, "albums", true);
            serde_json::to_writer(&mut out, &lib.albums)?;
        }
        field(&mut out, "tracks", false); serde_json::to_writer(&mut out, &lib.tracks)?;
        field(&mut out, "ratings", false); serde_json::to_writer(&mut out, &st.user.ratings)?;
        field(&mut out, "plays", false); serde_json::to_writer(&mut out, &st.user.plays)?;
        field(&mut out, "skips", false); serde_json::to_writer(&mut out, &st.user.skips)?;
        field(&mut out, "last_played", false); serde_json::to_writer(&mut out, &st.user.last_played)?;
        field(&mut out, "playlists", false); serde_json::to_writer(&mut out, &st.user.playlists)?;
        field(&mut out, "roots", false); serde_json::to_writer(&mut out, &st.user.roots)?;
        field(&mut out, "thumbs3d", false); serde_json::to_writer(&mut out, &thumbs)?;
        field(&mut out, "default_root", false); serde_json::to_writer(&mut out, &dirs::audio_dir().map(|p| p.to_string_lossy().to_string()))?;
        out.push(b'}');
        Ok(out)
    })
    .await;
    match res {
        Ok(Ok(b)) => ([(header::CONTENT_TYPE, "application/json")], b).into_response(),
        Ok(Err(e)) => err(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// ---------- rendered 3D case cache (drawn by the browser, kept on disk) ----------

fn thumb_key_ok(k: &str) -> bool {
    !k.is_empty() && k.len() <= 80 && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
fn thumb_keys(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir.join("thumbs3d"))
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter_map(|e| e.file_name().to_str().and_then(|n| n.strip_suffix(".webp")).map(String::from))
                .collect()
        })
        .unwrap_or_default()
}
async fn thumb3d_get(State(app): S, AxPath(key): AxPath<String>) -> Response {
    if !thumb_key_ok(&key) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let p = app.store.lock().dir.join("thumbs3d").join(format!("{key}.webp"));
    match tokio::fs::read(p).await {
        Ok(b) => ([(header::CONTENT_TYPE, "image/webp"), (header::CACHE_CONTROL, "max-age=31536000, immutable")], b).into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}
async fn thumb3d_put(State(app): S, AxPath(key): AxPath<String>, body: axum::body::Bytes) -> Response {
    if !thumb_key_ok(&key) || body.len() > 4 * 1024 * 1024 || !body.starts_with(b"RIFF") {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let dir = app.store.lock().dir.join("thumbs3d");
    let _ = tokio::fs::create_dir_all(&dir).await;
    match tokio::fs::write(dir.join(format!("{key}.webp")), &body).await {
        Ok(_) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// ---------- lyrics (cached on disk) ----------

#[derive(Deserialize)]
struct LyrQ {
    refresh: Option<bool>,
}
async fn lyrics(State(app): S, AxPath(id): AxPath<String>, Query(q): Query<LyrQ>) -> Response {
    let Some(t) = app.lib.read().tracks.get(&id).cloned() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let dir = app.store.lock().dir.join("lyrics");
    let res = tokio::task::spawn_blocking(move || -> Value {
        let _ = std::fs::create_dir_all(&dir);
        let cache = dir.join(format!("{id}.json"));
        if !q.refresh.unwrap_or(false) {
            if let Ok(b) = std::fs::read(&cache) {
                if let Ok(v) = serde_json::from_slice::<Value>(&b) {
                    let fresh = v["checked"].as_u64().map(|c| library::now_secs().saturating_sub(c) < 3 * 86400).unwrap_or(false);
                    if v["found"].as_bool() == Some(true) || fresh {
                        return v;
                    }
                }
            }
        }
        let embedded = tags::read_detail(Path::new(&t.path)).map(|d| d.lyrics).unwrap_or_default();
        let has_embedded = !embedded.trim().is_empty();
        let artist = if t.artist.is_empty() { t.album_artist.clone() } else { t.artist.clone() };
        let found = lookup::find_lyrics(&artist, &t.title, &t.album, t.duration, &embedded);
        let v = match found {
            Some(l) => json!({ "found": true, "source": l.source, "synced": l.synced, "text": l.text, "embedded": has_embedded, "checked": library::now_secs() }),
            None => json!({ "found": false, "checked": library::now_secs() }),
        };
        let _ = std::fs::write(&cache, serde_json::to_vec(&v).unwrap_or_default());
        v
    })
    .await;
    match res {
        Ok(v) => Json(v).into_response(),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct LyrFor {
    artist: String,
    title: String,
    #[serde(default)]
    album: String,
    #[serde(default)]
    dur: f64,
    refresh: Option<bool>,
}
/// Lyrics for a song that isn't in your library (one that's streaming), by its name.
async fn lyrics_for(State(app): S, Query(q): Query<LyrFor>) -> Response {
    let dir = app.store.lock().dir.join("lyrics");
    let res = tokio::task::spawn_blocking(move || -> Value {
        let _ = std::fs::create_dir_all(&dir);
        let key: String = format!("{}-{}", q.artist, q.title).to_lowercase().chars().map(|c| if c.is_alphanumeric() { c } else { '_' }).take(120).collect();
        let cache = dir.join(format!("w-{key}.json"));
        if !q.refresh.unwrap_or(false) {
            if let Some(v) = std::fs::read(&cache).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) {
                let fresh = v["checked"].as_u64().map(|c| library::now_secs().saturating_sub(c) < 3 * 86400).unwrap_or(false);
                if v["found"].as_bool() == Some(true) || fresh {
                    return v;
                }
            }
        }
        let v = match lookup::find_lyrics(&q.artist, &q.title, &q.album, q.dur, "") {
            Some(l) => json!({ "found": true, "source": l.source, "synced": l.synced, "text": l.text, "embedded": false, "checked": library::now_secs() }),
            None => json!({ "found": false, "checked": library::now_secs() }),
        };
        let _ = std::fs::write(&cache, serde_json::to_vec(&v).unwrap_or_default());
        v
    })
    .await;
    match res {
        Ok(v) => Json(v).into_response(),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// ---------- covers + streaming ----------

fn album_art_bytes(app: &App, album_id: &str) -> Option<(Vec<u8>, String, u64)> {
    let (art, v) = {
        let lib = app.lib.read();
        let a = lib.album(album_id)?;
        (a.art.clone()?, a.art_v)
    };
    let (b, m) = match art {
        ArtRef::Embedded(p) => tags::embedded_cover(Path::new(&p))?,
        ArtRef::File(p) => {
            let b = std::fs::read(&p).ok()?;
            let m = tags::sniff_mime(&b).to_string();
            (b, m)
        }
    };
    Some((b, m, v))
}

#[derive(Deserialize)]
struct CoverQ {
    size: Option<String>,
}
/// A cover at one of the sizes the app shows ("thumb" 420 px, "large" 1400 px), made once and kept.
/// Covers made before, by album: the newest version of each (for albums whose files can't be reached).
fn kept_covers(dir: &Path) -> HashMap<String, u64> {
    let mut m: HashMap<String, u64> = HashMap::new();
    if let Ok(rd) = std::fs::read_dir(dir.join("thumbs")) {
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().to_string();
            let Some(stem) = n.strip_suffix(".jpg") else { continue };
            if stem.ends_with("_l") {
                continue;
            }
            if let Some((id, v)) = stem.rsplit_once('_') {
                if let Ok(v) = u64::from_str_radix(v, 16) {
                    let e = m.entry(id.to_string()).or_insert(v);
                    *e = (*e).max(v);
                }
            }
        }
    }
    m
}
fn sized_cover(app: &App, id: &str, px: u32, tag: &str, quality: u8) -> Option<(Vec<u8>, String)> {
    let al = app.lib.read().album(id)?.clone();
    let v = al.art_v;
    let dir = app.store.lock().dir.join("thumbs");
    let cached = dir.join(format!("{id}_{v:x}{tag}.jpg"));
    if let Ok(b) = std::fs::read(&cached) {
        return Some((b, "image/jpeg".into()));
    }
    // (v38) its drive isn't here: the cover kept from before (the big one, or else the small one)
    if al.off && al.art.is_none() {
        let kept = kept_covers(&app.store.lock().dir);
        let v = *kept.get(id)?;
        for t in [tag, ""] {
            if let Ok(b) = std::fs::read(dir.join(format!("{id}_{v:x}{t}.jpg"))) {
                return Some((b, "image/jpeg".into()));
            }
        }
        return None;
    }
    let keep = |bytes: &[u8]| {
        if let Some(d) = cached.parent() {
            let _ = std::fs::create_dir_all(d);
        }
        // written whole and then renamed, so a half-written file is never read
        let tmp = cached.with_extension(format!("{:?}.tmp", std::thread::current().id()).replace(['(', ')'], ""));
        if std::fs::write(&tmp, bytes).is_ok() {
            let _ = std::fs::rename(&tmp, &cached);
        }
    };
    let (b, m, _) = album_art_bytes(app, id)?;
    match image::load_from_memory(&b) {
        Ok(img) => {
            if tag == "_l" && img.width() <= px && img.height() <= px && m == "image/jpeg" {
                keep(&b); // already small enough: keep the original
                return Some((b, m));
            }
            let rgb = img.thumbnail(px, px).to_rgb8();
            let mut out = Vec::new();
            let enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality);
            if rgb.write_with_encoder(enc).is_ok() {
                keep(&out);
                return Some((out, "image/jpeg".into()));
            }
            Some((b, m))
        }
        Err(_) => Some((b, m)),
    }
}

/// (v30) An album's colours (see colors.rs), from its grid-sized cover; worked out once per cover.
fn album_colors(app: &App, id: &str) -> Option<Value> {
    let (v, has) = app.lib.read().album(id).map(|a| (a.art_v, a.art.is_some()))?;
    if !has {
        return None;
    }
    let dir = app.store.lock().dir.clone();
    let key = format!("{id}:{v}");
    if let Some(c) = colors::get(&dir, &key) {
        return Some(c);
    }
    let (b, _) = sized_cover(app, id, 420, "", 86)?;
    let img = image::load_from_memory(&b).ok()?;
    let c = colors::palette(&img);
    colors::put(&dir, &key, c.clone());
    Some(c)
}

/// (v30) An album's blurred backdrop (see colors.rs), made once from its grid cover and kept.
async fn backdrop(State(app): S, AxPath(id): AxPath<String>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Option<Vec<u8>> {
        let v = app.lib.read().album(&id)?.art_v;
        let cached = app.store.lock().dir.join("thumbs").join(format!("{id}_{v:x}_b1.jpg"));
        if let Ok(b) = std::fs::read(&cached) {
            return Some(b);
        }
        let (b, _) = sized_cover(&app, &id, 420, "", 86)?;
        let img = image::load_from_memory(&b).ok()?;
        let pic = colors::backdrop(&img);
        let mut out = Vec::new();
        pic.write_with_encoder(image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 90)).ok()?;
        let tmp = cached.with_extension("tmp");
        if std::fs::write(&tmp, &out).is_ok() {
            let _ = std::fs::rename(&tmp, &cached);
        }
        Some(out)
    })
    .await
    .ok()
    .flatten();
    match res {
        Some(b) => ([(header::CONTENT_TYPE, "image/jpeg".to_string()), (header::CACHE_CONTROL, "max-age=31536000".into())], b).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

/// (v33) Downloaded songs get their folder's cover inside them (one is found when the folder has none).
/// Takes track ids or file paths; works in the background, then rescans those folders.
async fn art_fill(State(app): S, Json(r): Json<Value>) -> Json<Value> {
    let mut dirs: std::collections::BTreeSet<PathBuf> = Default::default();
    {
        let lib = app.lib.read();
        for id in r["ids"].as_array().into_iter().flatten().filter_map(|x| x.as_str()) {
            if let Some(t) = lib.tracks.get(id) {
                if let Some(d) = Path::new(&t.path).parent() {
                    dirs.insert(d.to_path_buf());
                }
            }
        }
    }
    for p in r["paths"].as_array().into_iter().flatten().filter_map(|x| x.as_str()) {
        let p = Path::new(p);
        if let Some(d) = if p.is_dir() { Some(p) } else { p.parent() } {
            dirs.insert(d.to_path_buf());
        }
    }
    let n = dirs.len();
    tokio::task::spawn_blocking(move || {
        let mut changed = 0;
        for d in &dirs {
            changed += crate::online::fill_folder_art(d);
        }
        changed
    });
    Json(json!({ "folders": n }))
}

#[derive(Deserialize)]
struct ColorsQ {
    ids: Option<String>,
}
/// The colours of the albums asked for (worked out now, side by side, if they're new), or of every
/// album already done. Keys are "album id:cover version", as the page keys them.
async fn colors_get(State(app): S, Query(q): Query<ColorsQ>) -> Response {
    let res = tokio::task::spawn_blocking(move || {
        let dir = app.store.lock().dir.clone();
        let Some(ids) = q.ids else { return Value::Object(colors::all(&dir)) };
        use rayon::prelude::*;
        let ids: Vec<&str> = ids.split(',').filter(|x| !x.is_empty()).take(400).collect();
        let out: Vec<(String, Value)> = ids.par_iter().filter_map(|id| {
            let v = app.lib.read().album(id)?.art_v;
            album_colors(&app, id).map(|c| (format!("{id}:{v}"), c))
        }).collect();
        colors::save(&dir);
        Value::Object(out.into_iter().collect())
    })
    .await
    .unwrap_or(Value::Null);
    Json(res).into_response()
}

/// While nothing else is going on, make the grid-sized covers the library will ask for — so scrolling
/// and opening the app never wait on decoding a big scan of a cover. (v30) Their colours too.
fn warm_thumbs(app: Arc<App>) {
    static BUSY: AtomicBool = AtomicBool::new(false);
    if BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = std::thread::Builder::new().name("thumbs".into()).spawn(move || {
        let ids: Vec<(String, u64)> = app.lib.read().albums.iter().filter(|a| a.art.is_some()).map(|a| (a.id.clone(), a.art_v)).collect();
        let dir = app.store.lock().dir.join("thumbs");
        let mut n = 0u32;
        for (id, v) in ids {
            if app.scanning.load(Ordering::Relaxed) {
                break; // the scan finishing starts this again
            }
            if !dir.join(format!("{id}_{v:x}.jpg")).exists() {
                let _ = sized_cover(&app, &id, 420, "", 86);
                std::thread::sleep(std::time::Duration::from_millis(8));
            }
            let data = dir.parent().map(Path::to_path_buf).unwrap_or_default();
            if colors::get(&data, &format!("{id}:{v}")).is_none() {
                let _ = album_colors(&app, &id);
                n += 1;
                if n % 100 == 0 {
                    colors::save(&data);
                }
            }
        }
        colors::save(&dir.parent().map(Path::to_path_buf).unwrap_or_default());
        BUSY.store(false, Ordering::SeqCst);
    });
}

async fn cover(State(app): S, AxPath(id): AxPath<String>, Query(q): Query<CoverQ>) -> Response {
    // "thumb" (420 px) for the grid and lists, "large" (1400 px) for the open album; both are made once
    // and kept, so a big scan of a cover never has to be decoded again just to show it
    let size: Option<(u32, &'static str, u8)> = match q.size.as_deref() {
        Some("thumb") => Some((420, "", 86)),
        Some("large") => Some((1400, "_l", 90)),
        _ => None,
    };
    let res = tokio::task::spawn_blocking(move || -> Option<(Vec<u8>, String)> {
        match size {
            Some((px, tag, quality)) => sized_cover(&app, &id, px, tag, quality),
            None => album_art_bytes(&app, &id).map(|(b, m, _)| (b, m)),
        }
    })
    .await
    .ok()
    .flatten();
    match res {
        Some((b, m)) => ([(header::CONTENT_TYPE, m), (header::CACHE_CONTROL, "max-age=31536000".into())], b).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn stream(State(app): S, AxPath(id): AxPath<String>, req: Request) -> Response {
    homeserver::touch();
    let Some(p) = app.lib.read().tracks.get(&id).map(|t| t.path.clone()) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match ServeFile::new(p).oneshot(req).await {
        Ok(r) => r.map(Body::new).into_response(),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

/* ---------- booklets: pictures for the inside of the case ----------
   Two slots per album: "inside" (the page you see inside the lid) and "tray" (the card under the
   disc). A picture you add is kept in the data folder; otherwise scans in the album folder named
   like booklet / inside / inlay (or tray / back) are used. Removing a found scan hides it. */
const BOOKLET_SLOTS: [&str; 2] = ["inside", "tray"];
const IMG_EXT: [&str; 4] = ["jpg", "jpeg", "png", "webp"];

fn booklet_dir(app: &App) -> PathBuf {
    app.store.lock().dir.join("booklets")
}
fn booklet_uploaded(app: &App, album: &str, slot: &str) -> Option<PathBuf> {
    let d = booklet_dir(app);
    IMG_EXT.iter().map(|e| d.join(format!("{album}_{slot}.{e}"))).find(|p| p.is_file())
}
fn booklet_hidden(app: &App, album: &str, slot: &str) -> bool {
    booklet_dir(app).join(format!("{album}_{slot}.none")).is_file()
}
/** Scans that came with the album, in its folder or a Scans / Artwork / Booklet subfolder. */
fn booklet_scan(folder: &Path, slot: &str) -> Option<PathBuf> {
    let mut files: Vec<PathBuf> = Vec::new();
    let mut look = |dir: &Path| {
        if let Ok(rd) = std::fs::read_dir(dir) {
            for e in rd.flatten() {
                let p = e.path();
                let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
                if p.is_file() && IMG_EXT.contains(&ext.as_str()) {
                    files.push(p);
                }
            }
        }
    };
    look(folder);
    if let Ok(rd) = std::fs::read_dir(folder) {
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().to_lowercase();
            if e.path().is_dir() && ["scan", "artwork", "booklet", "covers", "art", "images"].iter().any(|k| n.contains(k)) {
                look(&e.path());
            }
        }
    }
    files.sort();
    let stem = |p: &PathBuf| p.file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
    let pick = |words: &[&str], not: &[&str]| files.iter().find(|p| { let s = stem(p); words.iter().any(|w| s.contains(w)) && !not.iter().any(|w| s.contains(w)) }).cloned();
    match slot {
        "inside" => pick(&["booklet", "inside", "inlay", "insert", "liner"], &["tray", "back", "rear", "cd"]),
        _ => pick(&["tray"], &[]).or_else(|| pick(&["back", "rear"], &[])),
    }
}
fn booklet_path(app: &App, album: &str, slot: &str) -> Option<(PathBuf, &'static str)> {
    if let Some(p) = booklet_uploaded(app, album, slot) {
        return Some((p, "added"));
    }
    if booklet_hidden(app, album, slot) {
        return None;
    }
    let folder = app.lib.read().album(album).map(|a| PathBuf::from(&a.folder))?;
    booklet_scan(&folder, slot).map(|p| (p, "folder"))
}

async fn booklet_info(State(app): S, AxPath(album): AxPath<String>) -> Json<Value> {
    let v = tokio::task::spawn_blocking(move || {
        let mut out = serde_json::Map::new();
        for slot in BOOKLET_SLOTS {
            let v = booklet_path(&app, &album, slot).map(|(p, src)| {
                let (w, h) = image::ImageReader::open(&p).ok().and_then(|r| r.with_guessed_format().ok()).and_then(|r| r.into_dimensions().ok()).unwrap_or((0, 0));
                let mtime = std::fs::metadata(&p).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
                json!({ "source": src, "file": p.file_name().map(|f| f.to_string_lossy().to_string()), "w": w, "h": h, "v": mtime })
            });
            out.insert(slot.into(), v.unwrap_or(Value::Null));
        }
        Value::Object(out)
    })
    .await
    .unwrap_or(Value::Null);
    Json(v)
}

async fn booklet_get(State(app): S, AxPath((album, slot)): AxPath<(String, String)>) -> Response {
    let res = tokio::task::spawn_blocking(move || {
        let (p, _) = booklet_path(&app, &album, &slot)?;
        let b = std::fs::read(&p).ok()?;
        let m = tags::sniff_mime(&b).to_string();
        Some((b, m))
    })
    .await
    .ok()
    .flatten();
    match res {
        Some((b, m)) => ([(header::CONTENT_TYPE, m), (header::CACHE_CONTROL, "no-cache".into())], b).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn booklet_put(State(app): S, AxPath((album, slot)): AxPath<(String, String)>, Json(req): Json<CoverReq>) -> Response {
    if !BOOKLET_SLOTS.contains(&slot.as_str()) || app.lib.read().album(&album).is_none() {
        return StatusCode::NOT_FOUND.into_response();
    }
    let res = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let data = match (&req.data_b64, &req.url) {
            (Some(d), _) => {
                let raw = d.split_once(',').map(|(_, x)| x).unwrap_or(d);
                base64::engine::general_purpose::STANDARD.decode(raw).map_err(|e| e.to_string())?
            }
            (None, Some(u)) => lookup::fetch_bytes(u).map_err(|e| e.to_string())?.0,
            _ => return Err("No picture was sent".into()),
        };
        let img = image::load_from_memory(&data).map_err(|_| "That isn't a picture Meowzter can read".to_string())?;
        let dir = booklet_dir(&app);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        for e in IMG_EXT.iter().chain(["none"].iter()) {
            let _ = std::fs::remove_file(dir.join(format!("{album}_{slot}.{e}")));
        }
        // keep big scans sharp but sane: anything over 3000 px is scaled down and saved as JPEG
        if img.width().max(img.height()) > 3000 {
            let small = img.thumbnail(3000, 3000).to_rgb8();
            let mut out = Vec::new();
            small.write_with_encoder(image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 90)).map_err(|e| e.to_string())?;
            std::fs::write(dir.join(format!("{album}_{slot}.jpg")), out).map_err(|e| e.to_string())?;
        } else {
            let ext = match tags::sniff_mime(&data) { "image/png" => "png", "image/webp" => "webp", _ => "jpg" };
            std::fs::write(dir.join(format!("{album}_{slot}.{ext}")), &data).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await;
    match res {
        Ok(Ok(())) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(e)) => err(StatusCode::BAD_REQUEST, e),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn booklet_delete(State(app): S, AxPath((album, slot)): AxPath<(String, String)>) -> Response {
    if !BOOKLET_SLOTS.contains(&slot.as_str()) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let dir = booklet_dir(&app);
    let _ = std::fs::create_dir_all(&dir);
    for e in IMG_EXT {
        let _ = std::fs::remove_file(dir.join(format!("{album}_{slot}.{e}")));
    }
    // a scan from the album folder stays on disk, but is no longer shown
    let folder = app.lib.read().album(&album).map(|a| PathBuf::from(&a.folder));
    if folder.and_then(|f| booklet_scan(&f, &slot)).is_some() {
        let _ = std::fs::write(dir.join(format!("{album}_{slot}.none")), b"");
    }
    Json(json!({ "ok": true })).into_response()
}

async fn track_detail(State(app): S, AxPath(id): AxPath<String>) -> Response {
    let Some(p) = app.lib.read().tracks.get(&id).map(|t| t.path.clone()) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match tokio::task::spawn_blocking(move || tags::read_detail(Path::new(&p))).await {
        Ok(Ok(d)) => Json(d).into_response(),
        Ok(Err(e)) => err(StatusCode::INTERNAL_SERVER_ERROR, e),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn reveal(State(app): S, AxPath(id): AxPath<String>) -> Response {
    let lib = app.lib.read();
    let folder = lib
        .tracks
        .get(&id)
        .and_then(|t| Path::new(&t.path).parent().map(|p| p.to_path_buf()))
        .or_else(|| lib.album(&id).map(|a| PathBuf::from(&a.folder)));
    match folder {
        Some(f) => {
            let _ = open::that_detached(f);
            Json(json!({"ok": true})).into_response()
        }
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

#[derive(Deserialize)]
struct SaveImgQ {
    name: String,
    #[serde(default)]
    show: bool,
}
/// (v37) A picture Meowzter made (the year-in-review card) into Pictures → Meowzter; `show` opens the folder.
async fn save_image(axum::extract::Query(q): axum::extract::Query<SaveImgQ>, body: axum::body::Bytes) -> Response {
    if body.len() < 8 || &body[..8] != b"\x89PNG\r\n\x1a\n" || body.len() > 30 * 1024 * 1024 {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Not a picture" }))).into_response();
    }
    let dir = dirs::picture_dir().or_else(dirs::home_dir).unwrap_or_else(std::env::temp_dir).join("Meowzter");
    let name: String = q.name.chars().filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_')).take(60).collect();
    let name = if name.trim().is_empty() { "Meowzter".to_string() } else { name.trim().to_string() };
    let path = dir.join(format!("{name}.png"));
    if let Err(e) = std::fs::create_dir_all(&dir).and_then(|_| std::fs::write(&path, &body)) {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response();
    }
    if q.show {
        let _ = open::that_detached(&dir);
    }
    Json(json!({ "ok": true, "path": path.to_string_lossy() })).into_response()
}

/// "Delete" from the album menu: the songs' files go to the Recycle Bin / Trash (never deleted outright),
/// then the library is rescanned.
#[derive(Deserialize)]
struct DeleteReq {
    ids: Vec<String>,
}
async fn delete_files(State(app): S, Json(r): Json<DeleteReq>) -> Response {
    let paths: Vec<PathBuf> = {
        let lib = app.lib.read();
        r.ids.iter().filter_map(|id| lib.tracks.get(id)).map(|t| PathBuf::from(&t.path)).filter(|p| p.is_file()).collect()
    };
    if paths.is_empty() {
        return err(StatusCode::NOT_FOUND, "Those files aren't there any more.");
    }
    // one at a time: a file that's busy (playing in another app, say) doesn't stop the others
    let res = tokio::task::spawn_blocking(move || {
        let mut done = 0;
        let mut failed = vec![];
        for p in &paths {
            match trash::delete(p) {
                Ok(()) => done += 1,
                Err(e) => failed.push(format!("{}: {e}", p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default())),
            }
        }
        (done, failed)
    })
    .await;
    match res {
        Ok((done, failed)) if done > 0 || failed.is_empty() => {
            start_scan(app.clone());
            Json(json!({ "ok": true, "count": done, "failed": failed })).into_response()
        }
        Ok((_, failed)) => err(StatusCode::INTERNAL_SERVER_ERROR, format!("Couldn't move the files to the Recycle Bin: {}", failed.join("; "))),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// ---------- tag editing ----------

#[derive(Deserialize)]
struct TrackEdit {
    id: String,
    #[serde(flatten)]
    edit: TagEdit,
}
#[derive(Deserialize)]
struct CoverReq {
    url: Option<String>,
    data_b64: Option<String>,
}
#[derive(Deserialize)]
struct TagReq {
    edits: Vec<TrackEdit>,
    cover: Option<CoverReq>,
    #[serde(default = "yes")]
    embed_art: bool,
    #[serde(default)]
    folder_art: bool,
}
fn yes() -> bool {
    true
}

/* ---------- tag writing runs in the background ----------
   Saving queues each file; one worker writes them in order while you carry on. The queue can be
   watched (/api/jobs), and on quit the desktop app finishes the file being written, then exits. */

struct Batch {
    cover: Option<CoverReq>,
    cover_data: Mutex<Option<Result<Option<(Vec<u8>, String)>, String>>>,
    embed: bool,
    folder_art: bool,
    folder_done: AtomicBool,
}
struct JobItem {
    id: u64,
    track_id: String,
    path: String,
    title: String,
    album: String,
    edit: TagEdit,
    batch: Arc<Batch>,
    state: &'static str, // queued | writing | done | failed | cancelled
    error: Option<String>,
}
#[derive(Default)]
struct JobsInner {
    items: std::collections::VecDeque<JobItem>,
    next_id: u64,
    stop_after_current: bool,
    version: u64,
    touched: Vec<String>,
    since_rebuild: usize,
}
pub struct Jobs {
    q: Mutex<JobsInner>,
    cv: parking_lot::Condvar,
}
static JOBS: std::sync::OnceLock<Arc<Jobs>> = std::sync::OnceLock::new();

/// Files still waiting to be written or being written right now (for the desktop app's quit check).
pub fn pending_writes() -> usize {
    JOBS.get().map(|j| j.q.lock().items.iter().filter(|i| matches!(i.state, "queued" | "writing")).count()).unwrap_or(0)
}
/// Finish the file being written, drop the rest of the queue (used when quitting anyway).
pub fn stop_after_current() {
    if let Some(j) = JOBS.get() {
        j.q.lock().stop_after_current = true;
        j.cv.notify_all();
    }
}

fn resolve_cover(b: &Batch) -> Result<Option<(Vec<u8>, String)>, String> {
    let mut slot = b.cover_data.lock();
    if slot.is_none() {
        let r = (|| -> Result<Option<(Vec<u8>, String)>, String> {
            let c = match &b.cover {
                Some(CoverReq { data_b64: Some(d), .. }) => {
                    let raw = d.split_once(',').map(|(_, x)| x).unwrap_or(d);
                    let data = base64::engine::general_purpose::STANDARD.decode(raw).map_err(|e| e.to_string())?;
                    let m = tags::sniff_mime(&data).to_string();
                    Some((data, m))
                }
                Some(CoverReq { url: Some(u), .. }) => Some(lookup::fetch_bytes(u).map_err(|e| e.to_string())?),
                _ => None,
            };
            if let Some((d, _)) = &c {
                image::load_from_memory(d).map_err(|_| "The cover isn't a readable image".to_string())?;
            }
            Ok(c)
        })();
        *slot = Some(r);
    }
    slot.clone().unwrap()
}

/// Put the library back in step with what's on disk after a run of writes.
fn finalize_writes(app: &App, touched: Vec<String>) {
    let mut lib = app.lib.write();
    lib.rebuild_albums();
    let stamp = library::now_secs();
    for a in lib.albums.iter_mut().filter(|a| touched.contains(&a.id)) {
        a.art_v = a.art_v.wrapping_mul(31).wrapping_add(stamp);
    }
    app.store.lock().save_cache(&lib.tracks.values().collect::<Vec<_>>());
}

fn job_worker(app: Arc<App>, jobs: Arc<Jobs>) {
    loop {
        // take the next queued file (or finish up / wait)
        let (id, path, edit, batch) = {
            let mut q = jobs.q.lock();
            loop {
                if q.stop_after_current {
                    for it in q.items.iter_mut().filter(|i| i.state == "queued") {
                        it.state = "cancelled";
                    }
                }
                if let Some(it) = q.items.iter_mut().find(|i| i.state == "queued") {
                    it.state = "writing";
                    q.version += 1;
                    let it = q.items.iter().find(|i| i.state == "writing").unwrap();
                    break (it.id, it.path.clone(), it.edit.clone(), it.batch.clone());
                }
                if !q.touched.is_empty() {
                    let touched = std::mem::take(&mut q.touched);
                    q.since_rebuild = 0;
                    drop(q);
                    finalize_writes(&app, touched);
                    q = jobs.q.lock();
                    q.version += 1;
                    continue;
                }
                jobs.cv.wait(&mut q);
            }
        };
        let result = (|| -> Result<(), String> {
            let cover = resolve_cover(&batch)?;
            let embed = if batch.embed { cover.as_ref() } else { None };
            tags::write_tags(Path::new(&path), &edit, embed).map_err(|e| e.to_string())?;
            if let (true, Some((data, mime))) = (batch.folder_art, &cover) {
                if !batch.folder_done.swap(true, Ordering::SeqCst) {
                    if let Some(dir) = Path::new(&path).parent() {
                        let ext = if mime == "image/png" { "png" } else { "jpg" };
                        for old in ["cover.jpg", "cover.png", "folder.jpg", "folder.png"] {
                            let _ = std::fs::remove_file(dir.join(old));
                        }
                        std::fs::write(dir.join(format!("cover.{ext}")), data).map_err(|e| e.to_string())?;
                    }
                }
            }
            Ok(())
        })();
        // re-read the file so the library shows what's really on disk
        let p = Path::new(&path);
        let mut t = tags::read_track(p);
        let album_before;
        {
            let mut lib = app.lib.write();
            album_before = lib.tracks.get(&t.id).map(|o| o.album_id.clone());
            if let Some(old) = lib.tracks.get(&t.id) {
                t.added = old.added;
            }
            if let Ok(m) = std::fs::metadata(p) {
                t.size = m.len();
                t.mtime = m.modified().ok().and_then(|x| x.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
            }
            lib.tracks.insert(t.id.clone(), t);
        }
        let mut q = jobs.q.lock();
        if let Some(it) = q.items.iter_mut().find(|i| i.id == id) {
            match result {
                Ok(()) => it.state = "done",
                Err(e) => { it.state = "failed"; it.error = Some(e); }
            }
        }
        if let Some(a) = album_before {
            q.touched.push(a);
        }
        q.since_rebuild += 1;
        q.version += 1;
        // keep only the most recent finished items
        while q.items.len() > 2000 {
            if let Some(pos) = q.items.iter().position(|i| !matches!(i.state, "queued" | "writing")) { q.items.remove(pos); } else { break; }
        }
        if q.since_rebuild >= 40 {
            let touched = std::mem::take(&mut q.touched);
            q.since_rebuild = 0;
            drop(q);
            finalize_writes(&app, touched);
        }
    }
}

async fn write_tags(State(app): S, Json(req): Json<TagReq>) -> Response {
    let jobs = app.jobs.clone();
    // new lyrics in a file replace whatever was cached for that song
    let ly_dir = app.store.lock().dir.join("lyrics");
    for e in req.edits.iter().filter(|e| e.edit.lyrics.is_some()) {
        let _ = std::fs::remove_file(ly_dir.join(format!("{}.json", e.id)));
    }
    let lib = app.lib.read();
    let batch = Arc::new(Batch {
        embed: req.embed_art,
        folder_art: req.folder_art,
        cover: req.cover,
        cover_data: Mutex::new(None),
        folder_done: AtomicBool::new(false),
    });
    let has_cover = batch.cover.is_some();
    let mut q = jobs.q.lock();
    q.stop_after_current = false;
    let mut n = 0;
    for e in req.edits {
        let Some(t) = lib.tracks.get(&e.id) else { continue };
        if e.edit.is_empty() && !has_cover {
            continue;
        }
        q.next_id += 1;
        let id = q.next_id;
        q.items.push_back(JobItem {
            id, track_id: t.id.clone(), path: t.path.clone(), title: t.title.clone(), album: t.album.clone(),
            edit: e.edit, batch: batch.clone(), state: "queued", error: None,
        });
        n += 1;
    }
    q.version += 1;
    drop(q);
    drop(lib);
    jobs.cv.notify_all();
    Json(json!({ "ok": true, "queued": n })).into_response()
}

async fn jobs_status(State(app): S) -> Json<Value> {
    let q = app.jobs.q.lock();
    let pending = q.items.iter().filter(|i| matches!(i.state, "queued" | "writing")).count();
    let failed = q.items.iter().filter(|i| i.state == "failed").count();
    let items: Vec<Value> = q.items.iter().rev().take(400).map(|i| json!({
        "id": i.id, "track": i.track_id, "title": i.title, "album": i.album, "state": i.state, "error": i.error,
    })).collect();
    Json(json!({ "version": q.version, "pending": pending, "failed": failed, "busy": pending > 0 || !q.touched.is_empty(), "items": items }))
}
async fn jobs_clear(State(app): S) -> Json<Value> {
    let mut q = app.jobs.q.lock();
    q.items.retain(|i| matches!(i.state, "queued" | "writing"));
    q.version += 1;
    Json(json!({ "ok": true }))
}

#[derive(Deserialize)]
struct JobAct {
    /// "retry" | "ignore"
    action: String,
    /// job ids; none means every failed one
    #[serde(default)]
    ids: Vec<u64>,
}
/// A failed tag update: try it again, or let it go.
async fn jobs_act(State(app): S, Json(r): Json<JobAct>) -> Json<Value> {
    let mut q = app.jobs.q.lock();
    let pick = |i: &JobItem| i.state == "failed" && (r.ids.is_empty() || r.ids.contains(&i.id));
    let mut n = 0;
    if r.action == "retry" {
        q.stop_after_current = false;
        for it in q.items.iter_mut().filter(|i| pick(i)) {
            it.state = "queued";
            it.error = None;
            n += 1;
        }
    } else {
        let before = q.items.len();
        q.items.retain(|i| !pick(i));
        n = before - q.items.len();
    }
    q.version += 1;
    drop(q);
    app.jobs.cv.notify_all();
    Json(json!({ "ok": true, "n": n }))
}

#[derive(Deserialize)]
struct ReadReq {
    ids: Vec<String>,
}
/// Full tags (and cover size) for the editor, read straight from the files.
async fn tags_read(State(app): S, Json(r): Json<ReadReq>) -> Json<Value> {
    let paths: Vec<String> = {
        let lib = app.lib.read();
        r.ids.iter().filter_map(|id| lib.tracks.get(id).map(|t| t.path.clone())).collect()
    };
    let out = tokio::task::spawn_blocking(move || {
        use rayon::prelude::*;
        paths.par_iter().map(|p| tags::read_full(Path::new(p))).collect::<Vec<_>>()
    })
    .await
    .unwrap_or_default();
    Json(json!(out))
}

// ---------- lookups ----------

#[derive(Deserialize)]
struct SearchQ {
    source: String,
    artist: Option<String>,
    album: Option<String>,
    id: Option<String>,
}
/// (v30) How big a cover found online is, measured from the start of its file.
async fn lookup_imgsize(Query(q): Query<std::collections::HashMap<String, String>>) -> Response {
    let u = q.get("u").cloned().unwrap_or_default();
    match tokio::task::spawn_blocking(move || lookup::image_size(&u)).await {
        Ok(Ok((w, h))) => Json(json!({ "w": w, "h": h })).into_response(),
        Ok(Err(e)) => err(StatusCode::BAD_GATEWAY, e),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
async fn lookup_search(Query(q): Query<SearchQ>) -> Response {
    let r = tokio::task::spawn_blocking(move || {
        lookup::search(&q.source, q.artist.as_deref().unwrap_or(""), q.album.as_deref().unwrap_or(""))
    })
    .await;
    match r {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err(StatusCode::BAD_GATEWAY, e),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
async fn lookup_release(Query(q): Query<SearchQ>) -> Response {
    let r = tokio::task::spawn_blocking(move || lookup::release(&q.source, q.id.as_deref().unwrap_or(""))).await;
    match r {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => err(StatusCode::BAD_GATEWAY, e),
        Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// ---------- ratings / plays / playlists ----------

#[derive(Deserialize)]
struct RateReq {
    rating: u8,
}
async fn rate(State(app): S, AxPath(id): AxPath<String>, Json(r): Json<RateReq>) -> Json<Value> {
    let mut st = app.store.lock();
    if r.rating == 0 {
        st.user.ratings.remove(&id);
    } else {
        st.user.ratings.insert(id, r.rating.min(5));
    }
    st.save();
    Json(json!({"ok": true}))
}
async fn played(State(app): S, AxPath(id): AxPath<String>) -> Json<Value> {
    let mut st = app.store.lock();
    *st.user.plays.entry(id.clone()).or_default() += 1;
    st.user.last_played.insert(id, library::now_secs());
    st.save();
    Json(json!({"ok": true}))
}
async fn skipped(State(app): S, AxPath(id): AxPath<String>) -> Json<Value> {
    let mut st = app.store.lock();
    *st.user.skips.entry(id).or_default() += 1;
    st.save();
    Json(json!({"ok": true}))
}

#[derive(Deserialize)]
struct PlReq {
    name: Option<String>,
    tracks: Option<Vec<String>>,
}
async fn pl_create(State(app): S, Json(r): Json<PlReq>) -> Json<Value> {
    let mut st = app.store.lock();
    let now = library::now_secs();
    let p = Playlist {
        id: library::fnv(&format!("pl{now}{}", st.user.playlists.len())),
        name: r.name.unwrap_or_else(|| "New playlist".into()),
        tracks: r.tracks.unwrap_or_default(),
        created: now,
    };
    st.user.playlists.push(p.clone());
    st.save();
    Json(json!(p))
}
async fn pl_update(State(app): S, AxPath(id): AxPath<String>, Json(r): Json<PlReq>) -> Response {
    let mut st = app.store.lock();
    let Some(p) = st.user.playlists.iter_mut().find(|p| p.id == id) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if let Some(n) = r.name {
        p.name = n;
    }
    if let Some(t) = r.tracks {
        p.tracks = t;
    }
    let out = json!(p);
    st.save();
    Json(out).into_response()
}
async fn pl_delete(State(app): S, AxPath(id): AxPath<String>) -> Json<Value> {
    let mut st = app.store.lock();
    st.user.playlists.retain(|p| p.id != id);
    st.save();
    Json(json!({"ok": true}))
}
async fn pl_m3u(State(app): S, AxPath(id): AxPath<String>) -> Response {
    let st = app.store.lock();
    let lib = app.lib.read();
    let Some(p) = st.user.playlists.iter().find(|p| p.id == id) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut out = String::from("#EXTM3U\n");
    for t in p.tracks.iter().filter_map(|t| lib.tracks.get(t)) {
        out += &format!("#EXTINF:{},{} - {}\n{}\n", t.duration as u64, t.artist, t.title, t.path);
    }
    let fname = format!("attachment; filename=\"{}.m3u8\"", p.name.replace('"', ""));
    ([(header::CONTENT_TYPE, "audio/x-mpegurl".to_string()), (header::CONTENT_DISPOSITION, fname)], out).into_response()
}

// ---------- main ----------

/// How to start the server.
pub struct Options {
    pub roots: Vec<String>,
    pub port: u16,
    pub open_browser: bool,
    /// (v39) running as a home server (no window)
    pub server: bool,
    /// everything it was started with (the home server starts itself again with them after an update)
    pub args: Vec<String>,
}

/// Where settings, ratings, playlists and caches live: %APPDATA%\CDShelf on Windows,
/// ~/Library/Application Support/CDShelf on macOS, ~/.local/share/CDShelf on Linux (or $CDSHELF_DATA).
/// Stop what Meowzter runs in the background (the Soulseek engine) before the app exits.
pub fn shutdown_services() {
    online::engine::stop();
}

pub fn data_dir() -> PathBuf {
    std::env::var("CDSHELF_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| dirs::data_dir().unwrap_or_else(|| PathBuf::from(".")).join("CDShelf"))
}

/// Parse `[MUSIC_DIR...] [--port N] [--no-open]`. Returns None after printing help.
pub fn parse_args(args: impl Iterator<Item = String>, default_port: u16) -> Option<Options> {
    let all: Vec<String> = args.collect();
    let mut o = Options { roots: vec![], port: default_port, open_browser: true, server: false, args: all.clone() };
    let mut it = all.into_iter();
    while let Some(a) = it.next() {
        match a.as_str() {
            "--port" => o.port = it.next().and_then(|p| p.parse().ok()).unwrap_or(o.port),
            "--no-open" => o.open_browser = false,
            // (v39) the home server: no window, signs in with a code, starts with the machine
            "--server" | "--headless" => {
                o.server = true;
                o.open_browser = false;
            }
            "--link" | "--hub" => {
                it.next();
            }
            "-h" | "--help" => {
                println!("cdshelf [MUSIC_DIR...] [--port 7777] [--no-open]");
                println!("cdshelf --server [MUSIC_DIR...] [--link CODE] [--install-service | --uninstall-service]");
                println!("  --server            run with no window, as a home server the website can play from");
                println!("  --link CODE         sign in with a code from the website (Account → Home server)");
                println!("  --install-service   start it with this computer, and again if it stops");
                return None;
            }
            p if p.starts_with("--") => {}
            p => o.roots.push(p.to_string()),
        }
    }
    Some(o)
}

/// Run the server until the process ends. `ready` receives the URL once it is listening.
pub async fn run(opts: Options, ready: Option<std::sync::mpsc::Sender<String>>) {
    let Options { roots: cli_roots, mut port, open_browser, server, args } = opts;
    let data_dir = data_dir();
    let mut store = Store::open(data_dir.clone());
    for r in cli_roots {
        let abs = std::fs::canonicalize(&r).map(|p| p.to_string_lossy().to_string()).unwrap_or(r);
        let abs = abs.trim_start_matches(r"\\?\").to_string();
        if !store.user.roots.contains(&abs) {
            store.user.roots.push(abs);
        }
    }
    if store.user.roots.is_empty() {
        if let Some(m) = dirs::audio_dir().filter(|d| d.is_dir()) {
            store.user.roots.push(m.to_string_lossy().to_string());
        }
    }
    store.save();
    let lib = Library::from_tracks(store.load_cache());
    online::init(data_dir.clone());
    online::scrobble::start();
    online::websrc::ensure_tools();
    online::websrc::keep_yt_conf_fresh();
    loudness::init(&data_dir);
    online::engine::set_roots(store.user.roots.clone());
    online::engine::autostart();

    let jobs = Arc::new(Jobs { q: Mutex::new(JobsInner::default()), cv: parking_lot::Condvar::new() });
    let _ = JOBS.set(jobs.clone());
    let app = Arc::new(App {
        jobs: jobs.clone(),
        lib: RwLock::new(lib),
        store: Mutex::new(store),
        scanning: AtomicBool::new(false),
        progress: ScanProgress { found: Default::default(), done: Default::default() },
        web_dir: std::env::var("CDSHELF_WEB_DIR").ok().map(PathBuf::from),
    });
    buddies::init(data_dir.clone(), app.clone());
    hub::init(data_dir.clone());
    hubsetup::init(data_dir.clone());
    hubsetup::auto_update_later();
    if !app.store.lock().user.roots.is_empty() {
        start_scan(app.clone());
    } else {
        warm_thumbs(app.clone());
    }
    {
        let (a, j) = (app.clone(), jobs.clone());
        std::thread::Builder::new().name("tag-writer".into()).spawn(move || job_worker(a, j)).expect("tag writer thread");
    }

    let router = Router::new()
        .route("/", get(|State(a): S, h: axum::http::HeaderMap| async move { asset(&a, "index.html", INDEX, "text/html; charset=utf-8", &h) }))
        .route("/app.css", get(|State(a): S, h: axum::http::HeaderMap| async move { asset(&a, "app.css", CSS, "text/css; charset=utf-8", &h) }))
        .route("/app.js", get(|State(a): S, h: axum::http::HeaderMap| async move { asset(&a, "app.js", JS, "text/javascript; charset=utf-8", &h) }))
        .route("/web/{*name}", get(web_file))
        .route("/api/library", get(library_json))
        .route("/api/status", get(status))
        .route("/api/roots", post(set_roots))
        .route("/api/rescan", post(rescan))
        .route("/api/cover/{id}", get(cover))
        .route("/api/booklet/{album}", get(booklet_info))
        .route("/api/booklet/{album}/{slot}", get(booklet_get).put(booklet_put).delete(booklet_delete))
        .route("/api/thumb3d/{key}", get(thumb3d_get).put(thumb3d_put))
        .route("/api/stream/{id}", get(stream))
        .route("/api/loudness/album/{id}", get(loudness_album))
        .route("/api/track/{id}", get(track_detail))
        .route("/api/lyrics/{id}", get(lyrics))
        .route("/api/lyrics-for", get(lyrics_for))
        .route("/api/reveal/{id}", post(reveal))
        .route("/api/save-image", post(save_image).layer(axum::extract::DefaultBodyLimit::max(32 << 20)))
        .route("/api/delete", post(delete_files))
        .route("/api/tags", put(write_tags))
        .route("/api/tags/read", post(tags_read))
        .route("/api/jobs", get(jobs_status))
        .route("/api/jobs/clear", post(jobs_clear))
        .route("/api/jobs/act", post(jobs_act))
        .route("/api/lookup/search", get(lookup_search))
        .route("/api/lookup/release", get(lookup_release))
        .route("/api/lookup/imgsize", get(lookup_imgsize))
        .route("/api/colors", get(colors_get))
        .route("/api/art/fill", post(art_fill))
        .route("/api/backdrop/{id}", get(backdrop))
        .route("/api/rate/{id}", post(rate))
        .route("/api/played/{id}", post(played))
        .route("/api/skipped/{id}", post(skipped))
        .route("/api/playlists", post(pl_create))
        .route("/api/playlists/{id}", put(pl_update).delete(pl_delete))
        .route("/api/playlists/{id}/m3u", get(pl_m3u))
        .route("/api/settings", get(settings_get).put(settings_put).patch(settings_patch))
        .route("/api/backup", get(backup_export).post(backup_import))
        .route("/api/datadir", get(datadir_info).post(datadir_open))
        .merge(online::routes())
        .merge(buddies::routes())
        .merge(hub::routes())
        .merge(hubsetup::routes())
        .merge(remote::routes())
        .merge(identify::routes())
        .merge(update::routes())
        .layer(axum::extract::DefaultBodyLimit::max(64 * 1024 * 1024))
        .with_state(app.clone());

    let mut listener = None;
    for p in port..port + 20 {
        if let Ok(l) = tokio::net::TcpListener::bind(("127.0.0.1", p)).await {
            port = p;
            listener = Some(l);
            break;
        }
    }
    let Some(listener) = listener else {
        eprintln!("Couldn't find a free port near {port}");
        return;
    };
    remote::start(port);
    watch_folders(app.clone(), tokio::runtime::Handle::current());
    if server {
        tokio::spawn(homeserver::start(args));
    }
    let url = format!("http://127.0.0.1:{port}");
    println!("\n  Meowzter running at {url}");
    println!("  data: {}", data_dir.display());
    println!("  music: {:?}\n", app.store.lock().user.roots);
    if open_browser {
        let _ = open::that_detached(&url);
    }
    if let Some(tx) = ready {
        let _ = tx.send(url.clone());
    }
    // Ctrl+C in the console (the browser version): close the Soulseek engine too
    tokio::spawn(async {
        if tokio::signal::ctrl_c().await.is_ok() {
            shutdown_services();
            std::process::exit(0);
        }
    });
    #[cfg(unix)]
    tokio::spawn(async {
        if let Ok(mut term) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            term.recv().await;
            shutdown_services();
            std::process::exit(0);
        }
    });
    weblink::set_router(router.clone());
    axum::serve(listener, router).await.unwrap();
}
