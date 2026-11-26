//! Other ways to get music, beside Soulseek:
//!
//! * **Torrent sources** you add yourself — any indexer that speaks Torznab (Jackett, Prowlarr, and
//!   the many trackers that offer it). Meowzter comes with none. Results are handed to *your* torrent
//!   app (qBittorrent, Transmission or Deluge) to download, into the folder you choose.
//! * **yt-dlp**, for audio from YouTube and the hundreds of sites it knows.
//! * **A VPN check**: whether your VPN (Mullvad, Proton, Nord, PIA, …) is connected, so the app can
//!   warn you before a download starts without it.
//!
//! Settings and passwords for these live in `downloaders.json` in the data folder.

use super::{bad, json, now, on, pct, uuid4, web, web_long, Value};
use anyhow::{anyhow, Result};
use axum::{
    extract::Path as AxPath,
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use base64::Engine;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::Duration;

pub fn routes<S: Clone + Send + Sync + 'static>() -> Router<S> {
    Router::new()
        .route("/api/dl/config", get(cfg_get).post(cfg_set))
        .route("/api/torrents/search", post(t_search))
        .route("/api/torrents/test", post(t_test))
        .route("/api/torrents/detect", get(t_detect))
        .route("/api/torrents/add", post(t_add))
        .route("/api/torrents", get(t_list))
        .route("/api/torrents/{hash}/remove", post(t_remove))
        .route("/api/ytdl/status", get(y_status))
        .route("/api/ytdl/install", post(y_install))
        .route("/api/ytdl", get(y_jobs).post(y_get))
        .route("/api/ytdl/{id}", delete(y_cancel))
        .route("/api/vpn", get(vpn_get))
}

// ---------------------------------------------------------------- settings

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct TSource {
    pub id: String,
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub key: String,
    #[serde(default = "yes")]
    pub on: bool,
}
#[derive(Serialize, Deserialize, Default, Clone)]
pub struct TClient {
    /// "" (none) | qbittorrent | transmission | deluge
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub pass: String,
}
#[derive(Serialize, Deserialize, Clone)]
pub struct VpnCfg {
    /// auto | mullvad | proton | nord | pia | windscribe | express | surfshark | ivpn | warp | cyberghost | airvpn | wireguard | openvpn | off
    #[serde(default = "auto")]
    pub provider: String,
    /// warn before a download starts while the VPN isn't connected
    #[serde(default)]
    pub warn: bool,
}
impl Default for VpnCfg {
    fn default() -> Self {
        VpnCfg { provider: "auto".into(), warn: false }
    }
}
fn yes() -> bool {
    true
}
fn auto() -> String {
    "auto".into()
}
#[derive(Serialize, Deserialize, Default, Clone)]
pub struct FConf {
    #[serde(default)]
    pub sources: Vec<TSource>,
    #[serde(default)]
    pub client: TClient,
    #[serde(default)]
    pub vpn: VpnCfg,
    /// where torrents and yt-dlp save (empty: the Soulseek download folder)
    #[serde(default)]
    pub torrent_dir: String,
    #[serde(default)]
    pub ytdl_dir: String,
    /// m4a | mp3 | opus | flac (anything but m4a needs ffmpeg)
    #[serde(default)]
    pub ytdl_format: String,
    /// torrents added by Meowzter to a client without labels (Deluge)
    #[serde(default)]
    pub ours: Vec<String>,
    /// the browser you're signed in to YouTube with (its cookies read your playlists)
    #[serde(default)]
    pub yt_browser: String,
    /// your SoundCloud profile, for its likes and sets
    #[serde(default)]
    pub sc_user: String,
}
pub fn conf_get() -> FConf {
    conf().lock().clone()
}
pub fn conf_put(c: FConf) {
    save(&c);
    *conf().lock() = c;
}
static CONF: OnceLock<Mutex<FConf>> = OnceLock::new();
fn conf_path() -> PathBuf {
    on().dir.join("downloaders.json")
}
pub fn conf() -> &'static Mutex<FConf> {
    CONF.get_or_init(|| Mutex::new(std::fs::read(conf_path()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()))
}
fn save(c: &FConf) {
    if let Ok(b) = serde_json::to_vec_pretty(c) {
        let p = conf_path();
        let tmp = p.with_extension("json.tmp");
        if std::fs::write(&tmp, b).is_ok() {
            let _ = std::fs::rename(tmp, p);
        }
    }
}
/// Where downloads from here land: the folder you chose, or the Soulseek one, or a "Downloads" folder
/// in your first music folder.
pub fn save_dir(which: &str) -> PathBuf {
    let c = conf().lock().clone();
    let picked = if which == "ytdl" { &c.ytdl_dir } else { &c.torrent_dir };
    if !picked.trim().is_empty() {
        return PathBuf::from(picked.trim());
    }
    let sl = super::slsk_download_dir();
    if !sl.as_os_str().is_empty() {
        return sl;
    }
    super::engine::default_downloads_dir()
}

async fn cfg_get() -> Json<Value> {
    let c = conf().lock().clone();
    Json(json!({
        "sources": c.sources.iter().map(|s| json!({ "id": s.id, "name": s.name, "url": s.url, "has_key": !s.key.is_empty(), "on": s.on })).collect::<Vec<_>>(),
        "client": { "kind": c.client.kind, "url": c.client.url, "user": c.client.user, "has_pass": !c.client.pass.is_empty() },
        "vpn": c.vpn, "torrent_dir": c.torrent_dir, "ytdl_dir": c.ytdl_dir, "ytdl_format": if c.ytdl_format.is_empty() { "m4a" } else { &c.ytdl_format },
        "default_dir": save_dir("torrent").to_string_lossy(),
    }))
}
#[derive(Deserialize)]
struct CfgReq {
    /// add / change a source (no id: a new one); `remove: true` takes it out
    #[serde(default)]
    source: Option<SourceReq>,
    #[serde(default)]
    client: Option<ClientReq>,
    #[serde(default)]
    vpn: Option<VpnCfg>,
    #[serde(default)]
    torrent_dir: Option<String>,
    #[serde(default)]
    ytdl_dir: Option<String>,
    #[serde(default)]
    ytdl_format: Option<String>,
}
#[derive(Deserialize)]
struct SourceReq {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    url: String,
    /// None keeps the saved key
    #[serde(default)]
    key: Option<String>,
    #[serde(default)]
    on: Option<bool>,
    #[serde(default)]
    remove: bool,
}
#[derive(Deserialize)]
struct ClientReq {
    kind: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    user: String,
    /// None keeps the saved password
    #[serde(default)]
    pass: Option<String>,
}
async fn cfg_set(Json(r): Json<CfgReq>) -> Response {
    {
        let mut c = conf().lock();
        if let Some(s) = r.source {
            if s.remove {
                c.sources.retain(|x| x.id != s.id);
            } else {
                let url = s.url.trim().to_string();
                if !url.starts_with("http://") && !url.starts_with("https://") {
                    return bad(StatusCode::BAD_REQUEST, "A source's address starts with http:// or https://");
                }
                match c.sources.iter_mut().find(|x| x.id == s.id && !s.id.is_empty()) {
                    Some(x) => {
                        x.name = s.name.trim().to_string();
                        x.url = url;
                        if let Some(k) = s.key {
                            x.key = k.trim().to_string();
                        }
                        if let Some(o) = s.on {
                            x.on = o;
                        }
                    }
                    None => {
                        let name = if s.name.trim().is_empty() { url.split("://").nth(1).unwrap_or(&url).split('/').next().unwrap_or("Source").to_string() } else { s.name.trim().to_string() };
                        c.sources.push(TSource { id: uuid4()[..8].to_string(), name, url, key: s.key.unwrap_or_default().trim().to_string(), on: s.on.unwrap_or(true) });
                    }
                }
            }
        }
        if let Some(cl) = r.client {
            c.client.kind = cl.kind;
            c.client.url = cl.url.trim().trim_end_matches('/').to_string();
            c.client.user = cl.user.trim().to_string();
            if let Some(p) = cl.pass {
                c.client.pass = p;
            }
            *SESSION.get_or_init(Default::default).lock() = None;
        }
        if let Some(v) = r.vpn {
            c.vpn = v;
        }
        if let Some(d) = r.torrent_dir {
            c.torrent_dir = d.trim().to_string();
        }
        if let Some(d) = r.ytdl_dir {
            c.ytdl_dir = d.trim().to_string();
        }
        if let Some(f) = r.ytdl_format {
            c.ytdl_format = f;
        }
        save(&c);
    }
    cfg_get().await.into_response()
}

