//! Outside services: your Spotify library (imported for browsing — it shows up in the library beside
//! your own files) and the Soulseek network (searched and downloaded through slskd, a Soulseek client
//! that runs as a small local service).
//!
//! Connection details live in `connections.json` in the data folder — not in settings.json, so they
//! never end up in a settings backup.

use crate::lookup;
use anyhow::{anyhow, Result};
use axum::{
    extract::{Path as AxPath, Query},
    http::{header, HeaderMap, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use base64::Engine;
use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

// ===================================================================== shared state

#[derive(Serialize, Deserialize, Default, Clone)]
struct Conn {
    #[serde(default)]
    spotify_client_id: String,
    #[serde(default)]
    spotify: Option<SpTokens>,
    #[serde(default)]
    slskd_url: String,
    #[serde(default)]
    slskd_key: String,
    #[serde(default)]
    slsk_dir: String,
    /// Meowzter runs the Soulseek engine itself (see engine.rs)
    #[serde(default)]
    slsk_managed: bool,
    #[serde(default)]
    slsk_user: String,
    #[serde(default)]
    slsk_pass: String,
    #[serde(default = "yes")]
    slsk_share: bool,
    #[serde(default)]
    slsk_web_pass: String,
    /// where the engine puts downloads when no folder was picked
    #[serde(default)]
    slsk_dir_auto: String,
    /// buddies, banned and ignored people, blocked addresses
    #[serde(default)]
    slsk_lists: SlLists,
    /// "Download to…": files to move to a chosen folder once they've arrived
    #[serde(default)]
    slsk_moves: Vec<SlMove>,
    /// the folder last used with "Download to…", where the next one starts
    #[serde(default)]
    slsk_last_to: String,
}

#[derive(Serialize, Deserialize, Default, Clone)]
struct SlLists {
    #[serde(default)]
    buddies: Vec<String>,
    #[serde(default)]
    banned: Vec<String>,
    #[serde(default)]
    ignored: Vec<String>,
    #[serde(default)]
    blocked_ips: Vec<SlIp>,
    #[serde(default)]
    ignored_ips: Vec<SlIp>,
}
#[derive(Serialize, Deserialize, Default, Clone, PartialEq)]
struct SlIp {
    ip: String,
    user: String,
}
#[derive(Serialize, Deserialize, Clone)]
struct SlMove {
    user: String,
    filename: String,
    to: String,
    #[serde(default)]
    at: u64,
}
fn yes() -> bool {
    true
}

#[path = "engine.rs"]
pub mod engine;
#[path = "imports.rs"]
pub mod imports;
#[path = "charts.rs"]
pub mod charts;
#[path = "fetchers.rs"]
pub mod fetchers;
#[path = "websrc.rs"]
pub mod websrc;
#[path = "share.rs"]
pub mod share;
#[path = "scrobble.rs"]
pub mod scrobble;

#[derive(Serialize, Deserialize, Default, Clone)]
struct SpTokens {
    access: String,
    refresh: String,
    expires_at: u64,
    #[serde(default)]
    user: String,
    #[serde(default)]
    user_id: String,
    /// what the sign-in allows (older sign-ins didn't ask for playlists)
    #[serde(default)]
    scope: String,
}
const SCOPES: &str = "user-library-read playlist-read-private playlist-read-collaborative playlist-modify-public playlist-modify-private ugc-image-upload";
/// Connected with the permission to add songs to your playlists and change their pictures (added later:
/// older connections need "Connect again" for these).
fn can_edit_playlists() -> bool {
    on().conn.lock().spotify.as_ref().is_some_and(|t| t.scope.contains("playlist-modify-private"))
}
fn can_read_playlists() -> bool {
    on().conn.lock().spotify.as_ref().is_some_and(|t| t.scope.contains("playlist-read-private"))
}

#[derive(Default, Clone, Serialize)]
struct SyncState {
    running: bool,
    phase: String,
    done: u64,
    total: u64,
    error: Option<String>,
    finished_at: u64,
}

struct Online {
    dir: PathBuf,
    conn: Mutex<Conn>,
    /// sign-ins in progress: state → (code verifier, redirect uri)
    pkce: Mutex<HashMap<String, (String, String)>>,
    sync: Mutex<SyncState>,
    /// the imported library, kept in memory for cover lookups
    lib: RwLock<Option<Value>>,
    /// Soulseek result covers already looked up: "artist|album" → found?
    art_tried: Mutex<HashMap<String, bool>>,
}

static ON: OnceLock<Online> = OnceLock::new();
fn on() -> &'static Online {
    ON.get().expect("online::init not called")
}

pub fn init(dir: PathBuf) {
    let conn = std::fs::read(dir.join("connections.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let lib = std::fs::read(dir.join("spotify_library.json")).ok().and_then(|b| serde_json::from_slice(&b).ok());
    let _ = std::fs::create_dir_all(dir.join("spotify").join("covers"));
    let _ = std::fs::create_dir_all(dir.join("slsk-art2"));
    let _ = ON.set(Online { dir, conn: Mutex::new(conn), pkce: Mutex::default(), sync: Mutex::default(), lib: RwLock::new(lib), art_tried: Mutex::default() });
}

fn save_conn(c: &Conn) {
    if let Ok(b) = serde_json::to_vec_pretty(c) {
        atomic_write(&on().dir.join("connections.json"), &b);
    }
}
fn atomic_write(path: &Path, bytes: &[u8]) {
    let tmp = path.with_extension("tmp");
    if std::fs::write(&tmp, bytes).is_ok() {
        let _ = std::fs::rename(&tmp, path);
    }
}
fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}
fn bad(code: StatusCode, msg: impl ToString) -> Response {
    (code, Json(json!({ "error": msg.to_string() }))).into_response()
}

/// An HTTP agent that hands back 4xx/5xx responses instead of failing, so we can read Retry-After
/// and the services' own error messages.
fn agent(timeout: u64) -> ureq::Agent {
    use ureq::tls::{RootCerts, TlsConfig};
    ureq::Agent::config_builder()
        .tls_config(TlsConfig::builder().root_certs(RootCerts::PlatformVerifier).build())
        .timeout_global(Some(Duration::from_secs(timeout)))
        .http_status_as_error(false)
        .build()
        .new_agent()
}
static WEB: OnceLock<ureq::Agent> = OnceLock::new();
fn web() -> &'static ureq::Agent {
    WEB.get_or_init(|| agent(45))
}
static WEB_LONG: OnceLock<ureq::Agent> = OnceLock::new();
/// for big downloads (the Soulseek engine)
fn web_long() -> &'static ureq::Agent {
    WEB_LONG.get_or_init(|| agent(900))
}
static LOCAL: OnceLock<ureq::Agent> = OnceLock::new();
fn local() -> &'static ureq::Agent {
    LOCAL.get_or_init(|| agent(20))
}
static LOCAL_LONG: OnceLock<ureq::Agent> = OnceLock::new();
/// for asking another Soulseek user something (their files, their info): they may be slow to answer
fn local_long() -> &'static ureq::Agent {
    LOCAL_LONG.get_or_init(|| agent(240))
}

fn random_bytes<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    if getrandom::getrandom(&mut b).is_err() {
        // never expected; still produce something unpredictable-ish rather than zeros
        let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(1);
        for (i, x) in b.iter_mut().enumerate() {
            *x = ((t >> ((i % 16) * 8)) as u8) ^ (i as u8).wrapping_mul(151);
        }
    }
    b
}
fn b64url(b: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}
fn uuid4() -> String {
    let mut b = random_bytes::<16>();
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}
fn pct(s: &str) -> String {
    let mut o = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            o.push(b as char);
        } else {
            o.push_str(&format!("%{b:02X}"));
        }
    }
    o
}
/// Where Soulseek downloads land now (the folder picked, or the engine's own), or nothing.
fn slsk_download_dir() -> PathBuf {
    let (picked, managed) = {
        let c = on().conn.lock();
        (c.slsk_dir.clone(), c.slsk_managed)
    };
    if !picked.is_empty() {
        PathBuf::from(picked)
    } else if managed {
        engine::downloads_dir()
    } else {
        PathBuf::new()
    }
}
fn safe_id(s: &str) -> bool {
    !s.is_empty() && s.len() < 64 && s.bytes().all(|b| b.is_ascii_alphanumeric())
}

pub fn routes<S: Clone + Send + Sync + 'static>() -> Router<S> {
    Router::new()
        .route("/api/spotify/status", get(sp_status))
        .route("/api/spotify/config", post(sp_config))
        .route("/api/spotify/login", post(sp_login))
        .route("/api/spotify/callback", get(sp_callback))
        .route("/api/spotify/sync", post(sp_sync))
        .route("/api/spotify/disconnect", post(sp_disconnect))
        .route("/api/spotify/library", get(sp_library))
        .route("/api/spotify/playlist/{id}/add", post(sp_pl_add))
        .route("/api/spotify/mirror", post(sp_mirror))
        .route("/api/spotify/playlist/{id}/image", post(sp_pl_image))
        .route("/api/spotify/cover/{id}", get(sp_cover))
        .route("/api/spotify/img", get(sp_img))
        .route("/api/spotify/badge", get(badge_get).put(badge_put).delete(badge_delete))
        .route("/api/slsk/status", get(sl_status))
        .route("/api/slsk/config", post(sl_config))
        .route("/api/slsk/setup", post(sl_setup))
        .route("/api/slsk/engine", post(sl_engine))
        .route("/api/slsk/search", post(sl_search))
        .route("/api/slsk/search/{id}", get(sl_results).delete(sl_search_delete))
        .route("/api/slsk/download", post(sl_download))
        .route("/api/slsk/downloads", get(sl_downloads))
        .route("/api/downloads", get(jobs_all))
        .route("/api/downloads/act", post(jobs_act))
        .route("/api/slsk/downloads/completed", delete(sl_clear_completed))
        .route("/api/slsk/download/{user}/{id}", delete(sl_cancel))
        .route("/api/slsk/scrap", post(sl_scrap))
        .route("/api/slsk/release", post(sl_release))
        .route("/api/slsk/live", get(sl_live))
        .route("/api/slsk/cache", delete(sl_cache_clear).get(sl_cache_info))
        .route("/api/slsk/art", get(sl_art))
        .route("/api/slsk/user/{user}", get(sl_user))
        .route("/api/slsk/user/{user}/browse", get(sl_browse))
        .route("/api/slsk/user/{user}/dir", post(sl_dir))
        .route("/api/slsk/chat", get(sl_chats))
        .route("/api/slsk/chat/{user}", get(sl_chat).post(sl_chat_send))
        .route("/api/slsk/lists", get(sl_lists).post(sl_lists_set))
        .route("/api/fs/dirs", get(fs_dirs))
        .route("/api/fs/pick", get(fs_pick))
        .route("/api/slsk/folder", post(sl_folder))
        .route("/api/fs/mkdir", post(fs_mkdir))
        .route("/api/fs/reveal", post(fs_reveal))
        .route("/api/slsk/user/{user}/picture", get(sl_user_pic))
        .merge(imports::routes())
        .merge(fetchers::routes())
        .merge(websrc::routes())
        .merge(share::routes())
        .merge(scrobble::routes())
}

// ===================================================================== Spotify

fn accounts_base() -> String {
    std::env::var("CDSHELF_SPOTIFY_ACCOUNTS").unwrap_or_else(|_| "https://accounts.spotify.com".into())
}
fn api_base() -> String {
    std::env::var("CDSHELF_SPOTIFY_API").unwrap_or_else(|_| "https://api.spotify.com".into())
}

/// Spotify only accepts loopback redirects written as an IP address (not "localhost"), and the URI
/// must match the one registered on the developer dashboard exactly — so this is shown in Settings.
fn redirect_uri(h: &HeaderMap) -> String {
    let host = h.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("127.0.0.1:7790");
    let port = host.rsplit_once(':').map(|(_, p)| p).filter(|p| p.chars().all(|c| c.is_ascii_digit())).unwrap_or("80");
    format!("http://127.0.0.1:{port}/api/spotify/callback")
}

async fn sp_status(h: HeaderMap) -> Json<Value> {
    let c = on().conn.lock().clone();
    let count = on().lib.read().as_ref().and_then(|v| v["albums"].as_array().map(|a| a.len())).unwrap_or(0);
    let synced = on().lib.read().as_ref().and_then(|v| v["synced_at"].as_u64()).unwrap_or(0);
    let badge = badge_file().is_some();
    Json(json!({
        "client_id": c.spotify_client_id,
        "configured": !c.spotify_client_id.is_empty() || !BUILTIN_SP.is_empty(),
        "builtin": c.spotify_client_id.is_empty() && !BUILTIN_SP.is_empty(),
        "builtin_available": !BUILTIN_SP.is_empty(),
        "connected": c.spotify.is_some(),
        "user": c.spotify.as_ref().map(|t| t.user.clone()),
        "albums": count,
        "synced_at": synced,
        "sync": on().sync.lock().clone(),
        "redirect_uri": redirect_uri(&h),
        "playlists": on().lib.read().as_ref().and_then(|v| v["playlists"].as_array().map(|a| a.len())).unwrap_or(0),
        "playlist_access": can_read_playlists(),
        "playlist_edit": can_edit_playlists(),
        "badge": badge,
    }))
}

#[derive(Deserialize)]
struct SpConfigReq {
    client_id: String,
}
async fn sp_config(Json(r): Json<SpConfigReq>) -> Response {
    let id = r.client_id.trim().to_string();
    if !id.is_empty() && !safe_id(&id) {
        return bad(StatusCode::BAD_REQUEST, "That doesn't look like a Spotify Client ID (32 letters and numbers).");
    }
    let mut c = on().conn.lock();
    if c.spotify_client_id != id {
        c.spotify = None; // tokens belong to the old app
    }
    c.spotify_client_id = id;
    save_conn(&c);
    Json(json!({ "ok": true })).into_response()
}

/// (v36) Meowzter's own Spotify app (set when building, MEOWZTER_SPOTIFY_ID): with it, connecting is
/// just "Connect → Agree" — no app of your own to make. Spotify sends you back to Meowzter's website,
/// which hands the sign-in to the Meowzter on your computer. Your own Client ID, if you set one, wins.
const BUILTIN_SP: &str = match option_env!("MEOWZTER_SPOTIFY_ID") {
    Some(v) => v,
    None => "",
};
const SP_SITE: &str = match option_env!("MEOWZTER_HUB_URL") {
    Some(u) if !u.is_empty() => u,
    _ => "https://meowzter.duckdns.org",
};
/// The Spotify app in use: yours, or Meowzter's.
fn sp_client() -> (String, bool) {
    let own = on().conn.lock().spotify_client_id.clone();
    if own.is_empty() && !BUILTIN_SP.is_empty() { (BUILTIN_SP.to_string(), true) } else { (own, false) }
}

