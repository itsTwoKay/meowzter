//! Friends: other people running Meowzter, linked by an invite code.
//!
//! Each copy opens a second, small server (the "friends port", off until you turn Friends on) that
//! answers only friends: every request carries the friend's id and the secret made for them when
//! they joined. Through it friends see what each other are playing, look through each other's
//! albums and playlists, play each other's songs (sent as MP3, made on the fly from the files),
//! keep playlists together, and listen along to the same queue at the same moment.
//!
//! Either side being reachable is enough: each copy calls its friends every few seconds with what
//! it's playing and gets theirs back, so a friend behind a router you can't reach still shows up
//! as long as they can reach you.

use super::{json, App, Value};
use anyhow::{anyhow, Result};
use axum::{
    body::Body,
    extract::{Path as AxPath, Request},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tower::ServiceExt;
use tower_http::services::ServeFile;

#[path = "seal.rs"]
mod seal;

pub const DEFAULT_PORT: u16 = 47815;

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Friend {
    pub id: String,
    pub name: String,
    /// where they can be reached (tried in order; the one that answered goes first)
    #[serde(default)]
    pub addrs: Vec<String>,
    /// the secret they use when they call us
    pub tin: String,
    /// the secret we use when we call them
    pub tout: String,
    #[serde(default)]
    pub since: u64,
    /// what they're playing (as they last told us), and when we last heard from them
    #[serde(skip)]
    pub now: Value,
    #[serde(skip)]
    pub seen: u64,
    /// whether calling them works (false: they're only heard from when they call us)
    #[serde(skip)]
    pub reach: bool,
    /// online / away / offline, as they set it
    #[serde(skip)]
    pub status: String,
    /// their public key (for sealed traffic); empty until they've updated
    #[serde(default)]
    pub pk: String,
    /// they've sent us sealed requests, so plain ones claiming to be them are refused
    #[serde(default)]
    pub sealed: bool,
}
/// A message sent over the friends port (for friends without a Soulseek name).
#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Msg {
    pub out: bool,
    pub text: String,
    pub at: u64,
}
/// An album pinned to your profile, with what you wrote about it and what friends said.
#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Pin {
    pub id: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub cover: String,
    #[serde(default)]
    pub comment: String,
    #[serde(default)]
    pub at: u64,
    /// how to open it: the album's songs as a list a friend can play
    #[serde(default)]
    pub tracks: Vec<Value>,
    #[serde(default)]
    pub comments: Vec<Value>,
}
#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Shared {
    pub id: String,
    pub name: String,
    /// who keeps the real copy ("" = us)
    #[serde(default)]
    pub owner: String,
    #[serde(default)]
    pub members: Vec<String>,
    #[serde(default)]
    pub tracks: Vec<Value>,
    #[serde(default)]
    pub v: u64,
    /// its twin on Spotify, if it has one
    #[serde(default)]
    pub sp: String,
    #[serde(default)]
    pub image: String,
    /// (v37) the last change: who, what, when
    #[serde(default)]
    pub last: Value,
}
/// What friends see of you: a few words, your colour, your Soulseek name, and three pictures (kept
/// as files beside friends.json: a picture, a banner, and one for the full-screen view).
#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Profile {
    #[serde(default)]
    pub bio: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub slsk: String,
    #[serde(default)]
    pub lastfm: String,
    #[serde(default)]
    pub pins: Vec<Pin>,
    #[serde(default)]
    pub v: u64,
}
/// The four digits after a name (jam#0423): the same everywhere for one copy of Meowzter.
pub fn tag_of(id: &str) -> String {
    let n = u64::from_str_radix(id.get(..8).unwrap_or(id), 16).unwrap_or_else(|_| id.bytes().fold(7u64, |h, b| h.wrapping_mul(31).wrapping_add(b as u64)));
    format!("{:04}", n % 10_000)
}
/// Your best-rated songs (4 and 5 stars), for your profile.
fn rated() -> Vec<Value> {
    let Some(app) = b().app.get() else { return vec![] };
    let ratings = app.store.lock().user.ratings.clone();
    let lib = app.lib.read();
    let mut v: Vec<(u8, Value)> = ratings
        .iter()
        .filter(|(_, r)| **r >= 4)
        .filter_map(|(id, r)| lib.tracks.get(id).map(|t| (*r, json!({ "tid": t.id, "artist": t.artist, "title": t.title, "album": t.album, "ms": (t.duration * 1000.0) as u64, "rating": r, "aid": t.album_id }))))
        .collect();
    v.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1["artist"].as_str().cmp(&b.1["artist"].as_str())));
    v.into_iter().take(40).map(|x| x.1).collect()
}
const PICS: [&str; 3] = ["avatar", "banner", "full"];
fn pic_path(kind: &str) -> Option<PathBuf> {
    let dir = b().path.parent()?.join("profile");
    ["jpg", "png", "webp", "gif"].iter().map(|e| dir.join(format!("{kind}.{e}"))).find(|p| p.is_file())
}
fn profile_json() -> Value {
    let rated = rated();
    let has: serde_json::Map<String, Value> = PICS.iter().map(|k| (k.to_string(), json!(pic_path(k).is_some()))).collect();
    let d = b().d.lock();
    let status = if d.status.is_empty() { "online" } else { d.status.as_str() };
    json!({ "id": d.id, "name": d.name, "tag": tag_of(&d.id), "status": status, "bio": d.profile.bio, "color": d.profile.color, "slsk": d.profile.slsk, "lastfm": d.profile.lastfm, "pins": d.profile.pins, "rated": rated, "v": d.profile.v, "has": has })
}
fn pic_response(kind: &str) -> Response {
    if !PICS.contains(&kind) {
        return StatusCode::NOT_FOUND.into_response();
    }
    match pic_path(kind).and_then(|p| std::fs::read(&p).ok().map(|b| (p, b))) {
        Some((p, bytes)) => {
            let mime = match p.extension().and_then(|e| e.to_str()) { Some("png") => "image/png", Some("webp") => "image/webp", Some("gif") => "image/gif", _ => "image/jpeg" };
            ([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "max-age=600")], bytes).into_response()
        }
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

#[derive(Serialize, Deserialize, Clone, Default)]
struct Data {
    id: String,
    name: String,
    #[serde(default)]
    on: bool,
    #[serde(default)]
    port: u16,
    /// an address you typed (your public address or a tunnel), offered first in invites
    #[serde(default)]
    public: String,
    #[serde(default)]
    friends: Vec<Friend>,
    #[serde(default)]
    invites: Vec<(String, u64)>,
    /// a code anyone can use (for putting in your Soulseek profile), if you made one
    #[serde(default)]
    open_code: String,
    #[serde(default)]
    profile: Profile,
    /// online / away / offline (seen as offline by friends)
    #[serde(default)]
    status: String,
    /// messages with friends who have no Soulseek name, and how many are unread
    #[serde(default)]
    msgs: HashMap<String, Vec<Msg>>,
    #[serde(default)]
    unread: HashMap<String, u32>,
    /// the listening party you're hosting: anyone with its link can join (and becomes a friend)
    #[serde(default)]
    party: String,
    /// people asking to be your friend: their invite code, and how it came (directly, or a Soulseek message)
    #[serde(default)]
    requests: Vec<Value>,
    #[serde(default)]
    shared: Vec<Shared>,
    /// our X25519 secret key (see seal.rs)
    #[serde(default)]
    sk: String,
    /// don't ask the router to open the friends port
    #[serde(default)]
    no_upnp: bool,
    /// friends' reactions to what we played (newest first)
    #[serde(default)]
    reactions: Vec<Value>,
}

#[derive(Default)]
struct Live {
    /// what we're playing, from the page
    now: Value,
    /// the queue we're sharing (we're the host): who's listening, and songs they've asked for
    session: Value,
    listeners: HashMap<String, u64>,
    adds: Vec<Value>,
    /// the friend we're listening along with, their session as last fetched, and the clock offset
    listening: String,
    their: Value,
    offset_ms: i64,
    bound: u16,
    bind_error: String,
    /// the address the router opened for us (UPnP), and what happened
    upnp: String,
    upnp_note: String,
}

struct Buddies {
    path: PathBuf,
    d: Mutex<Data>,
    live: Mutex<Live>,
    app: OnceLock<Arc<App>>,
}
static B: OnceLock<Buddies> = OnceLock::new();
fn b() -> &'static Buddies {
    B.get().expect("buddies started")
}
fn now() -> u64 {
    super::library::now_secs()
}
fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}
fn secret() -> String {
    let mut x = [0u8; 18];
    let _ = getrandom::getrandom(&mut x);
    x.iter().map(|b| format!("{b:02x}")).collect()
}
fn save() {
    let d = b().d.lock().clone();
    let tmp = b().path.with_extension("tmp");
    if std::fs::write(&tmp, serde_json::to_vec_pretty(&d).unwrap_or_default()).is_ok() {
        let _ = std::fs::rename(&tmp, &b().path);
    }
}

/// Start (once): read the friends list and, if Friends is on, open the friends port and begin
/// keeping in touch.
pub fn init(dir: PathBuf, app: Arc<App>) {
    let path = dir.join("friends.json");
    let mut d: Data = std::fs::read(&path).ok().and_then(|x| serde_json::from_slice(&x).ok()).unwrap_or_default();
    if d.id.is_empty() {
        d.id = secret()[..12].to_string();
    }
    if d.name.is_empty() {
        d.name = std::env::var("USERNAME").or_else(|_| std::env::var("USER")).unwrap_or_else(|_| "Friend".into());
    }
    if d.sk.is_empty() {
        d.sk = seal::new_secret();
    }
    if d.port == 0 {
        d.port = std::env::var("CDSHELF_FRIENDS_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(DEFAULT_PORT);
    }
    let on = d.on;
    let _ = B.set(Buddies { path, d: Mutex::new(d), live: Mutex::new(Live::default()), app: OnceLock::new() });
    let _ = b().app.set(app);
    save();
    std::thread::Builder::new().name("friends".into()).spawn(keep_in_touch).ok();
    std::thread::Builder::new().name("upnp".into()).spawn(upnp_loop).ok();
    if on {
        tokio::spawn(listen());
    }
}

// ---------------------------------------------------------------- the friends port

async fn listen() {
    let port = b().d.lock().port;
    if b().live.lock().bound == port {
        return;
    }
    match tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
        Ok(l) => {
            {
                let mut lv = b().live.lock();
                lv.bound = port;
                lv.bind_error.clear();
            }
            let _ = axum::serve(l, peer_router()).await;
        }
        Err(e) => b().live.lock().bind_error = format!("Port {port} is taken ({e})"),
    }
}

/// What the friends port answers — also what answers friends' calls that come through the Hub.
fn peer_router() -> Router {
    Router::new()
                .route("/peer/hello", post(p_hello))
                .route("/peer/sync", post(p_sync))
                .route("/peer/library", get(p_library))
                .route("/peer/cover/{id}", get(p_cover))
                .route("/peer/stream/{id}", get(p_stream))
                .route("/peer/file/{id}", get(p_file))
                .route("/peer/shared/{id}", get(p_shared_get).put(p_shared_put))
                .route("/peer/shared/{id}/push", post(p_shared_push))
                .route("/peer/shared/{id}/here", post(p_shared_here))
                .route("/peer/session", get(p_session))
                .route("/peer/session/add", post(p_session_add))
                .route("/peer/profile", get(p_profile))
                .route("/peer/profile/{kind}", get(p_pic))
                .route("/peer/msg", post(p_msg))
                .route("/peer/request", post(p_request))
                .route("/peer/whois", get(p_whois))
                .route("/peer/pin/{pid}/comment", post(p_pin_comment))
                .route("/peer/relay", post(p_relay))
                .route("/peer/react", post(p_react))
                .route("/peer/rekey", post(p_rekey))
                .layer(axum::middleware::from_fn(sealing))
                .layer(axum::extract::DefaultBodyLimit::max(8 * 1024 * 1024))
}

// ---------------------------------------------------------------- through the Hub (see hub.rs)

