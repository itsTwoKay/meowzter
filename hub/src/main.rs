//! Meowzter Hub: accounts, friends and listening-party sync for Meowzter, on one small server.
//!
//! What it does:
//! - **Accounts**: sign up with a username and password, with or without an email (an email lets
//!   you reset a forgotten password). Sign in on the website or in the app.
//! - **Friends by username**: a request goes to the other person's Meowzter, wherever it is.
//! - **A way through**: each signed-in Meowzter keeps one long-poll open here, so friends reach each
//!   other even when neither can be reached from the internet. What passes through is already
//!   sealed end to end by the apps (X25519 + ChaCha20-Poly1305): the Hub forwards it and can't
//!   read it. Songs are never carried — they still go friend to friend — so bandwidth stays tiny.
//! - **Listening-party links** that work for anyone with an account.
//! - **The website**: sign up, your account, and a page that opens your own Meowzter in the browser.
//!
//! Settings (environment): HUB_ADDR (0.0.0.0:8080), HUB_DATA (./hub-data), HUB_PUBLIC_URL
//! (https://your.domain, for links in emails and party links), HUB_TRUST_PROXY=1 (behind Caddy or
//! nginx: take the client address from X-Forwarded-For), HUB_GITHUB_REPO (owner/repo: the home page
//! offers its latest release for Windows, macOS and Linux), HUB_DOWNLOAD_URL (a single download link
//! instead), RESEND_API_KEY + HUB_MAIL_FROM (email; without them links go to the log).

mod db;
mod mail;
mod assets;
mod web;
mod webapp;