// ---------------------------------------------------------------- Torznab sources

fn between<'a>(s: &'a str, a: &str, b: &str) -> Option<&'a str> {
    let i = s.find(a)? + a.len();
    let j = s[i..].find(b)? + i;
    Some(&s[i..j])
}
fn xml_text(s: &str) -> String {
    let s = s.trim();
    let s = s.strip_prefix("<![CDATA[").and_then(|x| x.strip_suffix("]]>")).unwrap_or(s);
    s.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&#39;", "'")
}
/// `<torznab:attr name="seeders" value="12"/>`
fn tz_attr(item: &str, name: &str) -> Option<String> {
    for pat in [format!("name=\"{name}\" value=\""), format!("name='{name}' value='")] {
        if let Some(i) = item.find(&pat) {
            let rest = &item[i + pat.len()..];
            let q = if pat.ends_with('"') { '"' } else { '\'' };
            return rest.find(q).map(|j| xml_text(&rest[..j]));
        }
    }
    None
}
fn torznab_url(s: &TSource, extra: &str) -> String {
    let base = s.url.trim();
    let sep = if base.contains('?') { '&' } else { '?' };
    let key = if s.key.is_empty() { String::new() } else { format!("apikey={}&", pct(&s.key)) };
    format!("{base}{sep}{key}{extra}")
}
/// The common case first (music categories), then the whole index if that found nothing.
fn search_source(s: &TSource, q: &str) -> Result<Vec<Value>> {
    let mut out = vec![];
    for cat in ["&cat=3000,3010,3040", ""] {
        let url = torznab_url(s, &format!("t=search&q={}{cat}&limit=100", pct(q)));
        let mut r = web().get(&url).header("User-Agent", "CDShelf").call().map_err(|e| anyhow!("{}: {e}", s.name))?;
        let body = r.body_mut().with_config().limit(20 * 1024 * 1024).read_to_string()?;
        if let Some(e) = between(&body, "<error", "/>") {
            let d = between(e, "description=\"", "\"").unwrap_or("error");
            return Err(anyhow!("{}: {}", s.name, xml_text(d)));
        }
        for chunk in body.split("<item>").skip(1) {
            let item = chunk.split("</item>").next().unwrap_or("");
            let title = between(item, "<title>", "</title>").map(xml_text).unwrap_or_default();
            if title.is_empty() {
                continue;
            }
            let link = between(item, "<link>", "</link>").map(xml_text).or_else(|| between(item, "<enclosure url=\"", "\"").map(xml_text)).unwrap_or_default();
            let magnet = tz_attr(item, "magneturl").or_else(|| if link.starts_with("magnet:") { Some(link.clone()) } else { None }).unwrap_or_default();
            let size = between(item, "<size>", "</size>").and_then(|x| x.trim().parse::<u64>().ok()).or_else(|| tz_attr(item, "size").and_then(|x| x.parse().ok())).unwrap_or(0);
            out.push(json!({
                "title": title, "link": link, "magnet": magnet, "size": size,
                "seeders": tz_attr(item, "seeders").and_then(|x| x.parse::<u64>().ok()).unwrap_or(0),
                "peers": tz_attr(item, "peers").and_then(|x| x.parse::<u64>().ok()).unwrap_or(0),
                "files": tz_attr(item, "files").and_then(|x| x.parse::<u64>().ok()),
                "grabs": tz_attr(item, "grabs").and_then(|x| x.parse::<u64>().ok()),
                "date": between(item, "<pubDate>", "</pubDate>").map(xml_text).unwrap_or_default(),
                "hash": tz_attr(item, "infohash").unwrap_or_default().to_lowercase(),
                "indexer": between(item, "<jackettindexer", "</jackettindexer>").and_then(|x| x.split('>').nth(1)).map(xml_text).or_else(|| tz_attr(item, "indexer")).unwrap_or_default(),
                "source": s.name, "source_id": s.id,
            }));
        }
        if !out.is_empty() {
            break;
        }
    }
    Ok(out)
}
#[derive(Deserialize)]
struct TSearchReq {
    q: String,
}
async fn t_search(Json(r): Json<TSearchReq>) -> Response {
    let q = r.q.split_whitespace().collect::<Vec<_>>().join(" ");
    if q.len() < 2 {
        return bad(StatusCode::BAD_REQUEST, "Type something to search for");
    }
    let sources: Vec<TSource> = conf().lock().sources.iter().filter(|s| s.on).cloned().collect();
    if sources.is_empty() {
        return Json(json!({ "results": [], "errors": [], "none": true })).into_response();
    }
    let res = tokio::task::spawn_blocking(move || {
        let handles: Vec<_> = sources.into_iter().map(|s| { let q = q.clone(); std::thread::spawn(move || search_source(&s, &q)) }).collect();
        let (mut all, mut errs) = (vec![], vec![]);
        for h in handles {
            match h.join() {
                Ok(Ok(v)) => all.extend(v),
                Ok(Err(e)) => errs.push(e.to_string()),
                Err(_) => {}
            }
        }
        // the same torrent from two sources: once
        let mut seen = std::collections::HashSet::new();
        all.retain(|x| {
            let k = x["hash"].as_str().filter(|h| !h.is_empty()).map(String::from).unwrap_or_else(|| format!("{}|{}", x["title"], x["size"]));
            seen.insert(k)
        });
        all.sort_by_key(|x| std::cmp::Reverse(x["seeders"].as_u64().unwrap_or(0)));
        json!({ "results": all, "errors": errs })
    })
    .await;
    match res {
        Ok(v) => Json(v).into_response(),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
#[derive(Deserialize)]
struct TTestReq {
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    client: bool,
}
/// Check a source (its capabilities answer) or the torrent app (it lets us in).
async fn t_test(Json(r): Json<TTestReq>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<String> {
        if r.client {
            let n = client_list()?.len();
            return Ok(format!("Connected — {n} of Meowzter's torrents there"));
        }
        let s = conf().lock().sources.iter().find(|x| Some(&x.id) == r.source.as_ref()).cloned().ok_or_else(|| anyhow!("No such source"))?;
        let mut resp = web().get(&torznab_url(&s, "t=caps")).header("User-Agent", "CDShelf").call()?;
        let body = resp.body_mut().with_config().limit(4 * 1024 * 1024).read_to_string()?;
        if let Some(e) = between(&body, "<error", "/>") {
            return Err(anyhow!("{}", xml_text(between(e, "description=\"", "\"").unwrap_or("error"))));
        }
        if !body.contains("<caps") {
            return Err(anyhow!("That address didn't answer like a Torznab source"));
        }
        Ok("Works".into())
    })
    .await;
    match res {
        Ok(Ok(m)) => Json(json!({ "ok": true, "message": m })).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// ---------------------------------------------------------------- finding what's already installed

/// Settings files of the usual apps, wherever they keep them on Windows, macOS and Linux.
fn app_files(rel: &[&str]) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = vec![];
    if let Ok(t) = std::env::var("CDSHELF_DETECT_HOME") {
        roots.push(PathBuf::from(t));
    } else {
        for v in ["ProgramData", "APPDATA", "LOCALAPPDATA"] {
            if let Ok(x) = std::env::var(v) {
                roots.push(PathBuf::from(x));
            }
        }
        if let Some(c) = dirs::config_dir() {
            roots.push(c);
        }
        if let Some(h) = dirs::home_dir() {
            roots.push(h.join(".config"));
            roots.push(h.join("Library/Preferences"));
            roots.push(h.join("Library/Application Support"));
        }
    }
    let mut out = vec![];
    for r in roots {
        for f in rel {
            let p = r.join(f);
            if p.is_file() && !out.contains(&p) {
                out.push(p);
            }
        }
    }
    out
}
fn xml_tag(s: &str, tag: &str) -> Option<String> {
    let a = s.find(&format!("<{tag}>"))? + tag.len() + 2;
    let b = s[a..].find(&format!("</{tag}>"))? + a;
    Some(s[a..b].trim().to_string()).filter(|x| !x.is_empty())
}
fn probe() -> ureq::Agent {
    ureq::Agent::config_builder().timeout_global(Some(Duration::from_millis(3000))).http_status_as_error(false).build().new_agent()
}
/// Jackett, Prowlarr, qBittorrent, Transmission and Deluge on this computer: which are running, and
/// what Meowzter needs to use them (the key comes from the app's own settings file when it can).
fn detect() -> Value {
    let ag = probe();
    let over = std::env::var("CDSHELF_DETECT_BASE").ok();
    let at = |port: u16| over.clone().unwrap_or_else(|| format!("http://127.0.0.1:{port}"));
    let body = |r: &mut ureq::http::Response<ureq::Body>| r.body_mut().with_config().limit(2 * 1024 * 1024).read_to_string().unwrap_or_default();
    let mut sources = vec![];
    let mut clients = vec![];
    // Jackett: one address that searches every tracker you've added to it
    let jcfg = app_files(&["Jackett/ServerConfig.json"]).into_iter().find_map(|p| std::fs::read(p).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()));
    let jkey = jcfg.as_ref().and_then(|c| c["APIKey"].as_str().map(String::from)).unwrap_or_default();
    let jport = jcfg.as_ref().and_then(|c| c["Port"].as_u64()).unwrap_or(9117) as u16;
    let jbase = format!("{}/api/v2.0/indexers/all/results/torznab/api", at(jport));
    if let Ok(mut r) = ag.get(&format!("{jbase}?t=caps&apikey={}", pct(&jkey))).call() {
        let st = r.status().as_u16();
        let b = body(&mut r);
        if b.contains("<caps") {
            sources.push(json!({ "app": "Jackett", "name": "Jackett", "url": jbase, "key": jkey, "ready": true }));
        } else if (st == 400 || st == 401 || b.contains("Jackett") || b.contains("API Key")) && over.is_none() {
            sources.push(json!({ "app": "Jackett", "name": "Jackett", "url": jbase, "key": "", "ready": false }));
        }
    }
    // Prowlarr: each of its trackers has its own Torznab address
    let pcfg = app_files(&["Prowlarr/config.xml"]).into_iter().find_map(|p| std::fs::read_to_string(p).ok());
    let pkey = pcfg.as_deref().and_then(|c| xml_tag(c, "ApiKey")).unwrap_or_default();
    let pport = pcfg.as_deref().and_then(|c| xml_tag(c, "Port")).and_then(|p| p.parse().ok()).unwrap_or(9696u16);
    let pb = at(pport);
    if let Ok(mut r) = ag.get(&format!("{pb}/api/v1/indexer?apikey={}", pct(&pkey))).header("X-Api-Key", &pkey).call() {
        let st = r.status().as_u16();
        let b = body(&mut r);
        if st == 200 {
            if let Ok(Value::Array(list)) = serde_json::from_str::<Value>(&b) {
                for x in list.iter().filter(|x| x["enable"].as_bool().unwrap_or(true) && x["protocol"].as_str().unwrap_or("torrent") == "torrent") {
                    let name = x["name"].as_str().unwrap_or("Prowlarr");
                    sources.push(json!({ "app": "Prowlarr", "name": name, "url": format!("{pb}/{}/api", x["id"]), "key": pkey, "ready": true }));
                }
                if list.is_empty() {
                    sources.push(json!({ "app": "Prowlarr", "name": "Prowlarr", "url": "", "key": "", "ready": false, "empty": true }));
                }
            }
        } else if st == 401 && over.is_none() {
            sources.push(json!({ "app": "Prowlarr", "name": "Prowlarr", "url": format!("{pb}/1/api"), "key": "", "ready": false }));
        }
    }
    // qBittorrent: its Web UI has to be on (Tools → Options → Web UI)
    let qini = app_files(&["qBittorrent/qBittorrent.ini", "qBittorrent/qBittorrent-data.ini"]).into_iter().find_map(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
    let qline = |k: &str| qini.lines().find_map(|l| l.trim().strip_prefix(k).map(|v| v.trim().to_string()));
    let qport: u16 = qline("WebUI\\Port=").and_then(|p| p.parse().ok()).unwrap_or(8080);
    let qoff = qline("WebUI\\Enabled=").map(|v| v == "false").unwrap_or(false);
    let qb = at(qport);
    let qr = ag.get(&format!("{qb}/api/v2/app/version")).header("Referer", &qb).call().ok().map(|mut r| (r.status().as_u16(), body(&mut r)));
    match qr {
        Some((200, b)) if b.trim_start().starts_with('v') => clients.push(json!({ "kind": "qbittorrent", "name": "qBittorrent", "url": qb, "login": false, "ready": true })),
        Some((403, _)) => clients.push(json!({ "kind": "qbittorrent", "name": "qBittorrent", "url": qb, "login": true, "ready": true })),
        _ if !qini.is_empty() => clients.push(json!({ "kind": "qbittorrent", "name": "qBittorrent", "url": qb, "ready": false, "webui_off": qoff })),
        _ => {}
    }
    // Transmission answers its first call with a session id
    let tb = at(9091);
    if let Ok(r) = ag.get(&format!("{tb}/transmission/rpc")).call() {
        let st = r.status().as_u16();
        if st == 409 && r.headers().contains_key("x-transmission-session-id") {
            clients.push(json!({ "kind": "transmission", "name": "Transmission", "url": format!("{tb}/transmission/rpc"), "login": false, "ready": true }));
        } else if st == 401 && over.is_none() {
            clients.push(json!({ "kind": "transmission", "name": "Transmission", "url": format!("{tb}/transmission/rpc"), "login": true, "ready": true }));
        }
    }
    // Deluge's web UI
    let db = at(8112);
    if let Ok(mut r) = ag.post(&format!("{db}/json")).header("Content-Type", "application/json").send(r#"{"method":"auth.check_session","params":[],"id":1}"#) {
        let b = body(&mut r);
        if r.status().as_u16() == 200 && b.contains("\"result\"") {
            clients.push(json!({ "kind": "deluge", "name": "Deluge", "url": db, "login": true, "ready": true }));
        }
    }
    json!({ "sources": sources, "clients": clients })
}
async fn t_detect() -> Json<Value> {
    Json(tokio::task::spawn_blocking(detect).await.unwrap_or_else(|_| json!({ "sources": [], "clients": [] })))
}

// ---------------------------------------------------------------- your torrent app

/// The session the torrent app gave us (qBittorrent's cookie, Transmission's session id, Deluge's cookie).
static SESSION: OnceLock<Mutex<Option<String>>> = OnceLock::new();
fn session() -> &'static Mutex<Option<String>> {
    SESSION.get_or_init(Default::default)
}
fn cookie_of(r: &ureq::http::Response<ureq::Body>, name: &str) -> Option<String> {
    r.headers().get_all("set-cookie").iter().filter_map(|v| v.to_str().ok()).find_map(|c| c.split(';').next().filter(|kv| kv.starts_with(&format!("{name}="))).map(String::from))
}

fn qbit_login(c: &TClient) -> Result<String> {
    if let Some(s) = session().lock().clone() {
        return Ok(s);
    }
    let r = web().post(&format!("{}/api/v2/auth/login", c.url)).header("Referer", &c.url).send_form([("username", c.user.as_str()), ("password", c.pass.as_str())]).map_err(|e| anyhow!("Couldn't reach qBittorrent at {}: {e}", c.url))?;
    let ck = cookie_of(&r, "SID").unwrap_or_default();
    if r.status().as_u16() == 403 {
        return Err(anyhow!("qBittorrent turned us away (too many failed logins? wait a little)"));
    }
    if ck.is_empty() && r.status().as_u16() != 200 {
        return Err(anyhow!("qBittorrent didn't accept that name and password"));
    }
    *session().lock() = Some(ck.clone());
    Ok(ck)
}
fn qbit_get(c: &TClient, path: &str) -> Result<Value> {
    for attempt in 0..2 {
        let ck = qbit_login(c)?;
        let mut r = web().get(&format!("{}{path}", c.url)).header("Referer", &c.url).header("Cookie", &ck).call()?;
        if r.status().as_u16() == 403 && attempt == 0 {
            *session().lock() = None;
            continue;
        }
        return Ok(r.body_mut().with_config().limit(20 * 1024 * 1024).read_json::<Value>()?);
    }
    Err(anyhow!("qBittorrent didn't let us in"))
}
fn qbit_post(c: &TClient, path: &str, form: &[(&str, &str)]) -> Result<String> {
    for attempt in 0..2 {
        let ck = qbit_login(c)?;
        let mut r = web().post(&format!("{}{path}", c.url)).header("Referer", &c.url).header("Cookie", &ck).send_form(form.iter().copied())?;
        if r.status().as_u16() == 403 && attempt == 0 {
            *session().lock() = None;
            continue;
        }
        let s = r.status().as_u16();
        let body = r.body_mut().read_to_string().unwrap_or_default();
        if s >= 400 && s != 409 {
            return Err(anyhow!("qBittorrent answered {s}: {body}"));
        }
        return Ok(body);
    }
    Err(anyhow!("qBittorrent didn't let us in"))
}
fn trans_call(c: &TClient, method: &str, args: Value) -> Result<Value> {
    let url = if c.url.contains("/transmission/") { c.url.clone() } else { format!("{}/transmission/rpc", c.url) };
    for _ in 0..3 {
        let mut req = web().post(&url).header("Content-Type", "application/json");
        if let Some(s) = session().lock().clone() {
            req = req.header("X-Transmission-Session-Id", &s);
        }
        if !c.user.is_empty() {
            let b = base64::engine::general_purpose::STANDARD.encode(format!("{}:{}", c.user, c.pass));
            req = req.header("Authorization", &format!("Basic {b}"));
        }
        let mut r = req.send_json(json!({ "method": method, "arguments": args })).map_err(|e| anyhow!("Couldn't reach Transmission at {url}: {e}"))?;
        match r.status().as_u16() {
            409 => {
                let sid = r.headers().get("x-transmission-session-id").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
                *session().lock() = Some(sid);
                continue;
            }
            401 => return Err(anyhow!("Transmission didn't accept that name and password")),
            _ => {}
        }
        let v: Value = r.body_mut().with_config().limit(20 * 1024 * 1024).read_json()?;
        if v["result"] != "success" {
            return Err(anyhow!("Transmission: {}", v["result"].as_str().unwrap_or("error")));
        }
        return Ok(v["arguments"].clone());
    }
    Err(anyhow!("Transmission didn't let us in"))
}
fn deluge_call(c: &TClient, method: &str, params: Value) -> Result<Value> {
    let url = format!("{}/json", c.url);
    for attempt in 0..2 {
        if session().lock().is_none() {
            let r = web().post(&url).send_json(json!({ "method": "auth.login", "params": [c.pass], "id": 1 })).map_err(|e| anyhow!("Couldn't reach Deluge at {}: {e}", c.url))?;
            let ck = cookie_of(&r, "_session_id").ok_or_else(|| anyhow!("Deluge didn't accept that password"))?;
            *session().lock() = Some(ck);
        }
        let ck = session().lock().clone().unwrap_or_default();
        let mut r = web().post(&url).header("Cookie", &ck).send_json(json!({ "method": method, "params": params, "id": 2 }))?;
        let v: Value = r.body_mut().read_json()?;
        if v["error"].is_object() {
            if attempt == 0 && v["error"]["code"] == 1 {
                *session().lock() = None;
                continue;
            }
            return Err(anyhow!("Deluge: {}", v["error"]["message"].as_str().unwrap_or("error")));
        }
        return Ok(v["result"].clone());
    }
    Err(anyhow!("Deluge didn't let us in"))
}

fn client() -> Result<TClient> {
    let c = conf().lock().client.clone();
    if c.kind.is_empty() || c.url.is_empty() {
        return Err(anyhow!("Set up your torrent app first (Settings → Downloads)"));
    }
    Ok(c)
}
fn client_add(link: &str, dir: &Path) -> Result<()> {
    let c = client()?;
    let d = dir.to_string_lossy().to_string();
    let _ = std::fs::create_dir_all(dir);
    match c.kind.as_str() {
        "qbittorrent" => {
            let _ = qbit_post(&c, "/api/v2/torrents/createCategory", &[("category", "cdshelf"), ("savePath", &d)]);
            let r = qbit_post(&c, "/api/v2/torrents/add", &[("urls", link), ("savepath", &d), ("category", "cdshelf"), ("tags", "cdshelf")])?;
            if r.trim() == "Fails." {
                return Err(anyhow!("qBittorrent couldn't add that torrent"));
            }
        }
        "transmission" => {
            let v = trans_call(&c, "torrent-add", json!({ "filename": link, "download-dir": d, "labels": ["cdshelf"] }))?;
            if let Some(h) = v["torrent-added"]["hashString"].as_str().or(v["torrent-duplicate"]["hashString"].as_str()) {
                let mut cf = conf().lock();
                cf.ours.push(h.to_lowercase());
                save(&cf);
            }
        }
        "deluge" => {
            let opts = json!({ "download_location": d });
            let h = if link.starts_with("magnet:") { deluge_call(&c, "core.add_torrent_magnet", json!([link, opts]))? } else { deluge_call(&c, "core.add_torrent_url", json!([link, opts]))? };
            if let Some(h) = h.as_str() {
                let mut cf = conf().lock();
                cf.ours.push(h.to_lowercase());
                save(&cf);
            }
        }
        k => return Err(anyhow!("Unknown torrent app “{k}”")),
    }
    Ok(())
}
/// Meowzter's torrents in the torrent app: name, progress, speed, where they're saved.
fn client_list() -> Result<Vec<Value>> {
    let c = client()?;
    let ours = conf().lock().ours.clone();
    Ok(match c.kind.as_str() {
        "qbittorrent" => qbit_get(&c, "/api/v2/torrents/info?category=cdshelf")?
            .as_array()
            .cloned()
            .unwrap_or_default()
            .iter()
            .map(|t| {
                let st = t["state"].as_str().unwrap_or_default();
                json!({
                    "hash": t["hash"], "name": t["name"], "progress": t["progress"], "size": t["size"], "speed": t["dlspeed"], "eta": t["eta"],
                    "seeds": t["num_seeds"], "dir": t["save_path"], "path": t["content_path"],
                    "state": if st.contains("error") || st == "missingFiles" { "failed" } else if t["progress"].as_f64().unwrap_or(0.0) >= 1.0 { "done" } else if st.contains("stalled") || st == "metaDL" || st.contains("queued") { "queued" } else if st.contains("paused") || st.contains("stopped") { "paused" } else { "active" },
                })
            })
            .collect(),
        "transmission" => trans_call(&c, "torrent-get", json!({ "fields": ["hashString", "name", "percentDone", "totalSize", "rateDownload", "eta", "downloadDir", "labels", "peersSendingToUs", "error", "errorString", "status"] }))?["torrents"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .iter()
            .filter(|t| t["labels"].as_array().is_some_and(|l| l.iter().any(|x| x == "cdshelf")) || ours.contains(&t["hashString"].as_str().unwrap_or_default().to_lowercase()))
            .map(|t| {
                let done = t["percentDone"].as_f64().unwrap_or(0.0) >= 1.0;
                let name = t["name"].as_str().unwrap_or_default();
                let dir = t["downloadDir"].as_str().unwrap_or_default();
                json!({
                    "hash": t["hashString"], "name": name, "progress": t["percentDone"], "size": t["totalSize"], "speed": t["rateDownload"], "eta": t["eta"], "seeds": t["peersSendingToUs"],
                    "dir": dir, "path": Path::new(dir).join(name).to_string_lossy(),
                    "state": if t["error"].as_u64().unwrap_or(0) > 0 { "failed" } else if done { "done" } else if t["status"] == 0 { "paused" } else if t["rateDownload"].as_u64().unwrap_or(0) == 0 { "queued" } else { "active" },
                })
            })
            .collect(),
        "deluge" => {
            if ours.is_empty() {
                return Ok(vec![]);
            }
            let v = deluge_call(&c, "core.get_torrents_status", json!([{ "id": ours }, ["name", "progress", "total_size", "download_payload_rate", "eta", "num_seeds", "save_path", "state"]]))?;
            v.as_object()
                .map(|m| {
                    m.iter()
                        .map(|(h, t)| {
                            let st = t["state"].as_str().unwrap_or_default();
                            let name = t["name"].as_str().unwrap_or_default();
                            let dir = t["save_path"].as_str().unwrap_or_default();
                            json!({
                                "hash": h, "name": name, "progress": t["progress"].as_f64().unwrap_or(0.0) / 100.0, "size": t["total_size"], "speed": t["download_payload_rate"], "eta": t["eta"], "seeds": t["num_seeds"],
                                "dir": dir, "path": Path::new(dir).join(name).to_string_lossy(),
                                "state": match st { "Error" => "failed", "Seeding" => "done", "Paused" => "paused", "Queued" => "queued", _ if t["progress"].as_f64().unwrap_or(0.0) >= 100.0 => "done", _ => "active" },
                            })
                        })
                        .collect()
                })
                .unwrap_or_default()
        }
        _ => vec![],
    })
}
#[derive(Deserialize)]
struct TAddReq {
    link: String,
    #[serde(default)]
    to: Option<String>,
}
async fn t_add(Json(r): Json<TAddReq>) -> Response {
    let link = r.link.trim().to_string();
    if !(link.starts_with("magnet:") || link.starts_with("http://") || link.starts_with("https://")) {
        return bad(StatusCode::BAD_REQUEST, "That isn't a torrent link");
    }
    let dir = r.to.filter(|t| !t.trim().is_empty()).map(PathBuf::from).unwrap_or_else(|| save_dir("torrent"));
    match tokio::task::spawn_blocking(move || client_add(&link, &dir).map(|_| dir)).await {
        Ok(Ok(dir)) => Json(json!({ "ok": true, "dir": dir.to_string_lossy() })).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
pub(super) async fn t_list() -> Response {
    if conf().lock().client.kind.is_empty() {
        return Json(json!({ "torrents": [], "configured": false })).into_response();
    }
    match tokio::task::spawn_blocking(client_list).await {
        Ok(Ok(v)) => Json(json!({ "torrents": v, "configured": true })).into_response(),
        Ok(Err(e)) => Json(json!({ "torrents": [], "configured": true, "error": e.to_string() })).into_response(),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
#[derive(Deserialize)]
pub(super) struct TRemoveReq {
    #[serde(default)]
    pub(super) files: bool,
}
pub(super) async fn t_remove(AxPath(hash): AxPath<String>, Json(r): Json<TRemoveReq>) -> Response {
    if !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return bad(StatusCode::BAD_REQUEST, "No such torrent");
    }
    let res = tokio::task::spawn_blocking(move || -> Result<()> {
        let c = client()?;
        let del = if r.files { "true" } else { "false" };
        match c.kind.as_str() {
            "qbittorrent" => {
                qbit_post(&c, "/api/v2/torrents/delete", &[("hashes", &hash), ("deleteFiles", del)])?;
            }
            "transmission" => {
                trans_call(&c, "torrent-remove", json!({ "ids": [hash], "delete-local-data": r.files }))?;
            }
            "deluge" => {
                deluge_call(&c, "core.remove_torrent", json!([hash, r.files]))?;
            }
            _ => {}
        }
        let mut cf = conf().lock();
        cf.ours.retain(|h| h != &hash.to_lowercase());
        save(&cf);
        Ok(())
    })
    .await;
    match res {
        Ok(Ok(())) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// ---------------------------------------------------------------- yt-dlp

const YT_EXE: &str = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
pub fn tools_dir() -> PathBuf {
    on().dir.join("tools")
}
/// yt-dlp: ours (downloaded once) or one already installed on this computer.
pub fn ytdl_exe() -> Option<PathBuf> {
    let mine = tools_dir().join(YT_EXE);
    if mine.is_file() {
        return Some(mine);
    }
    let mut c = Command::new(YT_EXE);
    c.arg("--version").stdout(Stdio::null()).stderr(Stdio::null());
    hide(&mut c);
    c.status().ok().filter(|s| s.success()).map(|_| PathBuf::from(YT_EXE))
}
pub fn has_ffmpeg() -> bool {
    let mut c = Command::new(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" });
    c.arg("-version").stdout(Stdio::null()).stderr(Stdio::null());
    hide(&mut c);
    c.status().is_ok_and(|s| s.success()) || tools_dir().join(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" }).is_file()
}
#[cfg(windows)]
pub fn hide(c: &mut Command) {
    use std::os::windows::process::CommandExt;
    c.creation_flags(0x0800_0000); // no console window
}
#[cfg(not(windows))]
pub fn hide(_c: &mut Command) {}

#[derive(Default)]
struct YInstall {
    busy: bool,
    done: u64,
    total: u64,
    error: String,
}
static YINST: OnceLock<Mutex<YInstall>> = OnceLock::new();
fn yinst() -> &'static Mutex<YInstall> {
    YINST.get_or_init(Default::default)
}
async fn y_status() -> Json<Value> {
    let (exe, ff) = tokio::task::spawn_blocking(|| (ytdl_exe(), has_ffmpeg())).await.unwrap_or((None, false));
    let i = yinst().lock();
    Json(json!({ "installed": exe.is_some(), "ffmpeg": ff, "installing": i.busy, "done": i.done, "total": i.total, "error": i.error, "dir": save_dir("ytdl").to_string_lossy() }))
}
/// Fetch yt-dlp from its own GitHub releases (once; about 10–20 MB).
async fn y_install() -> Json<Value> {
    {
        let mut i = yinst().lock();
        if i.busy {
            return Json(json!({ "ok": true }));
        }
        *i = YInstall { busy: true, ..Default::default() };
    }
    std::thread::spawn(|| {
        let r = (|| -> Result<()> {
            let file = if cfg!(windows) {
                "yt-dlp.exe"
            } else if cfg!(target_os = "macos") {
                "yt-dlp_macos"
            } else if cfg!(target_arch = "aarch64") {
                "yt-dlp_linux_aarch64"
            } else {
                "yt-dlp_linux"
            };
            let url = std::env::var("CDSHELF_YTDLP_URL").unwrap_or_else(|_| format!("https://github.com/yt-dlp/yt-dlp/releases/latest/download/{file}"));
            let mut resp = web_long().get(&url).header("User-Agent", "CDShelf").call()?;
            if resp.status().as_u16() != 200 {
                return Err(anyhow!("Downloading yt-dlp failed ({})", resp.status()));
            }
            yinst().lock().total = resp.headers().get("content-length").and_then(|v| v.to_str().ok()).and_then(|s| s.parse().ok()).unwrap_or(0);
            std::fs::create_dir_all(tools_dir())?;
            let part = tools_dir().join(format!("{YT_EXE}.part"));
            {
                let mut out = std::fs::File::create(&part)?;
                let mut body = resp.body_mut().with_config().limit(200 * 1024 * 1024).reader();
                let mut buf = vec![0u8; 256 * 1024];
                loop {
                    let n = body.read(&mut buf)?;
                    if n == 0 {
                        break;
                    }
                    out.write_all(&buf[..n])?;
                    yinst().lock().done += n as u64;
                }
            }
            let exe = tools_dir().join(YT_EXE);
            std::fs::rename(&part, &exe)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755));
            }
            Ok(())
        })();
        let mut i = yinst().lock();
        i.busy = false;
        if let Err(e) = r {
            i.error = e.to_string();
        }
    });
    Json(json!({ "ok": true }))
}

#[derive(Serialize, Clone)]
struct YJob {
    id: String,
    target: String,
    title: String,
    artist: String,
    album: String,
    state: String, // active | done | failed | cancelled
    pct: f64,
    error: String,
    files: Vec<String>,
    dir: String,
    #[serde(skip)]
    pid: u32,
    started: u64,
}
static YJOBS: OnceLock<Mutex<Vec<YJob>>> = OnceLock::new();
fn yjobs() -> &'static Mutex<Vec<YJob>> {
    YJOBS.get_or_init(Default::default)
}
#[derive(Deserialize)]
struct YReq {
    /// a link, or words to search YouTube for
    target: String,
    #[serde(default)]
    artist: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    album: String,
    #[serde(default)]
    to: Option<String>,
}
async fn y_get(Json(r): Json<YReq>) -> Response {
    let target = r.target.trim().to_string();
    if target.is_empty() {
        return bad(StatusCode::BAD_REQUEST, "Nothing to get");
    }
    let Some(exe) = tokio::task::spawn_blocking(ytdl_exe).await.ok().flatten() else {
        return bad(StatusCode::PRECONDITION_FAILED, "yt-dlp isn't set up yet (Settings → Downloads)");
    };
    let dir = r.to.filter(|t| !t.trim().is_empty()).map(PathBuf::from).unwrap_or_else(|| save_dir("ytdl"));
    let id = uuid4()[..8].to_string();
    let job = YJob { id: id.clone(), target: target.clone(), title: r.title.clone(), artist: r.artist.clone(), album: r.album.clone(), state: "active".into(), pct: 0.0, error: String::new(), files: vec![], dir: dir.to_string_lossy().to_string(), pid: 0, started: now() };
    yjobs().lock().push(job);
    let fmt = conf().lock().ytdl_format.clone();
    std::thread::spawn(move || run_ytdl(&id, &exe, &target, &dir, &fmt, (&r.artist, &r.title, &r.album)));
    Json(json!({ "id": id_of_last() })).into_response()
}
fn id_of_last() -> String {
    yjobs().lock().last().map(|j| j.id.clone()).unwrap_or_default()
}
fn set_job(id: &str, f: impl FnOnce(&mut YJob)) {
    if let Some(j) = yjobs().lock().iter_mut().find(|j| j.id == id) {
        f(j);
    }
}
fn run_ytdl(id: &str, exe: &Path, target: &str, dir: &Path, fmt: &str, tags: (&str, &str, &str)) {
    let _ = std::fs::create_dir_all(dir);
    let is_url = target.starts_with("http://") || target.starts_with("https://");
    let what = if is_url { target.to_string() } else { format!("ytsearch1:{target}") };
    let playlist = is_url && (target.contains("list=") || target.contains("/playlist") || target.contains("/album/") || target.contains("/sets/"));
    let tmpl = if playlist { "%(playlist_title,album|Downloads)s/%(playlist_index|0)02d - %(title)s.%(ext)s" } else { "%(artist,uploader)s - %(track,title)s.%(ext)s" };
    let mut c = Command::new(exe);
    c.arg(&what).args(["--newline", "--progress", "--no-warnings", "--no-mtime", "--restrict-filenames", "--windows-filenames", "--print", "after_move:filepath", "-P"]).arg(dir).args(["-o", tmpl]);
    c.arg(if playlist { "--yes-playlist" } else { "--no-playlist" });
    let ff = has_ffmpeg();
    match (fmt, ff) {
        ("mp3", true) => { c.args(["-x", "--audio-format", "mp3", "--audio-quality", "0", "--embed-metadata", "--embed-thumbnail"]); }
        ("opus", true) => { c.args(["-x", "--audio-format", "opus", "--embed-metadata"]); }
        ("flac", true) => { c.args(["-x", "--audio-format", "flac", "--embed-metadata"]); }
        (_, true) => { c.args(["-f", "bestaudio[ext=m4a]/bestaudio", "-x", "--audio-format", "m4a", "--embed-metadata", "--embed-thumbnail"]); }
        (_, false) => { c.args(["-f", "bestaudio[ext=m4a]/bestaudio[ext=mp3]/bestaudio"]); }
    }
    let tools = tools_dir();
    if tools.join(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" }).is_file() {
        c.arg("--ffmpeg-location").arg(&tools);
    }
    c.stdout(Stdio::piped()).stderr(Stdio::piped());
    hide(&mut c);
    let mut child = match c.spawn() {
        Ok(ch) => ch,
        Err(e) => return set_job(id, |j| { j.state = "failed".into(); j.error = e.to_string(); }),
    };
    set_job(id, |j| j.pid = child.id());
    let err_buf = std::sync::Arc::new(Mutex::new(String::new()));
    if let Some(se) = child.stderr.take() {
        let eb = err_buf.clone();
        std::thread::spawn(move || {
            for line in std::io::BufReader::new(se).lines().map_while(Result::ok) {
                if line.contains("ERROR") {
                    *eb.lock() = line.replace("ERROR: ", "");
                }
            }
        });
    }
    let mut files = vec![];
    if let Some(so) = child.stdout.take() {
        for line in std::io::BufReader::new(so).lines().map_while(Result::ok) {
            let l = line.trim();
            if l.starts_with("[download]") {
                if let Some(p) = l.split_whitespace().find(|w| w.ends_with('%')).and_then(|w| w.trim_end_matches('%').parse::<f64>().ok()) {
                    set_job(id, |j| j.pct = p);
                }
            } else if !l.is_empty() && !l.starts_with('[') && Path::new(l).is_file() {
                files.push(l.to_string());
                let f = l.to_string();
                set_job(id, |j| j.files.push(f));
            }
        }
    }
    let ok = child.wait().map(|s| s.success()).unwrap_or(false);
    let cancelled = yjobs().lock().iter().any(|j| j.id == id && j.state == "cancelled");
    if cancelled {
        for f in &files {
            let _ = std::fs::remove_file(f);
        }
        return;
    }
    if !ok || files.is_empty() {
        let e = err_buf.lock().clone();
        return set_job(id, |j| { j.state = "failed".into(); j.error = if e.is_empty() { "yt-dlp couldn't get that".into() } else { e }; });
    }
    // name the song the way you asked for it (the video's own title is often "… (Official Video)")
    let (artist, title, album) = tags;
    if files.len() == 1 && (!artist.is_empty() || !title.is_empty()) {
        let e = crate::tags::TagEdit {
            artist: Some(artist.to_string()).filter(|s| !s.is_empty()),
            title: Some(title.to_string()).filter(|s| !s.is_empty()),
            album: Some(album.to_string()).filter(|s| !s.is_empty()),
            ..Default::default()
        };
        let _ = crate::tags::write_tags(Path::new(&files[0]), &e, None);
    }
    set_job(id, |j| { j.state = "done".into(); j.pct = 100.0; });
}
pub(super) async fn y_jobs() -> Json<Value> {
    let mut l = yjobs().lock();
    l.retain(|j| j.state == "active" || now() < j.started + 6 * 3600);
    Json(json!({ "jobs": l.clone() }))
}
pub(super) async fn y_cancel(AxPath(id): AxPath<String>) -> Json<Value> {
    let pid = {
        let mut l = yjobs().lock();
        let Some(j) = l.iter_mut().find(|j| j.id == id) else { return Json(json!({ "ok": true })) };
        if j.state != "active" {
            l.retain(|j| j.id != id);
            return Json(json!({ "ok": true }));
        }
        j.state = "cancelled".into();
        j.pid
    };
    if pid != 0 {
        #[cfg(windows)]
        {
            let mut c = Command::new("taskkill");
            c.args(["/PID", &pid.to_string(), "/T", "/F"]);
            hide(&mut c);
            let _ = c.status();
        }
        #[cfg(not(windows))]
        {
            let _ = Command::new("kill").arg(pid.to_string()).status();
        }
    }
    Json(json!({ "ok": true }))
}

// ---------------------------------------------------------------- VPN check

/// A command's output, or nothing if it isn't there or takes too long.
fn run_quiet(exe: &str, args: &[&str]) -> Option<String> {
    let mut c = Command::new(exe);
    c.args(args).stdout(Stdio::piped()).stderr(Stdio::null()).stdin(Stdio::null());
    hide(&mut c);
    let mut child = c.spawn().ok()?;
    let t0 = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if t0.elapsed() > Duration::from_secs(4) => {
                let _ = child.kill();
                return None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(40)),
            Err(_) => return None,
        }
    }
    let mut s = String::new();
    child.stdout?.read_to_string(&mut s).ok()?;
    Some(s)
}
/// Network adapters that are up (name and description), lower-case.
fn adapters() -> Vec<String> {
    #[cfg(windows)]
    {
        run_quiet("powershell", &["-NoProfile", "-NonInteractive", "-Command", "Get-NetAdapter | Where-Object {$_.Status -eq 'Up'} | ForEach-Object { $_.Name + ' | ' + $_.InterfaceDescription }"]).map(|s| s.lines().map(|l| l.trim().to_lowercase()).filter(|l| !l.is_empty()).collect()).unwrap_or_default()
    }
    #[cfg(target_os = "linux")]
    {
        std::fs::read_dir("/sys/class/net")
            .map(|rd| {
                rd.flatten()
                    .filter(|e| std::fs::read_to_string(e.path().join("operstate")).map(|s| s.trim() != "down").unwrap_or(false))
                    .map(|e| e.file_name().to_string_lossy().to_lowercase())
                    .collect()
            })
            .unwrap_or_default()
    }
    #[cfg(target_os = "macos")]
    {
        run_quiet("scutil", &["--nc", "list"]).map(|s| s.lines().filter(|l| l.contains("(Connected)")).map(|l| l.to_lowercase()).collect()).unwrap_or_default()
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    {
        vec![]
    }
}
/// Each provider: its name, words its network adapter goes by, and its command-line tool's status.
const PROVIDERS: &[(&str, &str, &[&str], &[(&str, &[&str], &str)])] = &[
    ("mullvad", "Mullvad", &["mullvad", "wg-mullvad"], &[("mullvad", &["status"], "connected"), ("C:\\Program Files\\Mullvad VPN\\resources\\mullvad.exe", &["status"], "connected"), ("/Applications/Mullvad VPN.app/Contents/Resources/mullvad", &["status"], "connected")]),
    ("proton", "Proton VPN", &["protonvpn", "proton vpn", "proton0", "pvpn"], &[("protonvpn", &["status"], "connected"), ("protonvpn-cli", &["status"], "connected")]),
    ("nord", "NordVPN", &["nordlynx", "nordvpn", "nordtun"], &[("nordvpn", &["status"], "status: connected")]),
    ("pia", "Private Internet Access", &["private internet access", "pia ", "wgpia", "tunpia"], &[("piactl", &["get", "connectionstate"], "connected"), ("C:\\Program Files\\Private Internet Access\\piactl.exe", &["get", "connectionstate"], "connected")]),
    ("windscribe", "Windscribe", &["windscribe"], &[("windscribe-cli", &["status"], "connected"), ("windscribe", &["status"], "connected")]),
    ("express", "ExpressVPN", &["expressvpn", "lightway"], &[("expressvpn", &["status"], "connected to")]),
    ("surfshark", "Surfshark", &["surfshark"], &[]),
    ("ivpn", "IVPN", &["ivpn"], &[("ivpn", &["status"], "connected")]),
    ("warp", "Cloudflare WARP", &["cloudflarewarp", "cloudflare warp", "warp"], &[("warp-cli", &["status"], "connected")]),
    ("cyberghost", "CyberGhost", &["cyberghost"], &[]),
    ("airvpn", "AirVPN", &["eddie", "airvpn"], &[]),
    ("hideme", "hide.me", &["hide.me", "hideme"], &[]),
    ("tunnelbear", "TunnelBear", &["tunnelbear"], &[]),
    ("wireguard", "WireGuard", &["wireguard", "wg0", "wg1", "wintun"], &[]),
    ("openvpn", "OpenVPN", &["openvpn", "tap-windows", "tun0", "tap0", "ovpn"], &[]),
];
fn vpn_check(provider: &str) -> Value {
    if provider == "off" {
        return json!({ "connected": null, "provider": "off" });
    }
    let ads = adapters();
    let wanted: Vec<_> = PROVIDERS.iter().filter(|p| provider == "auto" || p.0 == provider).collect();
    // the provider's own tool knows best; then its network adapter
    for p in &wanted {
        for (exe, args, ok) in p.3.iter() {
            if exe.contains('\\') && !cfg!(windows) || exe.starts_with('/') && !Path::new(exe).exists() || exe.contains('\\') && !Path::new(exe).exists() {
                continue;
            }
            if let Some(out) = run_quiet(exe, args) {
                let low = out.to_lowercase();
                let up = low.contains(ok) && !low.contains("disconnected") && !low.contains("not connected");
                if up || provider != "auto" {
                    return json!({ "connected": up, "provider": p.0, "name": p.1, "how": "app" });
                }
            }
        }
        if let Some(a) = ads.iter().find(|a| p.2.iter().any(|k| a.contains(k))) {
            return json!({ "connected": true, "provider": p.0, "name": p.1, "how": "adapter", "adapter": a });
        }
    }
    // Mullvad can also be asked over the internet whether you're coming from one of its servers
    if provider == "mullvad" {
        if let Ok(mut r) = web().get("https://am.i.mullvad.net/json").call() {
            if let Ok(v) = r.body_mut().read_json::<Value>() {
                return json!({ "connected": v["mullvad_exit_ip"].as_bool().unwrap_or(false), "provider": "mullvad", "name": "Mullvad", "how": "web", "country": v["country"] });
            }
        }
    }
    let name = PROVIDERS.iter().find(|p| p.0 == provider).map(|p| p.1).unwrap_or("A VPN");
    json!({ "connected": false, "provider": provider, "name": name })
}
static VPN_AT: OnceLock<Mutex<(u64, String, Value)>> = OnceLock::new();
async fn vpn_get() -> Json<Value> {
    let cfg = conf().lock().vpn.clone();
    let slot = VPN_AT.get_or_init(|| Mutex::new((0, String::new(), Value::Null)));
    {
        let s = slot.lock();
        if now() < s.0 + 5 && s.1 == cfg.provider {
            return Json(json!({ "vpn": s.2, "cfg": cfg, "providers": PROVIDERS.iter().map(|p| json!({ "id": p.0, "name": p.1 })).collect::<Vec<_>>() }));
        }
    }
    let p = cfg.provider.clone();
    let v = tokio::task::spawn_blocking(move || vpn_check(&p)).await.unwrap_or(Value::Null);
    *slot.lock() = (now(), cfg.provider.clone(), v.clone());
    Json(json!({ "vpn": v, "cfg": cfg, "providers": PROVIDERS.iter().map(|p| json!({ "id": p.0, "name": p.1 })).collect::<Vec<_>>() }))
}

