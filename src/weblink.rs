//! (v36) Meowzter in a browser, signed in on the website, playing from this computer.
//!
//! The website (the Hub) only introduces the two: the browser sends a WebRTC offer through it, this
//! copy answers, and from then on the browser and this computer talk directly (a data channel) —
//! the songs, covers and library never pass through the server. On networks that won't allow a
//! direct line, the browser falls back to small requests passed through the Hub (`tunnel`).
//!
//! Over the channel, the browser asks for `/api/...` exactly as the app's own page does, and this
//! answers from the same routes (the app's router, called in-process):
//!   browser → `{"t":"req","id":7,"m":"GET","u":"/api/library","h":{"range":"bytes=0-"},"b":"<base64>"}`
//!   here    → `{"t":"head","id":7,"s":200,"h":{...}}`, then binary pieces (4-byte id + data),
//!             then `{"t":"end","id":7}` (or `{"t":"err","id":7,"e":"…"}`)
//!   browser → `{"t":"cancel","id":7}` stops one (a song skipped mid-way).
use anyhow::{anyhow, Result};
use axum::body::Body;
use axum::Router;
use base64::Engine;
use futures_util::StreamExt;
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tower::ServiceExt;
use webrtc::data_channel::{DataChannel, DataChannelEvent};
use webrtc::peer_connection::{
    PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCConfigurationBuilder, RTCIceGatheringState, RTCIceServer, RTCPeerConnectionState, RTCSessionDescription,
};
use webrtc::runtime::{channel, default_runtime, Runtime, Sender};

static ROUTER: OnceLock<Router> = OnceLock::new();
/// Open connections, so they live as long as the browser stays (and go when it does).
static CONNS: OnceLock<Mutex<HashMap<u64, Arc<dyn PeerConnection>>>> = OnceLock::new();
fn conns() -> &'static Mutex<HashMap<u64, Arc<dyn PeerConnection>>> {
    CONNS.get_or_init(Default::default)
}

/// The connections that got through (the others are let go after a while).
static LIVE: OnceLock<Mutex<std::collections::HashSet<u64>>> = OnceLock::new();
fn live() -> &'static Mutex<std::collections::HashSet<u64>> {
    LIVE.get_or_init(Default::default)
}

pub fn set_router(r: Router) {
    let _ = ROUTER.set(r);
}

/// What a browser may ask for: the app's API, minus what would change which account or server this
/// copy belongs to.
fn allowed(path: &str) -> bool {
    path.starts_with("/api/") && !path.starts_with("/api/hub/login") && !path.starts_with("/api/hub/logout") && !path.starts_with("/api/hub/link") && !path.starts_with("/api/hubsetup/")
}

/// Asks the app's own routes, here in the process.
async fn ask(m: &str, u: &str, hdrs: &Value, body: Vec<u8>) -> Result<axum::response::Response> {
    let router = ROUTER.get().ok_or_else(|| anyhow!("Not ready"))?.clone();
    if !allowed(u.split('?').next().unwrap_or("")) {
        return Err(anyhow!("Not allowed from a browser"));
    }
    let mut req = axum::http::Request::builder().method(m).uri(u).header("host", "127.0.0.1").header("x-meowzter-web", "1");
    if let Some(h) = hdrs.as_object() {
        for (k, v) in h {
            if let Some(v) = v.as_str() {
                if matches!(k.to_ascii_lowercase().as_str(), "range" | "content-type" | "accept" | "if-none-match" | "x-name") {
                    req = req.header(k.as_str(), v);
                }
            }
        }
    }
    let req = req.body(Body::from(body)).map_err(|e| anyhow!("{e}"))?;
    router.oneshot(req).await.map_err(|e| anyhow!("{e}"))
}

fn head_of(r: &axum::response::Response) -> Value {
    let mut h = serde_json::Map::new();
    for k in ["content-type", "content-length", "content-range", "accept-ranges", "cache-control", "etag", "x-name", "content-disposition"] {
        if let Some(v) = r.headers().get(k).and_then(|v| v.to_str().ok()) {
            h.insert(k.into(), json!(v));
        }
    }
    Value::Object(h)
}

/// One request from the browser, answered piece by piece over the channel.
async fn serve(dc: Arc<dyn DataChannel>, m: Value) {
    let id = m["id"].as_u64().unwrap_or(0) as u32;
    let body = m["b"].as_str().and_then(|b| base64::engine::general_purpose::STANDARD.decode(b).ok()).unwrap_or_default();
    let res = ask(m["m"].as_str().unwrap_or("GET"), m["u"].as_str().unwrap_or(""), &m["h"], body).await;
    let r = match res {
        Ok(r) => r,
        Err(e) => {
            let _ = dc.send_text(&json!({ "t": "err", "id": id, "e": e.to_string() }).to_string()).await;
            return;
        }
    };
    if dc.send_text(&json!({ "t": "head", "id": id, "s": r.status().as_u16(), "h": head_of(&r) }).to_string()).await.is_err() {
        return;
    }
    let mut stream = r.into_body().into_data_stream();
    while let Some(chunk) = stream.next().await {
        let Ok(chunk) = chunk else { break };
        for piece in chunk.chunks(60 * 1024) {
            let mut b = bytes::BytesMut::with_capacity(piece.len() + 4);
            b.extend_from_slice(&id.to_be_bytes());
            b.extend_from_slice(piece);
            if dc.send(b).await.is_err() {
                return;
            }
        }
    }
    let _ = dc.send_text(&json!({ "t": "end", "id": id }).to_string()).await;
}