pub fn my_id() -> String {
    b().d.lock().id.clone()
}
/// What the Hub is told about this copy: its id, name, public key, and the copies it counts as friends.
pub fn hub_card() -> (String, String, String, Vec<String>) {
    let d = b().d.lock();
    (d.id.clone(), d.name.clone(), seal::public_of(&d.sk), d.friends.iter().map(|f| f.id.clone()).collect())
}
/// Signed in to a Hub: Friends is on.
pub fn hub_signed_in() {
    let was = {
        let mut d = b().d.lock();
        std::mem::replace(&mut d.on, true)
    };
    if !was {
        save();
        tokio::spawn(listen());
    }
}
/// A friend request that came through the Hub, from its username there.
pub fn hub_request(code: &str, from: &str) {
    if !code.is_empty() {
        let _ = add_request(code, "hub", from);
    }
}
/// The current party's invite, for its web link ("" with no party).
pub fn party_code() -> String {
    let p = b().d.lock().party.clone();
    if p.is_empty() { p } else { invite_code(&p) }
}
/// One request as the friends port would take it, and its answer: (status, the answer's seal, body
/// as base64, content type).
pub async fn answer_frame(frame: &Value) -> (u16, String, String, String) {
    use base64::Engine;
    let method = frame["method"].as_str().filter(|m| ["GET", "POST", "PUT"].contains(m)).unwrap_or("GET");
    let path = frame["path"].as_str().filter(|p| p.starts_with("/peer/")).unwrap_or("/peer/none");
    let body = base64::engine::general_purpose::STANDARD.decode(frame["body"].as_str().unwrap_or_default()).unwrap_or_default();
    let mut rb = Request::builder().method(method).uri(path);
    for (k, v) in frame["headers"].as_object().into_iter().flatten() {
        if ["x-buddy", "x-seal", "content-type"].contains(&k.as_str()) {
            if let Some(v) = v.as_str() {
                rb = rb.header(k.as_str(), v);
            }
        }
    }
    let Ok(req) = rb.body(Body::from(body)) else { return (400, String::new(), String::new(), String::new()) };
    let Ok(resp) = peer_router().oneshot(req).await;
    let (parts, body) = resp.into_parts();
    let status = parts.status.as_u16();
    let hv = |k: &str| parts.headers.get(k).and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
    let (seal_h, ctype) = (hv("x-seal"), hv("content-type"));
    let bytes = axum::body::to_bytes(body, 24 * 1024 * 1024).await.unwrap_or_default();
    (status, seal_h, base64::engine::general_purpose::STANDARD.encode(&bytes), ctype)
}
/// The same request through the Hub: Some(status, answer seal, raw answer body).
fn via_hub(fid: &str, method: &str, path: &str, headers: &[(&'static str, String)], bytes: &[u8]) -> Option<(u16, Option<String>, Vec<u8>)> {
    use base64::Engine;
    let hs: serde_json::Map<String, Value> = headers.iter().map(|(k, v)| (k.to_lowercase(), json!(v))).collect();
    let frame = json!({ "method": method, "path": path, "headers": hs, "body": base64::engine::general_purpose::STANDARD.encode(bytes) });
    let (st, seal_h, body) = super::hub::call(fid, frame)?;
    if st == 0 {
        return None;
    }
    let raw = base64::engine::general_purpose::STANDARD.decode(body).unwrap_or_default();
    Some((st, (!seal_h.is_empty()).then_some(seal_h), raw))
}
/// When we last tried a friend's own addresses (a friend we only reach through the Hub is tried
/// directly now and then, in case that starts working).
fn direct_due(fid: &str) -> bool {
    static LAST: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    let mut m = LAST.get_or_init(Default::default).lock();
    let t = now();
    match m.get(fid) {
        Some(at) if t < at + 60 => false,
        _ => {
            m.insert(fid.to_string(), t);
            true
        }
    }
}
fn open_answer(key: Option<&[u8; 32]>, seal_h: Option<&str>, raw: Vec<u8>) -> Value {
    let plain = match (key, seal_h.and_then(seal::base_of)) {
        (Some(k), Some(b)) => seal::open_all(k, b, &raw).unwrap_or_default(),
        _ => raw,
    };
    serde_json::from_slice(&plain).unwrap_or(Value::Null)
}

/// The friend calling, if the request carries their id and secret.
fn who(h: &HeaderMap) -> Option<Friend> {
    let v = h.get("x-buddy")?.to_str().ok()?;
    let (id, tok) = v.split_once(' ')?;
    let d = b().d.lock();
    d.friends.iter().find(|f| f.id == id && !f.tin.is_empty() && f.tin == tok).cloned()
}
fn deny() -> Response {
    (StatusCode::UNAUTHORIZED, Json(json!({ "error": "Not a friend" }))).into_response()
}

#[derive(Deserialize)]
struct Hello {
    invite: String,
    id: String,
    name: String,
    #[serde(default)]
    addrs: Vec<String>,
    token: String,
    #[serde(default)]
    pk: String,
}
async fn p_hello(Json(r): Json<Hello>) -> Response {
    let mut d = b().d.lock();
    let open = (!d.open_code.is_empty() && d.open_code == r.invite) || (!d.party.is_empty() && d.party == r.invite);
    let ok = open || d.invites.iter().any(|(t, at)| *t == r.invite && now() < at + 7 * 86_400);
    if !ok || r.id.is_empty() || r.token.len() < 16 || r.id == d.id {
        return deny();
    }
    d.invites.retain(|(t, _)| *t != r.invite);
    let tin = secret();
    d.friends.retain(|f| f.id != r.id);
    d.friends.push(Friend { id: r.id, name: clean_name(&r.name), addrs: r.addrs.into_iter().take(6).collect(), tin: tin.clone(), tout: r.token, since: now(), pk: r.pk, ..Default::default() });
    let out = json!({ "id": d.id, "name": d.name, "token": tin, "pk": seal::public_of(&d.sk) });
    drop(d);
    save();
    super::hub::nudge();
    Json(out).into_response()
}
fn clean_name(s: &str) -> String {
    let n: String = s.chars().filter(|c| !c.is_control()).take(40).collect();
    if n.trim().is_empty() { "Friend".into() } else { n.trim().to_string() }
}

/// A friend checking in: they tell us what they're playing, we tell them ours (and the playlists we
/// share with them, and the queue if they're listening along).
async fn p_sync(h: HeaderMap, Json(r): Json<Value>) -> Response {
    let Some(f) = who(&h) else { return deny() };
    let t = now();
    let mut learned_pk = false;
    {
        let mut d = b().d.lock();
        if let Some(x) = d.friends.iter_mut().find(|x| x.id == f.id) {
            x.now = r["now"].clone();
            x.seen = t;
            x.status = r["status"].as_str().unwrap_or("online").to_string();
            if let Some(n) = r["name"].as_str() {
                x.name = clean_name(n);
            }
            // a friend from before keys existed: their key comes with their first check-in after updating
            if x.pk.is_empty() {
                if let Some(k) = r["pk"].as_str().filter(|k| k.len() == 43) {
                    x.pk = k.to_string();
                    learned_pk = true;
                }
            }
            if let Some(a) = r["addrs"].as_array() {
                let mut addrs: Vec<String> = a.iter().filter_map(|v| v.as_str().map(String::from)).take(6).collect();
                // the address that last worked for us stays first
                if x.reach {
                    if let Some(w) = x.addrs.first().cloned() {
                        addrs.retain(|y| *y != w);
                        addrs.insert(0, w);
                    }
                }
                for old in &x.addrs {
                    if !addrs.contains(old) {
                        addrs.push(old.clone());
                    }
                }
                addrs.truncate(8);
                x.addrs = addrs;
            }
        }
    }
    if learned_pk {
        save();
    }
    let (my_id, my_name, shared, my_pk) = {
        let me = b().d.lock();
        let shared: Vec<Value> = me.shared.iter().filter(|s| s.owner.is_empty() && s.members.contains(&f.id)).map(|s| json!({ "id": s.id, "name": s.name, "v": s.v })).collect();
        (me.id.clone(), me.name.clone(), shared, seal::public_of(&me.sk))
    };
    // (the friends list and the live state are never held at once the other way round)
    let my_st = my_status();
    let mut lv = b().live.lock();
    if r["listening"].as_bool() == Some(true) {
        lv.listeners.insert(f.id.clone(), t);
    } else {
        lv.listeners.remove(&f.id);
    }
    let (status, now) = my_presence(my_st, &lv);
    Json(json!({ "id": my_id, "name": my_name, "status": status, "now": now, "shared": shared, "hosting": !lv.session.is_null(), "t": now_ms(), "pk": my_pk })).into_response()
}

async fn p_profile(h: HeaderMap) -> Response {
    if who(&h).is_none() {
        return deny();
    }
    Json(profile_json()).into_response()
}
async fn p_pic(h: HeaderMap, AxPath(kind): AxPath<String>) -> Response {
    if who(&h).is_none() {
        return deny();
    }
    pic_response(&kind)
}
async fn p_library(h: HeaderMap) -> Response {
    if who(&h).is_none() {
        return deny();
    }
    let app = b().app.get().unwrap().clone();
    let v = tokio::task::spawn_blocking(move || {
        let lib = app.lib.read();
        let albums: Vec<Value> = lib
            .albums
            .iter()
            .map(|a| {
                let tracks: Vec<Value> = a.tracks.iter().filter_map(|id| lib.tracks.get(id)).map(|t| json!({ "id": t.id, "title": t.title, "artist": t.artist, "no": t.track, "disc": t.disc, "ms": (t.duration * 1000.0) as u64 })).collect();
                json!({ "id": a.id, "title": a.title, "artist": a.artist, "year": a.year, "genre": a.genre, "has_art": a.has_art, "format": a.format, "tracks": tracks })
            })
            .collect();
        let st = app.store.lock();
        let desc = |id: &String| lib.tracks.get(id).map(|t| json!({ "tid": t.id, "artist": t.artist, "title": t.title, "album": t.album, "ms": (t.duration * 1000.0) as u64 }));
        let mut pls: Vec<Value> = st.user.playlists.iter().map(|p| json!({ "id": format!("pl:{}", p.id), "name": p.name, "tracks": p.tracks.iter().filter_map(desc).collect::<Vec<_>>() })).collect();
        for p in super::online::imports::load() {
            pls.push(json!({ "id": format!("im:{}", p["id"].as_str().unwrap_or("")), "name": p["name"], "service": p["service"], "image": p["image"], "tracks": p["tracks"] }));
        }
        json!({ "albums": albums, "playlists": pls })
    })
    .await
    .unwrap_or(Value::Null);
    Json(v).into_response()
}
async fn p_cover(h: HeaderMap, AxPath(id): AxPath<String>) -> Response {
    if who(&h).is_none() {
        return deny();
    }
    let app = b().app.get().unwrap().clone();
    match tokio::task::spawn_blocking(move || super::sized_cover(&app, &id, 420, "", 86)).await.ok().flatten() {
        Some((bytes, mime)) => ([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "max-age=86400".into())], bytes).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

fn ffmpeg() -> Option<PathBuf> {
    let name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    let local = super::online::fetchers::tools_dir().join(name);
    if local.is_file() {
        return Some(local);
    }
    super::online::fetchers::has_ffmpeg().then(|| PathBuf::from(name))
}
static MAKING: OnceLock<Mutex<HashMap<String, Arc<(Mutex<bool>, parking_lot::Condvar)>>>> = OnceLock::new();
/// A song as a 192 kbps MP3 (made once and kept for a while), so a friend gets the very same
/// recording without the size of a lossless file. Without ffmpeg the file itself is sent.
fn lossy(id: &str, src: &str) -> PathBuf {
    let Some(ff) = ffmpeg() else { return PathBuf::from(src) };
    let dir = b().path.parent().unwrap().join("friendcache");
    let _ = std::fs::create_dir_all(&dir);
    let out = dir.join(format!("{id}.mp3"));
    if out.is_file() {
        return out;
    }
    let m = MAKING.get_or_init(Default::default);
    let (job, first) = {
        let mut g = m.lock();
        match g.get(id) {
            Some(j) => (j.clone(), false),
            None => {
                let j = Arc::new((Mutex::new(false), parking_lot::Condvar::new()));
                g.insert(id.to_string(), j.clone());
                (j, true)
            }
        }
    };
    if first {
        let part = dir.join(format!("{id}.part.mp3"));
        let mut c = std::process::Command::new(ff);
        c.args(["-hide_banner", "-loglevel", "error", "-y", "-i"]).arg(src).args(["-vn", "-map_metadata", "-1", "-c:a", "libmp3lame", "-b:a", "192k", "-f", "mp3"]).arg(&part);
        c.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        super::online::fetchers::hide(&mut c);
        let ok = c.status().is_ok_and(|s| s.success());
        if ok {
            let _ = std::fs::rename(&part, &out);
        } else {
            let _ = std::fs::remove_file(&part);
        }
        *job.0.lock() = true;
        job.1.notify_all();
        m.lock().remove(id);
        prune(&dir);
    } else {
        let mut g = job.0.lock();
        while !*g {
            job.1.wait_for(&mut g, Duration::from_secs(60));
            break;
        }
    }
    if out.is_file() { out } else { PathBuf::from(src) }
}
/// Keep the made copies under about 2 GB (oldest go first).
fn prune(dir: &std::path::Path) {
    let mut files: Vec<(std::time::SystemTime, u64, PathBuf)> = std::fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|e| { let m = e.metadata().ok()?; Some((m.modified().ok()?, m.len(), e.path())) }).collect();
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    files.sort();
    for (_, n, p) in files {
        if total < 2_000_000_000 {
            break;
        }
        let _ = std::fs::remove_file(p);
        total = total.saturating_sub(n);
    }
}
async fn p_stream(h: HeaderMap, AxPath(id): AxPath<String>, req: Request) -> Response {
    if who(&h).is_none() {
        return deny();
    }
    let app = b().app.get().unwrap().clone();
    let Some(src) = app.lib.read().tracks.get(&id).map(|t| t.path.clone()) else { return StatusCode::NOT_FOUND.into_response() };
    let file = tokio::task::spawn_blocking(move || lossy(&id, &src)).await.unwrap_or_default();
    let mime = if file.extension().is_some_and(|e| e == "mp3") { "audio/mpeg" } else { "application/octet-stream" };
    match ServeFile::new(file).oneshot(req).await {
        Ok(r) => {
            let mut r = r.map(Body::new).into_response();
            if mime == "audio/mpeg" {
                r.headers_mut().insert(header::CONTENT_TYPE, header::HeaderValue::from_static("audio/mpeg"));
            }
            r
        }
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
/// (v33) A song's own file, as it is (not the streaming copy): for "Download from <friend>".
async fn p_file(h: HeaderMap, AxPath(id): AxPath<String>, req: Request) -> Response {
    if who(&h).is_none() {
        return deny();
    }
    let app = b().app.get().unwrap().clone();
    let Some(src) = app.lib.read().tracks.get(&id).map(|t| t.path.clone()) else { return StatusCode::NOT_FOUND.into_response() };
    let name = std::path::Path::new(&src).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    match ServeFile::new(&src).oneshot(req).await {
        Ok(r) => {
            let mut r = r.map(Body::new).into_response();
            if let Ok(v) = header::HeaderValue::from_str(&pct(&name)) {
                r.headers_mut().insert("x-name", v);
            }
            r
        }
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

/// (v33) Songs being copied from friends: what, how far along, and how it ended.
static SAVES: OnceLock<Mutex<Vec<Value>>> = OnceLock::new();
fn saves() -> &'static Mutex<Vec<Value>> {
    SAVES.get_or_init(Default::default)
}
async fn saves_get() -> Json<Value> {
    Json(json!({ "saves": saves().lock().clone() }))
}
fn safe_part(s: &str) -> String {
    let t: String = s.chars().map(|c| if r#"<>:"/\|?*"#.contains(c) || c.is_control() { '_' } else { c }).collect();
    let t = t.trim().trim_end_matches('.').to_string();
    if t.is_empty() { "Unknown".into() } else { t.chars().take(120).collect() }
}
/// (v33) Download songs from a friend: their own files, into your downloads folder
/// (Artist/Album/file), one after another. Progress is in /api/buddy/saves.
async fn f_save(AxPath(fid): AxPath<String>, Json(r): Json<Value>) -> Json<Value> {
    let list = r["tracks"].as_array().cloned().unwrap_or_default();
    let mut ids = vec![];
    for t in &list {
        let id = secret()[..10].to_string();
        saves().lock().push(json!({ "id": id, "fid": fid, "tid": t["tid"], "title": t["title"], "artist": t["artist"], "album": t["album"], "pct": 0, "state": "waiting" }));
        ids.push(id);
    }
    tokio::spawn(async move {
        use futures_util::StreamExt;
        for (t, id) in list.iter().zip(ids) {
            let set = |k: &str, v: Value| {
                if let Some(x) = saves().lock().iter_mut().find(|x| x["id"] == id.as_str()) {
                    x[k] = v;
                }
            };
            set("state", json!("getting"));
            let tid = t["tid"].as_str().unwrap_or_default().to_string();
            let resp = relay(fid.clone(), format!("/peer/file/{}", pct(&tid)), None).await;
            if !resp.status().is_success() {
                set("state", json!("failed"));
                continue;
            }
            let total: u64 = resp.headers().get("content-length").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).unwrap_or(0);
            let name = resp.headers().get("x-name").and_then(|v| v.to_str().ok()).map(|v| percent_decode(v)).filter(|n| !n.is_empty()).unwrap_or_else(|| format!("{}.mp3", t["title"].as_str().unwrap_or("song")));
            let dir = crate::online::engine::downloads_dir()
                .join(safe_part(t["artist"].as_str().unwrap_or("Unknown")))
                .join(safe_part(t["album"].as_str().filter(|a| !a.is_empty()).unwrap_or("Singles")));
            let _ = std::fs::create_dir_all(&dir);
            let out = dir.join(safe_part(&name));
            let tmp = out.with_extension("part");
            let Ok(mut f) = std::fs::File::create(&tmp) else {
                set("state", json!("failed"));
                continue;
            };
            let mut body = resp.into_body().into_data_stream();
            let (mut got, mut ok) = (0u64, true);
            while let Some(chunk) = body.next().await {
                match chunk {
                    Ok(c) => {
                        use std::io::Write;
                        if f.write_all(&c).is_err() {
                            ok = false;
                            break;
                        }
                        got += c.len() as u64;
                        if total > 0 {
                            set("pct", json!((got * 100 / total).min(99)));
                        }
                    }
                    Err(_) => {
                        ok = false;
                        break;
                    }
                }
            }
            drop(f);
            if ok && got > 0 && std::fs::rename(&tmp, &out).is_ok() {
                set("pct", json!(100));
                set("state", json!("done"));
                set("path", json!(out.to_string_lossy()));
            } else {
                let _ = std::fs::remove_file(&tmp);
                set("state", json!("failed"));
            }
        }
    });
    Json(json!({ "ok": true }))
}
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

async fn p_shared_get(h: HeaderMap, AxPath(id): AxPath<String>) -> Response {
    let Some(f) = who(&h) else { return deny() };
    let d = b().d.lock();
    match d.shared.iter().find(|s| s.id == id && s.owner.is_empty() && s.members.contains(&f.id)) {
        Some(s) => Json(json!(s)).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}
async fn p_shared_put(h: HeaderMap, AxPath(id): AxPath<String>, Json(r): Json<Value>) -> Response {
    let Some(f) = who(&h) else { return deny() };
    let out = {
        let mut d = b().d.lock();
        let Some(s) = d.shared.iter_mut().find(|s| s.id == id && s.owner.is_empty() && s.members.contains(&f.id)) else { return StatusCode::NOT_FOUND.into_response() };
        if let Some(ops) = r["ops"].as_array() {
            apply_ops(s, ops, &f.name);
            s.v += 1;
        } else if let Some(t) = r["tracks"].as_array() {
            s.tracks = t.iter().take(5000).cloned().collect();
            key_items(&mut s.tracks);
            s.last = json!({ "by": f.name, "what": "changed it", "at": now() });
            s.v += 1;
        }
        json!(s)
    };
    save();
    push_shared(&id, &f.id);
    Json(out).into_response()
}
// ---- (v37) shared playlists, edited together live. Every song in one has a key, and a change is made
// by song (add these, take out that one, move this one before that one) where the real copy is kept,
// so two friends adding at the same moment both land. The keeper sends the new list to everyone at
// once, and whoever has it open asks every couple of seconds who else is looking.
fn key_items(ts: &mut [Value]) {
    for t in ts.iter_mut() {
        if t.is_object() && t["k"].as_str().is_none_or(str::is_empty) {
            t["k"] = json!(secret()[..10].to_string());
        }
    }
}
fn apply_ops(s: &mut Shared, ops: &[Value], by: &str) {
    let keys = |v: &Value| -> Vec<String> {
        match v {
            Value::String(k) => vec![k.clone()],
            Value::Array(a) => a.iter().filter_map(|x| x.as_str().map(String::from)).collect(),
            _ => vec![],
        }
    };
    let mut said = vec![];
    for op in ops {
        match op["op"].as_str().unwrap_or("") {
            "add" => {
                let mut items: Vec<Value> = op["items"].as_array().cloned().unwrap_or_default().into_iter().filter(Value::is_object).take(500).collect();
                key_items(&mut items);
                let n = items.len();
                let at = op["before"].as_str().and_then(|k| s.tracks.iter().position(|t| t["k"] == k)).unwrap_or(s.tracks.len());
                for (i, it) in items.into_iter().enumerate() {
                    s.tracks.insert(at + i, it);
                }
                s.tracks.truncate(5000);
                if n > 0 {
                    said.push(if n == 1 { "added a song".to_string() } else { format!("added {n} songs") });
                }
            }
            "remove" => {
                let ks = keys(&op["k"]);
                let before = s.tracks.len();
                s.tracks.retain(|t| !ks.iter().any(|k| t["k"] == k.as_str()));
                let n = before - s.tracks.len();
                if n > 0 {
                    said.push(if n == 1 { "took out a song".to_string() } else { format!("took out {n} songs") });
                }
            }
            "move" => {
                let ks = keys(&op["k"]);
                let mut moving = vec![];
                for k in &ks {
                    if let Some(i) = s.tracks.iter().position(|t| t["k"] == k.as_str()) {
                        moving.push(s.tracks.remove(i));
                    }
                }
                if moving.is_empty() {
                    continue;
                }
                let at = op["before"].as_str().and_then(|k| s.tracks.iter().position(|t| t["k"] == k)).unwrap_or(s.tracks.len());
                for (i, it) in moving.into_iter().enumerate() {
                    s.tracks.insert(at + i, it);
                }
                said.push("changed the order".to_string());
            }
            "name" => {
                if let Some(n) = op["name"].as_str().map(clean_name).filter(|n| !n.is_empty()) {
                    s.name = n;
                    said.push("renamed it".to_string());
                }
            }
            _ => {}
        }
    }
    key_items(&mut s.tracks);
    if !said.is_empty() {
        s.last = json!({ "by": by, "what": said.join(", "), "at": now() });
    }
}
/// Ours changed: everyone it's shared with gets the new list now (not at their next check).
fn push_shared(id: &str, skip: &str) {
    let (body, members) = {
        let d = b().d.lock();
        let Some(s) = d.shared.iter().find(|s| s.id == id && s.owner.is_empty()) else { return };
        (json!(s), s.members.clone())
    };
    for m in members.into_iter().filter(|m| m != skip) {
        let (body, path) = (body.clone(), format!("/peer/shared/{id}/push"));
        std::thread::spawn(move || {
            let _ = call(&m, "POST", &path, Some(&body));
        });
    }
}
async fn p_shared_push(h: HeaderMap, AxPath(id): AxPath<String>, Json(r): Json<Value>) -> Response {
    let Some(f) = who(&h) else { return deny() };
    let Ok(mut s) = serde_json::from_value::<Shared>(r) else { return StatusCode::BAD_REQUEST.into_response() };
    {
        let mut d = b().d.lock();
        let ours = d.shared.iter().any(|x| x.id == id && x.owner == f.id) || s.members.contains(&d.id);
        if s.id != id || !ours {
            return StatusCode::NOT_FOUND.into_response();
        }
        s.owner = f.id.clone();
        d.shared.retain(|x| !(x.id == id && x.owner == f.id));
        d.shared.push(s);
    }
    save();
    Json(json!({ "ok": true })).into_response()
}
/// Who has a shared playlist open right now (by name), as its keeper knows.
static HERE: std::sync::LazyLock<Mutex<HashMap<String, HashMap<String, u64>>>> = std::sync::LazyLock::new(Default::default);
fn here_now(id: &str, name: &str) -> Vec<String> {
    let t = now();
    let mut h = HERE.lock();
    let m = h.entry(id.to_string()).or_default();
    if !name.is_empty() {
        m.insert(name.to_string(), t);
    }
    m.retain(|_, at| t < *at + 8);
    let mut v: Vec<String> = m.keys().cloned().collect();
    v.sort();
    v
}
async fn p_shared_here(h: HeaderMap, AxPath(id): AxPath<String>) -> Response {
    let Some(f) = who(&h) else { return deny() };
    let v = {
        let d = b().d.lock();
        match d.shared.iter().find(|s| s.id == id && s.owner.is_empty() && s.members.contains(&f.id)) {
            Some(s) => s.v,
            None => return StatusCode::NOT_FOUND.into_response(),
        }
    };
    Json(json!({ "v": v, "here": here_now(&id, &f.name) })).into_response()
}
/// The page has a shared playlist open: say so, and hear who else has, and whether it changed.
async fn shared_here(AxPath(id): AxPath<String>) -> Response {
    let (owner, mine_v, me) = {
        let d = b().d.lock();
        let Some(s) = d.shared.iter().find(|s| s.id == id) else { return StatusCode::NOT_FOUND.into_response() };
        (s.owner.clone(), s.v, d.name.clone())
    };
    if owner.is_empty() {
        let here: Vec<String> = here_now(&id, &me).into_iter().filter(|n| *n != me).collect();
        return Json(json!({ "v": mine_v, "here": here })).into_response();
    }
    let (o2, id2) = (owner.clone(), id.clone());
    let res = tokio::task::spawn_blocking(move || -> Option<Value> {
        let v = call(&o2, "POST", &format!("/peer/shared/{id2}/here"), Some(&json!({}))).ok()?;
        // missed a change (they couldn't reach us): fetch it now
        if v["v"].as_u64().is_some_and(|x| x != mine_v) {
            if let Ok(full) = call(&o2, "GET", &format!("/peer/shared/{id2}"), None) {
                if let Ok(mut s) = serde_json::from_value::<Shared>(full) {
                    s.owner = o2.clone();
                    let mut d = b().d.lock();
                    d.shared.retain(|x| !(x.id == s.id && x.owner == o2));
                    d.shared.push(s);
                    drop(d);
                    save();
                }
            }
        }
        Some(v)
    })
    .await
    .ok()
    .flatten();
    let v = b().d.lock().shared.iter().find(|s| s.id == id).map(|s| s.v).unwrap_or(mine_v);
    let here: Vec<String> = res.as_ref().and_then(|r| r["here"].as_array().cloned()).unwrap_or_default().iter().filter_map(|x| x.as_str().map(String::from)).filter(|n| *n != me).collect();
    Json(json!({ "v": v, "here": here, "reach": res.is_some() })).into_response()
}
async fn p_session(h: HeaderMap) -> Response {
    let Some(f) = who(&h) else { return deny() };
    let names: HashMap<String, String> = b().d.lock().friends.iter().map(|x| (x.id.clone(), x.name.clone())).collect();
    let (my_id, my_name) = {
        let d = b().d.lock();
        (d.id.clone(), d.name.clone())
    };
    let mut lv = b().live.lock();
    lv.listeners.insert(f.id, now());
    let mut s = lv.session.clone();
    if !s.is_null() {
        s["t"] = json!(now_ms());
        // who's in: the host, then everyone listening
        let mut members = vec![json!({ "id": my_id, "name": my_name, "tag": tag_of(&my_id), "host": true })];
        for id in lv.listeners.keys() {
            members.push(json!({ "id": id, "name": names.get(id).cloned().unwrap_or_else(|| "Friend".into()), "tag": tag_of(id) }));
        }
        s["members"] = json!(members);
    }
    Json(s).into_response()
}
async fn p_session_add(h: HeaderMap, Json(r): Json<Value>) -> Response {
    let Some(f) = who(&h) else { return deny() };
    let mut lv = b().live.lock();
    if lv.session.is_null() {
        return StatusCode::CONFLICT.into_response();
    }
    let mut t = r["track"].clone();
    t["by"] = json!(f.name);
    if lv.adds.len() < 200 {
        lv.adds.push(t);
    }
    Json(json!({ "ok": true })).into_response()
}

/// What friends are told: your status, and what's playing (nothing while you appear offline).
fn my_status() -> String {
    let st = b().d.lock().status.clone();
    if st.is_empty() { "online".to_string() } else { st }
}
fn my_presence(st: String, lv: &Live) -> (String, Value) {
    let now = if st == "offline" { Value::Null } else { lv.now.clone() };
    (st, now)
}
/// Someone asking to be your friend (anyone can: it only adds a request you can say yes or no to).
async fn p_request(Json(r): Json<Value>) -> Response {
    let code = r["code"].as_str().unwrap_or_default().to_string();
    match add_request(&code, "direct", "") {
        Ok(_) => Json(json!({ "ok": true })).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}
/// What's inside an invite code: who made it, where they are, the secret.
fn decode_code(code: &str) -> Option<Value> {
    use base64::Engine;
    let raw = code.trim().rsplit('/').next().unwrap_or(code).trim_start_matches("cdshelf-");
    let v: Value = serde_json::from_slice(&base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(raw.trim_end_matches('=')).ok()?).ok()?;
    (v["id"].is_string() && v["inv"].is_string()).then_some(v)
}
fn add_request(code: &str, via: &str, user: &str) -> Result<Value> {
    let v = decode_code(code).ok_or_else(|| anyhow!("That isn't a friend request"))?;
    let id = v["id"].as_str().unwrap_or_default().to_string();
    let out = {
        let mut d = b().d.lock();
        if id == d.id || d.friends.iter().any(|f| f.id == id) {
            return Ok(json!({ "known": true }));
        }
        d.requests.retain(|x| x["id"].as_str() != Some(&id));
        if d.requests.len() >= 50 {
            d.requests.remove(0);
        }
        let req = json!({ "id": id, "name": clean_name(v["name"].as_str().unwrap_or("Someone")), "tag": tag_of(&id), "code": format!("cdshelf-{}", code.trim().rsplit('/').next().unwrap_or(code).trim_start_matches("cdshelf-")), "via": via, "user": user, "at": now() });
        d.requests.push(req.clone());
        req
    };
    save();
    Ok(out)
}
/// "Do you know name#1234?" — asked of friends, to find someone by their Meowzter name.
async fn p_whois(h: HeaderMap, axum::extract::Query(q): axum::extract::Query<HashMap<String, String>>) -> Response {
    if who(&h).is_none() {
        return deny();
    }
    let want = q.get("q").cloned().unwrap_or_default().to_lowercase();
    let (wname, wtag) = want.split_once('#').map(|(a, b)| (a.trim().to_string(), b.trim().to_string())).unwrap_or((want.trim().to_string(), String::new()));
    let hit = |id: &str, name: &str| name.to_lowercase() == wname && (wtag.is_empty() || tag_of(id) == wtag);
    let d = b().d.lock();
    let found: Vec<Value> = d.friends.iter().filter(|f| hit(&f.id, &f.name)).map(|f| json!({ "id": f.id, "name": f.name, "tag": tag_of(&f.id), "addrs": f.addrs })).collect();
    Json(json!({ "found": found })).into_response()
}
async fn p_msg(h: HeaderMap, Json(r): Json<Value>) -> Response {
    let Some(f) = who(&h) else { return deny() };
    let text: String = r["text"].as_str().unwrap_or_default().chars().take(4000).collect();
    if text.trim().is_empty() {
        return StatusCode::BAD_REQUEST.into_response();
    }
    {
        let mut d = b().d.lock();
        let log = d.msgs.entry(f.id.clone()).or_default();
        log.push(Msg { out: false, text, at: now() });
        if log.len() > 500 {
            log.drain(..log.len() - 500);
        }
        *d.unread.entry(f.id.clone()).or_default() += 1;
    }
    save();
    Json(json!({ "ok": true })).into_response()
}
async fn p_pin_comment(h: HeaderMap, AxPath(pid): AxPath<String>, Json(r): Json<Value>) -> Response {
    let Some(f) = who(&h) else { return deny() };
    add_comment(&pid, &f.id, &f.name, r["text"].as_str().unwrap_or_default())
}
fn add_comment(pid: &str, by_id: &str, by: &str, text: &str) -> Response {
    let text: String = text.trim().chars().take(600).collect();
    if text.is_empty() {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let out = {
        let mut d = b().d.lock();
        let Some(p) = d.profile.pins.iter_mut().find(|p| p.id == pid) else { return StatusCode::NOT_FOUND.into_response() };
        p.comments.push(json!({ "by": by, "by_id": by_id, "tag": tag_of(by_id), "text": text, "at": now() }));
        if p.comments.len() > 100 {
            p.comments.remove(0);
        }
        let out = json!(p);
        d.profile.v += 1;
        out
    };
    save();
    Json(out).into_response()
}

// ---------------------------------------------------------------- calling friends

fn agent() -> &'static ureq::Agent {
    static A: OnceLock<ureq::Agent> = OnceLock::new();
    A.get_or_init(|| ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(5))).timeout_connect(Some(Duration::from_secs(3))).http_status_as_error(false).build().new_agent())
}
/// The key we share with a friend, if both of us have one.
fn key_for(f: &Friend) -> Option<[u8; 32]> {
    if f.pk.is_empty() {
        return None;
    }
    let sk = b().d.lock().sk.clone();
    seal::shared(&sk, &f.pk)
}
/// Headers and body for one request to a friend: sealed when we can, the old way when they haven't updated.
fn prepare(f: &Friend, key: Option<&[u8; 32]>, method: &str, path: &str, body: Option<&Value>) -> (Vec<(&'static str, String)>, Vec<u8>) {
    let me = b().d.lock().id.clone();
    let plain = body.map(|v| v.to_string().into_bytes()).unwrap_or_default();
    match key {
        Some(k) => {
            let st = seal::stamp(k, method, path, now());
            let base = seal::base_of(&st).unwrap_or_default();
            let sealed = if plain.is_empty() { vec![] } else { seal::seal_all(k, base, &plain) };
            (vec![("X-Buddy", format!("{me} sealed")), ("X-Seal", st), ("Content-Type", "application/x-cdshelf-sealed".into())], sealed)
        }
        None => (vec![("X-Buddy", format!("{me} {}", f.tout)), ("Content-Type", "application/json".into())], plain),
    }
}
fn send(agent: &ureq::Agent, url: &str, method: &str, headers: &[(&'static str, String)], body: &[u8]) -> Result<ureq::http::Response<ureq::Body>, ureq::Error> {
    match method {
        "GET" => {
            let mut r = agent.get(url);
            for (k, v) in headers {
                r = r.header(*k, v);
            }
            r.call()
        }
        _ => {
            let mut r = if method == "PUT" { agent.put(url) } else { agent.post(url) };
            for (k, v) in headers {
                r = r.header(*k, v);
            }
            r.send(body)
        }
    }
}
/// A friend's answer, opened if it came sealed.
fn answer(resp: &mut ureq::http::Response<ureq::Body>, key: Option<&[u8; 32]>) -> Value {
    let base = resp.headers().get("x-seal").and_then(|v| v.to_str().ok()).and_then(seal::base_of);
    let raw = resp.body_mut().with_config().limit(96 * 1024 * 1024).read_to_vec().unwrap_or_default();
    let plain = match (key, base) {
        (Some(k), Some(b)) => seal::open_all(k, b, &raw).unwrap_or_default(),
        _ => raw,
    };
    serde_json::from_slice(&plain).unwrap_or(Value::Null)
}
/// Ask a friend something, trying each address they gave until one answers — and when none does,
/// asking a friend we have in common to pass it on (sealed, so they can't read it).
fn call(fid: &str, method: &str, path: &str, body: Option<&Value>) -> Result<Value> {
    call_via(fid, method, path, body, true)
}
fn call_via(fid: &str, method: &str, path: &str, body: Option<&Value>, may_relay: bool) -> Result<Value> {
    let f = b().d.lock().friends.iter().find(|f| f.id == fid).cloned().ok_or_else(|| anyhow!("Not a friend"))?;
    let key = key_for(&f);
    let mut last = anyhow!("{} can't be reached", f.name);
    // (for tests: pretend a friend can't be reached directly)
    let cut = std::env::var("CDSHELF_TEST_UNREACHABLE").is_ok_and(|v| v.split(',').any(|x| x == fid));
    // through the Hub: straight away for a friend we haven't reached directly lately
    let hub_try = |last: &mut anyhow::Error| -> Option<Result<Value>> {
        let (hs, bytes) = prepare(&f, key.as_ref(), method, path, body);
        let (st, seal_h, raw) = via_hub(fid, method, path, &hs, &bytes)?;
        if st == 401 {
            return Some(Err(anyhow!("{} doesn't have you as a friend any more", f.name)));
        }
        if st >= 300 {
            *last = anyhow!("{} answered {st}", f.name);
            return None;
        }
        Some(Ok(open_answer(key.as_ref(), seal_h.as_deref(), raw)))
    };
    let hub_first = super::hub::up() && (cut || !f.reach || f.addrs.is_empty()) && (cut || f.addrs.is_empty() || !direct_due(fid));
    if hub_first {
        if let Some(r) = hub_try(&mut last) {
            return r;
        }
    }
    for a in f.addrs.iter().filter(|_| !cut) {
        let url = format!("http://{a}{path}");
        let (hs, bytes) = prepare(&f, key.as_ref(), method, path, body);
        match send(agent(), &url, method, &hs, &bytes) {
            Ok(mut resp) if resp.status().as_u16() < 300 => {
                let v = answer(&mut resp, key.as_ref());
                // the address that worked goes first next time
                let mut d = b().d.lock();
                if let Some(x) = d.friends.iter_mut().find(|x| x.id == fid) {
                    x.reach = true;
                    if x.addrs.first() != Some(a) {
                        x.addrs.retain(|y| y != a);
                        x.addrs.insert(0, a.clone());
                    }
                }
                return Ok(v);
            }
            Ok(resp) if resp.status().as_u16() == 401 => {
                if key.is_none() && learn_pk(fid, &resp) {
                    return call_via(fid, method, path, body, may_relay);
                }
                if key.is_some() && may_relay && resp.headers().contains_key("x-seal-rekey") && rekey_with(fid) {
                    return call_via(fid, method, path, body, false);
                }
                return Err(anyhow!("{} doesn't have you as a friend any more", f.name));
            }
            Ok(resp) => last = anyhow!("{} answered {}", f.name, resp.status().as_u16()),
            Err(e) => last = anyhow!("{} can't be reached ({e})", f.name),
        }
    }
    if let Some(x) = b().d.lock().friends.iter_mut().find(|x| x.id == fid) {
        x.reach = false;
    }
    if !hub_first {
        if let Some(r) = hub_try(&mut last) {
            return r;
        }
    }
    // neither of us can reach the other: through a friend we both have
    if let (true, Some(k)) = (may_relay, key.as_ref()) {
        let others: Vec<String> = b().d.lock().friends.iter().filter(|c| c.id != fid && c.reach && !c.pk.is_empty()).map(|c| c.id.clone()).collect();
        for c in others {
            use base64::Engine;
            let (hs, bytes) = prepare(&f, Some(k), method, path, body);
            let st = hs.iter().find(|h| h.0 == "X-Seal").map(|h| h.1.clone()).unwrap_or_default();
            let rb = json!({ "to": fid, "method": method, "path": path, "seal": st, "body": base64::engine::general_purpose::STANDARD.encode(&bytes) });
            let Ok(v) = call_via(&c, "POST", "/peer/relay", Some(&rb), false) else { continue };
            let status = v["status"].as_u64().unwrap_or(0);
            if status == 401 {
                return Err(anyhow!("{} doesn't have you as a friend any more", f.name));
            }
            if status == 0 || status >= 300 {
                continue;
            }
            let raw = base64::engine::general_purpose::STANDARD.decode(v["body"].as_str().unwrap_or_default()).unwrap_or_default();
            let plain = v["seal"].as_str().and_then(seal::base_of).and_then(|b| seal::open_all(k, b, &raw)).unwrap_or_default();
            return Ok(serde_json::from_slice(&plain).unwrap_or(Value::Null));
        }
    }
    Err(last)
}
/// A friend whose key changed (reinstalled, data lost) proves who they are with the secret made
/// when you became friends, and gives the new key.
async fn p_rekey(h: HeaderMap, Json(r): Json<Value>) -> Response {
    let Some(f) = who(&h) else { return deny() };
    let Some(k) = r["pk"].as_str().filter(|k| k.len() == 43).map(String::from) else { return deny() };
    let mine = {
        let mut d = b().d.lock();
        if let Some(x) = d.friends.iter_mut().find(|x| x.id == f.id) {
            x.pk = k;
            x.sealed = false;
        }
        seal::public_of(&d.sk)
    };
    save();
    Json(json!({ "pk": mine })).into_response()
}
/// Our key changed since they last saw it: tell them the new one (proving it's us with our secret).
fn rekey_with(fid: &str) -> bool {
    let Some(f) = b().d.lock().friends.iter().find(|x| x.id == fid).cloned() else { return false };
    let (me, pk) = {
        let d = b().d.lock();
        (d.id.clone(), seal::public_of(&d.sk))
    };
    for a in &f.addrs {
        if let Ok(mut resp) = agent().post(&format!("http://{a}/peer/rekey")).header("X-Buddy", &format!("{me} {}", f.tout)).send_json(json!({ "pk": pk })) {
            if resp.status().as_u16() < 300 {
                let v: Value = resp.body_mut().read_json().unwrap_or(Value::Null);
                if let Some(k) = v["pk"].as_str().filter(|k| k.len() == 43) {
                    if let Some(x) = b().d.lock().friends.iter_mut().find(|x| x.id == fid) {
                        x.pk = k.to_string();
                    }
                    save();
                }
                return true;
            }
        }
    }
    false
}
/// A friend who seals their traffic told us their key along with a refusal: keep it (once).
fn learn_pk(fid: &str, resp: &ureq::http::Response<ureq::Body>) -> bool {
    let Some(k) = resp.headers().get("x-seal-pk").and_then(|v| v.to_str().ok()).filter(|k| k.len() == 43).map(String::from) else { return false };
    let learned = {
        let mut d = b().d.lock();
        match d.friends.iter_mut().find(|x| x.id == fid) {
            Some(x) if x.pk.is_empty() => {
                x.pk = k;
                true
            }
            _ => false,
        }
    };
    if learned {
        save();
    }
    learned
}
/// Passing a sealed request from one friend on to another (we can't read it; the one it's for
/// checks it came from the first).
/// A friend reacting (♥, 🔥…) to the song we're playing.
async fn p_react(h: HeaderMap, Json(r): Json<Value>) -> Response {
    let Some(f) = who(&h) else { return deny() };
    let kind = r["kind"].as_str().filter(|k| ["heart", "flame", "bolt"].contains(k)).unwrap_or("heart");
    let cut = |k: &str| r[k].as_str().unwrap_or_default().chars().take(200).collect::<String>();
    {
        let mut d = b().d.lock();
        d.reactions.insert(0, json!({ "from": f.id, "name": f.name, "kind": kind, "title": cut("title"), "artist": cut("artist"), "at": now() }));
        d.reactions.truncate(50);
    }
    save();
    Json(json!({ "ok": true })).into_response()
}
async fn react(AxPath(fid): AxPath<String>, Json(r): Json<Value>) -> Response {
    let res = tokio::task::spawn_blocking(move || call(&fid, "POST", "/peer/react", Some(&r))).await;
    match res {
        Ok(Ok(_)) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e.to_string() }))).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
async fn p_relay(h: HeaderMap, Json(r): Json<Value>) -> Response {
    let Some(from) = who(&h) else { return deny() };
    let to = r["to"].as_str().unwrap_or_default().to_string();
    let Some(target) = b().d.lock().friends.iter().find(|f| f.id == to).cloned() else {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "Not my friend" }))).into_response();
    };
    let res = tokio::task::spawn_blocking(move || -> Value {
        use base64::Engine;
        let method = r["method"].as_str().filter(|m| ["GET", "POST", "PUT"].contains(m)).unwrap_or("GET").to_string();
        let path = r["path"].as_str().filter(|p| p.starts_with("/peer/") && !p.starts_with("/peer/relay")).unwrap_or("/peer/none").to_string();
        let body = base64::engine::general_purpose::STANDARD.decode(r["body"].as_str().unwrap_or_default()).unwrap_or_default();
        let hs = vec![("X-Buddy", format!("{} sealed", from.id)), ("X-Seal", r["seal"].as_str().unwrap_or_default().to_string()), ("Content-Type", "application/x-cdshelf-sealed".to_string())];
        for a in &target.addrs {
            if let Ok(mut resp) = send(agent(), &format!("http://{a}{path}"), &method, &hs, &body) {
                let st = resp.headers().get("x-seal").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
                let status = resp.status().as_u16();
                let raw = resp.body_mut().with_config().limit(16 * 1024 * 1024).read_to_vec().unwrap_or_default();
                return json!({ "status": status, "seal": st, "body": base64::engine::general_purpose::STANDARD.encode(raw) });
            }
        }
        json!({ "status": 0 })
    })
    .await
    .unwrap_or(json!({ "status": 0 }));
    Json(res).into_response()
}
/// Every request on the friends port passes through here: a sealed one is checked and opened (and
/// handed on looking like an ordinary one), and its answer sealed on the way out. A friend who has
/// sent sealed requests can't be impersonated with a plain one.
async fn sealing(req: Request, next: axum::middleware::Next) -> Response {
    use futures_util::StreamExt;
    let hv = req.headers().get("x-buddy").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let Some((id, rest)) = hv.split_once(' ') else { return next.run(req).await };
    let (f, sk) = {
        let d = b().d.lock();
        (d.friends.iter().find(|f| f.id == id).cloned(), d.sk.clone())
    };
    let Some(f) = f else { return next.run(req).await };
    if rest != "sealed" {
        if !f.sealed || req.uri().path() == "/peer/rekey" {
            return next.run(req).await;
        }
        // they've forgotten our key (or never kept it): here it is again — public, so no harm
        let mut r = deny();
        if let Ok(v) = seal::public_of(&sk).parse() {
            r.headers_mut().insert("x-seal-pk", v);
        }
        return r;
    }
    // a stamp we can't open: they have a new key (a reinstall, say) — they can prove who they are and send it
    let rekey = || {
        let mut r = deny();
        r.headers_mut().insert("x-seal-rekey", header::HeaderValue::from_static("1"));
        r
    };
    let Some(key) = seal::shared(&sk, &f.pk) else { return rekey() };
    let path = req.uri().path_and_query().map(|p| p.as_str().to_string()).unwrap_or_default();
    let method = req.method().as_str().to_string();
    let Some(st) = req.headers().get("x-seal").and_then(|v| v.to_str().ok()).map(String::from) else { return deny() };
    let Some(base) = seal::check(&key, &st, &method, &path, now()) else { return rekey() };
    let (mut parts, body) = req.into_parts();
    let bytes = axum::body::to_bytes(body, 12 * 1024 * 1024).await.unwrap_or_default();
    let plain = if bytes.is_empty() {
        vec![]
    } else {
        match seal::open_all(&key, base, &bytes) {
            Some(p) => p,
            None => return deny(),
        }
    };
    if let Ok(v) = format!("{} {}", f.id, f.tin).parse() {
        parts.headers.insert("x-buddy", v);
    }
    parts.headers.insert(header::CONTENT_TYPE, header::HeaderValue::from_static("application/json"));
    parts.headers.remove(header::CONTENT_LENGTH);
    if !f.sealed {
        if let Some(x) = b().d.lock().friends.iter_mut().find(|x| x.id == f.id) {
            x.sealed = true;
        }
        save();
    }
    let resp = next.run(Request::from_parts(parts, Body::from(plain))).await;
    let rbase = seal::random_base();
    let (mut rp, rbody) = resp.into_parts();
    if let Some(l) = rp.headers.remove(header::CONTENT_LENGTH) {
        rp.headers.insert("x-plain-length", l);
    }
    if let Ok(v) = seal::encode_base(&rbase).parse() {
        rp.headers.insert("x-seal", v);
    }
    let mut sealer = seal::Sealer::new(&key, rbase);
    let stream = rbody.into_data_stream().map(move |c| c.map(|b| axum::body::Bytes::from(sealer.frames(&b))));
    Response::from_parts(rp, Body::from_stream(stream))
}

// ---------------------------------------------------------------- the router (UPnP)

fn local_ip() -> Option<std::net::IpAddr> {
    let s = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect("8.8.8.8:80").ok()?;
    s.local_addr().ok().map(|a| a.ip()).filter(|i| !i.is_unspecified())
}
fn upnp_map(port: u16) -> Result<String> {
    use igd_next::{search_gateway, PortMappingProtocol, SearchOptions};
    let gw = search_gateway(SearchOptions { timeout: Some(Duration::from_secs(4)), ..Default::default() }).map_err(|_| anyhow!("The router didn't answer (UPnP is off on it, or it has none)"))?;
    let ip = local_ip().ok_or_else(|| anyhow!("No network"))?;
    gw.add_port(PortMappingProtocol::TCP, port, std::net::SocketAddr::new(ip, port), 3600, "Meowzter friends").map_err(|e| anyhow!("The router wouldn't open the port ({e})"))?;
    let ext = gw.get_external_ip().map_err(|e| anyhow!("The router opened the port but won't say its address ({e})"))?;
    Ok(format!("{ext}:{port}"))
}
fn upnp_unmap(port: u16) {
    use igd_next::{search_gateway, PortMappingProtocol, SearchOptions};
    if let Ok(gw) = search_gateway(SearchOptions { timeout: Some(Duration::from_secs(3)), ..Default::default() }) {
        let _ = gw.remove_port(PortMappingProtocol::TCP, port);
    }
}
/// Asks the router to open the friends port (renewed every twenty minutes, for an hour at a time),
/// so friends can reach you without anyone touching the router's settings.
fn upnp_loop() {
    let mut mapped: Option<u16> = None;
    loop {
        let (on, no, port) = {
            let d = b().d.lock();
            (d.on, d.no_upnp, d.port)
        };
        let want = on && !no && std::env::var("CDSHELF_NO_UPNP").is_err();
        if let Some(p) = mapped.filter(|p| !want || *p != port) {
            upnp_unmap(p);
            mapped = None;
            b().live.lock().upnp.clear();
        }
        if want {
            match upnp_map(port) {
                Ok(a) => {
                    mapped = Some(port);
                    let mut lv = b().live.lock();
                    lv.upnp = a.clone();
                    lv.upnp_note = format!("The router opened the port: friends reach you at {a}");
                }
                Err(e) => {
                    let mut lv = b().live.lock();
                    lv.upnp.clear();
                    lv.upnp_note = e.to_string();
                }
            }
            for _ in 0..(20 * 60 / 5) {
                std::thread::sleep(Duration::from_secs(5));
                let d = b().d.lock();
                if !(d.on && !d.no_upnp && d.port == port) {
                    break;
                }
            }
        } else {
            b().live.lock().upnp_note.clear();
            std::thread::sleep(Duration::from_secs(5));
        }
    }
}
/// This computer's addresses on the network (and the one you typed, first), with the friends port.
fn my_addrs() -> Vec<String> {
    let (port, public) = {
        let d = b().d.lock();
        (d.port, d.public.trim().to_string())
    };
    let mut out = vec![];
    if !public.is_empty() {
        out.push(if public.contains(':') { public } else { format!("{public}:{port}") });
    }
    let up = b().live.lock().upnp.clone();
    if !up.is_empty() && !out.contains(&up) {
        out.push(up);
    }
    // the address the system would use to go out (no packet is sent)
    for probe in ["8.8.8.8:80", "10.255.255.255:1", "192.168.255.255:1"] {
        if let Ok(s) = std::net::UdpSocket::bind("0.0.0.0:0") {
            if s.connect(probe).is_ok() {
                if let Ok(a) = s.local_addr() {
                    let x = format!("{}:{port}", a.ip());
                    if !a.ip().is_unspecified() && !out.contains(&x) {
                        out.push(x);
                    }
                }
            }
        }
    }
    let lo = format!("127.0.0.1:{port}");
    if !out.contains(&lo) {
        out.push(lo);
    }
    out
}

/// Every few seconds: tell each friend what we're playing and hear theirs; pick up changes to
/// playlists shared with us; follow the queue of whoever we're listening along with.
fn keep_in_touch() {
    let mut tick: u64 = 0;
    loop {
        let listening = b().live.lock().listening.clone();
        std::thread::sleep(Duration::from_millis(if listening.is_empty() { 1000 } else { 700 }));
        tick += 1;
        let (on, friends) = {
            let d = b().d.lock();
            (d.on, d.friends.iter().map(|f| f.id.clone()).collect::<Vec<_>>())
        };
        if !on {
            continue;
        }
        // listening along: the host's queue and position, often, with the clock difference measured
        if !listening.is_empty() {
            let t0 = now_ms();
            if let Ok(s) = call(&listening, "GET", "/peer/session", None) {
                let t1 = now_ms();
                let mut lv = b().live.lock();
                if let Some(ht) = s["t"].as_i64() {
                    let off = ht - (t0 + t1) / 2;
                    // smoothed, so one slow answer doesn't jolt the music
                    lv.offset_ms = if lv.offset_ms == 0 { off } else { (lv.offset_ms * 3 + off) / 4 };
                }
                lv.their = s;
            }
        }
        if tick % 5 != 0 {
            continue;
        }
        let me = {
            let addrs = my_addrs();
            let name = b().d.lock().name.clone();
            let st = my_status();
            let (status, now) = my_presence(st, &b().live.lock());
            let pk = seal::public_of(&b().d.lock().sk);
            json!({ "name": name, "status": status, "now": now, "addrs": addrs, "pk": pk })
        };
        for fid in friends {
            let mut body = me.clone();
            body["listening"] = json!(listening == fid);
            let fid2 = fid.clone();
            // one at a time per friend, never waiting on a slow one
            std::thread::spawn(move || {
                if let Ok(v) = call(&fid2, "POST", "/peer/sync", Some(&body)) {
                    let mut stale = vec![];
                    {
                        let mut d = b().d.lock();
                        if let Some(x) = d.friends.iter_mut().find(|x| x.id == fid2) {
                            x.now = v["now"].clone();
                            x.seen = now();
                            x.status = v["status"].as_str().unwrap_or("online").to_string();
                            if let Some(n) = v["name"].as_str() {
                                x.name = clean_name(n);
                            }
                            if x.pk.is_empty() {
                                if let Some(k) = v["pk"].as_str().filter(|k| k.len() == 43) {
                                    x.pk = k.to_string();
                                    std::thread::spawn(save);
                                }
                            }
                        }
                        for s in v["shared"].as_array().cloned().unwrap_or_default() {
                            let (id, ver) = (s["id"].as_str().unwrap_or("").to_string(), s["v"].as_u64().unwrap_or(0));
                            let have = d.shared.iter().find(|x| x.id == id && x.owner == fid2).map(|x| x.v);
                            if have != Some(ver) {
                                stale.push(id);
                            }
                        }
                    }
                    for id in stale {
                        if let Ok(s) = call(&fid2, "GET", &format!("/peer/shared/{id}"), None) {
                            if let Ok(mut s) = serde_json::from_value::<Shared>(s) {
                                s.owner = fid2.clone();
                                let mut d = b().d.lock();
                                d.shared.retain(|x| !(x.id == s.id && x.owner == fid2));
                                d.shared.push(s);
                                drop(d);
                                save();
                            }
                        }
                    }
                }
            });
        }
        // listeners that stopped checking in have left
        let t = now();
        b().live.lock().listeners.retain(|_, at| t < *at + 20);
    }
}

// ---------------------------------------------------------------- for the page (local only)

pub fn routes() -> Router<Arc<App>> {
    Router::new()
        .route("/api/buddy/state", get(state))
        .route("/api/buddy/settings", post(settings))
        .route("/api/buddy/invite", post(invite))
        .route("/api/buddy/accept", post(accept))
        .route("/api/buddy/friend/{id}", delete(unfriend))
        .route("/api/buddy/now", post(set_now))
        .route("/api/buddy/f/{fid}/library", get(f_library))
        .route("/api/buddy/f/{fid}/react", post(react))
        .route("/api/buddy/f/{fid}/cover/{id}", get(f_cover))
        .route("/api/buddy/f/{fid}/stream/{id}", get(f_stream))
        .route("/api/buddy/f/{fid}/save", post(f_save))
        .route("/api/buddy/saves", get(saves_get))
        .route("/api/buddy/shared", post(shared_new))
        .route("/api/buddy/shared/{id}", axum::routing::put(shared_put).delete(shared_delete))
        .route("/api/buddy/shared/{id}/here", post(shared_here))
        .route("/api/buddy/session", get(session_get).post(session_set))
        .route("/api/buddy/listen", post(listen_to))
        .route("/api/buddy/session/add", post(session_add))
        .route("/api/buddy/profile", get(my_profile).put(set_profile))
        .route("/api/buddy/profile/{kind}", get(my_pic))
        .route("/api/buddy/f/{fid}/profile", get(f_profile))
        .route("/api/buddy/f/{fid}/pic/{kind}", get(f_pic))
        .route("/api/buddy/open-code", post(open_code))
        .route("/api/buddy/msgs/{fid}", get(msgs_get).post(msgs_send))
        .route("/api/buddy/pins", post(pin_add))
        .route("/api/buddy/pins/{pid}", axum::routing::put(pin_edit).delete(pin_delete))
        .route("/api/buddy/pins/{pid}/comment", post(pin_comment_mine))
        .route("/api/buddy/f/{fid}/pin/{pid}/comment", post(pin_comment_friend))
        .route("/api/buddy/party", post(party_start).delete(party_stop))
        .route("/api/buddy/join", post(party_join))
        .route("/api/buddy/request", post(request_send))
        .route("/api/buddy/requests", post(request_add))
        .route("/api/buddy/requests/{id}", post(request_accept).delete(request_decline))
}

fn invite_code(token: &str) -> String {
    use base64::Engine;
    let d = b().d.lock().clone();
    let v = json!({ "v": 1, "id": d.id, "name": d.name, "addrs": my_addrs(), "inv": token, "pk": seal::public_of(&d.sk) });
    format!("cdshelf-{}", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(v.to_string()))
}
fn friend_json(f: &Friend) -> Value {
    let t = now();
    let on = f.seen > 0 && t < f.seen + 25 && f.status != "offline";
    let status = if !on { "offline" } else if f.status == "away" { "away" } else { "online" };
    json!({ "id": f.id, "name": f.name, "tag": tag_of(&f.id), "status": status, "now": if on { f.now.clone() } else { Value::Null }, "seen": f.seen, "online": on, "reach": f.reach, "addrs": f.addrs, "since": f.since, "sealed": !f.pk.is_empty() })
}
async fn state() -> Json<Value> {
    let d = b().d.lock().clone();
    let addrs = if d.on { my_addrs() } else { vec![] };
    let lv = b().live.lock();
    let shared: Vec<Value> = d.shared.iter().map(|s| json!(s)).collect();
    Json(json!({
        "me": { "id": d.id, "name": d.name, "tag": tag_of(&d.id), "status": if d.status.is_empty() { "online" } else { d.status.as_str() }, "party": !d.party.is_empty(), "lastfm": d.profile.lastfm, "on": d.on, "open": !d.open_code.is_empty(), "profile": d.profile, "pics": PICS.iter().map(|k| (k.to_string(), json!(pic_path(k).is_some()))).collect::<serde_json::Map<String, Value>>(), "port": d.port, "public": d.public, "bound": lv.bound == d.port && d.on, "error": lv.bind_error, "addrs": addrs, "upnp": !d.no_upnp, "upnp_addr": lv.upnp, "upnp_note": lv.upnp_note },
        "friends": d.friends.iter().map(|f| { let mut v = friend_json(f); v["unread"] = json!(d.unread.get(&f.id).copied().unwrap_or(0)); v }).collect::<Vec<_>>(),
        "shared": shared,
        "hosting": !lv.session.is_null(), "listeners": lv.listeners.keys().cloned().collect::<Vec<_>>(),
        "listening": lv.listening,
        "reactions": d.reactions.iter().take(20).cloned().collect::<Vec<_>>(),
        "requests": d.requests.iter().map(|x| json!({ "id": x["id"], "name": x["name"], "tag": x["tag"], "via": x["via"], "user": x["user"], "at": x["at"] })).collect::<Vec<_>>(),
    }))
}
async fn settings(Json(r): Json<Value>) -> Json<Value> {
    let start = {
        let mut d = b().d.lock();
        if let Some(n) = r["name"].as_str() {
            d.name = clean_name(n);
        }
        if let Some(p) = r["public"].as_str() {
            d.public = p.trim().chars().take(120).collect();
        }
        if let Some(p) = r["port"].as_u64().filter(|p| *p >= 1024 && *p < 65535) {
            d.port = p as u16;
        }
        if let Some(on) = r["on"].as_bool() {
            d.on = on;
        }
        if let Some(u) = r["upnp"].as_bool() {
            d.no_upnp = !u;
        }
        if let Some(st) = r["status"].as_str().filter(|s| ["online", "away", "offline"].contains(s)) {
            d.status = st.to_string();
        }
        d.on
    };
    save();
    if start {
        tokio::spawn(listen());
    }
    state().await
}
async fn invite() -> Json<Value> {
    let tok = secret();
    {
        let mut d = b().d.lock();
        let t = now();
        d.invites.retain(|(_, at)| t < at + 7 * 86_400);
        d.invites.push((tok.clone(), t));
        d.on = true;
    }
    save();
    tokio::spawn(listen());
    Json(json!({ "code": invite_code(&tok) }))
}
#[derive(Deserialize)]
struct AcceptReq {
    code: String,
}
async fn accept(Json(r): Json<AcceptReq>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<Value> {
        use base64::Engine;
        let raw = r.code.trim().trim_start_matches("cdshelf-");
        let v: Value = serde_json::from_slice(&base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(raw.trim_end_matches('='))?).map_err(|_| anyhow!("That isn't an invite code"))?;
        let (id, inv) = (v["id"].as_str().unwrap_or("").to_string(), v["inv"].as_str().unwrap_or("").to_string());
        if id.is_empty() || inv.is_empty() {
            return Err(anyhow!("That isn't an invite code"));
        }
        if id == b().d.lock().id {
            return Err(anyhow!("That's your own invite"));
        }
        {
            b().d.lock().on = true;
        }
        let tin = secret();
        let me = b().d.lock().clone();
        let body = json!({ "invite": inv, "id": me.id, "name": me.name, "addrs": my_addrs(), "token": tin, "pk": seal::public_of(&me.sk) });
        let addrs: Vec<String> = v["addrs"].as_array().cloned().unwrap_or_default().iter().filter_map(|x| x.as_str().map(String::from)).collect();
        let mut last = anyhow!("Couldn't reach them");
        let cut = std::env::var("CDSHELF_TEST_UNREACHABLE").is_ok_and(|v| v.split(',').any(|x| x == id));
        for a in addrs.iter().filter(|_| !cut) {
            match agent().post(&format!("http://{a}/peer/hello")).send_json(&body) {
                Ok(mut resp) if resp.status().as_u16() < 300 => {
                    let got: Value = resp.body_mut().read_json()?;
                    let f = Friend { id: got["id"].as_str().unwrap_or(&id).to_string(), name: clean_name(got["name"].as_str().unwrap_or("Friend")), addrs: std::iter::once(a.clone()).chain(addrs.iter().filter(|x| *x != a).cloned()).collect(), tin: tin.clone(), tout: got["token"].as_str().unwrap_or("").to_string(), since: now(), reach: true, seen: now(), pk: v["pk"].as_str().or(got["pk"].as_str()).unwrap_or("").to_string(), ..Default::default() };
                    let out = friend_json(&f);
                    {
                        let mut d = b().d.lock();
                        d.friends.retain(|x| x.id != f.id);
                        d.friends.push(f);
                    }
                    save();
                    super::hub::nudge();
                    return Ok(out);
                }
                Ok(resp) if resp.status().as_u16() == 401 => return Err(anyhow!("That invite was already used or has run out — ask for a new one")),
                Ok(resp) => last = anyhow!("They answered {}", resp.status().as_u16()),
                Err(e) => last = anyhow!("Couldn't reach them at {a} ({e})"),
            }
        }
        // (v30) neither can reach the other: say hello through the Hub
        let bytes = body.to_string().into_bytes();
        if let Some((st, _, raw)) = via_hub(&id, "POST", "/peer/hello", &[("Content-Type", "application/json".into())], &bytes) {
            if st == 401 {
                return Err(anyhow!("That invite was already used or has run out — ask for a new one"));
            }
            if st < 300 {
                let got: Value = serde_json::from_slice(&raw).unwrap_or(Value::Null);
                let f = Friend { id: got["id"].as_str().unwrap_or(&id).to_string(), name: clean_name(got["name"].as_str().unwrap_or("Friend")), addrs: addrs.clone(), tin: tin.clone(), tout: got["token"].as_str().unwrap_or("").to_string(), since: now(), seen: now(), pk: v["pk"].as_str().or(got["pk"].as_str()).unwrap_or("").to_string(), ..Default::default() };
                let out = friend_json(&f);
                {
                    let mut d = b().d.lock();
                    d.friends.retain(|x| x.id != f.id);
                    d.friends.push(f);
                }
                save();
                super::hub::nudge();
                return Ok(out);
            }
            last = anyhow!("They answered {st}");
        }
        Err(last)
    })
    .await;
    match res {
        Ok(Ok(v)) => {
            tokio::spawn(listen());
            Json(v).into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e.to_string() }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}
async fn unfriend(AxPath(id): AxPath<String>) -> Json<Value> {
    {
        let mut d = b().d.lock();
        d.friends.retain(|f| f.id != id);
        d.shared.retain(|s| s.owner != id);
        for s in d.shared.iter_mut() {
            s.members.retain(|m| *m != id);
        }
    }
    save();
    super::hub::nudge();
    Json(json!({ "ok": true }))
}
async fn set_now(Json(r): Json<Value>) -> Json<Value> {
    b().live.lock().now = r;
    Json(json!({ "ok": true }))
}
async fn f_library(AxPath(fid): AxPath<String>) -> Response {
    match tokio::task::spawn_blocking(move || call(&fid, "GET", "/peer/library", None)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e.to_string() }))).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
