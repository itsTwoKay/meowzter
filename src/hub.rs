//! Meowzter Hub, from the app's side: an account on a Hub (see hub/), so friends find each other by
//! username and reach each other wherever they are.
//!
//! While signed in, one long-poll stays open to the Hub. Through it come friend requests and
//! friends' calls that couldn't reach us directly; each call is answered by the same friends-port
//! handlers as a direct one (it arrives sealed, and goes back sealed, so the Hub can't read
//! either). Every couple of seconds the Hub hears which copies we count as friends — it only passes
//! things between copies that count each other — and, when it changes, our party link.

use anyhow::{anyhow, Result};
use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

#[derive(Serialize, Deserialize, Clone, Default)]
struct Saved {
    url: String,
    token: String,
    username: String,
}

#[derive(Default)]
struct Live {
    /// the Hub answered the last poll
    connected: bool,
    error: String,
    /// what we last told it (friends, party), and when
    told: String,
    told_at: Option<Instant>,
    party_link: String,
    party_told: String,
    friends: Vec<Value>,
    /// (v36) news from the rest of the account (what each place is playing, commands), for the page
    acct: std::collections::VecDeque<Value>,
}
static ACCT_WAKE: OnceLock<tokio::sync::Notify> = OnceLock::new();
fn acct_wake() -> &'static tokio::sync::Notify {
    ACCT_WAKE.get_or_init(tokio::sync::Notify::new)
}

struct HubLink {
    path: PathBuf,
    saved: Mutex<Saved>,
    live: Mutex<Live>,
    rt: tokio::runtime::Handle,
    /// bumped on sign-in and sign-out, so an old poll loop stops
    epoch: std::sync::atomic::AtomicU64,
}
static H: OnceLock<HubLink> = OnceLock::new();
fn h() -> Option<&'static HubLink> {
    H.get()
}

/// (v36) Meowzter's own Hub: where everyone signs in unless they choose another server.
/// (Set MEOWZTER_HUB_URL when building to change it, e.g. once there's a bought domain.)
pub const DEFAULT_HUB: &str = match option_env!("MEOWZTER_HUB_URL") {
    Some(u) if !u.is_empty() => u,
    _ => "https://meowzter.duckdns.org",
};
pub fn init(dir: PathBuf) {
    let path = dir.join("hub.json");
    let saved: Saved = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let _ = H.set(HubLink { path, saved: Mutex::new(saved), live: Mutex::new(Live::default()), rt: tokio::runtime::Handle::current(), epoch: Default::default() });
    start();
}
fn save() {
    let Some(hl) = h() else { return };
    let s = hl.saved.lock().clone();
    let tmp = hl.path.with_extension("tmp");
    if std::fs::write(&tmp, serde_json::to_vec_pretty(&s).unwrap_or_default()).is_ok() {
        let _ = std::fs::rename(&tmp, &hl.path);
    }
}
/// Signed in (whether or not the Hub is answering right now).
pub fn linked() -> bool {
    h().is_some_and(|hl| !hl.saved.lock().token.is_empty())
}
/// Signed in and the Hub answering: worth trying for a friend we can't reach.
pub fn up() -> bool {
    linked() && h().is_some_and(|hl| hl.live.lock().connected)
}