use axum::{
    extract::{ConnectInfo, Path as AxPath, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use parking_lot::Mutex;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{oneshot, Notify};

/// A copy of Meowzter counts as online while it keeps polling (it does, every 25 s at most).
const ONLINE_SECS: i64 = 45;
/// Largest sealed message passed between friends (a big library listing fits; songs don't go here).
const MAX_FRAME: usize = 8 * 1024 * 1024;

pub struct Config {
    pub public_url: String,
    pub download_url: String,
    /// (v33) owner/repo on GitHub: the download page offers its latest release
    pub repo: String,
    pub trust_proxy: bool,
    pub secure_cookie: bool,
}

struct Mailbox {
    q: VecDeque<Value>,
    wake: Arc<Notify>,
}

pub struct Hub {
    db: Mutex<Connection>,
    pub cfg: Config,
    boxes: Mutex<HashMap<String, Mailbox>>,
    /// calls waiting for an answer: who must answer, and where the answer goes
    waiting: Mutex<HashMap<String, (String, oneshot::Sender<Value>)>>,
    limits: Mutex<HashMap<String, VecDeque<Instant>>>,
    /// (v36) what each copy and browser on an account is playing (in memory only), and which
    /// browsers are about (their mailboxes are named "w-…")
    acct: Mutex<HashMap<i64, HashMap<String, (Value, Instant)>>>,
    webs: Mutex<HashMap<String, (i64, Instant)>>,
}
type S = State<Arc<Hub>>;

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}
fn random_hex(n: usize) -> String {
    let mut b = vec![0u8; n];
    let _ = getrandom::getrandom(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}
fn hash(tok: &str) -> String {
    use sha2::Digest;
    sha2::Sha256::digest(tok.as_bytes()).iter().map(|x| format!("{x:02x}")).collect()
}
fn fail(code: StatusCode, msg: &str) -> Response {
    (code, Json(json!({ "error": msg }))).into_response()
}
fn bad(msg: &str) -> Response {
    fail(StatusCode::BAD_REQUEST, msg)
}
fn unauthorized() -> Response {
    fail(StatusCode::UNAUTHORIZED, "Sign in again")
}

#[tokio::main]
async fn main() {
    if std::env::args().any(|a| a == "--version" || a == "-V") {
        println!("meowzter-hub {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    let addr: SocketAddr = std::env::var("HUB_ADDR").ok().and_then(|a| a.parse().ok()).unwrap_or(([0, 0, 0, 0], 8080).into());
    let dir = std::path::PathBuf::from(std::env::var("HUB_DATA").unwrap_or_else(|_| "hub-data".into()));
    let public_url = std::env::var("HUB_PUBLIC_URL").unwrap_or_else(|_| format!("http://{addr}")).trim_end_matches('/').to_string();
    let cfg = Config {
        secure_cookie: public_url.starts_with("https://"),
        public_url,
        download_url: std::env::var("HUB_DOWNLOAD_URL").unwrap_or_default(),
        repo: {
            // (v35) Meowzter's own repository unless this Hub names another ("none" for no download links)
            let r = std::env::var("HUB_GITHUB_REPO").unwrap_or_else(|_| "itsTwoKay/meowzter".into());
            let r = r.trim().trim_start_matches("https://github.com/").trim_end_matches('/');
            if r == "none" { String::new() } else if r.is_empty() { "itsTwoKay/meowzter".into() } else { r.to_string() }
        },
        trust_proxy: std::env::var("HUB_TRUST_PROXY").is_ok_and(|v| v == "1"),
    };
    let conn = db::open(&dir).expect("open the database");
    let hub = Arc::new(Hub { db: Mutex::new(conn), cfg, boxes: Mutex::new(HashMap::new()), waiting: Mutex::new(HashMap::new()), limits: Mutex::new(HashMap::new()), acct: Mutex::new(HashMap::new()), webs: Mutex::new(HashMap::new()) });
    // now and then: forget sign-in links and resets that ran out, requests nobody answered, old parties
    {
        let hub = hub.clone();
        tokio::spawn(async move {
            loop {
                {
                    let c = hub.db.lock();
                    let t = now();
                    let _ = c.execute("DELETE FROM tokens WHERE expires < ?", [t]);
                    let _ = c.execute("DELETE FROM requests WHERE created < ?", [t - 7 * 86_400]); // (the invite inside lasts a week)
                    let _ = c.execute("DELETE FROM parties WHERE created < ?", [t - 2 * 86_400]);
                    let _ = c.execute("DELETE FROM sessions WHERE used < ?", [t - 365 * 86_400]);
                }
                hub.limits.lock().retain(|_, q| q.back().is_some_and(|t| t.elapsed() < Duration::from_secs(3600)));
                // browsers that went away: their mailboxes and what they were playing
                let gone: Vec<String> = { let mut w = hub.webs.lock(); let g = w.iter().filter(|(_, (_, t))| t.elapsed() > Duration::from_secs(600)).map(|(k, _)| k.clone()).collect::<Vec<_>>(); for k in &g { w.remove(k); } g };
                { let mut b = hub.boxes.lock(); for k in &gone { b.remove(k); } }
                hub.acct.lock().values_mut().for_each(|m| m.retain(|_, (_, t)| t.elapsed() < Duration::from_secs(3600)));
                tokio::time::sleep(Duration::from_secs(3600)).await;
            }
        });
    }
    let app = Router::new()
        // the website's account API
        .route("/api/config", get(config))
        .route("/api/signup", post(signup))
        .route("/api/login", post(login))
        .route("/api/logout", post(logout))
        .route("/api/me", get(me).delete(delete_me))
        .route("/api/password", post(change_password))
        .route("/api/email", post(change_email))
        .route("/api/verify", post(verify))
        .route("/api/verify/send", post(verify_send))
        .route("/api/forgot", post(forgot))
        .route("/api/reset", post(reset))
        .route("/api/link", post(link_code))
        .route("/api/party/{id}", get(party_get))
        .route("/api/devices/{id}", axum::routing::delete(device_remove))
        // Meowzter's side
        .route("/api/dev/login", post(dev_login))
        .route("/api/dev/link", post(dev_link))
        .route("/api/dev/hello", post(dev_hello))
        .route("/api/dev/poll", get(dev_poll))
        .route("/api/dev/call", post(dev_call))
        .route("/api/dev/reply", post(dev_reply))
        .route("/api/dev/request", post(dev_request))
        .route("/api/dev/decline", post(dev_decline))
        .route("/api/dev/party", post(dev_party))
        // (v36) everything on one account: the browser version reaching its computer, and every copy
        // and browser knowing what the others are playing
        .route("/api/acct/devices", get(acct_devices))
        .route("/api/acct/offer", post(acct_offer))
        .route("/api/acct/tunnel", post(acct_tunnel))
        .route("/api/acct/state", post(acct_state))
        .route("/api/acct/states", get(acct_states))
        .route("/api/acct/cmd", post(acct_cmd))
        .route("/api/acct/poll", get(acct_poll))
        .route("/api/health", get(|| async { "ok" }))
        .merge(web::routes())
        .merge(webapp::routes())
        .layer(axum::extract::DefaultBodyLimit::max(MAX_FRAME * 2))
        .with_state(hub.clone());
    println!("Meowzter Hub on http://{addr}  (public address {})", hub.cfg.public_url);
    let l = tokio::net::TcpListener::bind(addr).await.expect("bind");
    axum::serve(l, app.into_make_service_with_connect_info::<SocketAddr>()).await.expect("serve");
}

// ---------------------------------------------------------------- sign-in plumbing

fn client_ip(h: &HeaderMap, peer: &SocketAddr, hub: &Hub) -> String {
    if hub.cfg.trust_proxy {
        if let Some(f) = h.get("x-forwarded-for").and_then(|v| v.to_str().ok()).and_then(|v| v.split(',').next()) {
            return f.trim().to_string();
        }
    }
    peer.ip().to_string()
}
/// At most `n` tries per `secs` for one address and one kind of thing.
fn allow(hub: &Hub, key: String, n: usize, secs: u64) -> bool {
    let mut l = hub.limits.lock();
    let q = l.entry(key).or_default();
    while q.front().is_some_and(|t| t.elapsed() > Duration::from_secs(secs)) {
        q.pop_front();
    }
    if q.len() >= n {
        return false;
    }
    q.push_back(Instant::now());
    true
}
fn token_of(h: &HeaderMap) -> Option<String> {
    if let Some(b) = h.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")) {
        return Some(b.trim().to_string());
    }
    let c = h.get(header::COOKIE)?.to_str().ok()?;
    c.split(';').find_map(|p| p.trim().strip_prefix("mz=").map(String::from))
}
/// Who's asking, and how (the website or a copy of Meowzter).
fn session(hub: &Hub, h: &HeaderMap) -> Option<(i64, String, String)> {
    let tok = token_of(h)?;
    let hh = hash(&tok);
    let c = hub.db.lock();
    let (user, kind): (i64, String) = c.query_row("SELECT user, kind FROM sessions WHERE hash = ?", [&hh], |r| Ok((r.get(0)?, r.get(1)?))).optional().ok().flatten()?;
    let _ = c.execute("UPDATE sessions SET used = ? WHERE hash = ? AND used < ?", params![now(), hh, now() - 600]);
    Some((user, kind, hh))
}
fn new_session(hub: &Hub, user: i64, kind: &str) -> String {
    let tok = random_hex(32);
    let _ = hub.db.lock().execute("INSERT INTO sessions (hash, user, kind, created, used) VALUES (?, ?, ?, ?, ?)", params![hash(&tok), user, kind, now(), now()]);
    tok
}
fn cookie(hub: &Hub, tok: &str, age: i64) -> String {
    format!("mz={tok}; Path=/; HttpOnly; SameSite=Lax; Max-Age={age}{}", if hub.cfg.secure_cookie { "; Secure" } else { "" })
}
async fn hash_pw(pw: String) -> String {
    tokio::task::spawn_blocking(move || {
        use argon2::password_hash::{rand_core::OsRng, PasswordHasher, SaltString};
        let salt = SaltString::generate(&mut OsRng);
        argon2::Argon2::default().hash_password(pw.as_bytes(), &salt).map(|h| h.to_string()).unwrap_or_default()
    })
    .await
    .unwrap_or_default()
}
async fn check_pw(pw: String, stored: String) -> bool {
    tokio::task::spawn_blocking(move || {
        use argon2::password_hash::{PasswordHash, PasswordVerifier};
        PasswordHash::new(&stored).is_ok_and(|h| argon2::Argon2::default().verify_password(pw.as_bytes(), &h).is_ok())
    })
    .await
    .unwrap_or(false)
}
fn valid_username(u: &str) -> bool {
    (3..=24).contains(&u.chars().count()) && u.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c)) && u.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
}
fn valid_email(e: &str) -> bool {
    let e = e.trim();
    e.len() <= 200 && e.split_once('@').is_some_and(|(a, b)| !a.is_empty() && b.contains('.') && !b.starts_with('.') && !b.ends_with('.')) && !e.contains(char::is_whitespace)
}
fn pw_problem(pw: &str) -> Option<&'static str> {
    if pw.chars().count() < 8 {
        Some("Use at least 8 characters for the password")
    } else if pw.len() > 200 {
        Some("That password is too long")
    } else {
        None
    }
}
/// A one-time link (confirming an email, resetting a password, signing the app in).
fn one_time(hub: &Hub, user: i64, kind: &str, secs: i64) -> String {
    let tok = random_hex(20);
    let _ = hub.db.lock().execute("INSERT INTO tokens (hash, user, kind, expires) VALUES (?, ?, ?, ?)", params![hash(&tok), user, kind, now() + secs]);
    tok
}
/// (v39) A code short enough to type on a machine with no screen: 8 letters and digits that can't be
/// mistaken for each other (shown as K7QF-M2XD; any case, with or without the dash).
fn short_code() -> String {
    const A: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    let mut b = [0u8; 8];
    let _ = getrandom::getrandom(&mut b);
    b.iter().map(|x| A[*x as usize % A.len()] as char).collect()
}
fn norm_code(tok: &str) -> String {
    let t: String = tok.trim().chars().filter(|c| *c != '-' && !c.is_whitespace()).collect();
    if t.len() == 8 && t.chars().all(|c| c.is_ascii_alphanumeric()) { t.to_ascii_uppercase() } else { tok.trim().to_string() }
}
fn use_one_time(hub: &Hub, tok: &str, kind: &str) -> Option<i64> {
    let c = hub.db.lock();
    let hh = hash(&norm_code(tok));
    let user: Option<i64> = c.query_row("SELECT user FROM tokens WHERE hash = ? AND kind = ? AND expires >= ?", params![hh, kind, now()], |r| r.get(0)).optional().ok().flatten();
    if user.is_some() {
        let _ = c.execute("DELETE FROM tokens WHERE hash = ?", [hh]);
    }
    user
}
fn send_verify(hub: &Hub, user: i64, email: &str) {
    let tok = one_time(hub, user, "verify", 3 * 86_400);
    let url = format!("{}/verify#{tok}", hub.cfg.public_url);
    let to = email.to_string();
    std::thread::spawn(move || mail::send(&to, "Confirm your email for Meowzter", &format!("Confirm this address for your Meowzter account:\n\n{url}\n\nIf you didn't sign up, ignore this.")));
}

