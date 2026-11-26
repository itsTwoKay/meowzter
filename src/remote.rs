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
        .route("/r/art", get(r_art));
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
    let ok = ["toggle", "next", "prev", "seek", "vol", "play"].contains(&c["cmd"].as_str().unwrap_or(""));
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
const PAGE: &str = r##"<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#0d0d10"><title>Meowzter remote</title><style>
*{box-sizing:border-box;margin:0;border-radius:0}body{background:#0d0d10;color:#f2f2f5;font:16px/1.35 system-ui,-apple-system,Segoe UI,sans-serif;min-height:100vh;display:flex;flex-direction:column;padding:max(18px,env(safe-area-inset-top)) 18px 24px}
#art{width:100%;aspect-ratio:1;background:#1c1c22 center/cover no-repeat;border:1px solid #2a2a33}
h1{font-size:22px;margin-top:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}p{color:#a3a3ad;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#bar{height:28px;margin-top:16px;position:relative;cursor:pointer}#bar:before{content:"";position:absolute;left:0;right:0;top:13px;height:3px;background:#33333d}
#fill{position:absolute;left:0;top:13px;height:3px;background:#f2f2f5}.times{display:flex;justify-content:space-between;color:#8a8a95;font-size:13px;font-variant-numeric:tabular-nums}
.ctl{display:flex;justify-content:space-between;align-items:center;margin:22px 8px}button{background:none;border:0;color:inherit;padding:10px;font:inherit}
button svg{width:34px;height:34px;fill:currentColor}#pp svg{width:58px;height:58px}input[type=range]{width:100%;accent-color:#f2f2f5;margin-top:6px}
.off{color:#8a8a95;text-align:center;margin-top:40px}</style></head><body>
<div id="art"></div><h1 id="t">Nothing playing</h1><p id="a"></p>
<div id="bar"><div id="fill"></div></div><div class="times"><span id="c">0:00</span><span id="d">0:00</span></div>
<div class="ctl"><button id="prev" aria-label="Previous"><svg viewBox="0 0 24 24"><path d="M6 6h2v12H6zM9.5 12 18 6v12z"/></svg></button>
<button id="pp" aria-label="Play or pause"><svg viewBox="0 0 24 24" id="ppi"><path d="M8 5v14l11-7z"/></svg></button>
<button id="next" aria-label="Next"><svg viewBox="0 0 24 24"><path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg></button></div>
<input type="range" id="vol" min="0" max="100" aria-label="Volume"><p class="off" id="off" hidden>Meowzter isn't answering — is it open?</p>
<script>
const k=new URLSearchParams(location.search).get('k'),$=s=>document.getElementById(s);let st={},artKey='',dragging=false;
const fmt=s=>{s=Math.max(0,s|0);return (s/60|0)+':'+String(s%60).padStart(2,'0')};
const cmd=(cmd,v)=>fetch('/r/cmd?k='+k,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({cmd,v})}).then(()=>setTimeout(poll,350));
async function poll(){try{const r=await fetch('/r/state?k='+k);if(!r.ok)throw 0;st=await r.json();$('off').hidden=true;draw()}catch{$('off').hidden=false}}
function draw(){$('t').textContent=st.title||'Nothing playing';$('a').textContent=[st.artist,st.album].filter(Boolean).join(' — ');
const pos=(st.pos||0)+(st.playing&&st.at?(Date.now()-st.at)/1000:0);$('fill').style.width=(st.dur?Math.min(100,pos/st.dur*100):0)+'%';$('c').textContent=fmt(pos);$('d').textContent=fmt(st.dur||0);
$('ppi').innerHTML=st.playing?'<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>':'<path d="M8 5v14l11-7z"/>';if(!dragging&&st.vol!=null)$('vol').value=Math.round(st.vol*100);
const ak=(st.art||'')+'|'+(st.title||'');if(ak!==artKey){artKey=ak;$('art').style.backgroundImage=st.art?'url(/r/art?k='+k+'&t='+encodeURIComponent(ak)+')':''}}
$('pp').onclick=()=>{st.playing=!st.playing;draw();cmd('toggle')};$('next').onclick=()=>cmd('next');$('prev').onclick=()=>cmd('prev');
$('bar').onclick=e=>{if(!st.dur)return;const r=$('bar').getBoundingClientRect();cmd('seek',(e.clientX-r.left)/r.width*st.dur)};
$('vol').oninput=()=>{dragging=true;cmd('vol',$('vol').value/100)};$('vol').onchange=()=>{dragging=false};
poll();setInterval(poll,1000);setInterval(draw,250);
</script></body></html>"##;