fn agent(secs: u64) -> ureq::Agent {
    ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(secs))).timeout_connect(Some(Duration::from_secs(5))).http_status_as_error(false).build().new_agent()
}
fn short() -> &'static ureq::Agent {
    static A: OnceLock<ureq::Agent> = OnceLock::new();
    A.get_or_init(|| agent(25))
}
fn long() -> &'static ureq::Agent {
    static A: OnceLock<ureq::Agent> = OnceLock::new();
    A.get_or_init(|| agent(40))
}
fn clean_url(u: &str) -> String {
    let u = u.trim().trim_end_matches('/');
    if u.is_empty() || u.starts_with("http://") || u.starts_with("https://") {
        u.to_string()
    } else {
        format!("https://{u}")
    }
}
/// A request to the Hub with our sign-in; Err carries what it said went wrong.
fn hub_req(agent: &ureq::Agent, method: &str, path: &str, body: Option<&Value>) -> Result<Value> {
    let hl = h().ok_or_else(|| anyhow!("Not started"))?;
    let (url, tok) = {
        let s = hl.saved.lock();
        (s.url.clone(), s.token.clone())
    };
    if url.is_empty() {
        return Err(anyhow!("No Hub address"));
    }
    let full = format!("{url}{path}");
    let auth = format!("Bearer {tok}");
    let mut resp = match (method, body) {
        ("GET", _) => agent.get(&full).header("Authorization", &auth).call(),
        (_, b) => agent.post(&full).header("Authorization", &auth).send_json(b.cloned().unwrap_or(json!({}))),
    }
    .map_err(|e| anyhow!("Can't reach the Hub ({e})"))?;
    let st = resp.status().as_u16();
    let v: Value = resp.body_mut().with_config().limit(32 * 1024 * 1024).read_json().unwrap_or(Value::Null);
    if st == 401 && !tok.is_empty() {
        // signed out on the Hub's side (removed on the website, say)
        sign_out_local("Signed out on the Hub");
    }
    if st >= 300 {
        return Err(anyhow!("{}", v["error"].as_str().map(String::from).unwrap_or_else(|| format!("The Hub answered {st}"))));
    }
    Ok(v)
}
fn sign_out_local(why: &str) {
    let Some(hl) = h() else { return };
    {
        let mut s = hl.saved.lock();
        s.token.clear();
    }
    hl.epoch.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let mut lv = hl.live.lock();
    *lv = Live { error: why.to_string(), ..Default::default() };
    drop(lv);
    save();
}

// ---------------------------------------------------------------- keeping in touch

fn start() {
    let Some(hl) = h() else { return };
    if !linked() {
        return;
    }
    let my = hl.epoch.load(std::sync::atomic::Ordering::SeqCst);
    let alive = move || h().is_some_and(|hl| hl.epoch.load(std::sync::atomic::Ordering::SeqCst) == my && linked());
    super::buddies::hub_signed_in();
    // checking in: our copy, our friends, our party — when they change, and once a minute anyway
    std::thread::Builder::new()
        .name("hub-hello".into())
        .spawn(move || {
            while alive() {
                tell(false);
                std::thread::sleep(Duration::from_secs(2));
            }
        })
        .ok();
    // the long poll
    std::thread::Builder::new()
        .name("hub-poll".into())
        .spawn(move || {
            let mut wait = 1u64;
            while alive() {
                // not before the Hub knows this copy
                if h().is_some_and(|hl| hl.live.lock().told.is_empty()) {
                    std::thread::sleep(Duration::from_millis(300));
                    continue;
                }
                let dev = super::buddies::my_id();
                match hub_req(long(), "GET", &format!("/api/dev/poll?device={dev}"), None) {
                    Ok(v) => {
                        wait = 1;
                        if let Some(hl) = h() {
                            let mut lv = hl.live.lock();
                            lv.connected = true;
                            lv.error.clear();
                        }
                        for m in v["msgs"].as_array().cloned().unwrap_or_default() {
                            handle(m);
                        }
                    }
                    Err(e) => {
                        if let Some(hl) = h() {
                            let mut lv = hl.live.lock();
                            lv.connected = false;
                            lv.error = e.to_string();
                            lv.told.clear(); // tell it everything again when it's back
                        }
                        std::thread::sleep(Duration::from_secs(wait));
                        wait = (wait * 2).min(30);
                    }
                }
            }
        })
        .ok();
}