/// A friend's cover or song, passed through (the page never sees their secret).
async fn relay(fid: String, path: String, range: Option<String>) -> Response {
    let r = relay_once(fid.clone(), path.clone(), range.clone()).await;
    // 449: we just learned their key from a refusal — again, sealed
    if r.status().as_u16() == 449 { relay_once(fid, path, range).await } else { r }
}
async fn relay_once(fid: String, path: String, range: Option<String>) -> Response {
    let r = tokio::task::spawn_blocking(move || -> Result<Response> {
        let f = b().d.lock().friends.iter().find(|f| f.id == fid).cloned().ok_or_else(|| anyhow!("Not a friend"))?;
        let key = key_for(&f);
        let long = ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(600))).timeout_connect(Some(Duration::from_secs(3))).http_status_as_error(false).build().new_agent();
        for a in &f.addrs {
            let (hs, _) = prepare(&f, key.as_ref(), "GET", &path, None);
            let mut req = long.get(&format!("http://{a}{path}"));
            for (k, v) in &hs {
                req = req.header(*k, v);
            }
            if let Some(rg) = &range {
                req = req.header("Range", rg);
            }
            let Ok(resp) = req.call() else { continue };
            if resp.status().as_u16() == 401 && key.is_none() && learn_pk(&f.id, &resp) {
                return Err(anyhow!("retry"));
            }
            let st = resp.status().as_u16();
            let mut out = Response::builder().status(st);
            for k in ["content-type", "content-range", "accept-ranges", "cache-control", "x-name"] {
                if let Some(v) = resp.headers().get(k) {
                    out = out.header(k, v.clone());
                }
            }
            if let Some(v) = resp.headers().get("x-plain-length").or_else(|| resp.headers().get("content-length").filter(|_| !resp.headers().contains_key("x-seal"))) {
                out = out.header("content-length", v.clone());
            }
            let base = resp.headers().get("x-seal").and_then(|v| v.to_str().ok()).and_then(seal::base_of);
            let (tx, rx) = tokio::sync::mpsc::channel::<Result<Vec<u8>, std::io::Error>>(8);
            let raw = resp.into_body().into_reader();
            let mut body: Box<dyn std::io::Read + Send> = match (key, base) {
                (Some(k), Some(b)) => Box::new(seal::OpenReader::new(raw, &k, b)),
                _ => Box::new(raw),
            };
            std::thread::spawn(move || {
                use std::io::Read;
                let mut buf = vec![0u8; 64 * 1024];
                loop {
                    match body.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            if tx.blocking_send(Ok(buf[..n].to_vec())).is_err() {
                                break;
                            }
                        }
                        Err(e) => {
                            let _ = tx.blocking_send(Err(e));
                            break;
                        }
                    }
                }
            });
            let mut rx = rx;
            let stream = futures_util::stream::poll_fn(move |cx| rx.poll_recv(cx));
            return Ok(out.body(Body::from_stream(stream)).unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()));
        }
        Err(anyhow!("{} can't be reached", f.name))
    })
    .await;
    match r {
        Ok(Ok(r)) => r,
        Ok(Err(e)) if e.to_string() == "retry" => StatusCode::from_u16(449).unwrap_or(StatusCode::BAD_GATEWAY).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e.to_string() }))).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