struct Conn {
    rt: Arc<dyn Runtime>,
    key: u64,
    gathered: Sender<()>,
}
#[async_trait::async_trait]
impl PeerConnectionEventHandler for Conn {
    async fn on_ice_gathering_state_change(&self, s: RTCIceGatheringState) {
        if s == RTCIceGatheringState::Complete {
            let _ = self.gathered.try_send(());
        }
    }
    async fn on_connection_state_change(&self, s: RTCPeerConnectionState) {
        if s == RTCPeerConnectionState::Connected {
            live().lock().insert(self.key);
        }
        if matches!(s, RTCPeerConnectionState::Failed | RTCPeerConnectionState::Closed | RTCPeerConnectionState::Disconnected) {
            live().lock().remove(&self.key);
            if let Some(pc) = conns().lock().remove(&self.key) {
                let _ = tokio::spawn(async move { pc.close().await });
            }
        }
    }
    async fn on_data_channel(&self, dc: Arc<dyn DataChannel>) {
        self.rt.spawn(Box::pin(async move {
            let jobs: Arc<Mutex<HashMap<u64, tokio::task::AbortHandle>>> = Default::default();
            while let Some(ev) = dc.poll().await {
                match ev {
                    DataChannelEvent::OnMessage(msg) => {
                        let Ok(m) = serde_json::from_slice::<Value>(&msg.data) else { continue };
                        let id = m["id"].as_u64().unwrap_or(0);
                        match m["t"].as_str() {
                            Some("req") => {
                                let (dc2, jobs2) = (dc.clone(), jobs.clone());
                                let task = tokio::spawn(async move {
                                    serve(dc2, m).await;
                                    jobs2.lock().remove(&id);
                                });
                                jobs.lock().insert(id, task.abort_handle());
                            }
                            Some("cancel") => {
                                if let Some(j) = jobs.lock().remove(&id) {
                                    j.abort();
                                }
                            }
                            Some("ping") => {
                                let _ = dc.send_text(&json!({ "t": "pong", "id": id }).to_string()).await;
                            }
                            _ => {}
                        }
                    }
                    DataChannelEvent::OnClose => break,
                    _ => {}
                }
            }
            for (_, j) in jobs.lock().drain() {
                j.abort();
            }
        }));
    }
}

/// A browser's offer, passed on by the Hub: the answer to send back.
pub async fn answer(offer: Value) -> Result<Value> {
    let offer: RTCSessionDescription = serde_json::from_value(offer).map_err(|e| anyhow!("Bad offer: {e}"))?;
    let rt = default_runtime().ok_or_else(|| anyhow!("No runtime"))?;
    let (tx, mut rx) = channel::<()>(1);
    let key = {
        let mut b = [0u8; 8];
        let _ = getrandom::getrandom(&mut b);
        u64::from_le_bytes(b)
    };
    let stun = |u: &str| RTCIceServer { urls: vec![u.to_string()], ..Default::default() };
    let cfg = RTCConfigurationBuilder::new().with_ice_servers(vec![stun("stun:stun.l.google.com:19302"), stun("stun:stun.cloudflare.com:3478")]).build();
    let pc = PeerConnectionBuilder::new()
        .with_configuration(cfg)
        .with_handler(Arc::new(Conn { rt: rt.clone(), key, gathered: tx }))
        .with_runtime(rt)
        .with_udp_addrs(vec!["0.0.0.0:0".to_string()])
        .with_data_channel_send_buffer_limit(2 << 20)
        .build()
        .await
        .map_err(|e| anyhow!("{e}"))?;
    let pc: Arc<dyn PeerConnection> = Arc::new(pc);
    pc.set_remote_description(offer).await.map_err(|e| anyhow!("{e}"))?;
    let ans = pc.create_answer(None).await.map_err(|e| anyhow!("{e}"))?;
    pc.set_local_description(ans).await.map_err(|e| anyhow!("{e}"))?;
    // every address it can be reached at goes in the answer (no trickling: one round trip)
    let _ = tokio::time::timeout(Duration::from_secs(4), rx.recv()).await;
    let d = pc.local_description().await.ok_or_else(|| anyhow!("No answer"))?;
    {
        let mut c = conns().lock();
        // a browser that never connected doesn't hold a connection for ever
        if c.len() > 16 {
            if let Some(k) = c.keys().next().copied() {
                c.remove(&k);
            }
        }
        c.insert(key, pc.clone());
    }
    let pc2 = pc.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(30)).await;
        if !live().lock().contains(&key) {
            if conns().lock().remove(&key).is_some() {
                let _ = pc2.close().await;
            }
        }
    });
    serde_json::to_value(&d).map_err(|e| anyhow!("{e}"))
}

/// The fallback: one request passed through the Hub, answered whole (a song comes in pieces the
/// browser asks for one by one, each well under the Hub's limit).
pub async fn tunnel(req: Value) -> Value {
    let body = req["b"].as_str().and_then(|b| base64::engine::general_purpose::STANDARD.decode(b).ok()).unwrap_or_default();
    match ask(req["m"].as_str().unwrap_or("GET"), req["u"].as_str().unwrap_or(""), &req["h"], body).await {
        Ok(r) => {
            let (s, h) = (r.status().as_u16(), head_of(&r));
            // a big answer (a large library) comes in pages of 4 MB: `off` says where this one starts
            match axum::body::to_bytes(r.into_body(), 256 * 1024 * 1024).await {
                Ok(b) => {
                    const PAGE: usize = 4 * 1024 * 1024;
                    let off = (req["off"].as_u64().unwrap_or(0) as usize).min(b.len());
                    let end = (off + PAGE).min(b.len());
                    json!({ "s": s, "h": h, "b": base64::engine::general_purpose::STANDARD.encode(&b[off..end]), "total": b.len(), "off": off })
                }
                Err(_) => json!({ "s": 413, "h": {}, "b": "" }),
            }
        }
        Err(e) => json!({ "s": 403, "h": {}, "b": "", "e": e.to_string() }),
    }
}