/// Tell the Hub who we are and who we count as friends (if that changed, or `force`).
fn tell(force: bool) {
    let Some(hl) = h() else { return };
    let (device, name, pk, mut claims) = super::buddies::hub_card();
    claims.sort();
    let digest = format!("{device}|{name}|{}", claims.join(","));
    let stale = hl.live.lock().told_at.is_none_or(|t| t.elapsed() > Duration::from_secs(60));
    if force || stale || hl.live.lock().told != digest {
        match hub_req(short(), "POST", "/api/dev/hello", Some(&json!({ "device": device, "name": name, "pk": pk, "claims": claims }))) {
            Ok(v) => {
                {
                    let mut lv = hl.live.lock();
                    lv.told = digest;
                    lv.told_at = Some(Instant::now());
                    lv.connected = true;
                    lv.error.clear();
                    lv.friends = v["friends"].as_array().cloned().unwrap_or_default();
                }
                if let Some(u) = v["username"].as_str() {
                    let changed = {
                        let mut s = hl.saved.lock();
                        let c = s.username != u;
                        s.username = u.to_string();
                        c
                    };
                    if changed {
                        save();
                    }
                }
                for r in v["requests"].as_array().cloned().unwrap_or_default() {
                    super::buddies::hub_request(r["code"].as_str().unwrap_or_default(), r["from"].as_str().unwrap_or_default());
                }
            }
            Err(e) => {
                let mut lv = hl.live.lock();
                lv.error = e.to_string();
                if e.to_string().contains("another account") {
                    lv.connected = false;
                }
            }
        }
    }
    // the party's link on the web follows the party
    let code = super::buddies::party_code();
    if hl.live.lock().party_told != code {
        let body = json!({ "device": device, "code": code });
        if let Ok(v) = hub_req(short(), "POST", "/api/dev/party", Some(&body)) {
            let mut lv = hl.live.lock();
            lv.party_told = code;
            lv.party_link = v["link"].as_str().unwrap_or_default().to_string();
        }
    }
}
/// The party's web link, once the Hub has it.
pub fn party_link() -> String {
    h().map(|hl| hl.live.lock().party_link.clone()).unwrap_or_default()
}

fn handle(m: Value) {
    match m["t"].as_str() {
        Some("request") => super::buddies::hub_request(m["code"].as_str().unwrap_or_default(), m["from"].as_str().unwrap_or_default()),
        Some("call") => {
            let Some(hl) = h() else { return };
            let id = m["id"].as_str().unwrap_or_default().to_string();
            let frame = m["frame"].clone();
            hl.rt.spawn(async move {
                let (status, seal, body, ctype) = super::buddies::answer_frame(&frame).await;
                let dev = super::buddies::my_id();
                let reply = json!({ "device": dev, "id": id, "status": status, "seal": seal, "body": body, "ctype": ctype });
                let _ = tokio::task::spawn_blocking(move || hub_req(short(), "POST", "/api/dev/reply", Some(&reply))).await;
            });
        }
        // (v36) the browser version wants a direct line to this computer: answer its offer
        Some("webrtc") => {
            let Some(hl) = h() else { return };
            let id = m["id"].as_str().unwrap_or_default().to_string();
            let sdp = m["sdp"].clone();
            hl.rt.spawn(async move {
                let (status, body) = match super::weblink::answer(sdp).await {
                    Ok(a) => (200, a.to_string()),
                    Err(e) => (500, json!({ "error": e.to_string() }).to_string()),
                };
                let reply = json!({ "device": super::buddies::my_id(), "id": id, "status": status, "body": body });
                let _ = tokio::task::spawn_blocking(move || hub_req(short(), "POST", "/api/dev/reply", Some(&reply))).await;
            });
        }
        // …or, where a direct line can't be made, one request passed through the Hub
        Some("tunnel") => {
            let Some(hl) = h() else { return };
            let id = m["id"].as_str().unwrap_or_default().to_string();
            let req = m["req"].clone();
            hl.rt.spawn(async move {
                let out = super::weblink::tunnel(req).await;
                let reply = json!({ "device": super::buddies::my_id(), "id": id, "status": 200, "body": out.to_string() });
                let _ = tokio::task::spawn_blocking(move || hub_req(short(), "POST", "/api/dev/reply", Some(&reply))).await;
            });
        }
        // what another place on the account is playing, or a command for this one: for the page
        Some("acct") => {
            if let Some(hl) = h() {
                let mut lv = hl.live.lock();
                if lv.acct.len() > 200 {
                    lv.acct.pop_front();
                }
                lv.acct.push_back(m);
            }
            acct_wake().notify_waiters();
        }
        _ => {}
    }
}