async fn msgs_get(AxPath(fid): AxPath<String>) -> Json<Value> {
    let had = {
        let mut d = b().d.lock();
        d.unread.remove(&fid).is_some()
    };
    if had {
        save();
    }
    let d = b().d.lock();
    Json(json!({ "messages": d.msgs.get(&fid).cloned().unwrap_or_default() }))
}
async fn msgs_send(AxPath(fid): AxPath<String>, Json(r): Json<Value>) -> Response {
    let text: String = r["text"].as_str().unwrap_or_default().chars().take(4000).collect();
    if text.trim().is_empty() {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let (f2, t2) = (fid.clone(), text.clone());
    match tokio::task::spawn_blocking(move || call(&f2, "POST", "/peer/msg", Some(&json!({ "text": t2 })))).await {
        Ok(Ok(_)) => {
            {
                let mut d = b().d.lock();
                let log = d.msgs.entry(fid).or_default();
                log.push(Msg { out: true, text, at: now() });
                if log.len() > 500 {
                    log.drain(..log.len() - 500);
                }
            }
            save();
            Json(json!({ "ok": true })).into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e.to_string() }))).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
async fn pin_add(Json(r): Json<Value>) -> Json<Value> {
    let p = Pin {
        id: secret()[..10].to_string(),
        artist: r["artist"].as_str().unwrap_or_default().chars().take(200).collect(),
        title: r["title"].as_str().unwrap_or_default().chars().take(200).collect(),
        cover: r["cover"].as_str().unwrap_or_default().chars().take(600).collect(),
        comment: r["comment"].as_str().unwrap_or_default().chars().take(600).collect(),
        at: now(),
        tracks: r["tracks"].as_array().cloned().unwrap_or_default().into_iter().take(200).collect(),
        comments: vec![],
    };
    {
        let mut d = b().d.lock();
        d.profile.pins.retain(|x| !(x.artist == p.artist && x.title == p.title));
        d.profile.pins.insert(0, p);
        d.profile.pins.truncate(12);
        d.profile.v += 1;
    }
    save();
    Json(profile_json())
}
async fn pin_edit(AxPath(pid): AxPath<String>, Json(r): Json<Value>) -> Json<Value> {
    {
        let mut d = b().d.lock();
        if let Some(c) = r["comment"].as_str() {
            if let Some(p) = d.profile.pins.iter_mut().find(|p| p.id == pid) {
                p.comment = c.chars().take(600).collect();
            }
        }
        // a new place in the row
        if let Some(to) = r["to"].as_u64() {
            if let Some(i) = d.profile.pins.iter().position(|p| p.id == pid) {
                let p = d.profile.pins.remove(i);
                let to = (to as usize).min(d.profile.pins.len());
                d.profile.pins.insert(to, p);
            }
        }
        d.profile.v += 1;
    }
    save();
    Json(profile_json())
}
async fn pin_delete(AxPath(pid): AxPath<String>) -> Json<Value> {
    {
        let mut d = b().d.lock();
        d.profile.pins.retain(|p| p.id != pid);
        d.profile.v += 1;
    }
    save();
    Json(profile_json())
}
async fn pin_comment_mine(AxPath(pid): AxPath<String>, Json(r): Json<Value>) -> Response {
    let (id, name) = {
        let d = b().d.lock();
        (d.id.clone(), d.name.clone())
    };
    add_comment(&pid, &id, &name, r["text"].as_str().unwrap_or_default())
}
async fn pin_comment_friend(AxPath((fid, pid)): AxPath<(String, String)>, Json(r): Json<Value>) -> Response {
    match tokio::task::spawn_blocking(move || call(&fid, "POST", &format!("/peer/pin/{}/comment", pct(&pid)), Some(&r))).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e.to_string() }))).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