// ---------------------------------------------------------------- the website's account API

async fn config(State(hub): S) -> Json<Value> {
    Json(json!({ "download": hub.cfg.download_url, "public": hub.cfg.public_url, "repo": hub.cfg.repo, "version": env!("CARGO_PKG_VERSION") }))
}

async fn signup(State(hub): S, ConnectInfo(peer): ConnectInfo<SocketAddr>, h: HeaderMap, Json(r): Json<Value>) -> Response {
    if !allow(&hub, format!("signup {}", client_ip(&h, &peer, &hub)), 5, 3600) {
        return fail(StatusCode::TOO_MANY_REQUESTS, "Too many new accounts from here. Try again later.");
    }
    let username = r["username"].as_str().unwrap_or_default().trim().to_string();
    let email = r["email"].as_str().map(str::trim).filter(|e| !e.is_empty()).map(String::from);
    let pw = r["password"].as_str().unwrap_or_default().to_string();
    if !valid_username(&username) {
        return bad("Usernames are 3–24 letters, numbers, dots, dashes or underscores");
    }
    if let Some(e) = &email {
        if !valid_email(e) {
            return bad("That email doesn't look right");
        }
    }
    if let Some(p) = pw_problem(&pw) {
        return bad(p);
    }
    {
        let c = hub.db.lock();
        if db::user_by_name(&c, &username).is_some() {
            return fail(StatusCode::CONFLICT, "That username is taken");
        }
        if let Some(e) = &email {
            if c.query_row("SELECT 1 FROM users WHERE email = ?", [e], |_| Ok(())).optional().ok().flatten().is_some() {
                return fail(StatusCode::CONFLICT, "That email already has an account");
            }
        }
    }
    let pw_hash = hash_pw(pw).await;
    if pw_hash.is_empty() {
        return fail(StatusCode::INTERNAL_SERVER_ERROR, "Couldn't make the account");
    }
    let id = {
        let c = hub.db.lock();
        if c.execute("INSERT INTO users (username, email, pw, created) VALUES (?, ?, ?, ?)", params![username, email, pw_hash, now()]).is_err() {
            return fail(StatusCode::CONFLICT, "That username or email is taken");
        }
        c.last_insert_rowid()
    };
    if let Some(e) = &email {
        send_verify(&hub, id, e);
    }
    let tok = new_session(&hub, id, "web");
    ([(header::SET_COOKIE, cookie(&hub, &tok, 365 * 86_400))], Json(json!({ "ok": true, "username": username }))).into_response()
}

async fn login_inner(hub: &Hub, h: &HeaderMap, peer: &SocketAddr, r: &Value) -> Result<(i64, String), Response> {
    let ip = client_ip(h, peer, hub);
    let login = r["login"].as_str().unwrap_or_default().trim().to_lowercase();
    if !allow(hub, format!("login {ip}"), 20, 600) || !allow(hub, format!("login-name {login}"), 10, 600) {
        return Err(fail(StatusCode::TOO_MANY_REQUESTS, "Too many tries. Wait a few minutes."));
    }
    let pw = r["password"].as_str().unwrap_or_default().to_string();
    let found = db::login_lookup(&hub.db.lock(), &login);
    // the same slow check either way, so a wrong username takes as long as a wrong password
    static DUMMY: tokio::sync::OnceCell<String> = tokio::sync::OnceCell::const_new();
    let dummy = DUMMY.get_or_init(|| hash_pw("not a real password".into())).await.clone();
    let (id, stored) = found.unwrap_or((0, dummy));
    if !check_pw(pw, stored).await || id == 0 {
        return Err(fail(StatusCode::UNAUTHORIZED, "Wrong username, email or password"));
    }
    let name = db::user(&hub.db.lock(), id).map(|u| u.username).unwrap_or_default();
    Ok((id, name))
}
async fn login(State(hub): S, ConnectInfo(peer): ConnectInfo<SocketAddr>, h: HeaderMap, Json(r): Json<Value>) -> Response {
    match login_inner(&hub, &h, &peer, &r).await {
        Ok((id, name)) => {
            let tok = new_session(&hub, id, "web");
            ([(header::SET_COOKIE, cookie(&hub, &tok, 365 * 86_400))], Json(json!({ "ok": true, "username": name }))).into_response()
        }
        Err(e) => e,
    }
}
/// Signing out a copy of Meowzter also lets go of it, so it can be signed in to another account.
async fn logout(State(hub): S, h: HeaderMap) -> Response {
    if let Some((_, _, hh)) = session(&hub, &h) {
        let c = hub.db.lock();
        let _ = c.execute("DELETE FROM devices WHERE session = ?", [&hh]);
        let _ = c.execute("DELETE FROM sessions WHERE hash = ?", [&hh]);
    }
    ([(header::SET_COOKIE, cookie(&hub, "", 0))], Json(json!({ "ok": true }))).into_response()
}