/// A friend's copy, through the Hub: (status, the answer's seal, its body as base64). Status 0
/// means it didn't get there (offline, not allowed, or a song — those go friend to friend).
pub fn call(to: &str, frame: Value) -> Option<(u16, String, String)> {
    if !up() {
        return None;
    }
    let body = json!({ "device": super::buddies::my_id(), "to": to, "frame": frame });
    let v = hub_req(short(), "POST", "/api/dev/call", Some(&body)).ok()?;
    let st = v["status"].as_u64().unwrap_or(0) as u16;
    Some((st, v["seal"].as_str().unwrap_or_default().to_string(), v["body"].as_str().unwrap_or_default().to_string()))
}
/// A friend request by Hub username: Some(answer) if the Hub knows them.
pub fn request(to: &str, code: &str) -> Option<Value> {
    if !linked() {
        return None;
    }
    let v = hub_req(short(), "POST", "/api/dev/request", Some(&json!({ "to": to, "code": code }))).ok()?;
    v["found"].as_bool().filter(|f| *f).map(|_| v)
}
pub fn decline(from: &str) {
    let from = from.to_string();
    std::thread::spawn(move || {
        let _ = hub_req(short(), "POST", "/api/dev/decline", Some(&json!({ "from": from })));
    });
}
/// Something changed (a new friend, a party): tell the Hub now rather than in a moment.
pub fn nudge() {
    if linked() {
        std::thread::spawn(|| tell(true));
    }
}

// ---------------------------------------------------------------- for the page

pub fn routes<St: Clone + Send + Sync + 'static>() -> Router<St> {
    Router::new()
        .route("/api/hub/ping", get(|| async { "ok" }))
        .route("/api/hub/state", get(state))
        .route("/api/hub/login", post(login))
        .route("/api/hub/link", post(link))
        .route("/api/hub/logout", post(logout))
        .route("/api/hub/acct/poll", get(acct_poll))
        .route("/api/hub/acct/state", post(acct_state))
        .route("/api/hub/acct/cmd", post(acct_cmd))
        .route("/api/hub/acct/states", get(acct_states))
        .route("/api/hub/acct/devices", get(acct_devices))
}

// ---------------------------------------------------------------- (v36) one account, many places
/// The page waits here (up to 20 s) for news from the rest of the account.
async fn acct_poll() -> Json<Value> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let wake = acct_wake().notified();
        if let Some(hl) = h() {
            let mut lv = hl.live.lock();
            if !lv.acct.is_empty() {
                let out: Vec<Value> = lv.acct.drain(..).collect();
                return Json(json!({ "msgs": out, "me": super::buddies::my_id() }));
            }
        }
        if tokio::time::timeout_at(deadline, wake).await.is_err() {
            return Json(json!({ "msgs": [], "me": super::buddies::my_id() }));
        }
    }
}
async fn hub_pass(method: &'static str, path: String, body: Option<Value>) -> Response {
    if !up() {
        return (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "error": "Not signed in" }))).into_response();
    }
    match tokio::task::spawn_blocking(move || hub_req(short(), method, &path, body.as_ref())).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e.to_string() }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}