async fn sp_login(h: HeaderMap) -> Response {
    let (client, builtin) = sp_client();
    if client.is_empty() {
        return bad(StatusCode::BAD_REQUEST, "Add your Spotify Client ID first.");
    }
    use sha2::Digest;
    let verifier = b64url(&random_bytes::<64>());
    let challenge = b64url(&sha2::Sha256::digest(verifier.as_bytes()));
    // Meowzter's app comes back by way of the website, which needs to know which port this copy is on
    let port = h.get(header::HOST).and_then(|v| v.to_str().ok()).and_then(|x| x.rsplit_once(':')).map(|(_, p)| p.to_string()).filter(|p| p.chars().all(|c| c.is_ascii_digit())).unwrap_or_else(|| "7790".into());
    let state = if builtin { format!("{}.{port}", b64url(&random_bytes::<18>())) } else { b64url(&random_bytes::<18>()) };
    let redirect = if builtin { format!("{}/sp/callback", SP_SITE.trim_end_matches('/')) } else { redirect_uri(&h) };
    {
        let mut p = on().pkce.lock();
        if p.len() > 20 {
            p.clear();
        }
        p.insert(state.clone(), (verifier, redirect.clone()));
    }
    let url = format!(
        "{}/authorize?response_type=code&client_id={}&scope={}&redirect_uri={}&state={}&code_challenge_method=S256&code_challenge={}",
        accounts_base(),
        pct(&client),
        pct(SCOPES),
        pct(&redirect),
        pct(&state),
        pct(&challenge)
    );
    Json(json!({ "url": url })).into_response()
}