/// A listening party: a link anyone can open to join (becoming a friend if they aren't one) and hear
/// what you're playing, in step. It works until you end it.
async fn party_start() -> Json<Value> {
    let code = {
        let mut d = b().d.lock();
        if d.party.is_empty() {
            d.party = secret();
        }
        d.on = true;
        d.party.clone()
    };
    save();
    tokio::spawn(listen());
    let inv = invite_code(&code);
    // (v30) with a Hub, a link anyone can open in a browser
    if super::hub::linked() {
        super::hub::nudge();
        for _ in 0..30 {
            let l = super::hub::party_link();
            if !l.is_empty() {
                return Json(json!({ "link": l, "code": inv, "app_link": format!("cdshelf://party/{}", inv.trim_start_matches("cdshelf-")) }));
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    }
    Json(json!({ "link": format!("cdshelf://party/{}", inv.trim_start_matches("cdshelf-")), "code": inv }))
}
async fn party_stop() -> Json<Value> {
    b().d.lock().party.clear();
    save();
    b().live.lock().session = Value::Null;
    Json(json!({ "ok": true }))
}
/// Open a party link: become friends with the host if need be, then listen along.
async fn party_join(Json(r): Json<Value>) -> Response {
    use base64::Engine;
    let mut link = r["link"].as_str().unwrap_or_default().trim().to_string();
    // (v30) a party's web link (https://hub/p/…): the invite inside is on the Hub
    if link.starts_with("http") && link.contains("/p/") {
        let (base, id) = link.rsplit_once("/p/").map(|(b, i)| (b.to_string(), i.trim_end_matches('/').to_string())).unwrap_or_default();
        let got = tokio::task::spawn_blocking(move || -> Option<String> {
            let mut resp = agent().get(&format!("{base}/api/party/{id}")).call().ok()?;
            let v: Value = resp.body_mut().read_json().ok()?;
            v["code"].as_str().map(String::from)
        })
        .await
        .ok()
        .flatten();
        match got {
            Some(c) => link = c,
            None => return (StatusCode::NOT_FOUND, Json(json!({ "error": "That party has ended" }))).into_response(),
        }
    }
    let raw = link.rsplit('/').next().unwrap_or(&link).trim_start_matches("cdshelf-").to_string();
    let Ok(v) = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(raw.trim_end_matches('=')).map_err(|_| ()).and_then(|b| serde_json::from_slice::<Value>(&b).map_err(|_| ())) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "That isn't a party link" }))).into_response();
    };
    let host = v["id"].as_str().unwrap_or_default().to_string();
    if host == b().d.lock().id {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "That's your own party" }))).into_response();
    }
    let known = b().d.lock().friends.iter().any(|f| f.id == host);
    if !known {
        let resp = accept(Json(AcceptReq { code: format!("cdshelf-{raw}") })).await;
        if !resp.status().is_success() {
            return resp;
        }
    }
    {
        let mut lv = b().live.lock();
        lv.listening = host.clone();
        lv.their = Value::Null;
        lv.offset_ms = 0;
    }
    Json(json!({ "ok": true, "host": host })).into_response()
}
/// Ask someone to be your friend by their name: a Meowzter name (name#1234) is looked for among your
/// friends' friends and asked directly; anything else is taken as a Soulseek name, and the page sends
/// the request there as a message (their Meowzter picks it up).
async fn request_send(Json(r): Json<Value>) -> Response {
    let to = r["to"].as_str().unwrap_or_default().trim().to_string();
    if to.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Type a name" }))).into_response();
    }
    {
        let mut d = b().d.lock();
        d.on = true;
    }
    save();
    tokio::spawn(listen());
    let res = tokio::task::spawn_blocking(move || -> Result<Value> {
        let lower = to.to_lowercase();
        let (wname, wtag) = lower.split_once('#').map(|(a, b)| (a.trim().to_string(), b.trim().to_string())).unwrap_or((lower.trim().to_string(), String::new()));
        // already friends?
        if let Some(f) = b().d.lock().friends.iter().find(|f| f.name.to_lowercase() == wname && (wtag.is_empty() || tag_of(&f.id) == wtag)) {
            return Ok(json!({ "already": f.name }));
        }
        // a fresh invite just for them
        let tok = secret();
        {
            let mut d = b().d.lock();
            let t = now();
            d.invites.retain(|(_, at)| t < at + 7 * 86_400);
            d.invites.push((tok.clone(), t));
        }
        save();
        let code = invite_code(&tok);
        // (v30) someone on the Hub, by their username there
        if !to.contains('#') {
            if let Some(v) = super::hub::request(to.trim_start_matches('@'), &code) {
                if v["already"].as_bool() == Some(true) {
                    return Ok(json!({ "already": to }));
                }
                return Ok(json!({ "sent": "hub", "name": v["username"].as_str().unwrap_or(&to) }));
            }
        }
        // among friends' friends
        let friends: Vec<String> = b().d.lock().friends.iter().map(|f| f.id.clone()).collect();
        for fid in friends {
            let Ok(v) = call(&fid, "GET", &format!("/peer/whois?q={}", pct(&to)), None) else { continue };
            for x in v["found"].as_array().cloned().unwrap_or_default() {
                for a in x["addrs"].as_array().cloned().unwrap_or_default().iter().filter_map(|a| a.as_str()) {
                    if agent().post(&format!("http://{a}/peer/request")).send_json(json!({ "code": code })).is_ok_and(|r| r.status().as_u16() < 300) {
                        return Ok(json!({ "sent": "direct", "name": x["name"], "tag": x["tag"] }));
                    }
                }
            }
        }
        if !wtag.is_empty() {
            // a Meowzter name nobody you know knows: maybe it's also their Soulseek name
            return Ok(json!({ "sent": "slsk", "user": to.split('#').next().unwrap_or(&to).trim(), "code": code, "unsure": true }));
        }
        Ok(json!({ "sent": "slsk", "user": to, "code": code }))
    })
    .await;
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e.to_string() }))).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
/// A request that came another way (in a Soulseek message, found by the page).
async fn request_add(Json(r): Json<Value>) -> Response {
    match add_request(r["code"].as_str().unwrap_or_default(), r["via"].as_str().unwrap_or("slsk"), r["user"].as_str().unwrap_or("")) {
        Ok(v) => Json(v).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}
async fn request_accept(AxPath(id): AxPath<String>) -> Response {
    let code = b().d.lock().requests.iter().find(|x| x["id"].as_str() == Some(&id)).and_then(|x| x["code"].as_str().map(String::from));
    let Some(code) = code else { return StatusCode::NOT_FOUND.into_response() };
    let resp = accept(Json(AcceptReq { code })).await;
    if resp.status().is_success() {
        b().d.lock().requests.retain(|x| x["id"].as_str() != Some(&id));
        save();
    }
    resp
}
async fn request_decline(AxPath(id): AxPath<String>) -> Json<Value> {
    let hub_from = b().d.lock().requests.iter().find(|x| x["id"].as_str() == Some(&id) && x["via"] == "hub").and_then(|x| x["user"].as_str().map(String::from));
    if let Some(u) = hub_from {
        super::hub::decline(&u);
    }
    b().d.lock().requests.retain(|x| x["id"].as_str() != Some(&id));
    save();
    Json(json!({ "ok": true }))
}
async fn my_profile() -> Json<Value> {
    Json(profile_json())
}
async fn my_pic(AxPath(kind): AxPath<String>) -> Response {
    pic_response(&kind)
}
/// Change your profile: words and colour, and pictures sent as data URLs ("" removes one).
async fn set_profile(Json(r): Json<Value>) -> Response {
    use base64::Engine;
    let dir = b().path.parent().unwrap().join("profile");
    let _ = std::fs::create_dir_all(&dir);
    for kind in PICS {
        let Some(v) = r.get(kind).and_then(|v| v.as_str()) else { continue };
        if let Some(old) = pic_path(kind) {
            let _ = std::fs::remove_file(old);
        }
        if v.is_empty() {
            continue;
        }
        let (head, data) = v.split_once(',').unwrap_or(("", v));
        let ext = if head.contains("png") { "png" } else if head.contains("webp") { "webp" } else if head.contains("gif") { "gif" } else { "jpg" };
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data.trim()) else { return (StatusCode::BAD_REQUEST, Json(json!({ "error": "That picture couldn't be read" }))).into_response() };
        if bytes.len() > 12 * 1024 * 1024 {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": "That picture is too big (12 MB at most)" }))).into_response();
        }
        let _ = std::fs::write(dir.join(format!("{kind}.{ext}")), bytes);
    }
    {
        let mut d = b().d.lock();
        if let Some(x) = r["bio"].as_str() {
            d.profile.bio = x.chars().take(600).collect();
        }
        if let Some(x) = r["color"].as_str() {
            d.profile.color = x.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '#').take(9).collect();
        }
        if let Some(x) = r["slsk"].as_str() {
            d.profile.slsk = x.trim().chars().take(40).collect();
        }
        if let Some(x) = r["lastfm"].as_str() {
            d.profile.lastfm = x.trim().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').take(40).collect();
        }
        if let Some(n) = r["name"].as_str() {
            d.name = clean_name(n);
        }
        d.profile.v += 1;
    }
    save();
    Json(profile_json()).into_response()
}
async fn f_profile(AxPath(fid): AxPath<String>) -> Response {
    match tokio::task::spawn_blocking(move || call(&fid, "GET", "/peer/profile", None)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e.to_string() }))).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