/// This computer's own name (what the other places on the account call it).
fn computer_name() -> String {
    let n = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).ok().or_else(|| std::fs::read_to_string("/etc/hostname").ok()).map(|s| s.trim().to_string()).unwrap_or_default();
    if n.is_empty() { if cfg!(target_os = "macos") { "Mac".into() } else { "Computer".into() } } else { n }
}
async fn acct_state(Json(mut r): Json<Value>) -> Response {
    r["me"] = json!(super::buddies::my_id());
    r["name"] = json!(computer_name());
    hub_pass("POST", "/api/acct/state".into(), Some(r)).await
}
async fn acct_cmd(Json(mut r): Json<Value>) -> Response {
    r["me"] = json!(super::buddies::my_id());
    hub_pass("POST", "/api/acct/cmd".into(), Some(r)).await
}
async fn acct_states() -> Response {
    hub_pass("GET", "/api/acct/states".into(), None).await
}
async fn acct_devices() -> Response {
    hub_pass("GET", "/api/acct/devices".into(), None).await
}
async fn state() -> Json<Value> {
    let Some(hl) = h() else { return Json(json!({})) };
    let s = hl.saved.lock().clone();
    let lv = hl.live.lock();
    Json(json!({
        "url": s.url, "username": s.username, "signed_in": !s.token.is_empty(),
        "connected": lv.connected, "error": lv.error, "friends": lv.friends, "party_link": lv.party_link,
        "default_url": DEFAULT_HUB,
    }))
}
fn err(e: impl std::fmt::Display) -> Response {
    (StatusCode::BAD_GATEWAY, Json(json!({ "error": e.to_string() }))).into_response()
}
/// Sign in with a Hub username (or email) and password, or with a one-time code from the website.
async fn sign_in(url: String, path: &'static str, body: Value) -> Response {
    let url = clean_url(&url);
    if url.is_empty() {
        return err("Type the Hub's address");
    }
    let u2 = url.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<Value> {
        let mut resp = short().post(&format!("{u2}{path}")).send_json(&body).map_err(|e| anyhow!("Can't reach {u2} ({e})"))?;
        let st = resp.status().as_u16();
        let v: Value = resp.body_mut().read_json().unwrap_or(Value::Null);
        if st >= 300 {
            return Err(anyhow!("{}", v["error"].as_str().unwrap_or("The Hub said no")));
        }
        Ok(v)
    })
    .await;
    match res {
        Ok(Ok(v)) => {
            let Some(hl) = h() else { return err("Not started") };
            {
                let mut s = hl.saved.lock();
                s.url = url;
                s.token = v["token"].as_str().unwrap_or_default().to_string();
                s.username = v["username"].as_str().unwrap_or_default().to_string();
            }
            hl.epoch.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            *hl.live.lock() = Live::default();
            save();
            start();
            // the first check-in decides whether this copy can be signed in here at all
            let _ = tokio::task::spawn_blocking(|| tell(true)).await;
            let e = hl.live.lock().error.clone();
            if e.contains("another account") {
                return err(e);
            }
            state().await.into_response()
        }
        Ok(Err(e)) => err(e),
        Err(e) => err(e),
    }
}
/// Sign in from inside the app (after setting up a Hub of your own).
pub async fn sign_in_with(url: &str, login: &str, password: &str) -> Result<(), String> {
    let resp = sign_in(url.to_string(), "/api/dev/login", json!({ "login": login, "password": password })).await;
    if resp.status().is_success() {
        return Ok(());
    }
    let b = axum::body::to_bytes(resp.into_body(), 64 * 1024).await.unwrap_or_default();
    let v: Value = serde_json::from_slice(&b).unwrap_or(Value::Null);
    Err(v["error"].as_str().unwrap_or("Couldn't sign in").to_string())
}
/// (v39) Sign in with a one-time code from the website (the home server, which has no window).
pub async fn link_with(url: &str, code: &str) -> Result<String, String> {
    let resp = sign_in(url.to_string(), "/api/dev/link", json!({ "code": code })).await;
    if resp.status().is_success() {
        return Ok(h().map(|hl| hl.saved.lock().username.clone()).unwrap_or_default());
    }
    let b = axum::body::to_bytes(resp.into_body(), 64 * 1024).await.unwrap_or_default();
    let v: Value = serde_json::from_slice(&b).unwrap_or(Value::Null);
    Err(v["error"].as_str().unwrap_or("That code didn't work").to_string())
}
pub fn computer_name_pub() -> String {
    computer_name()
}
#[derive(Deserialize)]
struct LoginReq {
    url: String,
    login: String,
    password: String,
}
async fn login(Json(r): Json<LoginReq>) -> Response {
    sign_in(r.url, "/api/dev/login", json!({ "login": r.login, "password": r.password })).await
}
#[derive(Deserialize)]
struct LinkReq {
    url: String,
    code: String,
}
async fn link(Json(r): Json<LinkReq>) -> Response {
    sign_in(r.url, "/api/dev/link", json!({ "code": r.code })).await
}
async fn logout() -> Json<Value> {
    let _ = tokio::task::spawn_blocking(|| {
        let _ = hub_req(short(), "POST", "/api/logout", None);
    })
    .await;
    sign_out_local("");
    state().await
}