fn online(seen: i64) -> bool {
    now() - seen < ONLINE_SECS
}
async fn me(State(hub): S, h: HeaderMap) -> Response {
    let Some((uid, _, _)) = session(&hub, &h) else { return unauthorized() };
    let c = hub.db.lock();
    let Some(u) = db::user(&c, uid) else { return unauthorized() };
    let devices: Vec<Value> = db::devices_of(&c, uid).into_iter().map(|(id, name, seen)| json!({ "id": id, "name": name, "online": online(seen), "seen": seen })).collect();
    let friends: Vec<Value> = db::friend_users(&c, uid)
        .into_iter()
        .map(|(fid, name, _)| {
            let on = db::devices_of(&c, fid).iter().any(|d| online(d.2));
            json!({ "username": name, "online": on })
        })
        .collect();
    let names = |sql: &str| -> Vec<Value> {
        c.prepare(sql).and_then(|mut st| st.query_map([uid], |r| Ok(json!({ "username": r.get::<_, String>(0)?, "at": r.get::<_, i64>(1)? }))).map(|r| r.flatten().collect())).unwrap_or_default()
    };
    let incoming = names("SELECT u.username, r.created FROM requests r JOIN users u ON u.id = r.from_user WHERE r.to_user = ? ORDER BY r.created DESC");
    let outgoing = names("SELECT u.username, r.created FROM requests r JOIN users u ON u.id = r.to_user WHERE r.from_user = ? ORDER BY r.created DESC");
    Json(json!({
        "user": { "username": u.username, "email": u.email, "verified": u.verified, "created": u.created },
        "devices": devices, "friends": friends, "incoming": incoming, "outgoing": outgoing,
    }))
    .into_response()
}
async fn change_password(State(hub): S, h: HeaderMap, Json(r): Json<Value>) -> Response {
    let Some((uid, _, hh)) = session(&hub, &h) else { return unauthorized() };
    let stored: String = hub.db.lock().query_row("SELECT pw FROM users WHERE id = ?", [uid], |r| r.get(0)).unwrap_or_default();
    if !check_pw(r["old"].as_str().unwrap_or_default().into(), stored).await {
        return fail(StatusCode::UNAUTHORIZED, "The current password is wrong");
    }
    let pw = r["new"].as_str().unwrap_or_default().to_string();
    if let Some(p) = pw_problem(&pw) {
        return bad(p);
    }
    let ph = hash_pw(pw).await;
    let c = hub.db.lock();
    let _ = c.execute("UPDATE users SET pw = ? WHERE id = ?", params![ph, uid]);
    // signed out everywhere else (website sessions; copies of Meowzter stay signed in)
    let _ = c.execute("DELETE FROM sessions WHERE user = ? AND kind = 'web' AND hash != ?", params![uid, hh]);
    Json(json!({ "ok": true })).into_response()
}
async fn change_email(State(hub): S, h: HeaderMap, Json(r): Json<Value>) -> Response {
    let Some((uid, _, _)) = session(&hub, &h) else { return unauthorized() };
    let email = r["email"].as_str().map(str::trim).filter(|e| !e.is_empty()).map(String::from);
    if email.as_deref().is_some_and(|e| !valid_email(e)) {
        return bad("That email doesn't look right");
    }
    {
        let c = hub.db.lock();
        if c.execute("UPDATE users SET email = ?, verified = 0 WHERE id = ?", params![email, uid]).is_err() {
            return fail(StatusCode::CONFLICT, "That email already has an account");
        }
    }
    if let Some(e) = &email {
        send_verify(&hub, uid, e);
    }
    Json(json!({ "ok": true })).into_response()
}
async fn verify(State(hub): S, Json(r): Json<Value>) -> Response {
    match use_one_time(&hub, r["token"].as_str().unwrap_or_default(), "verify") {
        Some(uid) => {
            let _ = hub.db.lock().execute("UPDATE users SET verified = 1 WHERE id = ?", [uid]);
            Json(json!({ "ok": true })).into_response()
        }
        None => bad("That link has run out or was already used"),
    }
}
async fn verify_send(State(hub): S, h: HeaderMap) -> Response {
    let Some((uid, _, _)) = session(&hub, &h) else { return unauthorized() };
    if !allow(&hub, format!("verify {uid}"), 3, 3600) {
        return fail(StatusCode::TOO_MANY_REQUESTS, "Sent already. Check your inbox (and spam).");
    }
    let email = db::user(&hub.db.lock(), uid).and_then(|u| u.email);
    match email {
        Some(e) => {
            send_verify(&hub, uid, &e);
            Json(json!({ "ok": true })).into_response()
        }
        None => bad("Add an email first"),
    }
}
/// Always answers the same, so nobody can find out which emails have accounts.
async fn forgot(State(hub): S, ConnectInfo(peer): ConnectInfo<SocketAddr>, h: HeaderMap, Json(r): Json<Value>) -> Response {
    if !allow(&hub, format!("forgot {}", client_ip(&h, &peer, &hub)), 5, 3600) {
        return fail(StatusCode::TOO_MANY_REQUESTS, "Too many tries. Try again later.");
    }
    let email = r["email"].as_str().unwrap_or_default().trim().to_string();
    let found: Option<i64> = hub.db.lock().query_row("SELECT id FROM users WHERE email = ?", [&email], |r| r.get(0)).optional().ok().flatten();
    if let Some(uid) = found {
        let tok = one_time(&hub, uid, "reset", 3600);
        let url = format!("{}/reset#{tok}", hub.cfg.public_url);
        std::thread::spawn(move || mail::send(&email, "Reset your Meowzter password", &format!("Choose a new password:\n\n{url}\n\nThe link works for an hour. If you didn't ask for this, ignore it.")));
    }
    Json(json!({ "ok": true })).into_response()
}
async fn reset(State(hub): S, Json(r): Json<Value>) -> Response {
    let pw = r["password"].as_str().unwrap_or_default().to_string();
    if let Some(p) = pw_problem(&pw) {
        return bad(p);
    }
    let Some(uid) = use_one_time(&hub, r["token"].as_str().unwrap_or_default(), "reset") else {
        return bad("That link has run out or was already used");
    };
    let ph = hash_pw(pw).await;
    let c = hub.db.lock();
    let _ = c.execute("UPDATE users SET pw = ?, verified = 1 WHERE id = ?", params![ph, uid]);
    let _ = c.execute("DELETE FROM sessions WHERE user = ? AND kind = 'web'", [uid]);
    Json(json!({ "ok": true })).into_response()
}
async fn delete_me(State(hub): S, h: HeaderMap, Json(r): Json<Value>) -> Response {
    let Some((uid, _, _)) = session(&hub, &h) else { return unauthorized() };
    let stored: String = hub.db.lock().query_row("SELECT pw FROM users WHERE id = ?", [uid], |r| r.get(0)).unwrap_or_default();
    if !check_pw(r["password"].as_str().unwrap_or_default().into(), stored).await {
        return fail(StatusCode::UNAUTHORIZED, "Wrong password");
    }
    let c = hub.db.lock();
    let devs: Vec<String> = db::devices_of(&c, uid).into_iter().map(|d| d.0).collect();
    for d in &devs {
        let _ = c.execute("DELETE FROM claims WHERE friend = ?", [d]);
    }
    let _ = c.execute("DELETE FROM users WHERE id = ?", [uid]);
    ([(header::SET_COOKIE, cookie(&hub, "", 0))], Json(json!({ "ok": true }))).into_response()
}
/// A one-time code that signs your Meowzter in to this account (the website hands it over).
async fn link_code(State(hub): S, h: HeaderMap, Query(q): Query<std::collections::HashMap<String, String>>) -> Response {
    let Some((uid, kind, _)) = session(&hub, &h) else { return unauthorized() };
    if kind != "web" {
        return unauthorized();
    }
    if q.contains_key("short") {
        let code = short_code();
        let _ = hub.db.lock().execute("INSERT INTO tokens (hash, user, kind, expires) VALUES (?, ?, ?, ?)", params![hash(&code), uid, "link", now() + 600]);
        return Json(json!({ "code": format!("{}-{}", &code[..4], &code[4..]) })).into_response();
    }
    Json(json!({ "code": one_time(&hub, uid, "link", 600) })).into_response()
}
async fn device_remove(State(hub): S, h: HeaderMap, AxPath(id): AxPath<String>) -> Response {
    let Some((uid, _, _)) = session(&hub, &h) else { return unauthorized() };
    let c = hub.db.lock();
    if db::device_owner(&c, &id) != Some(uid) {
        return fail(StatusCode::NOT_FOUND, "Not yours");
    }
    let sess: String = c.query_row("SELECT session FROM devices WHERE id = ?", [&id], |r| r.get(0)).unwrap_or_default();
    let _ = c.execute("DELETE FROM devices WHERE id = ?", [&id]);
    let _ = c.execute("DELETE FROM sessions WHERE hash = ?", [sess]);
    Json(json!({ "ok": true })).into_response()
}
async fn party_get(State(hub): S, AxPath(id): AxPath<String>) -> Response {
    let c = hub.db.lock();
    let row: Option<(String, String, i64)> = c
        .query_row("SELECT p.code, u.username, d.seen FROM parties p JOIN devices d ON d.id = p.device JOIN users u ON u.id = d.user WHERE p.id = ?", [&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()
        .ok()
        .flatten();
    match row {
        Some((code, host, seen)) => Json(json!({ "code": code, "host": host, "online": online(seen) })).into_response(),
        None => fail(StatusCode::NOT_FOUND, "This party has ended"),
    }
}

// ---------------------------------------------------------------- Meowzter's side

fn app_user(hub: &Hub, h: &HeaderMap) -> Option<(i64, String)> {
    session(hub, h).filter(|s| s.1 == "app").map(|s| (s.0, s.2))
}
async fn dev_login(State(hub): S, ConnectInfo(peer): ConnectInfo<SocketAddr>, h: HeaderMap, Json(r): Json<Value>) -> Response {
    match login_inner(&hub, &h, &peer, &r).await {
        Ok((id, name)) => Json(json!({ "token": new_session(&hub, id, "app"), "username": name })).into_response(),
        Err(e) => e,
    }
}
async fn dev_link(State(hub): S, ConnectInfo(peer): ConnectInfo<SocketAddr>, h: HeaderMap, Json(r): Json<Value>) -> Response {
    if !allow(&hub, format!("link {}", client_ip(&h, &peer, &hub)), 20, 600) {
        return fail(StatusCode::TOO_MANY_REQUESTS, "Too many tries");
    }
    let Some(uid) = use_one_time(&hub, r["code"].as_str().unwrap_or_default(), "link") else {
        return bad("That code has run out or was used already. Get a new one from the website.");
    };
    let name = db::user(&hub.db.lock(), uid).map(|u| u.username).unwrap_or_default();
    Json(json!({ "token": new_session(&hub, uid, "app"), "username": name })).into_response()
}

/// A copy of Meowzter checking in: what it is, its public key, and which copies it counts as
/// friends. Answers with its account and any friend requests waiting for it.
async fn dev_hello(State(hub): S, h: HeaderMap, Json(r): Json<Value>) -> Response {
    let Some((uid, sess)) = app_user(&hub, &h) else { return unauthorized() };
    let dev = r["device"].as_str().unwrap_or_default().to_string();
    if dev.is_empty() || dev.len() > 64 {
        return bad("No device id");
    }
    let name: String = r["name"].as_str().unwrap_or("Meowzter").chars().take(60).collect();
    let pk: String = r["pk"].as_str().unwrap_or_default().chars().take(64).collect();
    let c = hub.db.lock();
    match db::device_owner(&c, &dev) {
        Some(o) if o != uid => return fail(StatusCode::CONFLICT, "This copy of Meowzter is signed in to another account. Sign that one out first."),
        Some(_) => {
            let _ = c.execute("UPDATE devices SET name = ?, pk = ?, seen = ?, session = ? WHERE id = ?", params![name, pk, now(), sess, dev]);
        }
        None => {
            let _ = c.execute("INSERT INTO devices (id, user, session, name, pk, seen) VALUES (?, ?, ?, ?, ?, ?)", params![dev, uid, sess, name, pk, now()]);
        }
    }
    if let Some(cl) = r["claims"].as_array() {
        let _ = c.execute("DELETE FROM claims WHERE device = ?", [&dev]);
        for f in cl.iter().filter_map(|x| x.as_str()).take(2000) {
            let _ = c.execute("INSERT OR IGNORE INTO claims (device, friend) VALUES (?, ?)", params![dev, f]);
        }
        // friends now: their requests are answered
        for (fid, _, _) in db::friend_users(&c, uid) {
            let _ = c.execute("DELETE FROM requests WHERE (from_user = ?1 AND to_user = ?2) OR (from_user = ?2 AND to_user = ?1)", params![uid, fid]);
        }
    }
    let username = db::user(&c, uid).map(|u| u.username).unwrap_or_default();
    let requests: Vec<Value> = c
        .prepare("SELECT u.username, r.code FROM requests r JOIN users u ON u.id = r.from_user WHERE r.to_user = ?")
        .and_then(|mut st| st.query_map([uid], |r| Ok(json!({ "from": r.get::<_, String>(0)?, "code": r.get::<_, String>(1)? }))).map(|r| r.flatten().collect()))
        .unwrap_or_default();
    let friends: Vec<Value> = db::friend_users(&c, uid).into_iter().map(|(_, n, devs)| json!({ "username": n, "devices": devs })).collect();
    Json(json!({ "username": username, "requests": requests, "friends": friends, "public": hub.cfg.public_url })).into_response()
}

fn not_mine() -> Response {
    fail(StatusCode::FORBIDDEN, "This copy of Meowzter isn't signed in here")
}
fn mine(hub: &Hub, uid: i64, dev: &str) -> bool {
    db::device_owner(&hub.db.lock(), dev) == Some(uid)
}
fn push(hub: &Hub, dev: &str, msg: Value) {
    let mut b = hub.boxes.lock();
    let m = b.entry(dev.to_string()).or_insert_with(|| Mailbox { q: VecDeque::new(), wake: Arc::new(Notify::new()) });
    if m.q.len() > 500 {
        m.q.pop_front(); // nobody's collecting: don't grow without end
    }
    m.q.push_back(msg);
    m.wake.notify_one();
}

#[derive(serde::Deserialize)]
struct PollQ {
    device: String,
}
/// Waits (up to 25 s) for something for this copy: a friend's call to answer, a friend request.
async fn dev_poll(State(hub): S, h: HeaderMap, Query(q): Query<PollQ>) -> Response {
    let Some((uid, _)) = app_user(&hub, &h) else { return unauthorized() };
    if !mine(&hub, uid, &q.device) {
        return not_mine();
    }
    let deadline = Instant::now() + Duration::from_secs(25);
    loop {
        let _ = hub.db.lock().execute("UPDATE devices SET seen = ? WHERE id = ?", params![now(), q.device]);
        let wake = {
            let mut b = hub.boxes.lock();
            let m = b.entry(q.device.clone()).or_insert_with(|| Mailbox { q: VecDeque::new(), wake: Arc::new(Notify::new()) });
            if !m.q.is_empty() {
                let out: Vec<Value> = m.q.drain(..).collect();
                return Json(json!({ "msgs": out })).into_response();
            }
            m.wake.clone()
        };
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() || tokio::time::timeout(left, wake.notified()).await.is_err() {
            return Json(json!({ "msgs": [] })).into_response();
        }
    }
}

/// One sealed request from a copy of Meowzter to a friend's, answered by the friend's (or not, in
/// 20 s). Allowed between friends (each counts the other), and for saying hello when there's a
/// friend request between the two accounts or the other is hosting a party.
async fn dev_call(State(hub): S, h: HeaderMap, Json(r): Json<Value>) -> Response {
    let Some((uid, _)) = app_user(&hub, &h) else { return unauthorized() };
    let from = r["device"].as_str().unwrap_or_default().to_string();
    let to = r["to"].as_str().unwrap_or_default().to_string();
    let frame = r["frame"].clone();
    let path = frame["path"].as_str().unwrap_or_default().to_string();
    if !mine(&hub, uid, &from) {
        return not_mine();
    }
    if !path.starts_with("/peer/") || path.starts_with("/peer/relay") {
        return bad("Not something friends ask");
    }
    // songs go friend to friend, never through here
    if path.starts_with("/peer/stream/") {
        return Json(json!({ "status": 0, "why": "songs" })).into_response();
    }
    if frame["body"].as_str().map(str::len).unwrap_or(0) > MAX_FRAME {
        return Json(json!({ "status": 413 })).into_response();
    }
    if !allow(&hub, format!("call {from}"), 600, 60) {
        return fail(StatusCode::TOO_MANY_REQUESTS, "Too many");
    }
    let (ok, seen) = {
        let c = hub.db.lock();
        let Some(tu) = db::device_owner(&c, &to) else { return Json(json!({ "status": 0 })).into_response() };
        let seen: i64 = c.query_row("SELECT seen FROM devices WHERE id = ?", [&to], |r| r.get(0)).unwrap_or(0);
        let ok = db::mutual(&c, &from, &to)
            || (path == "/peer/hello"
                && (c.query_row("SELECT 1 FROM requests WHERE (from_user = ?1 AND to_user = ?2) OR (from_user = ?2 AND to_user = ?1)", params![uid, tu], |_| Ok(())).optional().ok().flatten().is_some()
                    || c.query_row("SELECT 1 FROM parties WHERE device = ?", [&to], |_| Ok(())).optional().ok().flatten().is_some()
                    || tu == uid));
        (ok, seen)
    };
    if !ok {
        return Json(json!({ "status": 403 })).into_response();
    }
    if !online(seen) {
        return Json(json!({ "status": 0, "why": "offline" })).into_response();
    }
    let id = random_hex(12);
    let (tx, rx) = oneshot::channel();
    hub.waiting.lock().insert(id.clone(), (to.clone(), tx));
    push(&hub, &to, json!({ "t": "call", "id": id, "from": from, "frame": frame }));
    let res = tokio::time::timeout(Duration::from_secs(20), rx).await;
    hub.waiting.lock().remove(&id);
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        _ => Json(json!({ "status": 0, "why": "timeout" })).into_response(),
    }
}
async fn dev_reply(State(hub): S, h: HeaderMap, Json(r): Json<Value>) -> Response {
    let Some((uid, _)) = app_user(&hub, &h) else { return unauthorized() };
    let dev = r["device"].as_str().unwrap_or_default();
    if !mine(&hub, uid, dev) {
        return not_mine();
    }
    let id = r["id"].as_str().unwrap_or_default();
    let w = {
        let mut ws = hub.waiting.lock();
        match ws.get(id) {
            Some((d, _)) if d == dev => ws.remove(id),
            _ => None,
        }
    };
    if let Some((_, tx)) = w {
        let _ = tx.send(json!({ "status": r["status"], "seal": r["seal"], "body": r["body"], "ctype": r["ctype"] }));
    }
    Json(json!({ "ok": true })).into_response()
}

// ===================================================================== (v36) one account, many places
/// Signed in (website or app); and `me`, if given, is one of this account's copies or browsers.
fn acct_user(hub: &Hub, h: &HeaderMap, me: &str) -> Option<i64> {
    let (uid, kind, _) = session(hub, h)?;
    if me.is_empty() {
        return Some(uid);
    }
    if let Some(w) = me.strip_prefix("w-") {
        if w.len() < 8 || w.len() > 40 || !w.chars().all(|c| c.is_ascii_alphanumeric()) {
            return None;
        }
        let mut webs = hub.webs.lock();
        match webs.get(me) {
            Some((o, _)) if *o != uid => return None,
            _ => {
                webs.insert(me.to_string(), (uid, Instant::now()));
            }
        }
        return Some(uid);
    }
    (kind == "app" && mine(hub, uid, me)).then_some(uid)
}
/// Every copy and open browser of the account (to tell them all something).
fn acct_boxes(hub: &Hub, uid: i64) -> Vec<String> {
    let mut out: Vec<String> = db::devices_of(&hub.db.lock(), uid).into_iter().filter(|(_, _, seen)| online(*seen)).map(|(id, _, _)| id).collect();
    out.extend(hub.webs.lock().iter().filter(|(_, (u, t))| *u == uid && t.elapsed() < Duration::from_secs(90)).map(|(k, _)| k.clone()));
    out
}
/// This account's computers (copies of Meowzter), online or not.
async fn acct_devices(State(hub): S, h: HeaderMap) -> Response {
    let Some(uid) = acct_user(&hub, &h, "") else { return unauthorized() };
    let list: Vec<Value> = db::devices_of(&hub.db.lock(), uid).into_iter().map(|(id, name, seen)| json!({ "id": id, "name": name, "online": online(seen), "seen": seen })).collect();
    Json(json!({ "devices": list })).into_response()
}
/// Waits (up to 20 s) for one of the account's own copies to answer.
async fn ask_own(hub: &Hub, uid: i64, to: &str, msg: Value) -> Response {
    // an offer is answered in a few seconds (the computer gathers its addresses for at most 4)
    let wait = if msg["t"] == "webrtc" { 10 } else { 20 };
    let seen: i64 = {
        let c = hub.db.lock();
        if db::device_owner(&c, to) != Some(uid) {
            return fail(StatusCode::FORBIDDEN, "That computer isn't on your account");
        }
        c.query_row("SELECT seen FROM devices WHERE id = ?", [to], |r| r.get(0)).unwrap_or(0)
    };
    if !online(seen) {
        return fail(StatusCode::SERVICE_UNAVAILABLE, "That computer isn't online. Open Meowzter on it.");
    }
    let id = random_hex(12);
    let (tx, rx) = oneshot::channel();
    hub.waiting.lock().insert(id.clone(), (to.to_string(), tx));
    let mut m = msg;
    m["id"] = json!(id);
    push(hub, to, m);
    let res = tokio::time::timeout(Duration::from_secs(wait), rx).await;
    hub.waiting.lock().remove(&id);
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        _ => fail(StatusCode::GATEWAY_TIMEOUT, "Your computer didn't answer"),
    }
}
/// The browser version's offer to connect straight to one of the account's computers.
async fn acct_offer(State(hub): S, h: HeaderMap, Json(r): Json<Value>) -> Response {
    let Some(uid) = acct_user(&hub, &h, "") else { return unauthorized() };
    if !allow(&hub, format!("offer {uid}"), 60, 600) {
        return fail(StatusCode::TOO_MANY_REQUESTS, "Too many tries");
    }
    let to = r["device"].as_str().unwrap_or_default().to_string();
    ask_own(&hub, uid, &to, json!({ "t": "webrtc", "sdp": r["sdp"] })).await
}
/// When a direct line can't be made: one request passed to the computer and its answer back.
async fn acct_tunnel(State(hub): S, h: HeaderMap, Json(r): Json<Value>) -> Response {
    let Some(uid) = acct_user(&hub, &h, "") else { return unauthorized() };
    if !allow(&hub, format!("tunnel {uid}"), 6000, 600) {
        return fail(StatusCode::TOO_MANY_REQUESTS, "Too many");
    }
    let to = r["device"].as_str().unwrap_or_default().to_string();
    ask_own(&hub, uid, &to, json!({ "t": "tunnel", "req": r["req"] })).await
}
/// What one copy or browser is playing now; every other one on the account hears about it.
async fn acct_state(State(hub): S, h: HeaderMap, Json(r): Json<Value>) -> Response {
    let me = r["me"].as_str().unwrap_or_default().to_string();
    let Some(uid) = acct_user(&hub, &h, &me).filter(|_| !me.is_empty()) else { return unauthorized() };
    if !allow(&hub, format!("state {me}"), 240, 60) {
        return fail(StatusCode::TOO_MANY_REQUESTS, "Too many");
    }
    let mut st = r["state"].clone();
    st["name"] = json!(r["name"].as_str().unwrap_or("Meowzter").chars().take(60).collect::<String>());
    st["kind"] = json!(if me.starts_with("w-") { r["kind"].as_str().unwrap_or("web") } else { "app" });
    st["at"] = json!(now());
    if r["gone"].as_bool() == Some(true) {
        hub.acct.lock().entry(uid).or_default().remove(&me);
    } else {
        hub.acct.lock().entry(uid).or_default().insert(me.clone(), (st.clone(), Instant::now()));
    }
    for b in acct_boxes(&hub, uid) {
        if b != me {
            push(&hub, &b, json!({ "t": "acct", "ev": "state", "from": me, "state": if r["gone"].as_bool() == Some(true) { Value::Null } else { st.clone() } }));
        }
    }
    Json(json!({ "ok": true })).into_response()
}
async fn acct_states(State(hub): S, h: HeaderMap) -> Response {
    let Some(uid) = acct_user(&hub, &h, "") else { return unauthorized() };
    let live: std::collections::HashSet<String> = acct_boxes(&hub, uid).into_iter().collect();
    let m: serde_json::Map<String, Value> = hub.acct.lock().get(&uid).map(|m| m.iter().filter(|(k, (_, t))| live.contains(*k) && t.elapsed() < Duration::from_secs(600)).map(|(k, (v, _))| (k.clone(), v.clone())).collect()).unwrap_or_default();
    Json(json!({ "states": m })).into_response()
}
/// Play, pause, skip, "play here"… from one copy or browser to another on the same account.
async fn acct_cmd(State(hub): S, h: HeaderMap, Json(r): Json<Value>) -> Response {
    let me = r["me"].as_str().unwrap_or_default().to_string();
    let Some(uid) = acct_user(&hub, &h, &me).filter(|_| !me.is_empty()) else { return unauthorized() };
    let to = r["to"].as_str().unwrap_or_default().to_string();
    let ok = if to.starts_with("w-") { hub.webs.lock().get(&to).is_some_and(|(u, _)| *u == uid) } else { db::device_owner(&hub.db.lock(), &to) == Some(uid) };
    if !ok {
        return fail(StatusCode::FORBIDDEN, "Not on your account");
    }
    push(&hub, &to, json!({ "t": "acct", "ev": "cmd", "from": me, "cmd": r["cmd"] }));
    Json(json!({ "ok": true })).into_response()
}
#[derive(serde::Deserialize)]
struct MeQ {
    me: String,
}
/// A browser waiting (up to 25 s) for news from the rest of its account.
async fn acct_poll(State(hub): S, h: HeaderMap, Query(q): Query<MeQ>) -> Response {
    if !q.me.starts_with("w-") {
        return bad("Copies of Meowzter hear through /api/dev/poll");
    }
    let Some(_) = acct_user(&hub, &h, &q.me) else { return unauthorized() };
    let deadline = Instant::now() + Duration::from_secs(25);
    loop {
        let wake = {
            let mut b = hub.boxes.lock();
            let m = b.entry(q.me.clone()).or_insert_with(|| Mailbox { q: VecDeque::new(), wake: Arc::new(Notify::new()) });
            if !m.q.is_empty() {
                let out: Vec<Value> = m.q.drain(..).collect();
                return Json(json!({ "msgs": out })).into_response();
            }
            m.wake.clone()
        };
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() || tokio::time::timeout(left, wake.notified()).await.is_err() {
            if let Some(w) = hub.webs.lock().get_mut(&q.me) {
                w.1 = Instant::now();
            }
            return Json(json!({ "msgs": [] })).into_response();
        }
    }
}