#[derive(Deserialize)]
struct CallbackQ {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}
fn page(title: &str, body: &str) -> Html<String> {
    Html(format!(
        r#"<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>{title} — Meowzter</title>
<style>html{{background:#0d1116;color:#e8edf3;font:15px Calibri,"Segoe UI",system-ui,sans-serif}}body{{max-width:460px;margin:18vh auto;padding:0 20px}}
h1{{font-weight:400;font-size:24px;margin:0 0 10px}}p{{color:#aab6c4;line-height:1.5}}b{{color:#96befa;font-weight:600}}</style>
<h1>{title}</h1><p>{body}</p>"#
    ))
}
async fn sp_callback(Query(q): Query<CallbackQ>) -> Response {
    if let Some(e) = q.error {
        let msg = if e == "access_denied" { "You chose not to connect. Nothing was imported.".to_string() } else { format!("Spotify said: {e}") };
        return page("Not connected", &msg).into_response();
    }
    let (Some(code), Some(state)) = (q.code, q.state) else { return page("Not connected", "The sign-in didn't come back complete. Try Connect again.").into_response() };
    let Some((verifier, redirect)) = on().pkce.lock().remove(&state) else {
        return page("Not connected", "This sign-in link has expired. Start again from Settings in Meowzter.").into_response();
    };
    let client = sp_client().0;
    let r = tokio::task::spawn_blocking(move || -> Result<SpTokens> {
        let mut resp = web()
            .post(format!("{}/api/token", accounts_base()))
            .send_form([("grant_type", "authorization_code"), ("code", code.as_str()), ("redirect_uri", redirect.as_str()), ("client_id", client.as_str()), ("code_verifier", verifier.as_str())])?;
        let status = resp.status().as_u16();
        let v: Value = resp.body_mut().read_json().unwrap_or(Value::Null);
        if status != 200 {
            return Err(anyhow!("{}", v["error_description"].as_str().or(v["error"].as_str()).unwrap_or("token exchange failed")));
        }
        let mut t = SpTokens {
            access: v["access_token"].as_str().unwrap_or_default().into(),
            refresh: v["refresh_token"].as_str().unwrap_or_default().into(),
            expires_at: now() + v["expires_in"].as_u64().unwrap_or(3600).saturating_sub(60),
            scope: v["scope"].as_str().unwrap_or(SCOPES).to_string(),
            ..Default::default()
        };
        if let Ok(me) = sp_get_with(&t.access, &format!("{}/v1/me", api_base())) {
            t.user = me["display_name"].as_str().or(me["id"].as_str()).unwrap_or_default().into();
            t.user_id = me["id"].as_str().unwrap_or_default().into();
        }
        Ok(t)
    })
    .await;
    match r {
        Ok(Ok(t)) => {
            let who = t.user.clone();
            {
                let mut c = on().conn.lock();
                c.spotify = Some(t);
                save_conn(&c);
            }
            start_sync();
            page("Connected to Spotify", &format!("Signed in{}. Your saved albums are being added to Meowzter now — you can close this tab and go back to the app.", if who.is_empty() { String::new() } else { format!(" as <b>{}</b>", html_esc(&who)) })).into_response()
        }
        Ok(Err(e)) => page("Not connected", &html_esc(&e.to_string())).into_response(),
        Err(e) => page("Not connected", &html_esc(&e.to_string())).into_response(),
    }
}
fn html_esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// A fresh access token (refreshed when it's about to expire).
fn access_token() -> Result<String> {
    let (t, client) = {
        let c = on().conn.lock();
        (c.spotify.clone().ok_or_else(|| anyhow!("Not connected to Spotify"))?, if c.spotify_client_id.is_empty() { BUILTIN_SP.to_string() } else { c.spotify_client_id.clone() })
    };
    if t.expires_at > now() {
        return Ok(t.access);
    }
    let mut resp = web().post(format!("{}/api/token", accounts_base())).send_form([("grant_type", "refresh_token"), ("refresh_token", t.refresh.as_str()), ("client_id", client.as_str())])?;
    let status = resp.status().as_u16();
    let v: Value = resp.body_mut().read_json().unwrap_or(Value::Null);
    if status != 200 {
        if v["error"].as_str() == Some("invalid_grant") {
            let mut c = on().conn.lock();
            c.spotify = None;
            save_conn(&c);
            return Err(anyhow!("Spotify signed Meowzter out. Connect again in Settings."));
        }
        return Err(anyhow!("Couldn't refresh the Spotify sign-in ({status})"));
    }
    let mut c = on().conn.lock();
    if let Some(s) = c.spotify.as_mut() {
        s.access = v["access_token"].as_str().unwrap_or_default().into();
        if let Some(r) = v["refresh_token"].as_str() {
            s.refresh = r.into();
        }
        if let Some(sc) = v["scope"].as_str() {
            s.scope = sc.into();
        }
        s.expires_at = now() + v["expires_in"].as_u64().unwrap_or(3600).saturating_sub(60);
        let a = s.access.clone();
        save_conn(&c);
        return Ok(a);
    }
    Err(anyhow!("Not connected to Spotify"))
}
fn sp_get_with(token: &str, url: &str) -> Result<Value> {
    for attempt in 0..6 {
        let mut resp = web().get(url).header("Authorization", &format!("Bearer {token}")).call()?;
        let status = resp.status().as_u16();
        if status == 429 {
            // rate limited: wait as long as Spotify asks (within reason) and try again
            let wait = resp.headers().get("retry-after").and_then(|v| v.to_str().ok()).and_then(|s| s.parse::<u64>().ok()).unwrap_or(2).clamp(1, 30);
            std::thread::sleep(Duration::from_secs(wait + attempt));
            continue;
        }
        let v: Value = resp.body_mut().with_config().limit(32 * 1024 * 1024).read_json().unwrap_or(Value::Null);
        if status == 200 {
            return Ok(v);
        }
        let msg = v["error"]["message"].as_str().unwrap_or("request failed").to_string();
        return Err(anyhow!("Spotify {status}: {msg}"));
    }
    Err(anyhow!("Spotify kept asking us to slow down; try again in a minute"))
}
fn sp_get(url: &str) -> Result<Value> {
    let tok = access_token()?;
    match sp_get_with(&tok, url) {
        Err(e) if e.to_string().starts_with("Spotify 401") => {
            // the token was revoked early: refresh once and retry
            on().conn.lock().spotify.as_mut().map(|s| s.expires_at = 0);
            sp_get_with(&access_token()?, url)
        }
        r => r,
    }
}

/// "2024-05-01T12:34:56Z" → seconds since 1970.
fn parse_time(s: &str) -> u64 {
    let n = |a: usize, b: usize| s.get(a..b).and_then(|x| x.parse::<i64>().ok());
    let (Some(y), Some(m), Some(d)) = (n(0, 4), n(5, 7), n(8, 10)) else { return 0 };
    let (hh, mm, ss) = (n(11, 13).unwrap_or(0), n(14, 16).unwrap_or(0), n(17, 19).unwrap_or(0));
    // days from civil (Howard Hinnant)
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    (days * 86400 + hh * 3600 + mm * 60 + ss).max(0) as u64
}

fn artists(v: &Value) -> String {
    v.as_array().map(|a| a.iter().filter_map(|x| x["name"].as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default()
}
fn image_of(v: &Value, want: u64) -> String {
    // the smallest picture at least `want` wide, else the biggest there is
    let mut imgs: Vec<(u64, String)> = v.as_array().map(|a| a.iter().map(|i| (i["width"].as_u64().unwrap_or(0), i["url"].as_str().unwrap_or_default().to_string())).collect()).unwrap_or_default();
    imgs.retain(|(_, u)| !u.is_empty());
    imgs.sort();
    imgs.iter().find(|(w, _)| *w >= want).or(imgs.last()).map(|(_, u)| u.clone()).unwrap_or_default()
}

fn start_sync() {
    {
        let mut s = on().sync.lock();
        if s.running {
            return;
        }
        *s = SyncState { running: true, ..Default::default() };
    }
    std::thread::Builder::new()
        .name("spotify-sync".into())
        .spawn(|| {
            let r = sync_library();
            let mut s = on().sync.lock();
            s.running = false;
            s.finished_at = now();
            if let Err(e) = r {
                s.error = Some(e.to_string());
            }
        })
        .ok();
}

fn sync_library() -> Result<()> {
    let mut out = vec![];
    let mut url = format!("{}/v1/me/albums?limit=50", api_base());
    loop {
        let v = sp_get(&url)?;
        on().sync.lock().total = v["total"].as_u64().unwrap_or(0);
        for item in v["items"].as_array().cloned().unwrap_or_default() {
            let a = &item["album"];
            let Some(id) = a["id"].as_str().filter(|s| safe_id(s)) else { continue };
            let mut tracks: Vec<Value> = a["tracks"]["items"].as_array().cloned().unwrap_or_default();
            let mut next = a["tracks"]["next"].as_str().map(String::from);
            while let Some(n) = next {
                let t = sp_get(&n)?;
                tracks.extend(t["items"].as_array().cloned().unwrap_or_default());
                next = t["next"].as_str().map(String::from);
            }
            let tracks: Vec<Value> = tracks
                .iter()
                .map(|t| {
                    json!({
                        "id": t["id"], "title": t["name"], "artist": artists(&t["artists"]),
                        "no": t["track_number"], "disc": t["disc_number"], "ms": t["duration_ms"], "explicit": t["explicit"],
                    })
                })
                .collect();
            let date = a["release_date"].as_str().unwrap_or_default();
            out.push(json!({
                "id": id,
                "title": a["name"],
                "artist": artists(&a["artists"]),
                "year": date.get(0..4).and_then(|y| y.parse::<u32>().ok()),
                "release_date": date,
                "album_type": a["album_type"],
                "total_tracks": a["total_tracks"],
                "genres": a["genres"],
                "url": a["external_urls"]["spotify"],
                "added_at": parse_time(item["added_at"].as_str().unwrap_or_default()),
                "image": image_of(&a["images"], 600),
                "thumb": image_of(&a["images"], 280),
                "copyright": a["copyrights"][0]["text"],
                "tracks": tracks,
            }));
            on().sync.lock().done = out.len() as u64;
        }
        match v["next"].as_str() {
            Some(n) if !n.is_empty() => url = n.to_string(),
            _ => break,
        }
    }
    let playlists: Vec<Value> = if can_read_playlists() { sync_playlists().unwrap_or_else(|e| vec![json!({ "error": e.to_string() })]).into_iter().filter(|p| p["id"].is_string()).collect() } else { vec![] };
    on().sync.lock().phase = "liked songs".into();
    let liked = sync_liked().unwrap_or_default();
    let lib = json!({ "synced_at": now(), "albums": out, "playlists": playlists, "liked": liked });
    atomic_write(&on().dir.join("spotify_library.json"), &serde_json::to_vec(&lib)?);
    *on().lib.write() = Some(lib);
    Ok(())
}

/// Your playlists (the ones you made and the ones you follow), each with its songs. Spotify only lets
/// apps read the songs of some playlists; for the rest, the list still shows with a note.
fn sync_playlists() -> Result<Vec<Value>> {
    let mut out = vec![];
    let mut url = format!("{}/v1/me/playlists?limit=50", api_base());
    let me = on().conn.lock().spotify.as_ref().map(|t| t.user_id.clone()).unwrap_or_default();
    loop {
        let v = sp_get(&url)?;
        for p in v["items"].as_array().cloned().unwrap_or_default() {
            let Some(id) = p["id"].as_str().filter(|s| safe_id(s)) else { continue };
            on().sync.lock().phase = format!("playlist {}", p["name"].as_str().unwrap_or_default());
            let total = p["items"]["total"].as_u64().or(p["tracks"]["total"].as_u64()).unwrap_or(0);
            let (tracks, error) = match playlist_tracks(id) {
                Ok(t) => (t, Value::Null),
                Err(e) => (vec![], json!(e.to_string())),
            };
            out.push(json!({
                "id": id, "name": p["name"], "description": p["description"], "url": p["external_urls"]["spotify"],
                "owner": p["owner"]["display_name"].as_str().or(p["owner"]["id"].as_str()),
                "mine": p["owner"]["id"].as_str() == Some(me.as_str()), "collaborative": p["collaborative"],
                "image": image_of(&p["images"], 300), "total": total, "tracks": tracks, "error": error,
            }));
        }
        match v["next"].as_str() {
            Some(n) if !n.is_empty() => url = n.to_string(),
            _ => break,
        }
    }
    Ok(out)
}
/// Your Liked Songs.
fn sync_liked() -> Result<Vec<Value>> {
    let mut url = format!("{}/v1/me/tracks?limit=50", api_base());
    let mut out = vec![];
    loop {
        let v = sp_get(&url)?;
        for it in v["items"].as_array().cloned().unwrap_or_default() {
            let t = &it["track"];
            if !t.is_object() {
                continue;
            }
            out.push(json!({
                "id": t["id"], "title": t["name"], "artist": artists(&t["artists"]), "album": t["album"]["name"],
                "album_id": t["album"]["id"], "ms": t["duration_ms"], "explicit": t["explicit"],
                "thumb": image_of(&t["album"]["images"], 60), "url": t["external_urls"]["spotify"],
                "added_at": parse_time(it["added_at"].as_str().unwrap_or_default()),
            }));
        }
        match v["next"].as_str() {
            Some(n) if !n.is_empty() && out.len() < 10_000 => url = n.to_string(),
            _ => break,
        }
    }
    Ok(out)
}
/// POST / PUT to Spotify (as yourself), with the same retry-on-429 the reads have.
fn sp_send(method: &str, url: &str, json_body: Option<Value>, raw: Option<(&str, Vec<u8>)>) -> Result<Value> {
    for attempt in 0..5 {
        let tok = access_token()?;
        let auth = format!("Bearer {tok}");
        let req = if method == "PUT" { web().put(url) } else { web().post(url) }.header("Authorization", &auth);
        let mut resp = match (&json_body, &raw) {
            (Some(j), _) => req.send_json(j)?,
            (None, Some((ct, b))) => req.header("Content-Type", *ct).send(&b[..])?,
            _ => req.send_empty()?,
        };
        let status = resp.status().as_u16();
        if status == 429 {
            std::thread::sleep(Duration::from_secs(2 + attempt));
            continue;
        }
        if status == 401 && attempt == 0 {
            on().conn.lock().spotify.as_mut().map(|s| s.expires_at = 0);
            continue;
        }
        let v: Value = resp.body_mut().read_json().unwrap_or(Value::Null);
        if status < 300 {
            return Ok(v);
        }
        return Err(anyhow!("Spotify {status}: {}", v["error"]["message"].as_str().unwrap_or("request failed")));
    }
    Err(anyhow!("Spotify is busy; try again in a minute"))
}
#[derive(Deserialize)]
struct SpAddReq {
    tracks: Vec<Value>,
}
/// Songs dropped on a Spotify playlist: each one looked up on Spotify by artist and title, then added.
async fn sp_pl_add(AxPath(id): AxPath<String>, Json(r): Json<SpAddReq>) -> Response {
    if !safe_id(&id) {
        return bad(StatusCode::BAD_REQUEST, "No such playlist");
    }
    if !can_edit_playlists() {
        return bad(StatusCode::FORBIDDEN, "Connect Spotify again (Settings → Spotify) to let Meowzter add songs to your playlists.");
    }
    let res = tokio::task::spawn_blocking(move || -> Result<Value> {
        let base = api_base();
        let mut uris = vec![];
        let mut missed = vec![];
        for t in r.tracks.iter().take(200) {
            if let Some(u) = t["uri"].as_str().filter(|u| u.starts_with("spotify:track:")) {
                uris.push(u.to_string());
                continue;
            }
            let (artist, title) = (t["artist"].as_str().unwrap_or_default(), t["title"].as_str().unwrap_or_default());
            let q = pct(&format!("track:{} artist:{}", title.replace('"', ""), artist.split([',', '&']).next().unwrap_or("").trim().replace('"', "")));
            let v = sp_get(&format!("{base}/v1/search?type=track&limit=1&q={q}"))?;
            match v["tracks"]["items"][0]["uri"].as_str() {
                Some(u) => uris.push(u.to_string()),
                None => missed.push(format!("{artist} - {title}")),
            }
        }
        for chunk in uris.chunks(100) {
            let body = json!({ "uris": chunk });
            if sp_send("POST", &format!("{base}/v1/playlists/{id}/items"), Some(body.clone()), None).is_err() {
                sp_send("POST", &format!("{base}/v1/playlists/{id}/tracks"), Some(body), None)?;
            }
        }
        Ok(json!({ "added": uris.len(), "missed": missed }))
    })
    .await;
    match res {
        Ok(Ok(v)) => {
            start_sync();
            Json(v).into_response()
        }
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
#[derive(Deserialize)]
struct MirrorReq {
    /// the Spotify playlist kept in step (empty: make one)
    #[serde(default)]
    id: String,
    name: String,
    tracks: Vec<Value>,
}
/// Keep a Spotify playlist the same as one of ours (a playlist shared with friends): made on your
/// account as a collaborative playlist the first time, then its songs replaced with ours, in our
/// order. Songs Spotify doesn't have (files only you have) are left out there and listed back.
async fn sp_mirror(Json(r): Json<MirrorReq>) -> Response {
    if !can_edit_playlists() {
        return bad(StatusCode::FORBIDDEN, "Connect Spotify again (Settings → Spotify) to let Meowzter make and change playlists.");
    }
    let res = tokio::task::spawn_blocking(move || -> Result<Value> {
        let base = api_base();
        let mut id = r.id.clone();
        if !id.is_empty() && !safe_id(&id) {
            return Err(anyhow!("No such playlist"));
        }
        if id.is_empty() {
            let body = json!({ "name": r.name, "public": false, "collaborative": true, "description": "Shared in Meowzter" });
            let made = sp_send("POST", &format!("{base}/v1/me/playlists"), Some(body.clone()), None).or_else(|_| {
                let me = sp_get(&format!("{base}/v1/me"))?;
                sp_send("POST", &format!("{base}/v1/users/{}/playlists", me["id"].as_str().unwrap_or("")), Some(body), None)
            })?;
            id = made["id"].as_str().unwrap_or("").to_string();
            if id.is_empty() {
                return Err(anyhow!("Spotify didn't make the playlist"));
            }
        }
        let mut uris = vec![];
        let mut missed = vec![];
        for t in r.tracks.iter().take(1000) {
            if let Some(u) = t["uri"].as_str().filter(|u| u.starts_with("spotify:track:")) {
                uris.push(u.to_string());
                continue;
            }
            let (artist, title) = (t["artist"].as_str().unwrap_or_default(), t["title"].as_str().unwrap_or_default());
            let q = pct(&format!("track:{} artist:{}", title.replace('"', ""), artist.split([',', '&']).next().unwrap_or("").trim().replace('"', "")));
            match sp_get(&format!("{base}/v1/search?type=track&limit=1&q={q}")).ok().and_then(|v| v["tracks"]["items"][0]["uri"].as_str().map(String::from)) {
                Some(u) => uris.push(u),
                None => missed.push(json!({ "artist": artist, "title": title })),
            }
        }
        let mut first = true;
        for chunk in uris.chunks(100).chain(if uris.is_empty() { Some(&[][..]) } else { None }) {
            let body = json!({ "uris": chunk });
            if first {
                if sp_send("PUT", &format!("{base}/v1/playlists/{id}/items"), Some(body.clone()), None).is_err() {
                    sp_send("PUT", &format!("{base}/v1/playlists/{id}/tracks"), Some(body), None)?;
                }
                first = false;
            } else if sp_send("POST", &format!("{base}/v1/playlists/{id}/items"), Some(body.clone()), None).is_err() {
                sp_send("POST", &format!("{base}/v1/playlists/{id}/tracks"), Some(body), None)?;
            }
        }
        Ok(json!({ "id": id, "url": format!("https://open.spotify.com/playlist/{id}"), "added": uris.len(), "missed": missed }))
    })
    .await;
    match res {
        Ok(Ok(v)) => {
            start_sync();
            Json(v).into_response()
        }
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
#[derive(Deserialize)]
struct SpImgReq {
    data_b64: String,
}
/// A new picture for one of your Spotify playlists (made into a JPEG under Spotify's 256 KB limit).
async fn sp_pl_image(AxPath(id): AxPath<String>, Json(r): Json<SpImgReq>) -> Response {
    if !safe_id(&id) {
        return bad(StatusCode::BAD_REQUEST, "No such playlist");
    }
    if !can_edit_playlists() {
        return bad(StatusCode::FORBIDDEN, "Connect Spotify again (Settings → Spotify) to let Meowzter change playlist pictures.");
    }
    let res = tokio::task::spawn_blocking(move || -> Result<()> {
        let raw = r.data_b64.split_once(',').map(|x| x.1).unwrap_or(&r.data_b64);
        let bytes = base64::engine::general_purpose::STANDARD.decode(raw)?;
        let img = image::load_from_memory(&bytes)?;
        let mut jpeg = vec![];
        for (px, q) in [(640u32, 85u8), (512, 78), (400, 70), (300, 60)] {
            jpeg.clear();
            let rgb = img.thumbnail(px, px).to_rgb8();
            rgb.write_with_encoder(image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, q))?;
            if base64::engine::general_purpose::STANDARD.encode(&jpeg).len() < 250_000 {
                break;
            }
        }
        let b64 = base64::engine::general_purpose::STANDARD.encode(&jpeg);
        sp_send("PUT", &format!("{}/v1/playlists/{id}/images", api_base()), None, Some(("image/jpeg", b64.into_bytes())))?;
        Ok(())
    })
    .await;
    match res {
        Ok(Ok(())) => {
            start_sync();
            Json(json!({ "ok": true })).into_response()
        }
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
fn playlist_tracks(id: &str) -> Result<Vec<Value>> {
    // the songs live at /items since February 2026 (/tracks before)
    let first = format!("{}/v1/playlists/{id}/items?limit=50", api_base());
    let mut url = first.clone();
    let mut out = vec![];
    let mut tried_old = false;
    loop {
        let v = match sp_get(&url) {
            Ok(v) => v,
            Err(e) if !tried_old && url == first && e.to_string().contains(" 404") => {
                tried_old = true;
                url = format!("{}/v1/playlists/{id}/tracks?limit=50", api_base());
                continue;
            }
            Err(e) if e.to_string().contains(" 403") => return Err(anyhow!("Spotify doesn't let apps read the songs of this playlist")),
            Err(e) => return Err(e),
        };
        for it in v["items"].as_array().cloned().unwrap_or_default() {
            let t = if it["item"].is_object() { &it["item"] } else { &it["track"] };
            if !t.is_object() || t["type"].as_str().is_some_and(|k| k != "track") {
                continue; // podcast episodes
            }
            out.push(json!({
                "id": t["id"], "title": t["name"], "artist": artists(&t["artists"]), "album": t["album"]["name"],
                "album_id": t["album"]["id"], "ms": t["duration_ms"], "explicit": t["explicit"], "local": t["is_local"],
                "thumb": image_of(&t["album"]["images"], 60), "url": t["external_urls"]["spotify"],
                "added_at": parse_time(it["added_at"].as_str().unwrap_or_default()),
            }));
        }
        match v["next"].as_str() {
            Some(n) if !n.is_empty() => url = n.to_string(),
            _ => break,
        }
    }
    Ok(out)
}

/// Spotify's own pictures (playlist covers, the small album art in playlists), fetched once and kept.
#[derive(Deserialize)]
struct ImgQ {
    u: String,
}
async fn sp_img(Query(q): Query<ImgQ>) -> Response {
    let ok_host = |u: &str| {
        let rest = u.strip_prefix("https://").unwrap_or("");
        let host = rest.split('/').next().unwrap_or("");
        host.ends_with(".scdn.co") || host.ends_with(".spotifycdn.com") || imports::IMG_HOSTS.iter().any(|h| host == *h || host.ends_with(&format!(".{h}"))) || (std::env::var("CDSHELF_SPOTIFY_API").is_ok() && u.starts_with("http://127.0.0.1:"))
    };
    if !ok_host(&q.u) {
        return StatusCode::NOT_FOUND.into_response();
    }
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    q.u.hash(&mut h);
    let path = on().dir.join("spotify").join("covers").join(format!("img_{:016x}", h.finish()));
    if let Ok(b) = std::fs::read(&path) {
        let m = sniff(&b);
        return image_response(b, m);
    }
    let u = q.u.clone();
    match tokio::task::spawn_blocking(move || lookup::fetch_bytes(&u)).await {
        Ok(Ok((b, mime))) => {
            let _ = std::fs::write(&path, &b);
            image_response(b, &mime)
        }
        _ => StatusCode::BAD_GATEWAY.into_response(),
    }
}

async fn sp_sync() -> Response {
    if on().conn.lock().spotify.is_none() {
        return bad(StatusCode::BAD_REQUEST, "Connect to Spotify first.");
    }
    start_sync();
    Json(json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
struct DisconnectReq {
    #[serde(default)]
    forget: bool,
}
async fn sp_disconnect(Json(r): Json<DisconnectReq>) -> Json<Value> {
    {
        let mut c = on().conn.lock();
        c.spotify = None;
        save_conn(&c);
    }
    if r.forget {
        *on().lib.write() = None;
        let _ = std::fs::remove_file(on().dir.join("spotify_library.json"));
        if let Ok(rd) = std::fs::read_dir(on().dir.join("spotify").join("covers")) {
            for e in rd.flatten() {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    Json(json!({ "ok": true }))
}

async fn sp_library() -> Response {
    let body = on().lib.read().clone().unwrap_or_else(|| json!({ "albums": [], "synced_at": 0 }));
    Json(body).into_response()
}

#[derive(Deserialize)]
struct CoverQ {
    size: Option<String>,
}
fn image_response(bytes: Vec<u8>, mime: &str) -> Response {
    ([(header::CONTENT_TYPE, mime.to_string()), (header::CACHE_CONTROL, "public, max-age=604800".to_string())], bytes).into_response()
}
fn sniff(b: &[u8]) -> &'static str {
    if b.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if b.len() > 12 && &b[8..12] == b"WEBP" {
        "image/webp"
    } else if b.starts_with(b"<svg") || b.starts_with(b"<?xml") {
        "image/svg+xml"
    } else {
        "image/jpeg"
    }
}
async fn sp_cover(AxPath(id): AxPath<String>, Query(q): Query<CoverQ>) -> Response {
    if !safe_id(&id) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let thumb = q.size.as_deref() == Some("thumb");
    let path = on().dir.join("spotify").join("covers").join(format!("{id}{}.jpg", if thumb { "_t" } else { "" }));
    if let Ok(b) = std::fs::read(&path) {
        let m = sniff(&b);
        return image_response(b, m);
    }
    let url = on().lib.read().as_ref().and_then(|v| {
        v["albums"].as_array()?.iter().find(|a| a["id"].as_str() == Some(&id)).map(|a| a[if thumb { "thumb" } else { "image" }].as_str().unwrap_or_default().to_string())
    });
    let Some(url) = url.filter(|u| !u.is_empty()) else { return StatusCode::NOT_FOUND.into_response() };
    match tokio::task::spawn_blocking(move || lookup::fetch_bytes(&url)).await {
        Ok(Ok((b, mime))) => {
            let _ = std::fs::write(&path, &b);
            image_response(b, &mime)
        }
        _ => StatusCode::BAD_GATEWAY.into_response(),
    }
}

// The badge drawn over imported covers. Meowzter doesn't ship Spotify's logo; if you add the official
// icon from Spotify's brand resources here, the library uses it, otherwise it draws a plain badge.
fn badge_file() -> Option<PathBuf> {
    ["png", "svg", "webp"].iter().map(|e| on().dir.join(format!("spotify-badge.{e}"))).find(|p| p.is_file())
}
async fn badge_get() -> Response {
    match badge_file().and_then(|p| std::fs::read(p).ok()) {
        Some(b) => {
            let m = sniff(&b);
            ([(header::CONTENT_TYPE, m.to_string()), (header::CACHE_CONTROL, "no-cache".to_string())], b).into_response()
        }
        None => StatusCode::NOT_FOUND.into_response(),
    }
}
async fn badge_put(body: axum::body::Bytes) -> Response {
    if body.len() > 4 * 1024 * 1024 {
        return bad(StatusCode::PAYLOAD_TOO_LARGE, "That image is too big (4 MB at most).");
    }
    let ext = match sniff(&body) {
        "image/png" => "png",
        "image/webp" => "webp",
        "image/svg+xml" => "svg",
        _ => return bad(StatusCode::BAD_REQUEST, "Use a PNG, SVG or WebP image."),
    };
    if let Some(old) = badge_file() {
        let _ = std::fs::remove_file(old);
    }
    match std::fs::write(on().dir.join(format!("spotify-badge.{ext}")), &body) {
        Ok(_) => Json(json!({ "ok": true })).into_response(),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
async fn badge_delete() -> Json<Value> {
    if let Some(old) = badge_file() {
        let _ = std::fs::remove_file(old);
    }
    Json(json!({ "ok": true }))
}

// ===================================================================== Soulseek (through slskd)

fn slskd() -> Result<(String, String)> {
    let c = on().conn.lock();
    let url = c.slskd_url.trim().trim_end_matches('/').to_string();
    if url.is_empty() {
        return Err(anyhow!("Set up the Soulseek connection in Settings first."));
    }
    Ok((url, c.slskd_key.clone()))
}
/// One call to slskd's API. Returns the status and the JSON body (Null when there is none).
fn slsk_call(method: &str, path: &str, body: Option<Value>) -> Result<(u16, Value)> {
    slsk_call_with(local(), method, path, body)
}
fn slsk_call_with(a: &ureq::Agent, method: &str, path: &str, body: Option<Value>) -> Result<(u16, Value)> {
    let (base, key) = slskd()?;
    let url = format!("{base}/api/v0/{path}");
    let send = || match method {
        "GET" => a.get(&url).header("X-API-Key", &key).header("Accept", "application/json").call(),
        "DELETE" => a.delete(&url).header("X-API-Key", &key).call(),
        "PUT" => a.put(&url).header("X-API-Key", &key).send_empty(),
        _ => a.post(&url).header("X-API-Key", &key).send_json(body.clone().unwrap_or(Value::Null)),
    };
    let mut res = send();
    // a kept-alive connection the other end had already closed: once more, on a fresh one
    if matches!(&res, Err(e) if { let s = e.to_string(); s.contains("isconnected") || s.contains("reset") || s.contains("broken pipe") }) && method != "POST" {
        res = send();
    }
    let mut resp = res.map_err(|e| {
        let s = e.to_string();
        if s.contains("onnect") || s.contains("refused") || s.contains("resolve") || s.contains("timed out") {
            anyhow!("Can't reach slskd at {base} — is it running?")
        } else {
            anyhow!("slskd: {s}")
        }
    })?;
    let status = resp.status().as_u16();
    if status == 401 || status == 403 {
        return Err(anyhow!("slskd turned down the API key. Check it in Settings → Soulseek."));
    }
    let v = resp.body_mut().with_config().limit(256 * 1024 * 1024).read_json::<Value>().unwrap_or(Value::Null);
    Ok((status, v))
}
fn slsk_err(e: anyhow::Error) -> Response {
    bad(StatusCode::BAD_GATEWAY, e)
}

async fn sl_status() -> Json<Value> {
    let c = on().conn.lock().clone();
    let dir = if !c.slsk_dir.is_empty() { c.slsk_dir.clone() } else if c.slsk_managed { engine::downloads_dir().to_string_lossy().to_string() } else { String::new() };
    let base = json!({
        "url": if c.slsk_managed { String::new() } else { c.slskd_url.clone() }, "has_key": !c.slskd_key.is_empty(), "dir": dir,
        "configured": c.slsk_managed || !c.slskd_url.trim().is_empty(),
        "managed": c.slsk_managed, "user": c.slsk_user, "share": c.slsk_share, "engine": engine::status_json(),
        "can_manage": engine_supported(),
        "last_to": c.slsk_last_to, "default_dir": engine::default_downloads_dir().to_string_lossy(), "chosen_dir": c.slsk_dir,
    });
    if c.slskd_url.trim().is_empty() || (c.slsk_managed && engine::state().phase != "running") {
        return Json(base);
    }
    let r = tokio::task::spawn_blocking(|| {
        check_ban();
        slsk_call("GET", "server", None)
    })
    .await;
    let mut out = base;
    let left = ban_left();
    if left > 0 {
        out["ban_left"] = json!(left);
        out["ban_msg"] = json!(pace().lock().ban_msg.clone());
    }
    match r {
        Ok(Ok((200, v))) => {
            out["reachable"] = json!(true);
            out["connected"] = v["isConnected"].clone();
            out["logged_in"] = v["isLoggedIn"].clone();
            out["username"] = v["username"].clone();
            out["state"] = v["state"].clone();
        }
        Ok(Ok((s, _))) => {
            out["reachable"] = json!(true);
            out["error"] = json!(format!("slskd answered {s}"));
        }
        Ok(Err(e)) => {
            out["reachable"] = json!(false);
            out["error"] = json!(e.to_string());
        }
        Err(e) => out["error"] = json!(e.to_string()),
    }
    Json(out)
}

#[derive(Deserialize)]
struct SlConfigReq {
    url: String,
    /// None keeps the saved key
    api_key: Option<String>,
    #[serde(default)]
    dir: String,
}
fn engine_supported() -> bool {
    cfg!(any(all(windows, any(target_arch = "x86_64", target_arch = "aarch64")), all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")), target_os = "macos"))
}

/// One-step Soulseek: a name and a password (a name nobody uses yet makes a new account), and
/// whether to share your music folders. Meowzter does the rest in the background.
#[derive(Deserialize)]
struct SetupReq {
    user: String,
    pass: String,
    #[serde(default = "yes")]
    share: bool,
}
async fn sl_setup(Json(r): Json<SetupReq>) -> Response {
    let user = r.user.trim().to_string();
    if user.is_empty() || user.chars().count() > 30 || user.chars().any(|c| c.is_control()) {
        return bad(StatusCode::BAD_REQUEST, "Pick a Soulseek name of up to 30 characters.");
    }
    if r.pass.is_empty() {
        return bad(StatusCode::BAD_REQUEST, "Pick a password.");
    }
    if !engine_supported() {
        return bad(StatusCode::BAD_REQUEST, "The Soulseek engine doesn't come for this kind of computer. Use your own slskd under Advanced.");
    }
    {
        let mut c = on().conn.lock();
        c.slsk_managed = true;
        c.slsk_user = user;
        c.slsk_pass = r.pass;
        c.slsk_share = r.share;
        save_conn(&c);
    }
    engine::start();
    Json(json!({ "ok": true })).into_response()
}
#[derive(Deserialize)]
struct EngineReq {
    action: String,
    share: Option<bool>,
}
async fn sl_engine(Json(r): Json<EngineReq>) -> Response {
    if let Some(sh) = r.share {
        let mut c = on().conn.lock();
        c.slsk_share = sh;
        save_conn(&c);
    }
    match r.action.as_str() {
        "restart" | "start" => {
            if !on().conn.lock().slsk_managed {
                return bad(StatusCode::BAD_REQUEST, "Soulseek isn't set up yet.");
            }
            engine::start();
        }
        "off" => {
            engine::stop();
            let mut c = on().conn.lock();
            c.slsk_managed = false;
            c.slskd_url.clear();
            c.slskd_key.clear();
            save_conn(&c);
        }
        "log" => return Json(json!({ "log": engine::log_tail(80) })).into_response(),
        _ => return bad(StatusCode::BAD_REQUEST, "unknown action"),
    }
    Json(json!({ "ok": true })).into_response()
}

async fn sl_config(Json(r): Json<SlConfigReq>) -> Response {
    let url = r.url.trim().trim_end_matches('/').to_string();
    if !url.is_empty() && !(url.starts_with("http://") || url.starts_with("https://")) {
        return bad(StatusCode::BAD_REQUEST, "The slskd address should start with http:// (for example http://localhost:5030).");
    }
    let dir = r.dir.trim().to_string();
    if !dir.is_empty() && !Path::new(&dir).is_dir() {
        return bad(StatusCode::BAD_REQUEST, format!("Folder not found: {dir}"));
    }
    // your own slskd: Meowzter's engine steps aside
    if on().conn.lock().slsk_managed {
        engine::stop();
    }
    let mut c = on().conn.lock();
    c.slsk_managed = false;
    c.slskd_url = url;
    if let Some(k) = r.api_key {
        c.slskd_key = k.trim().to_string();
    }
    c.slsk_dir = dir;
    save_conn(&c);
    Json(json!({ "ok": true })).into_response()
}

/// Soulseek's server bans a client for half an hour when it "does too many operations at once" —
/// quick repeated searches above all. So every search Meowzter makes goes through here: one search per
/// query (never several at once), at least a few seconds apart, no more than a handful a minute, the
/// same query answered from the last results for a while instead of being asked again, and nothing at
/// all while a ban lasts.
const SEARCH_GAP: Duration = Duration::from_millis(5_000);
const SEARCHES_PER_MIN: usize = 8;
const SEARCH_CACHE_SECS: u64 = 15 * 60;
#[derive(Default)]
struct Pace {
    recent: std::collections::VecDeque<std::time::Instant>,
    /// unix seconds the server's ban ends (0: none)
    ban_until: u64,
    ban_msg: String,
    /// the server messages already seen (so an old ban isn't counted again)
    seen_server_msgs: std::collections::HashSet<String>,
    checked_at: u64,
    cache: HashMap<String, (u64, Vec<Value>, u64)>,
}
static PACE: OnceLock<Mutex<Pace>> = OnceLock::new();
fn pace() -> &'static Mutex<Pace> {
    PACE.get_or_init(Mutex::default)
}
fn search_key(q: &str) -> String {
    q.to_lowercase().split_whitespace().collect::<Vec<_>>().join(" ")
}
fn ban_left() -> u64 {
    pace().lock().ban_until.saturating_sub(now())
}
fn banned_err() -> anyhow::Error {
    let m = ban_left().div_ceil(60);
    anyhow!("Soulseek's server has paused this account for {m} more minute{} — Meowzter will reconnect by itself afterwards.", if m == 1 { "" } else { "s" })
}
/// Wait (up to a minute) for a turn to search.
fn wait_turn() -> Result<()> {
    let t0 = std::time::Instant::now();
    loop {
        if ban_left() > 0 {
            return Err(banned_err());
        }
        {
            let mut p = pace().lock();
            let nowi = std::time::Instant::now();
            while p.recent.front().is_some_and(|t| nowi.duration_since(*t) > Duration::from_secs(60)) {
                p.recent.pop_front();
            }
            let gap_ok = p.recent.back().is_none_or(|t| nowi.duration_since(*t) >= SEARCH_GAP);
            if gap_ok && p.recent.len() < SEARCHES_PER_MIN {
                p.recent.push_back(nowi);
                return Ok(());
            }
        }
        if t0.elapsed() > Duration::from_secs(70) {
            return Err(anyhow!("Searching a lot just now — try again in a moment."));
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}
/// Parse "2026-11-08T20:04:12.1234567Z" (slskd's message times, UTC) into unix seconds.
fn iso_secs(s: &str) -> Option<u64> {
    let (d, t) = s.split_once('T')?;
    let mut d = d.split('-').map(|x| x.parse::<i64>().ok());
    let (y, m, dd) = (d.next()??, d.next()??, d.next()??);
    let mut t = t.trim_end_matches('Z').split([':', '.', '+']).map(|x| x.parse::<i64>().ok());
    let (h, mi, se) = (t.next()??, t.next()??, t.next().flatten().unwrap_or(0));
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + dd - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    u64::try_from(days * 86400 + h * 3600 + mi * 60 + se).ok()
}
/// Looks at what the server has said to us (a ban arrives as a private message from "server"); on a
/// ban, disconnects the engine for its length — reconnecting during one only makes it longer — and
/// connects again a minute after it ends.
fn check_ban() {
    {
        let mut p = pace().lock();
        if now() < p.checked_at + 15 {
            return;
        }
        p.checked_at = now();
    }
    let Ok((s, v)) = slsk_call("GET", "conversations/server?includeMessages=true", None) else { return };
    if s >= 300 {
        return;
    }
    let mut until = 0;
    let mut msg = String::new();
    for m in v["messages"].as_array().cloned().unwrap_or_default() {
        let text = m["message"].as_str().unwrap_or_default();
        let key = format!("{}|{}", m["timestamp"].as_str().unwrap_or_default(), text.len());
        let low = text.to_lowercase();
        let Some(i) = low.find("banned for ") else { continue };
        let mins: u64 = low[i + 11..].chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap_or(30);
        let at = m["timestamp"].as_str().and_then(iso_secs).unwrap_or_else(now);
        let end = at + mins * 60;
        if end > now() && !pace().lock().seen_server_msgs.contains(&key) && end > until {
            until = end;
            msg = text.to_string();
            pace().lock().seen_server_msgs.insert(key);
        }
    }
    if until > 0 {
        {
            let mut p = pace().lock();
            if until <= p.ban_until {
                return;
            }
            p.ban_until = until;
            p.ban_msg = msg;
        }
        let _ = slsk_call("DELETE", "server", None);
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(until.saturating_sub(now()) + 60));
            if ban_left() == 0 {
                let _ = slsk_call("PUT", "server", None);
            }
        });
    }
}

#[derive(Deserialize)]
struct SlSearchReq {
    q: String,
    /// for finding many things in a row (a playlist's songs): settles for fewer answers
    #[serde(default)]
    quick: bool,
    /// search again even if the same words were searched a moment ago
    #[serde(default)]
    fresh: bool,
}
/// slskd hands over a search's results only once that search has finished, so Meowzter ends each
/// search itself once enough people have answered (or it's been long enough) — and shows how many have
/// answered meanwhile.
struct SearchJob {
    slskd: String,
    q: String,
    quick: bool,
    started: std::time::Instant,
    done: bool,
    stopping: bool,
    responses: u64,
    albums: Vec<Value>,
    cached: bool,
}
static JOBS: OnceLock<Mutex<HashMap<String, SearchJob>>> = OnceLock::new();
fn jobs() -> &'static Mutex<HashMap<String, SearchJob>> {
    JOBS.get_or_init(Mutex::default)
}

async fn sl_search(Json(r): Json<SlSearchReq>) -> Response {
    let q = r.q.split_whitespace().collect::<Vec<_>>().join(" ");
    if q.chars().count() < 3 {
        return bad(StatusCode::BAD_REQUEST, "Type at least three letters to search.");
    }
    let id = uuid4();
    let key = search_key(&q);
    if !r.fresh {
        let hit = pace().lock().cache.get(&key).filter(|(at, _, _)| now() < at + SEARCH_CACHE_SECS).map(|(_, a, n)| (a.clone(), *n));
        if let Some((albums, n)) = hit {
            jobs().lock().insert(id.clone(), SearchJob { slskd: String::new(), q, quick: r.quick, started: std::time::Instant::now(), done: true, stopping: false, responses: n, albums, cached: true });
            return Json(json!({ "id": id, "cached": true })).into_response();
        }
    }
    let quick = r.quick;
    let res = tokio::task::spawn_blocking(move || -> Result<SearchJob> {
        check_ban();
        wait_turn()?;
        let sid = uuid4();
        let body = json!({
            "id": sid, "searchText": q, "searchTimeout": if quick { 4_000 } else { 6_000 }, "responseLimit": if quick { 60 } else { 250 }, "fileLimit": 25_000,
            "filterResponses": true, "minimumResponseFileCount": 1,
        });
        match slsk_call("POST", "searches", Some(body))? {
            (s, _) if s < 300 => Ok(SearchJob { slskd: sid, q, quick, started: std::time::Instant::now(), done: false, stopping: false, responses: 0, albums: vec![], cached: false }),
            (s, v) => Err(anyhow!("slskd couldn't start the search ({s}){}", v.as_str().map(|m| format!(": {m}")).unwrap_or_default())),
        }
    })
    .await;
    match res {
        Ok(Ok(job)) => {
            jobs().lock().insert(id.clone(), job);
            Json(json!({ "id": id })).into_response()
        }
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

const AUDIO: &[&str] = &["flac", "mp3", "m4a", "aac", "ogg", "oga", "opus", "wav", "aif", "aiff", "alac", "ape", "wv", "wma", "dsf", "dff", "mpc"];
const LOSSLESS: &[&str] = &["flac", "wav", "aif", "aiff", "alac", "ape", "wv", "dsf", "dff"];

/// Folder of a Soulseek path (they use backslashes, but not always).
fn split_path(f: &str) -> (&str, &str) {
    match f.rfind(['\\', '/']) {
        Some(i) => (&f[..i], &f[i + 1..]),
        None => ("", f),
    }
}

#[derive(Serialize)]
struct SlFile {
    filename: String,
    name: String,
    size: u64,
    ext: String,
    bitrate: Option<u64>,
    bit_depth: Option<u64>,
    sample_rate: Option<u64>,
    length: Option<u64>,
}
#[derive(Serialize)]
struct SlAlbum {
    key: String,
    user: String,
    dir: String,
    /// the folder's name and its parent's (usually "Album" and "Artist", or "Artist - Album (Year) [FLAC]")
    name: String,
    parent: String,
    format: String,
    lossless: bool,
    bitrate: Option<u64>,
    bit_depth: Option<u64>,
    sample_rate: Option<u64>,
    vbr: bool,
    tracks: usize,
    size: u64,
    length: u64,
    has_image: bool,
    free_slot: bool,
    speed: u64,
    queue: u64,
    files: Vec<SlFile>,
}

fn group_responses(v: &Value) -> Vec<SlAlbum> {
    let mut out: Vec<SlAlbum> = vec![];
    for r in v["responses"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
        let user = r["username"].as_str().unwrap_or_default().to_string();
        let mut dirs: Vec<(String, Vec<&Value>)> = vec![];
        for f in r["files"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
            if f["isLocked"].as_bool() == Some(true) {
                continue;
            }
            let fname = f["filename"].as_str().unwrap_or_default();
            let (dir, _) = split_path(fname);
            match dirs.iter_mut().find(|(d, _)| d == dir) {
                Some((_, fs)) => fs.push(f),
                None => dirs.push((dir.to_string(), vec![f])),
            }
        }
        for (dir, fs) in dirs {
            let mut files = vec![];
            let mut has_image = false;
            for f in fs {
                let fname = f["filename"].as_str().unwrap_or_default();
                let (_, name) = split_path(fname);
                let ext = f["extension"].as_str().filter(|e| !e.is_empty()).map(|e| e.trim_start_matches('.').to_lowercase()).unwrap_or_else(|| name.rsplit_once('.').map(|(_, e)| e.to_lowercase()).unwrap_or_default());
                if ["jpg", "jpeg", "png", "webp"].contains(&ext.as_str()) {
                    has_image = true;
                }
                if !AUDIO.contains(&ext.as_str()) {
                    continue;
                }
                let u = |k: &str| f[k].as_u64().filter(|x| *x > 0);
                files.push(SlFile { filename: fname.to_string(), name: name.to_string(), size: f["size"].as_u64().unwrap_or(0), ext, bitrate: u("bitRate"), bit_depth: u("bitDepth"), sample_rate: u("sampleRate"), length: u("length") });
            }
            if files.is_empty() {
                continue;
            }
            files.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
            // the most common format; "Mixed" when no single one makes up most of the folder
            let mut counts: HashMap<&str, usize> = HashMap::new();
            for f in &files {
                *counts.entry(f.ext.as_str()).or_default() += 1;
            }
            let (top, n) = counts.iter().max_by_key(|(_, n)| **n).map(|(e, n)| (e.to_string(), *n)).unwrap_or_default();
            let format = if n * 10 >= files.len() * 8 { top.to_uppercase() } else { "Mixed".into() };
            let size: u64 = files.iter().map(|f| f.size).sum();
            let length: u64 = files.iter().filter_map(|f| f.length).sum();
            let rates: Vec<u64> = files.iter().filter_map(|f| f.bitrate).collect();
            // bitrate: what the files report, or worked out from size and length
            let bitrate = if !rates.is_empty() { Some(rates.iter().sum::<u64>() / rates.len() as u64) } else if length > 0 { Some(size * 8 / length / 1000) } else { None };
            let vbr = rates.windows(2).any(|w| w[0] != w[1]);
            let (seg_name, parent) = {
                let (p, n) = split_path(&dir);
                let (_, pn) = split_path(p);
                (n.to_string(), pn.to_string())
            };
            out.push(SlAlbum {
                key: format!("{user}\u{1}{dir}"),
                lossless: LOSSLESS.contains(&top.as_str()) && format != "Mixed",
                bit_depth: files.iter().filter_map(|f| f.bit_depth).max(),
                sample_rate: files.iter().filter_map(|f| f.sample_rate).max(),
                user: user.clone(),
                dir,
                name: seg_name,
                parent,
                format,
                bitrate,
                vbr,
                tracks: files.len(),
                size,
                length,
                has_image,
                free_slot: r["hasFreeUploadSlot"].as_bool().unwrap_or(false),
                speed: r["uploadSpeed"].as_u64().unwrap_or(0),
                queue: r["queueLength"].as_u64().unwrap_or(0),
                files,
            });
        }
    }
    out
}

#[derive(Deserialize, Default)]
struct ResultsQ {
    /// "show what's in now": end the search here
    #[serde(default)]
    now: Option<u8>,
}
async fn sl_results(AxPath(id): AxPath<String>, Query(rq): Query<ResultsQ>) -> Response {
    if !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return StatusCode::NOT_FOUND.into_response();
    }
    let r = tokio::task::spawn_blocking(move || -> Result<Value> {
        let (sid, done, elapsed, quick, stopping) = {
            let j = jobs().lock();
            let job = j.get(&id).ok_or_else(|| anyhow!("That search has gone (Meowzter was restarted?)"))?;
            (job.slskd.clone(), job.done, job.started.elapsed(), job.quick, job.stopping)
        };
        if !done {
            let (s, v) = slsk_call("GET", &format!("searches/{sid}"), None)?;
            let (fin, n, albums) = if s == 404 {
                (true, 0, vec![])
            } else {
                let state = v["state"].as_str().unwrap_or_default();
                let complete = v["isComplete"].as_bool().unwrap_or(state.contains("Completed"));
                let n = v["responseCount"].as_u64().unwrap_or(0);
                if complete {
                    let (_, full) = slsk_call("GET", &format!("searches/{sid}?includeResponses=true"), None)?;
                    (true, n, group_responses(&full).into_iter().filter_map(|a| serde_json::to_value(a).ok()).collect())
                } else {
                    // enough is in: end it here so the results can be shown
                    let enough = if quick { (n >= 25 && elapsed > Duration::from_millis(1_800)) || elapsed > Duration::from_secs(7) } else { (n >= 120 && elapsed > Duration::from_secs(3)) || (n >= 30 && elapsed > Duration::from_secs(7)) || elapsed > Duration::from_secs(14) };
                    if (enough || rq.now.is_some()) && !stopping {
                        let _ = slsk_call("PUT", &format!("searches/{sid}"), None);
                        if let Some(j) = jobs().lock().get_mut(&id) {
                            j.stopping = true;
                        }
                    }
                    (false, n, vec![])
                }
            };
            let mut j = jobs().lock();
            if let Some(job) = j.get_mut(&id) {
                job.responses = n;
                if fin {
                    job.done = true;
                    job.albums = albums;
                    pace().lock().cache.insert(search_key(&job.q), (now(), job.albums.clone(), n));
                }
            }
        }
        let lists = on().conn.lock().slsk_lists.clone();
        let hidden = |u: &str| lists.banned.iter().chain(lists.ignored.iter()).any(|x| x.eq_ignore_ascii_case(u)) || lists.ignored_ips.iter().any(|x| x.user.eq_ignore_ascii_case(u)) || lists.blocked_ips.iter().any(|x| x.user.eq_ignore_ascii_case(u));
        let j = jobs().lock();
        let job = j.get(&id).ok_or_else(|| anyhow!("That search has gone"))?;
        let mut out: Vec<Value> = vec![];
        let mut hid = 0;
        for a in &job.albums {
            let user = a["user"].as_str().unwrap_or_default();
            if hidden(user) {
                hid += 1;
                continue;
            }
            let mut a = a.clone();
            a["buddy"] = json!(lists.buddies.iter().any(|b| b.eq_ignore_ascii_case(user)));
            out.push(a);
        }
        Ok(json!({
            "complete": job.done, "cached": job.cached, "stopping": job.stopping,
            "elapsed": job.started.elapsed().as_millis() as u64,
            "responses": job.responses, "hidden": hid, "albums": out,
        }))
    })
    .await;
    match r {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => slsk_err(e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
async fn sl_search_delete(AxPath(id): AxPath<String>) -> Response {
    if !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return StatusCode::NOT_FOUND.into_response();
    }
    let sid = jobs().lock().remove(&id).map(|j| j.slskd).unwrap_or_default();
    if !sid.is_empty() {
        let _ = tokio::task::spawn_blocking(move || {
            let _ = slsk_call("PUT", &format!("searches/{sid}"), None);
            let _ = slsk_call("DELETE", &format!("searches/{sid}"), None);
        })
        .await;
    }
    Json(json!({ "ok": true })).into_response()
}

#[derive(Deserialize)]
struct DlFile {
    filename: String,
    size: u64,
}
#[derive(Deserialize)]
struct DlReq {
    user: String,
    files: Vec<DlFile>,
    /// "Download to…": the folder the files should end up in
    #[serde(default)]
    to: Option<String>,
    /// for listening only (continuous play): kept in the stream cache, not in your library
    #[serde(default)]
    cache: bool,
}
async fn sl_download(Json(mut r): Json<DlReq>) -> Response {
    if r.user.is_empty() || r.files.is_empty() {
        return bad(StatusCode::BAD_REQUEST, "Nothing to download.");
    }
    if r.cache {
        let d = stream_cache_dir();
        let _ = std::fs::create_dir_all(&d);
        r.to = Some(d.to_string_lossy().to_string());
    }
    let remember = !r.cache;
    if let Some(to) = r.to.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        if !Path::new(to).is_dir() {
            return bad(StatusCode::BAD_REQUEST, "That folder doesn't exist.");
        }
        let mut c = on().conn.lock();
        if remember {
            c.slsk_last_to = to.to_string();
        }
        for f in &r.files {
            c.slsk_moves.retain(|m| !(m.user == r.user && m.filename == f.filename));
            c.slsk_moves.push(SlMove { user: r.user.clone(), filename: f.filename.clone(), to: to.to_string(), at: now() });
        }
        save_conn(&c);
    }
    let body = Value::Array(r.files.iter().map(|f| json!({ "filename": f.filename, "size": f.size })).collect());
    let path = format!("transfers/downloads/{}", pct(&r.user));
    let n = r.files.len();
    let res = tokio::task::spawn_blocking(move || slsk_call("POST", &path, Some(body))).await;
    match res {
        Ok(Ok((s, _))) if s < 300 => Json(json!({ "ok": true, "queued": n })).into_response(),
        Ok(Ok((s, v))) => bad(StatusCode::BAD_GATEWAY, format!("slskd couldn't queue it ({s}){}", v.as_str().map(|m| format!(": {m}")).unwrap_or_default())),
        Ok(Err(e)) => slsk_err(e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

async fn sl_downloads() -> Response {
    let r = tokio::task::spawn_blocking(|| slsk_call("GET", "transfers/downloads", None)).await;
    let v = match r {
        Ok(Ok((200, v))) => v,
        Ok(Ok((s, _))) => return bad(StatusCode::BAD_GATEWAY, format!("slskd answered {s}")),
        Ok(Err(e)) => return slsk_err(e),
        Err(e) => return bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    // (the lock is let go before downloads_dir() takes it again)
    let (picked, managed) = {
        let c = on().conn.lock();
        (c.slsk_dir.clone(), c.slsk_managed)
    };
    let dir = if !picked.is_empty() { picked } else if managed { engine::downloads_dir().to_string_lossy().to_string() } else { String::new() };
    let moved = if dir.is_empty() { vec![] } else { tokio::task::spawn_blocking({ let v = v.clone(); let dir = dir.clone(); move || apply_moves(&v, Path::new(&dir)) }).await.unwrap_or_default() };
    let mut groups = vec![];
    let mut held_now: Vec<PathBuf> = vec![];
    for u in v.as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
        let user = u["username"].as_str().unwrap_or_default();
        for d in u["directories"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
            let rdir = d["directory"].as_str().unwrap_or_default();
            let (_, last) = split_path(rdir);
            let files: Vec<Value> = d["files"]
                .as_array()
                .map(|a| a.as_slice())
                .unwrap_or(&[])
                .iter()
                .map(|f| {
                    let (_, name) = split_path(f["filename"].as_str().unwrap_or_default());
                    json!({
                        "id": f["id"], "name": name, "filename": f["filename"], "size": f["size"], "state": f["state"],
                        "percent": f["percentComplete"], "bytes": f["bytesTransferred"], "speed": f["averageSpeed"],
                        "place": f["placeInQueue"], "error": f["exception"],
                    })
                })
                .collect();
            let to = { let c = on().conn.lock(); c.slsk_moves.iter().find(|m| m.user == user && split_path(&m.filename).0 == rdir).map(|m| m.to.clone()) }
                .or_else(|| moved.iter().find(|(u, d, _)| u == user && d == rdir).map(|(_, _, t)| t.clone()));
            let local = match &to { Some(t) => Some(PathBuf::from(t)), None if dir.is_empty() => None, None => Some(Path::new(&dir).join(last)) };
            // not every song in yet (and not let go of by hand): kept out of the library for now
            let all_in = files.iter().all(|f| f["state"].as_str().is_some_and(|s| s.contains("Succeeded")));
            let let_go = released().lock().contains(&(user.to_string(), rdir.to_string()));
            let hold = !all_in && !let_go && to.as_deref().is_none_or(|t| Path::new(t) != stream_cache_dir());
            if hold {
                if let Some(l) = &local {
                    held_now.push(l.clone());
                }
            }
            groups.push(json!({
                "user": user, "dir": rdir, "name": last, "held": hold,
                "local": match &to { Some(t) => json!(t), None if dir.is_empty() => Value::Null, None => json!(Path::new(&dir).join(last).to_string_lossy()) },
                "cache": to.as_deref().is_some_and(|t| Path::new(t) == stream_cache_dir()),
                "to": to,
                "files": files,
            }));
        }
    }
    let freed = crate::library::set_held(held_now);
    Json(json!({ "groups": groups, "moved": moved.len(), "freed": freed })).into_response()
}
static RELEASED: std::sync::OnceLock<Mutex<std::collections::HashSet<(String, String)>>> = std::sync::OnceLock::new();
fn released() -> &'static Mutex<std::collections::HashSet<(String, String)>> {
    RELEASED.get_or_init(Default::default)
}
#[derive(Deserialize)]
struct ReleaseReq {
    user: String,
    dir: String,
}
/// Stop waiting for the rest of a download: what's arrived goes into the library as it is (the songs
/// still to come are cancelled).
async fn sl_release(Json(r): Json<ReleaseReq>) -> Response {
    released().lock().insert((r.user.clone(), r.dir.clone()));
    let _ = tokio::task::spawn_blocking(move || -> Result<()> {
        let (_, v) = slsk_call("GET", &format!("transfers/downloads/{}", pct(&r.user)), None)?;
        for d in v["directories"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
            if d["directory"].as_str() != Some(r.dir.as_str()) {
                continue;
            }
            for f in d["files"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
                if !f["state"].as_str().unwrap_or_default().contains("Completed") {
                    let _ = slsk_call("DELETE", &format!("transfers/downloads/{}/{}", pct(&r.user), f["id"].as_str().unwrap_or_default()), None);
                }
            }
        }
        Ok(())
    })
    .await;
    Json(json!({ "ok": true })).into_response()
}

/// Files that were downloaded "to" a folder: once slskd has finished one, move it from its downloads
/// folder (where it lands as <downloads>/<remote folder name>/<file>) to the folder that was chosen.
/// Returns what was moved: (user, remote folder, destination).
fn apply_moves(v: &Value, dl: &Path) -> Vec<(String, String, String)> {
    let moves = on().conn.lock().slsk_moves.clone();
    if moves.is_empty() {
        return vec![];
    }
    let mut done: Vec<(String, String)> = vec![];
    let mut out = vec![];
    for u in v.as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
        let user = u["username"].as_str().unwrap_or_default();
        for d in u["directories"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
            for f in d["files"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
                let fname = f["filename"].as_str().unwrap_or_default();
                let state = f["state"].as_str().unwrap_or_default();
                let Some(m) = moves.iter().find(|m| m.user == user && m.filename == fname) else { continue };
                if state.contains("Completed") && !state.contains("Succeeded") {
                    done.push((m.user.clone(), m.filename.clone())); // failed or cancelled: nothing to move
                    continue;
                }
                if !state.contains("Succeeded") {
                    continue;
                }
                let (rdir, name) = split_path(fname);
                let (_, folder) = split_path(rdir);
                let mut from = dl.join(folder).join(name);
                if !from.is_file() {
                    // slskd renames a file when one of that name is already there ("name_639….flac"):
                    // take the newest file in the folder that starts with the same name
                    let stem = Path::new(name).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                    if let Ok(rd) = std::fs::read_dir(dl.join(folder)) {
                        if let Some(p) = rd
                            .flatten()
                            .filter(|e| e.file_name().to_string_lossy().starts_with(&stem) && e.path().is_file())
                            .max_by_key(|e| e.metadata().and_then(|m| m.modified()).ok())
                        {
                            from = p.path();
                        }
                    }
                }
                let to_dir = Path::new(&m.to);
                let to = to_dir.join(from.file_name().unwrap_or_else(|| std::ffi::OsStr::new(name)));
                if !from.is_file() {
                    if to.is_file() {
                        done.push((m.user.clone(), m.filename.clone()));
                    }
                    continue;
                }
                if std::fs::rename(&from, &to).is_err() && std::fs::copy(&from, &to).is_ok() {
                    let _ = std::fs::remove_file(&from);
                }
                if to.is_file() {
                    done.push((m.user.clone(), m.filename.clone()));
                    out.push((user.to_string(), rdir.to_string(), m.to.clone()));
                    let _ = std::fs::remove_dir(dl.join(folder)); // only goes if it's now empty
                }
            }
        }
    }
    if !done.is_empty() {
        let mut c = on().conn.lock();
        c.slsk_moves.retain(|m| !done.iter().any(|(u, f)| &m.user == u && &m.filename == f));
        save_conn(&c);
    }
    out.sort();
    out.dedup();
    out
}

// ---------------------------------------------------------------- other Soulseek users

fn user_ok(u: &str) -> bool {
    !u.is_empty() && u.len() <= 100 && !u.contains(['/', '\\', '?', '#'])
}
/// Someone's details: what their client says about them, whether they're online, and their address.
async fn sl_user(AxPath(user): AxPath<String>) -> Response {
    if !user_ok(&user) {
        return bad(StatusCode::BAD_REQUEST, "No such user.");
    }
    let r = tokio::task::spawn_blocking(move || {
        let u = pct(&user);
        std::thread::scope(|sc| {
            let info = sc.spawn(|| slsk_call_with(local_long(), "GET", &format!("users/{u}/info"), None));
            let status = sc.spawn(|| slsk_call("GET", &format!("users/{u}/status"), None));
            let ep = sc.spawn(|| slsk_call("GET", &format!("users/{u}/endpoint"), None));
            let ok = |r: std::thread::Result<Result<(u16, Value)>>| match r {
                Ok(Ok((s, v))) if s < 300 => v,
                Ok(Ok((_, v))) => json!({ "error": v.as_str().unwrap_or("They're offline, or didn't answer.") }),
                Ok(Err(e)) => json!({ "error": e.to_string() }),
                Err(_) => json!({ "error": "failed" }),
            };
            let mut info = ok(info.join());
            if let Some(p) = info.get_mut("picture") {
                *p = Value::Null; // the picture is sent separately, if at all — far too big for this
            }
            let ep = ok(ep.join());
            let (ip, port) = match ep.as_str() {
                Some(s) => match s.rsplit_once(':') {
                    Some((a, p)) => (a.trim_matches(['[', ']']).to_string(), p.parse::<u16>().ok()),
                    None => (s.to_string(), None),
                },
                None => (ep["address"].as_str().unwrap_or_default().to_string(), ep["port"].as_u64().map(|p| p as u16)),
            };
            json!({ "user": user, "info": info, "status": ok(status.join()), "ip": ip, "port": port, "endpoint_error": ep.get("error") })
        })
    })
    .await;
    match r {
        Ok(v) => Json(v).into_response(),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

/// The picture someone put in their Soulseek profile, if any.
async fn sl_user_pic(AxPath(user): AxPath<String>) -> Response {
    if !user_ok(&user) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let r = tokio::task::spawn_blocking(move || -> Option<Vec<u8>> {
        let (st, v) = slsk_call_with(local_long(), "GET", &format!("users/{}/info", pct(&user)), None).ok()?;
        if st >= 300 {
            return None;
        }
        let b64 = v["picture"].as_str().filter(|p| !p.is_empty())?;
        base64::engine::general_purpose::STANDARD.decode(b64).ok()
    })
    .await
    .ok()
    .flatten();
    match r {
        Some(b) => {
            let mime = if b.starts_with(&[0x89, b'P']) { "image/png" } else if b.starts_with(b"GIF") { "image/gif" } else { "image/jpeg" };
            ([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "max-age=3600")], b).into_response()
        }
        None => StatusCode::NOT_FOUND.into_response(),
    }
}
#[derive(Deserialize)]
struct RevealReq {
    path: String,
}
/// Show a folder (or the folder a file is in) in Explorer / Finder. Goes up to the nearest folder that
/// exists, so a download that was moved or renamed still opens somewhere useful.
async fn fs_reveal(Json(r): Json<RevealReq>) -> Response {
    let mut p = PathBuf::from(r.path.trim());
    if p.as_os_str().is_empty() {
        return bad(StatusCode::BAD_REQUEST, "No folder");
    }
    if p.is_file() {
        p = p.parent().map(|x| x.to_path_buf()).unwrap_or(p);
    }
    while !p.is_dir() {
        match p.parent() {
            Some(x) if !x.as_os_str().is_empty() => p = x.to_path_buf(),
            _ => return bad(StatusCode::NOT_FOUND, "That folder isn't there any more"),
        }
    }
    let _ = open::that_detached(&p);
    Json(json!({ "ok": true, "path": p.to_string_lossy() })).into_response()
}
/// A directory as Soulseek sends it, made friendlier: names, sizes, formats.
fn tidy_dir(d: &Value) -> Value {
    let name = d["name"].as_str().or(d["directory"].as_str()).unwrap_or_default();
    let files: Vec<Value> = d["files"]
        .as_array()
        .map(|a| a.as_slice())
        .unwrap_or(&[])
        .iter()
        .map(|f| {
            let fname = f["filename"].as_str().unwrap_or_default();
            let (_, base) = split_path(fname);
            let ext = f["extension"].as_str().filter(|e| !e.is_empty()).map(|e| e.trim_start_matches('.').to_lowercase()).unwrap_or_else(|| base.rsplit_once('.').map(|(_, e)| e.to_lowercase()).unwrap_or_default());
            json!({
                "name": base, "filename": if fname.contains(['\\', '/']) { fname.to_string() } else { format!("{name}\\{base}") },
                "size": f["size"], "ext": ext, "bitrate": f["bitRate"], "length": f["length"], "bit_depth": f["bitDepth"], "sample_rate": f["sampleRate"],
            })
        })
        .collect();
    json!({ "name": name, "files": files })
}
/// Everything someone shares (it can take them a while to send it).
async fn sl_browse(AxPath(user): AxPath<String>) -> Response {
    if !user_ok(&user) {
        return bad(StatusCode::BAD_REQUEST, "No such user.");
    }
    let r = tokio::task::spawn_blocking(move || slsk_call_with(local_long(), "GET", &format!("users/{}/browse", pct(&user)), None)).await;
    match r {
        Ok(Ok((s, v))) if s < 300 => {
            let dirs: Vec<Value> = v["directories"].as_array().map(|a| a.as_slice()).unwrap_or(&[]).iter().map(tidy_dir).collect();
            let locked = v["lockedDirectories"].as_array().map(|a| a.len()).unwrap_or(0);
            Json(json!({ "dirs": dirs, "locked": locked })).into_response()
        }
        Ok(Ok((404, v))) => bad(StatusCode::NOT_FOUND, v.as_str().unwrap_or("They're offline right now.")),
        Ok(Ok((s, _))) => bad(StatusCode::BAD_GATEWAY, format!("Couldn't get their files ({s}).")),
        Ok(Err(e)) => slsk_err(e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
#[derive(Deserialize)]
struct DirReq {
    dir: String,
}
/// One of someone's folders, complete (a search only shows the files that matched).
async fn sl_dir(AxPath(user): AxPath<String>, Json(r): Json<DirReq>) -> Response {
    if !user_ok(&user) || r.dir.is_empty() {
        return bad(StatusCode::BAD_REQUEST, "No such folder.");
    }
    let res = tokio::task::spawn_blocking(move || slsk_call_with(local_long(), "POST", &format!("users/{}/directory", pct(&user)), Some(json!({ "directory": r.dir })))).await;
    match res {
        Ok(Ok((s, v))) if s < 300 => {
            let list = if v.is_array() { v.as_array().cloned().unwrap_or_default() } else { vec![v] };
            Json(json!({ "dirs": list.iter().map(tidy_dir).collect::<Vec<_>>() })).into_response()
        }
        Ok(Ok((404, v))) => bad(StatusCode::NOT_FOUND, v.as_str().unwrap_or("They're offline right now.")),
        Ok(Ok((s, _))) => bad(StatusCode::BAD_GATEWAY, format!("Couldn't get that folder ({s}).")),
        Ok(Err(e)) => slsk_err(e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// ---------------------------------------------------------------- private messages

async fn sl_chats() -> Response {
    match tokio::task::spawn_blocking(|| slsk_call("GET", "conversations", None)).await {
        Ok(Ok((s, v))) if s < 300 => Json(json!({ "chats": v })).into_response(),
        Ok(Ok(_)) => Json(json!({ "chats": [] })).into_response(),
        Ok(Err(e)) => slsk_err(e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
async fn sl_chat(AxPath(user): AxPath<String>) -> Response {
    if !user_ok(&user) {
        return bad(StatusCode::BAD_REQUEST, "No such user.");
    }
    let r = tokio::task::spawn_blocking(move || {
        let u = pct(&user);
        let r = slsk_call("GET", &format!("conversations/{u}?includeMessages=true"), None);
        let _ = slsk_call("PUT", &format!("conversations/{u}"), None); // read now
        r
    })
    .await;
    match r {
        Ok(Ok((s, v))) if s < 300 => Json(json!({ "messages": v["messages"].as_array().cloned().unwrap_or_default() })).into_response(),
        Ok(Ok(_)) => Json(json!({ "messages": [] })).into_response(),
        Ok(Err(e)) => slsk_err(e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
#[derive(Deserialize)]
struct ChatReq {
    text: String,
}
async fn sl_chat_send(AxPath(user): AxPath<String>, Json(r): Json<ChatReq>) -> Response {
    let text = r.text.trim().to_string();
    if !user_ok(&user) || text.is_empty() {
        return bad(StatusCode::BAD_REQUEST, "Nothing to send.");
    }
    match tokio::task::spawn_blocking(move || slsk_call("POST", &format!("conversations/{}", pct(&user)), Some(json!(text)))).await {
        Ok(Ok((s, _))) if s < 300 => Json(json!({ "ok": true })).into_response(),
        Ok(Ok((s, v))) => bad(StatusCode::BAD_GATEWAY, format!("The message didn't go ({s}){}", v.as_str().map(|m| format!(": {m}")).unwrap_or_default())),
        Ok(Err(e)) => slsk_err(e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// ---------------------------------------------------------------- buddies, bans, ignores

async fn sl_lists() -> Json<Value> {
    Json(serde_json::to_value(&on().conn.lock().slsk_lists).unwrap_or(Value::Null))
}
#[derive(Deserialize)]
struct ListReq {
    /// buddies | banned | ignored | blocked_ips | ignored_ips
    list: String,
    user: String,
    on: bool,
}
/// Put someone on a list or take them off. Bans and blocked addresses also go to the Soulseek engine's
/// blacklist (it re-reads its settings by itself), so they can't download from you or reach you.
async fn sl_lists_set(Json(r): Json<ListReq>) -> Response {
    if !user_ok(&r.user) {
        return bad(StatusCode::BAD_REQUEST, "No such user.");
    }
    let by_ip = r.list == "blocked_ips" || r.list == "ignored_ips";
    let ip = if by_ip && r.on {
        let u = r.user.clone();
        let ep = tokio::task::spawn_blocking(move || slsk_call("GET", &format!("users/{}/endpoint", pct(&u)), None)).await;
        match ep {
            Ok(Ok((s, v))) if s < 300 => v.as_str().and_then(|s| s.rsplit_once(':').map(|(a, _)| a.trim_matches(['[', ']']).to_string())).unwrap_or_default(),
            _ => String::new(),
        }
    } else {
        String::new()
    };
    if by_ip && r.on && ip.is_empty() {
        return bad(StatusCode::BAD_GATEWAY, format!("Couldn't find {}'s address — they may be offline.", r.user));
    }
    let lists = {
        let mut c = on().conn.lock();
        let l = &mut c.slsk_lists;
        let same = |x: &String| x.eq_ignore_ascii_case(&r.user);
        match r.list.as_str() {
            "buddies" | "banned" | "ignored" => {
                let v = match r.list.as_str() { "buddies" => &mut l.buddies, "banned" => &mut l.banned, _ => &mut l.ignored };
                v.retain(|x| !same(x));
                if r.on {
                    v.push(r.user.clone());
                }
            }
            "blocked_ips" | "ignored_ips" => {
                let v = if r.list == "blocked_ips" { &mut l.blocked_ips } else { &mut l.ignored_ips };
                v.retain(|x| !x.user.eq_ignore_ascii_case(&r.user));
                if r.on {
                    v.push(SlIp { ip: ip.clone(), user: r.user.clone() });
                }
            }
            _ => return bad(StatusCode::BAD_REQUEST, "No such list."),
        }
        let out = c.slsk_lists.clone();
        save_conn(&c);
        out
    };
    if r.list != "ignored" && r.list != "ignored_ips" {
        engine::rewrite_config();
    }
    Json(json!({ "lists": lists, "ip": ip })).into_response()
}

// ---------------------------------------------------------------- choosing a folder on this computer

#[derive(Deserialize)]
struct DirsQ {
    path: Option<String>,
}
/// The folders in a folder, for the "Download to…" picker. With no path: the places to start from.
async fn fs_dirs(Query(q): Query<DirsQ>) -> Response {
    let r = tokio::task::spawn_blocking(move || -> Result<Value> {
        let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
        let p = q.path.as_deref().map(str::trim).filter(|p| !p.is_empty());
        let Some(p) = p else {
            let mut places = vec![];
            if let Some(h) = &home {
                for (label, sub) in [("Home", ""), ("Music", "Music"), ("Downloads", "Downloads"), ("Desktop", "Desktop"), ("Documents", "Documents")] {
                    let d = if sub.is_empty() { h.clone() } else { h.join(sub) };
                    if d.is_dir() {
                        places.push(json!({ "label": label, "path": d.to_string_lossy() }));
                    }
                }
            }
            let mut drives = vec![];
            if cfg!(windows) {
                for c in b'A'..=b'Z' {
                    let d = format!("{}:\\", c as char);
                    if Path::new(&d).is_dir() {
                        drives.push(json!({ "label": format!("{}:", c as char), "path": d }));
                    }
                }
            } else {
                drives.push(json!({ "label": "/", "path": "/" }));
            }
            return Ok(json!({ "path": "", "places": places, "drives": drives }));
        };
        let dir = PathBuf::from(p);
        let rd = std::fs::read_dir(&dir).map_err(|e| anyhow!("Can't open {}: {e}", dir.display()))?;
        let mut dirs: Vec<String> = rd
            .flatten()
            .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
            .filter_map(|e| e.file_name().into_string().ok())
            .filter(|n| !n.starts_with('.') && !n.starts_with('$'))
            .collect();
        dirs.sort_by_key(|a| a.to_lowercase());
        Ok(json!({ "path": dir.to_string_lossy(), "parent": dir.parent().map(|p| p.to_string_lossy().to_string()), "dirs": dirs }))
    })
    .await;
    match r {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_REQUEST, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
#[derive(Deserialize)]
#[cfg_attr(not(windows), allow(dead_code))]
struct PickQ {
    start: Option<String>,
    title: Option<String>,
}
/// The system's own folder chooser (Windows Explorer's "Select folder"), opened where you were last.
/// Elsewhere it answers `native: false` and the app shows its own chooser instead.
async fn fs_pick(Query(q): Query<PickQ>) -> Response {
    #[cfg(windows)]
    {
        let r = tokio::task::spawn_blocking(move || {
            let mut d = rfd::FileDialog::new().set_title(q.title.as_deref().unwrap_or("Choose a folder"));
            if let Some(s) = q.start.as_deref().map(str::trim).filter(|s| !s.is_empty() && Path::new(s).is_dir()) {
                d = d.set_directory(s);
            }
            d.pick_folder()
        })
        .await;
        match r {
            Ok(p) => Json(json!({ "native": true, "path": p.map(|p| p.to_string_lossy().to_string()) })).into_response(),
            Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = q;
        Json(json!({ "native": false })).into_response()
    }
}

#[derive(Deserialize)]
struct FolderReq {
    dir: String,
}
/// Where Soulseek downloads go by default (empty: the automatic "Soulseek Downloads" folder). The
/// engine is restarted so it saves there from now on.
async fn sl_folder(Json(r): Json<FolderReq>) -> Response {
    let dir = r.dir.trim().to_string();
    if !dir.is_empty() && !Path::new(&dir).is_dir() {
        return bad(StatusCode::BAD_REQUEST, format!("Folder not found: {dir}"));
    }
    let managed = {
        let mut c = on().conn.lock();
        c.slsk_dir = dir;
        save_conn(&c);
        c.slsk_managed
    };
    if managed && engine::state().phase != "off" {
        engine::start();
    }
    Json(json!({ "dir": engine::downloads_dir().to_string_lossy() })).into_response()
}

#[derive(Deserialize)]
struct MkdirReq {
    path: String,
    name: String,
}
async fn fs_mkdir(Json(r): Json<MkdirReq>) -> Response {
    let name = r.name.trim();
    if name.is_empty() || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|']) || name == "." || name == ".." {
        return bad(StatusCode::BAD_REQUEST, "That isn't a usable folder name.");
    }
    let p = Path::new(&r.path).join(name);
    match std::fs::create_dir_all(&p) {
        Ok(()) => Json(json!({ "path": p.to_string_lossy() })).into_response(),
        Err(e) => bad(StatusCode::BAD_REQUEST, format!("Couldn't make the folder: {e}")),
    }
}
async fn sl_cancel(AxPath((user, id)): AxPath<(String, String)>) -> Response {
    if !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return StatusCode::NOT_FOUND.into_response();
    }
    let path = format!("transfers/downloads/{}/{}?remove=true", pct(&user), id);
    match tokio::task::spawn_blocking(move || slsk_call("DELETE", &path, None)).await {
        Ok(Ok(_)) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(e)) => slsk_err(e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
#[derive(Deserialize)]
struct ScrapReq {
    user: String,
    dir: String,
}
/// Give up on one source for a folder: its transfers are cancelled and taken off the list, and whatever
/// of it already arrived (finished songs and half-written ones) is deleted — so getting the album again
/// from someone else doesn't end up with two people's copies mixed together.
async fn sl_scrap(Json(r): Json<ScrapReq>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<usize> {
        let (_, v) = slsk_call("GET", &format!("transfers/downloads/{}", pct(&r.user)), None)?;
        let mut names = vec![];
        for d in v["directories"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
            if d["directory"].as_str() != Some(r.dir.as_str()) {
                continue;
            }
            for f in d["files"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
                let id = f["id"].as_str().unwrap_or_default();
                let _ = slsk_call("DELETE", &format!("transfers/downloads/{}/{id}", pct(&r.user)), None);
                let _ = slsk_call("DELETE", &format!("transfers/downloads/{}/{id}?remove=true", pct(&r.user)), None);
                names.push(split_path(f["filename"].as_str().unwrap_or_default()).1.to_string());
            }
        }
        let (picked, managed) = {
            let c = on().conn.lock();
            (c.slsk_dir.clone(), c.slsk_managed)
        };
        let dl = if !picked.is_empty() { PathBuf::from(picked) } else if managed { engine::downloads_dir() } else { return Ok(0) };
        let folder = split_path(&r.dir).1.to_string();
        let mut gone = 0;
        let mut places = vec![dl.join(&folder)];
        if managed {
            places.push(engine::app_dir().join("incomplete").join(&folder));
        }
        for m in on().conn.lock().slsk_moves.iter().filter(|m| m.user == r.user && split_path(&m.filename).0 == r.dir) {
            places.push(PathBuf::from(&m.to));
        }
        for place in &places {
            for n in &names {
                let stem = Path::new(n).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                if let Ok(rd) = std::fs::read_dir(place) {
                    for e in rd.flatten() {
                        let fname = e.file_name().to_string_lossy().to_string();
                        // the name itself, or slskd's renamed copy of it ("name_639012345.flac")
                        let ext = Path::new(n).extension().map(|x| x.to_string_lossy().to_string()).unwrap_or_default();
                        let renamed = fname.strip_prefix(&format!("{stem}_")).and_then(|r| r.strip_suffix(&format!(".{ext}"))).is_some_and(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit()));
                        if (fname == *n || renamed) && e.path().is_file() && std::fs::remove_file(e.path()).is_ok() {
                            gone += 1;
                        }
                    }
                }
            }
            if place.starts_with(&dl) || place.starts_with(engine::app_dir()) {
                let _ = std::fs::remove_dir(place); // only if empty now
            }
        }
        on().conn.lock().slsk_moves.retain(|m| !(m.user == r.user && split_path(&m.filename).0 == r.dir));
        Ok(gone)
    })
    .await;
    match res {
        Ok(Ok(n)) => Json(json!({ "ok": true, "deleted": n })).into_response(),
        Ok(Err(e)) => slsk_err(e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
/// Songs streamed from Soulseek (continuous play) are kept here — not in your library — and the oldest
/// go once there are more than a few hundred megabytes of them.
pub fn stream_cache_dir() -> PathBuf {
    on().dir.join("cache").join("stream")
}
fn trim_stream_cache() {
    let dir = stream_cache_dir();
    let mut files: Vec<(std::time::SystemTime, u64, PathBuf)> = walk_files(&dir).into_iter().filter_map(|p| { let m = std::fs::metadata(&p).ok()?; Some((m.modified().ok()?, m.len(), p)) }).collect();
    files.sort_by_key(|f| std::cmp::Reverse(f.0));
    let mut total = 0u64;
    for (_, len, p) in files {
        total += len;
        if total > 600 * 1024 * 1024 {
            let _ = std::fs::remove_file(p);
        }
    }
}
fn walk_files(dir: &Path) -> Vec<PathBuf> {
    let mut out = vec![];
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                out.extend(walk_files(&p));
            } else {
                out.push(p);
            }
        }
    }
    out
}
async fn sl_cache_info() -> Json<Value> {
    let (n, bytes) = tokio::task::spawn_blocking(|| { let f = walk_files(&stream_cache_dir()); let b = f.iter().filter_map(|p| std::fs::metadata(p).ok()).map(|m| m.len()).sum::<u64>(); (f.len(), b) }).await.unwrap_or((0, 0));
    Json(json!({ "files": n, "bytes": bytes, "dir": stream_cache_dir().to_string_lossy() }))
}
async fn sl_cache_clear() -> Json<Value> {
    let _ = tokio::task::spawn_blocking(|| std::fs::remove_dir_all(stream_cache_dir())).await;
    Json(json!({ "ok": true }))
}
/// Where a Soulseek download is right now: being written (the engine's "incomplete" folder), finished
/// (the download folder), or moved where it was going.
fn live_path(user: &str, filename: &str) -> Option<PathBuf> {
    let (rdir, name) = split_path(filename);
    let folder = split_path(rdir).1;
    let stem = Path::new(name).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let mut places = vec![];
    for m in on().conn.lock().slsk_moves.iter().filter(|m| m.user == user && m.filename == filename) {
        places.push(PathBuf::from(&m.to));
    }
    places.push(stream_cache_dir());
    let dl = slsk_download_dir();
    if !dl.as_os_str().is_empty() {
        places.push(dl.join(folder));
    }
    places.push(engine::app_dir().join("incomplete").join(folder));
    for p in places {
        let exact = p.join(name);
        if exact.is_file() {
            return Some(exact);
        }
        if let Ok(rd) = std::fs::read_dir(&p) {
            if let Some(e) = rd.flatten().filter(|e| e.file_name().to_string_lossy().starts_with(&stem) && e.path().is_file()).max_by_key(|e| e.metadata().and_then(|m| m.modified()).ok()) {
                return Some(e.path());
            }
        }
    }
    None
}
#[derive(Deserialize)]
struct LiveQ {
    user: String,
    file: String,
    size: u64,
}
/// A song from Soulseek, played while it's still arriving: the bytes are handed over as they land
/// (waiting for more when playback catches up), up to the size the sharer said it is.
async fn sl_live(Query(q): Query<LiveQ>, headers: HeaderMap) -> Response {
    let size = q.size.max(1);
    let start = headers.get(header::RANGE).and_then(|v| v.to_str().ok()).and_then(|r| r.strip_prefix("bytes=")).and_then(|r| r.split('-').next()).and_then(|s| s.parse::<u64>().ok()).unwrap_or(0).min(size - 1);
    let end_req = headers.get(header::RANGE).and_then(|v| v.to_str().ok()).and_then(|r| r.strip_prefix("bytes=")).and_then(|r| r.split('-').nth(1)).and_then(|s| s.parse::<u64>().ok()).map(|e| e.min(size - 1)).unwrap_or(size - 1);
    let ext = Path::new(&q.file.replace('\\', "/")).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let mime = match ext.as_str() { "mp3" => "audio/mpeg", "flac" => "audio/flac", "m4a" | "aac" | "alac" => "audio/mp4", "ogg" | "oga" => "audio/ogg", "opus" => "audio/ogg", "wav" => "audio/wav", _ => "application/octet-stream" };
    let (user, file) = (q.user.clone(), q.file.clone());
    let want = end_req + 1;
    struct St { pos: u64, idle: std::time::Instant, user: String, file: String, want: u64 }
    let st = St { pos: start, idle: std::time::Instant::now(), user, file, want };
    let body = futures_util::stream::unfold(st, |mut st| async move {
        loop {
            if st.pos >= st.want {
                return None;
            }
            let (u, f, pos, want) = (st.user.clone(), st.file.clone(), st.pos, st.want);
            let chunk = tokio::task::spawn_blocking(move || -> Option<Vec<u8>> {
                use std::io::{Read, Seek, SeekFrom};
                let p = live_path(&u, &f)?;
                let mut fh = std::fs::File::open(p).ok()?;
                fh.seek(SeekFrom::Start(pos)).ok()?;
                let mut buf = vec![0u8; (want - pos).min(128 * 1024) as usize];
                let n = fh.read(&mut buf).ok()?;
                buf.truncate(n);
                Some(buf)
            })
            .await
            .ok()
            .flatten();
            match chunk {
                Some(b) if !b.is_empty() => {
                    st.pos += b.len() as u64;
                    st.idle = std::time::Instant::now();
                    return Some((Ok::<_, std::io::Error>(axum::body::Bytes::from(b)), st));
                }
                _ => {
                    if st.idle.elapsed() > Duration::from_secs(90) {
                        return None;
                    }
                    tokio::time::sleep(Duration::from_millis(300)).await;
                }
            }
        }
    });
    let len = want - start;
    let mut r = axum::body::Body::from_stream(body).into_response();
    *r.status_mut() = if start > 0 || want < size { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK };
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, mime.parse().unwrap());
    h.insert(header::ACCEPT_RANGES, "bytes".parse().unwrap());
    h.insert(header::CONTENT_LENGTH, len.to_string().parse().unwrap());
    h.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    if start > 0 || want < size {
        h.insert(header::CONTENT_RANGE, format!("bytes {start}-{end_req}/{size}").parse().unwrap());
    }
    std::thread::spawn(trim_stream_cache);
    r
}
async fn sl_clear_completed() -> Response {
    match tokio::task::spawn_blocking(|| slsk_call("DELETE", "transfers/downloads/all/completed", None)).await {
        Ok(Ok(_)) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(e)) => slsk_err(e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

/// A cover for a Soulseek result: Soulseek can't show a folder's pictures before you download it, so
/// the artist and album are looked up on Deezer (then iTunes) and the picture is kept on disk.
#[derive(Deserialize)]
struct ArtQ {
    artist: String,
    #[serde(default)]
    album: String,
    /// a song's title, when the album isn't known: its album's cover
    #[serde(default)]
    song: String,
}
/// (v33) A downloaded album's (or song's) folder: every song in it without a cover inside gets the
/// folder's picture (cover.jpg, folder.jpg… or the biggest picture there); with none, one is looked
/// up (Deezer, then iTunes), saved as cover.jpg, and used. Returns how many songs got one.
pub fn fill_folder_art(dir: &Path) -> usize {
    const AUDIO: &[&str] = &["mp3", "flac", "m4a", "mp4", "aac", "ogg", "opus", "wma", "aiff", "aif", "alac", "ape", "wv"];
    let Ok(rd) = std::fs::read_dir(dir) else { return 0 };
    let (mut songs, mut pics): (Vec<PathBuf>, Vec<PathBuf>) = (vec![], vec![]);
    for e in rd.flatten() {
        let p = e.path();
        let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        if AUDIO.contains(&ext.as_str()) {
            songs.push(p);
        } else if ["jpg", "jpeg", "png", "webp"].contains(&ext.as_str()) {
            pics.push(p);
        }
    }
    let bare: Vec<PathBuf> = songs.into_iter().filter(|p| crate::tags::embedded_cover(p).is_none()).collect();
    if bare.is_empty() {
        return 0;
    }
    let named = |p: &PathBuf| {
        let n = p.file_stem().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        ["cover", "folder", "front", "album", "albumart", "albumartlarge"].iter().position(|k| n == *k || n.starts_with(k)).unwrap_or(99)
    };
    pics.sort_by_key(|p| (named(p), std::cmp::Reverse(std::fs::metadata(p).map(|m| m.len()).unwrap_or(0))));
    let mut pic: Option<(Vec<u8>, String)> = pics.first().and_then(|p| std::fs::read(p).ok()).filter(|b| b.len() > 1000).map(|b| {
        let m = crate::tags::sniff_mime(&b).to_string();
        (b, m)
    });
    if pic.is_none() {
        // look it up by what the songs say they are
        let t = crate::tags::read_track(&bare[0]);
        let artist = if t.album_artist.is_empty() { t.artist.clone() } else { t.album_artist.clone() };
        let found = if !t.album.is_empty() {
            ["deezer", "itunes"].iter().find_map(|src| {
                let hits = lookup::search(src, &artist, &t.album).ok()?;
                let u = hits.iter().find_map(|h| h.cover_full.clone().or(h.cover_thumb.clone()))?;
                lookup::fetch_bytes(&lookup::upsize(&u, 1000)).or_else(|_| lookup::fetch_bytes(&u)).ok()
            })
        } else {
            imports::song_cover(&artist, &t.title).and_then(|u| lookup::fetch_bytes(&u).ok())
        };
        if let Some((b, m)) = found {
            let _ = std::fs::write(dir.join(if m.contains("png") { "cover.png" } else { "cover.jpg" }), &b);
            pic = Some((b, m));
        }
    }
    let Some(pic) = pic else { return 0 };
    bare.iter().filter(|p| crate::tags::write_tags(p, &crate::tags::TagEdit::default(), Some(&pic)).is_ok()).count()
}

async fn sl_art(Query(q): Query<ArtQ>) -> Response {
    let key = format!("{}|{}|{}", q.artist.trim().to_lowercase(), q.album.trim().to_lowercase(), q.song.trim().to_lowercase());
    if q.album.trim().is_empty() && q.song.trim().is_empty() {
        return StatusCode::NOT_FOUND.into_response();
    }
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    key.hash(&mut h);
    // (v29) "slsk-art2": pictures are fetched at 600 px now; the old folder held 250 px ones
    let path = on().dir.join("slsk-art2").join(format!("{:016x}.img", h.finish()));
    if let Ok(b) = std::fs::read(&path) {
        // looked before, nothing found: look again after a day
        let stale = std::fs::metadata(&path).and_then(|m| m.modified()).map(|t| t.elapsed().unwrap_or_default() > Duration::from_secs(86_400)).unwrap_or(true);
        if b.is_empty() && !stale {
            return StatusCode::NOT_FOUND.into_response();
        }
        if !b.is_empty() {
            let m = sniff(&b);
            return image_response(b, m);
        }
    }
    if on().art_tried.lock().get(&key).is_some() {
        return StatusCode::NOT_FOUND.into_response();
    }
    on().art_tried.lock().insert(key, false);
    let r = tokio::task::spawn_blocking(move || -> Option<(Vec<u8>, String)> {
        if q.album.trim().is_empty() {
            let u = imports::song_cover(&q.artist, &q.song)?;
            return lookup::fetch_bytes(&u).ok();
        }
        for src in ["deezer", "itunes"] {
            if let Ok(hits) = lookup::search(src, &q.artist, &q.album) {
                if let Some(u) = hits.iter().find_map(|h| h.cover_full.clone().or(h.cover_thumb.clone())) {
                    if let Ok(b) = lookup::fetch_bytes(&lookup::upsize(&u, 600)).or_else(|_| lookup::fetch_bytes(&u)) {
                        return Some(b);
                    }
                }
            }
        }
        None
    })
    .await;
    match r {
        Ok(Some((b, mime))) => {
            let _ = std::fs::write(&path, &b);
            image_response(b, &mime)
        }
        _ => {
            let _ = std::fs::write(&path, b"");
            StatusCode::NOT_FOUND.into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn times() {
        assert_eq!(parse_time("1970-01-01T00:00:00Z"), 0);
        assert_eq!(parse_time("2024-05-01T12:34:56Z"), 1714566896);
    }
    #[test]
    fn grouping() {
        let v = json!({ "responses": [{
            "username": "vinylfan", "hasFreeUploadSlot": true, "uploadSpeed": 900000, "queueLength": 0,
            "files": [
                { "filename": "@@abc\\Music\\Boards of Canada\\Geogaddi (2002) [FLAC]\\01 - Ready Lets Go.flac", "size": 10000000, "bitDepth": 16, "sampleRate": 44100, "length": 60, "extension": "flac" },
                { "filename": "@@abc\\Music\\Boards of Canada\\Geogaddi (2002) [FLAC]\\02 - Music Is Math.flac", "size": 30000000, "bitDepth": 16, "sampleRate": 44100, "length": 320, "extension": "" },
                { "filename": "@@abc\\Music\\Boards of Canada\\Geogaddi (2002) [FLAC]\\cover.jpg", "size": 100000 },
                { "filename": "@@abc\\Music\\Other\\x.mp3", "size": 5000000, "bitRate": 320, "length": 120, "extension": "mp3", "isLocked": true }
            ]
        }]});
        let a = group_responses(&v);
        assert_eq!(a.len(), 1);
        assert_eq!(a[0].tracks, 2);
        assert_eq!(a[0].format, "FLAC");
        assert!(a[0].lossless && a[0].has_image && a[0].free_slot);
        assert_eq!(a[0].name, "Geogaddi (2002) [FLAC]");
        assert_eq!(a[0].parent, "Boards of Canada");
        assert_eq!(a[0].bitrate, Some(40_000_000 * 8 / 380 / 1000));
    }
}

// ---------------------------------------------------------------- one download queue

/// Every download, whatever it comes from — Soulseek, yt-dlp, torrents, albums from the streaming
/// sources — in one answer, so the window asks one place how things are going.
async fn jobs_all() -> Json<Value> {
    async fn body(r: Response) -> Value {
        let b = axum::body::to_bytes(r.into_body(), 16 * 1024 * 1024).await.unwrap_or_default();
        serde_json::from_slice(&b).unwrap_or(Value::Null)
    }
    let (sl, yt, tor) = tokio::join!(sl_downloads(), fetchers::y_jobs(), fetchers::t_list());
    Json(json!({
        "slsk": body(sl).await,
        "ytdl": yt.0["jobs"],
        "torrents": body(tor).await,
        "web": websrc::album_jobs(),
    }))
}
#[derive(Deserialize)]
struct JobAct {
    id: String,
    /// cancel (×) | keep (stop waiting, keep what came)
    act: String,
}
/// ×, *Keep* — the same two words for every kind of download; the id says which kind it is.
async fn jobs_act(Json(r): Json<JobAct>) -> Response {
    let (kind, rest) = r.id.split_once(':').unwrap_or(("", ""));
    let rest = rest.to_string();
    match (kind, r.act.as_str()) {
        ("slsk", act) => {
            let (user, dir) = rest.split_once('\u{1}').map(|(a, b)| (a.to_string(), b.to_string())).unwrap_or_default();
            if act == "keep" { sl_release(Json(ReleaseReq { user, dir })).await } else { sl_scrap(Json(ScrapReq { user, dir })).await }
        }
        ("yt", _) => fetchers::y_cancel(AxPath(rest)).await.into_response(),
        ("tor", act) => fetchers::t_remove(AxPath(rest), Json(fetchers::TRemoveReq { files: act == "delete" })).await,
        ("web", act) => Json(websrc::album_end(&rest, act == "keep").await).into_response(),
        _ => bad(StatusCode::BAD_REQUEST, "No such download"),
    }
}
