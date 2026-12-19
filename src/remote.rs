//! The phone remote: a small page any phone on the same Wi-Fi can open (by scanning a QR code in
//! Settings) to see what's playing and play, pause, skip, seek and change the volume. It's served on
//! its own port, open to the network but answering only with the pairing key that was in the code;
//! the main app stays on 127.0.0.1. The window tells the server what's playing and picks up the
//! phone's taps every second while a phone is around (every ten seconds otherwise).

use super::{App, Value};
use crate::db;
use axum::extract::{Query, State};
use axum::http::{header, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use parking_lot::Mutex;
use serde_json::json;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, OnceLock};

static MAIN_PORT: AtomicU16 = AtomicU16::new(0);
static BOUND: AtomicU16 = AtomicU16::new(0);

#[derive(Default)]
struct Live {
    state: Value,
    cmds: Vec<Value>,
    /// when a phone last asked (seconds)
    seen: u64,
}
fn live() -> &'static Mutex<Live> {
    static L: OnceLock<Mutex<Live>> = OnceLock::new();
    L.get_or_init(Default::default)
}
fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}
fn port() -> u16 {
    std::env::var("CDSHELF_REMOTE_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(47816)
}
fn key() -> String {
    db::kv_get("remote_key").unwrap_or_default()
}
fn ok_key(q: &HashMap<String, String>) -> bool {
    let k = key();
    !k.is_empty() && q.get("k").is_some_and(|x| *x == k)
}
fn lan_ip() -> String {
    std::net::UdpSocket::bind("0.0.0.0:0")
        .ok()
        .and_then(|s| s.connect("8.8.8.8:80").ok().and(s.local_addr().ok()))
        .map(|a| a.ip().to_string())
        .filter(|i| i != "0.0.0.0")
        .unwrap_or_else(|| "127.0.0.1".into())
}

/// Called once the main server knows its port; opens the remote port if a phone was paired before.
pub fn start(main_port: u16) {
    MAIN_PORT.store(main_port, Ordering::Relaxed);
    if !key().is_empty() {
        tokio::spawn(listen());
    }
}
async fn listen() {
    let p = port();
    if BOUND.load(Ordering::Relaxed) == p {
        return;
    }
    let Ok(l) = tokio::net::TcpListener::bind(("0.0.0.0", p)).await else { return };
    BOUND.store(p, Ordering::Relaxed);
    let r = Router::new()
        .route("/remote", get(page))
        .route("/r/state", get(r_state))
        .route("/r/cmd", post(r_cmd))
        .route("/r/art", get(r_art))
        .route("/r/cover", get(r_cover))
        .route("/r/lib", get(r_lib))
        .route("/r/icon.png", get(r_icon))
        .route("/r/manifest.json", get(r_manifest));
    let _ = axum::serve(l, r).await;
}

// ---------------------------------------------------------------- the main app's side

async fn pair() -> Json<Value> {
    let mut k = key();
    if k.is_empty() {
        let mut b = [0u8; 12];
        let _ = getrandom::getrandom(&mut b);
        k = b.iter().map(|x| format!("{x:02x}")).collect();
        db::kv_set("remote_key", &k);
    }
    tokio::spawn(listen());
    let url = format!("http://{}:{}/remote?k={k}", lan_ip(), port());
    let svg = qrcode::QrCode::new(url.as_bytes())
        .map(|c| c.render::<qrcode::render::svg::Color>().min_dimensions(220, 220).quiet_zone(true).dark_color(qrcode::render::svg::Color("#000")).light_color(qrcode::render::svg::Color("#fff")).build())
        .unwrap_or_default();
    Json(json!({ "url": url, "svg": svg, "phone": now() < live().lock().seen + 30 }))
}
/// A new code: phones paired before stop working.
async fn unpair() -> Json<Value> {
    db::kv_set("remote_key", "");
    Json(json!({ "ok": true }))
}
/// The window: here's what's playing — anything the phone asked for?
async fn sync(State(_app): State<Arc<App>>, Json(st): Json<Value>) -> Json<Value> {
    let mut l = live().lock();
    l.state = st;
    let cmds = std::mem::take(&mut l.cmds);
    Json(json!({ "cmds": cmds, "active": now() < l.seen + 600 }))
}
pub fn routes() -> Router<Arc<App>> {
    Router::new().route("/api/remote/pair", get(pair)).route("/api/remote/unpair", post(unpair)).route("/api/remote/sync", post(sync))
}

// ---------------------------------------------------------------- the phone's side

async fn r_state(Query(q): Query<HashMap<String, String>>) -> Response {
    if !ok_key(&q) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut l = live().lock();
    l.seen = now();
    Json(l.state.clone()).into_response()
}
async fn r_cmd(Query(q): Query<HashMap<String, String>>, Json(c): Json<Value>) -> Response {
    if !ok_key(&q) {
        return StatusCode::FORBIDDEN.into_response();
    }
    // (v39) the queue (jump, take out, move, play next), albums and songs from the library, shuffle, repeat, love
    let ok = ["toggle", "next", "prev", "seek", "vol", "play", "jump", "remove", "move", "playAlbum", "queueAlbum", "playTracks", "playNext", "addTracks", "shuffle", "repeat", "love"].contains(&c["cmd"].as_str().unwrap_or(""));
    if ok {
        let mut l = live().lock();
        l.seen = now();
        if l.cmds.len() < 50 {
            l.cmds.push(c);
        }
    }
    Json(json!({ "ok": ok })).into_response()
}
/// The cover of what's playing, fetched from the main app (which only answers this computer).
async fn r_art(Query(q): Query<HashMap<String, String>>) -> Response {
    if !ok_key(&q) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let art = live().lock().state["art"].as_str().unwrap_or_default().to_string();
    if !art.starts_with("/api/") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let url = format!("http://127.0.0.1:{}{art}", MAIN_PORT.load(Ordering::Relaxed));
    let got = tokio::task::spawn_blocking(move || -> Option<(String, Vec<u8>)> {
        let mut r = ureq::get(&url).call().ok()?;
        let ct = r.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("image/jpeg").to_string();
        Some((ct, r.body_mut().with_config().limit(8 * 1024 * 1024).read_to_vec().ok()?))
    })
    .await
    .ok()
    .flatten();
    match got {
        Some((ct, b)) => ([(header::CONTENT_TYPE, ct), (header::CACHE_CONTROL, "no-store".into())], b).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn page() -> Html<&'static str> {
    Html(PAGE)
}
const PAGE: &str = include_str!("../web/remote.html");

/// Ask the main app (it answers only this computer) for something, as bytes.
async fn from_main(path: String, limit: u64) -> Option<(String, Vec<u8>)> {
    let url = format!("http://127.0.0.1:{}{path}", MAIN_PORT.load(Ordering::Relaxed));
    tokio::task::spawn_blocking(move || -> Option<(String, Vec<u8>)> {
        let mut r = ureq::get(&url).call().ok()?;
        let ct = r.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("application/octet-stream").to_string();
        Some((ct, r.body_mut().with_config().limit(limit).read_to_vec().ok()?))
    })
    .await
    .ok()
    .flatten()
}
/// (v39) An album's cover (small), for the library and queue on the phone.
async fn r_cover(Query(q): Query<HashMap<String, String>>) -> Response {
    if !ok_key(&q) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let id: String = q.get("id").cloned().unwrap_or_default().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
    if id.is_empty() {
        return StatusCode::NOT_FOUND.into_response();
    }
    // big=1: the whole cover, for what's playing
    let size = if q.get("big").is_some_and(|v| v == "1") { "" } else { "?size=thumb" };
    match from_main(format!("/api/cover/{id}{size}"), 16 * 1024 * 1024).await {
        Some((ct, b)) if ct.starts_with("image/") => ([(header::CONTENT_TYPE, ct), (header::CACHE_CONTROL, "public, max-age=86400".into())], b).into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}
/// (v39) The library, slimmed for a phone: albums (with their songs in order) and each song's name,
/// artist and length. Made again at most every half a minute.
async fn r_lib(Query(q): Query<HashMap<String, String>>) -> Response {
    if !ok_key(&q) {
        return StatusCode::FORBIDDEN.into_response();
    }
    static CACHE: OnceLock<Mutex<(u64, Vec<u8>)>> = OnceLock::new();
    let c = CACHE.get_or_init(|| Mutex::new((0, vec![])));
    {
        let g = c.lock();
        if now() < g.0 + 30 && !g.1.is_empty() {
            return ([(header::CONTENT_TYPE, "application/json")], g.1.clone()).into_response();
        }
    }
    let Some((_, body)) = from_main("/api/library".into(), 512 * 1024 * 1024).await else { return StatusCode::BAD_GATEWAY.into_response() };
    let out = tokio::task::spawn_blocking(move || -> Option<Vec<u8>> {
        let v: Value = serde_json::from_slice(&body).ok()?;
        let tracks = v["tracks"].as_object()?;
        let mut ts = serde_json::Map::new();
        let albums: Vec<Value> = v["albums"]
            .as_array()?
            .iter()
            .map(|a| {
                let ids: Vec<Value> = a["tracks"].as_array().cloned().unwrap_or_default();
                for id in &ids {
                    if let Some(t) = id.as_str().and_then(|k| tracks.get(k)) {
                        ts.insert(id.as_str().unwrap_or_default().to_string(), json!([t["title"], t["artist"], t["duration"].as_f64().unwrap_or(0.0).round(), t["track"]]));
                    }
                }
                json!({ "id": a["id"], "t": a["title"], "a": a["artist"], "y": a["year"], "art": a["has_art"], "add": a["added"], "s": ids, "off": a["off"] })
            })
            .collect();
        serde_json::to_vec(&json!({ "albums": albums, "tracks": ts })).ok()
    })
    .await
    .ok()
    .flatten();
    match out {
        Some(b) => {
            *c.lock() = (now(), b.clone());
            ([(header::CONTENT_TYPE, "application/json")], b).into_response()
        }
        None => StatusCode::BAD_GATEWAY.into_response(),
    }
}
/// (v39) So the remote can sit on the phone's home screen like an app.
async fn r_manifest(Query(q): Query<HashMap<String, String>>) -> Response {
    let k = q.get("k").cloned().unwrap_or_default();
    let m = json!({ "name": "Meowzter remote", "short_name": "Meowzter", "start_url": format!("/remote?k={k}"), "display": "standalone", "background_color": "#0d0d10", "theme_color": "#0d0d10", "icons": [{ "src": "/r/icon.png", "sizes": "192x192", "type": "image/png" }] });
    ([(header::CONTENT_TYPE, "application/manifest+json")], m.to_string()).into_response()
}
async fn r_icon() -> Response {
    ([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "public, max-age=604800")], &include_bytes!("../hub/web/icon-192.png")[..]).into_response()
}