/// Ask someone to be your friend by their username. The request (the app's invite code, which
/// only lets them say hello) waits here and is handed to their Meowzter.
async fn dev_request(State(hub): S, h: HeaderMap, Json(r): Json<Value>) -> Response {
    let Some((uid, _)) = app_user(&hub, &h) else { return unauthorized() };
    if !allow(&hub, format!("request {uid}"), 30, 3600) {
        return fail(StatusCode::TOO_MANY_REQUESTS, "That's a lot of requests. Try again later.");
    }
    let to = r["to"].as_str().unwrap_or_default().trim().trim_start_matches('@').to_string();
    let code: String = r["code"].as_str().unwrap_or_default().chars().take(4000).collect();
    let (tid, me, tname) = {
        let c = hub.db.lock();
        let Some(tid) = db::user_by_name(&c, &to) else { return Json(json!({ "found": false })).into_response() };
        if tid == uid {
            return bad("That's you");
        }
        if db::are_friends(&c, uid, tid) {
            return Json(json!({ "found": true, "already": true })).into_response();
        }
        let me = db::user(&c, uid).map(|u| u.username).unwrap_or_default();
        let tname = db::user(&c, tid).map(|u| u.username).unwrap_or_default();
        let _ = c.execute("INSERT OR REPLACE INTO requests (from_user, to_user, code, created) VALUES (?, ?, ?, ?)", params![uid, tid, code, now()]);
        (tid, me, tname)
    };
    let devs: Vec<String> = db::devices_of(&hub.db.lock(), tid).into_iter().map(|d| d.0).collect();
    for d in devs {
        push(&hub, &d, json!({ "t": "request", "from": me, "code": code }));
    }
    Json(json!({ "found": true, "username": tname })).into_response()
}
async fn dev_decline(State(hub): S, h: HeaderMap, Json(r): Json<Value>) -> Response {
    let Some((uid, _)) = app_user(&hub, &h) else { return unauthorized() };
    let c = hub.db.lock();
    if let Some(fid) = db::user_by_name(&c, r["from"].as_str().unwrap_or_default()) {
        let _ = c.execute("DELETE FROM requests WHERE from_user = ? AND to_user = ?", params![fid, uid]);
    }
    Json(json!({ "ok": true })).into_response()
}
/// Your party's link on the web (anyone with an account can join), or the party's end.
async fn dev_party(State(hub): S, h: HeaderMap, Json(r): Json<Value>) -> Response {
    let Some((uid, _)) = app_user(&hub, &h) else { return unauthorized() };
    let dev = r["device"].as_str().unwrap_or_default().to_string();
    if !mine(&hub, uid, &dev) {
        return not_mine();
    }
    let c = hub.db.lock();
    match r["code"].as_str().filter(|x| !x.is_empty()) {
        Some(code) => {
            let id: String = c.query_row("SELECT id FROM parties WHERE device = ?", [&dev], |r| r.get(0)).optional().ok().flatten().unwrap_or_else(|| random_hex(5));
            let _ = c.execute("INSERT OR REPLACE INTO parties (id, device, code, created) VALUES (?, ?, ?, ?)", params![id, dev, code, now()]);
            Json(json!({ "link": format!("{}/p/{id}", hub.cfg.public_url), "id": id })).into_response()
        }
        None => {
            let _ = c.execute("DELETE FROM parties WHERE device = ?", [&dev]);
            Json(json!({ "ok": true })).into_response()
        }
    }
}