async fn f_pic(AxPath((fid, kind)): AxPath<(String, String)>) -> Response {
    if !PICS.contains(&kind.as_str()) {
        return StatusCode::NOT_FOUND.into_response();
    }
    relay(fid, format!("/peer/profile/{kind}"), None).await
}
/// A friend code anyone can use (to put in your Soulseek profile, say): made once, or taken away.
async fn open_code(Json(r): Json<Value>) -> Json<Value> {
    let code = {
        let mut d = b().d.lock();
        if r["off"].as_bool() == Some(true) {
            d.open_code.clear();
        } else if d.open_code.is_empty() || r["new"].as_bool() == Some(true) {
            d.open_code = secret();
            d.on = true;
        }
        d.open_code.clone()
    };
    save();
    if code.is_empty() {
        return Json(json!({ "code": "" }));
    }
    tokio::spawn(listen());
    Json(json!({ "code": invite_code(&code) }))
}
async fn f_cover(AxPath((fid, id)): AxPath<(String, String)>) -> Response {
    relay(fid, format!("/peer/cover/{}", pct(&id)), None).await
}
async fn f_stream(AxPath((fid, id)): AxPath<(String, String)>, h: HeaderMap) -> Response {
    let range = h.get(header::RANGE).and_then(|v| v.to_str().ok()).map(String::from);
    relay(fid, format!("/peer/stream/{}", pct(&id)), range).await
}
fn pct(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

async fn shared_new(Json(r): Json<Value>) -> Json<Value> {
    let s = Shared {
        id: secret()[..12].to_string(),
        name: r["name"].as_str().map(clean_name).unwrap_or_else(|| "Shared playlist".into()),
        owner: String::new(),
        members: r["members"].as_array().cloned().unwrap_or_default().iter().filter_map(|m| m.as_str().map(String::from)).collect(),
        tracks: r["tracks"].as_array().cloned().unwrap_or_default(),
        v: 1,
        sp: String::new(),
        image: r["image"].as_str().unwrap_or("").to_string(),
        last: Value::Null,
    };
    let mut s = s;
    key_items(&mut s.tracks);
    let out = json!(s);
    b().d.lock().shared.push(s);
    save();
    Json(out)
}
/// Change a shared playlist: ours is changed here; one a friend keeps is changed at theirs.
async fn shared_put(AxPath(id): AxPath<String>, Json(r): Json<Value>) -> Response {
    let owner = b().d.lock().shared.iter().find(|s| s.id == id).map(|s| s.owner.clone());
    let Some(owner) = owner else { return StatusCode::NOT_FOUND.into_response() };
    if !owner.is_empty() {
        let body = json!({ "tracks": r["tracks"], "ops": r["ops"] });
        let (o2, id2) = (owner.clone(), id.clone());
        return match tokio::task::spawn_blocking(move || call(&o2, "PUT", &format!("/peer/shared/{id2}"), Some(&body))).await {
            Ok(Ok(v)) => {
                if let Ok(mut s) = serde_json::from_value::<Shared>(v) {
                    s.owner = owner;
                    let out = json!(s);
                    let mut d = b().d.lock();
                    d.shared.retain(|x| !(x.id == s.id && x.owner == s.owner));
                    d.shared.push(s);
                    drop(d);
                    save();
                    return Json(out).into_response();
                }
                StatusCode::BAD_GATEWAY.into_response()
            }
            Ok(Err(e)) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e.to_string() }))).into_response(),
            Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        };
    }
    let out = {
        let mut d = b().d.lock();
        let me = d.name.clone();
        let Some(s) = d.shared.iter_mut().find(|s| s.id == id && s.owner.is_empty()) else { return StatusCode::NOT_FOUND.into_response() };
        if let Some(ops) = r["ops"].as_array() {
            apply_ops(s, ops, &me);
        }
        if let Some(t) = r["tracks"].as_array() {
            s.tracks = t.clone();
            key_items(&mut s.tracks);
        }
        if let Some(n) = r["name"].as_str() {
            s.name = clean_name(n);
        }
        if let Some(m) = r["members"].as_array() {
            s.members = m.iter().filter_map(|x| x.as_str().map(String::from)).collect();
        }
        if let Some(sp) = r["sp"].as_str() {
            s.sp = sp.to_string();
        }
        s.v += 1;
        json!(s)
    };
    save();
    push_shared(&id, "");
    Json(out).into_response()
}
async fn shared_delete(AxPath(id): AxPath<String>) -> Json<Value> {
    b().d.lock().shared.retain(|s| s.id != id);
    save();
    Json(json!({ "ok": true }))
}

/// The page's side of listening together. As host: the queue and where we are in it (and songs
/// friends asked for, handed over once). As a listener: the host's, with the clock difference.
async fn session_get() -> Json<Value> {
    let mut lv = b().live.lock();
    let adds = std::mem::take(&mut lv.adds);
    Json(json!({ "listening": lv.listening, "their": lv.their, "offset": lv.offset_ms, "adds": adds, "listeners": lv.listeners.keys().cloned().collect::<Vec<_>>(), "t": now_ms() }))
}
async fn session_set(Json(r): Json<Value>) -> Json<Value> {
    let mut lv = b().live.lock();
    if r.is_null() || r["off"].as_bool() == Some(true) {
        lv.session = Value::Null;
        lv.adds.clear();
    } else {
        let mut s = r;
        s["host_t"] = json!(now_ms());
        lv.session = s;
    }
    Json(json!({ "ok": true }))
}
async fn listen_to(Json(r): Json<Value>) -> Json<Value> {
    let mut lv = b().live.lock();
    lv.listening = r["fid"].as_str().unwrap_or("").to_string();
    lv.their = Value::Null;
    lv.offset_ms = 0;
    Json(json!({ "ok": true }))
}
async fn session_add(Json(r): Json<Value>) -> Response {
    let host = b().live.lock().listening.clone();
    if host.is_empty() {
        let mut lv = b().live.lock();
        lv.adds.push(r["track"].clone());
        return Json(json!({ "ok": true })).into_response();
    }
    match tokio::task::spawn_blocking(move || call(&host, "POST", "/peer/session/add", Some(&r))).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e.to_string() }))).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

