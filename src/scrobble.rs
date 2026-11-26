//! The play log and scrobbling. Every song played past half-way (or four minutes) is written to the
//! play log; a background thread sends the log on to Last.fm and ListenBrainz when they're connected,
//! in batches, and keeps whatever couldn't be sent for the next try — so plays made offline still
//! arrive. "Now playing" goes out as each song starts.

use super::imports::net;
use super::{bad, on};
use crate::db;
use anyhow::{anyhow, Result};
use axum::extract::Query;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use md5::{Digest, Md5};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::time::Duration;

const LFM: &str = "https://ws.audioscrobbler.com/2.0/";
const LB: &str = "https://api.listenbrainz.org/1";

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(20))).http_status_as_error(false).build().new_agent()
}
fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

// ---------------------------------------------------------------- Last.fm

/// The API key is the one Settings → Sharing & friends already keeps for reading Last.fm profiles.
fn lfm_key() -> String {
    std::fs::read(on().dir.join("lastfm.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v["key"].as_str().map(String::from)).unwrap_or_default()
}
fn lfm() -> Value {
    let v = db::kv_json("lastfm");
    if v.is_object() { v } else { json!({}) }
}
fn sign(params: &BTreeMap<String, String>, secret: &str) -> String {
    let mut s = String::new();
    for (k, v) in params {
        if k != "format" {
            s.push_str(k);
            s.push_str(v);
        }
    }
    s.push_str(secret);
    format!("{:x}", Md5::digest(s.as_bytes()))
}
fn lfm_call(method: &str, extra: &[(String, String)], session: bool) -> Result<Value> {
    let st = lfm();
    let key = lfm_key();
    let secret = st["secret"].as_str().unwrap_or_default().to_string();
    if key.is_empty() || secret.is_empty() {
        return Err(anyhow!("Last.fm needs its API key and shared secret"));
    }
    let mut p: BTreeMap<String, String> = extra.iter().cloned().collect();
    p.insert("method".into(), method.into());
    p.insert("api_key".into(), key);
    if session {
        p.insert("sk".into(), st["sk"].as_str().unwrap_or_default().into());
    }
    let sig = sign(&p, &secret);
    p.insert("api_sig".into(), sig);
    p.insert("format".into(), "json".into());
    let form: Vec<(&str, &str)> = p.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let mut r = agent().post(&net(LFM)).send_form(form)?;
    let v: Value = r.body_mut().read_json().unwrap_or(Value::Null);
    if let Some(e) = v["error"].as_i64() {
        if e == 9 {
            // the session was revoked on Last.fm's side
            let mut st = lfm();
            st["sk"] = json!("");
            db::kv_set_json("lastfm", &st);
        }
        return Err(anyhow!("Last.fm: {}", v["message"].as_str().unwrap_or("error")));
    }
    Ok(v)
}

// ---------------------------------------------------------------- ListenBrainz

fn lb() -> Value {
    let v = db::kv_json("listenbrainz");
    if v.is_object() { v } else { json!({}) }
}
fn lb_post(path: &str, body: &Value) -> Result<()> {
    let tok = lb()["token"].as_str().unwrap_or_default().to_string();
    if tok.is_empty() {
        return Err(anyhow!("ListenBrainz isn't connected"));
    }
    let r = agent().post(&net(&format!("{LB}{path}"))).header("Authorization", &format!("Token {tok}")).send_json(body)?;
    if r.status().as_u16() >= 300 {
        return Err(anyhow!("ListenBrainz answered {}", r.status().as_u16()));
    }
    Ok(())
}
fn lb_meta(p: &Value) -> Value {
    let mut m = json!({ "artist_name": p["artist"], "track_name": p["title"], "additional_info": { "media_player": "CD Shelf", "submission_client": "CD Shelf" } });
    if p["album"].as_str().is_some_and(|a| !a.is_empty()) {
        m["release_name"] = p["album"].clone();
    }
    if p["ms"].as_i64().unwrap_or(0) > 0 {
        m["additional_info"]["duration_ms"] = p["ms"].clone();
    }
    m
}

// ---------------------------------------------------------------- sending

fn send_pending() {
    // Last.fm: 50 at a time, nothing older than two weeks (it refuses those)
    let st = lfm();
    if st["sk"].as_str().is_some_and(|s| !s.is_empty()) {
        let since = (now() - 13 * 86400).max(st["since"].as_i64().unwrap_or(0));
        let batch = db::unsent("lfm", since, 50);
        if !batch.is_empty() {
            let mut p = vec![];
            for (i, (_, x)) in batch.iter().enumerate() {
                p.push((format!("artist[{i}]"), x["artist"].as_str().unwrap_or_default().to_string()));
                p.push((format!("track[{i}]"), x["title"].as_str().unwrap_or_default().to_string()));
                p.push((format!("timestamp[{i}]"), x["ts"].to_string()));
                if let Some(a) = x["album"].as_str().filter(|a| !a.is_empty()) {
                    p.push((format!("album[{i}]"), a.to_string()));
                }
                if let Some(a) = x["album_artist"].as_str().filter(|a| !a.is_empty()) {
                    p.push((format!("albumArtist[{i}]"), a.to_string()));
                }
                if let Some(ms) = x["ms"].as_i64().filter(|m| *m > 0) {
                    p.push((format!("duration[{i}]"), (ms / 1000).to_string()));
                }
            }
            if lfm_call("track.scrobble", &p, true).is_ok() {
                db::mark_sent("lfm", &batch.iter().map(|b| b.0).collect::<Vec<_>>());
            }
        }
    }
    let l = lb();
    if l["token"].as_str().is_some_and(|s| !s.is_empty()) {
        let batch = db::unsent("lb", l["since"].as_i64().unwrap_or(0), 500);
        if !batch.is_empty() {
            let payload: Vec<Value> = batch.iter().map(|(_, x)| json!({ "listened_at": x["ts"], "track_metadata": lb_meta(x) })).collect();
            let kind = if payload.len() == 1 { "single" } else { "import" };
            if lb_post("/submit-listens", &json!({ "listen_type": kind, "payload": payload })).is_ok() {
                db::mark_sent("lb", &batch.iter().map(|b| b.0).collect::<Vec<_>>());
            }
        }
    }
}
pub fn start() {
    std::thread::spawn(|| loop {
        send_pending();
        std::thread::sleep(Duration::from_secs(45));
    });
}

// ---------------------------------------------------------------- routes

async fn blocking<F: FnOnce() -> Result<Value> + Send + 'static>(f: F) -> Response {
    match tokio::task::spawn_blocking(f).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
fn s(v: &Value, k: &str) -> String {
    v[k].as_str().unwrap_or_default().chars().take(400).collect()
}
async fn log(Json(r): Json<Value>) -> Json<Value> {
    let p = db::Play {
        ts: r["ts"].as_i64().filter(|t| *t > 0).unwrap_or_else(now),
        track: s(&r, "track"),
        artist: s(&r, "artist"),
        title: s(&r, "title"),
        album: s(&r, "album"),
        album_artist: s(&r, "album_artist"),
        ms: r["ms"].as_i64().unwrap_or(0),
        listened: r["listened"].as_i64().unwrap_or(0),
        src: s(&r, "src"),
    };
    if !p.artist.is_empty() && !p.title.is_empty() {
        db::log_play(&p);
        std::thread::spawn(send_pending);
    }
    Json(json!({ "ok": true }))
}
async fn stats(Query(q): Query<HashMap<String, String>>) -> Json<Value> {
    let year = q.get("year").and_then(|y| y.parse().ok()).unwrap_or(0);
    let tz = q.get("tz").and_then(|y| y.parse().ok()).unwrap_or(0);
    Json(tokio::task::spawn_blocking(move || db::stats(year, tz)).await.unwrap_or(Value::Null))
}
async fn now_playing(Json(r): Json<Value>) -> Json<Value> {
    std::thread::spawn(move || {
        if lfm()["sk"].as_str().is_some_and(|s| !s.is_empty()) {
            let mut p = vec![("artist".to_string(), s(&r, "artist")), ("track".to_string(), s(&r, "title"))];
            if !s(&r, "album").is_empty() {
                p.push(("album".into(), s(&r, "album")));
            }
            if let Some(ms) = r["ms"].as_i64().filter(|m| *m > 0) {
                p.push(("duration".into(), (ms / 1000).to_string()));
            }
            let _ = lfm_call("track.updateNowPlaying", &p, true);
        }
        if lb()["token"].as_str().is_some_and(|s| !s.is_empty()) {
            let _ = lb_post("/submit-listens", &json!({ "listen_type": "playing_now", "payload": [{ "track_metadata": lb_meta(&r) }] }));
        }
    });
    Json(json!({ "ok": true }))
}
async fn status() -> Json<Value> {
    let (l, b) = (lfm(), lb());
    Json(json!({
        "lastfm": { "key": !lfm_key().is_empty(), "secret": l["secret"].as_str().is_some_and(|s| !s.is_empty()), "connected": l["sk"].as_str().is_some_and(|s| !s.is_empty()), "user": l["user"], "waiting": l["token"].as_str().is_some_and(|s| !s.is_empty()) },
        "listenbrainz": { "connected": b["token"].as_str().is_some_and(|s| !s.is_empty()), "user": b["user"] },
    }))
}
/// Step one: a token Last.fm will let the user approve in the browser.
async fn lfm_start(Json(r): Json<Value>) -> Response {
    blocking(move || {
        let mut st = lfm();
        let secret: String = r["secret"].as_str().unwrap_or_default().trim().chars().filter(|c| c.is_ascii_alphanumeric()).take(64).collect();
        if !secret.is_empty() {
            st["secret"] = json!(secret);
            db::kv_set_json("lastfm", &st);
        }
        let v = lfm_call("auth.getToken", &[], false)?;
        let tok = v["token"].as_str().ok_or_else(|| anyhow!("Last.fm gave no token"))?.to_string();
        let mut st = lfm();
        st["token"] = json!(tok);
        db::kv_set_json("lastfm", &st);
        Ok(json!({ "url": format!("https://www.last.fm/api/auth/?api_key={}&token={tok}", lfm_key()) }))
    })
    .await
}
/// Step two, after the user said yes on Last.fm: the session that scrobbles.
async fn lfm_finish() -> Response {
    blocking(|| {
        let tok = lfm()["token"].as_str().unwrap_or_default().to_string();
        if tok.is_empty() {
            return Err(anyhow!("Start connecting first"));
        }
        let v = lfm_call("auth.getSession", &[("token".into(), tok)], false)?;
        let mut st = lfm();
        st["sk"] = v["session"]["key"].clone();
        st["user"] = v["session"]["name"].clone();
        st["token"] = json!("");
        st["since"] = json!(now() - 3600);
        db::kv_set_json("lastfm", &st);
        Ok(json!({ "user": st["user"] }))
    })
    .await
}
async fn lfm_off() -> Json<Value> {
    let mut st = lfm();
    st["sk"] = json!("");
    st["user"] = json!("");
    st["token"] = json!("");
    db::kv_set_json("lastfm", &st);
    Json(json!({ "ok": true }))
}
async fn lb_connect(Json(r): Json<Value>) -> Response {
    blocking(move || {
        let tok: String = r["token"].as_str().unwrap_or_default().trim().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(80).collect();
        if tok.is_empty() {
            db::kv_set_json("listenbrainz", &json!({}));
            return Ok(json!({ "ok": true }));
        }
        let mut resp = agent().get(&net(&format!("{LB}/validate-token"))).header("Authorization", &format!("Token {tok}")).call()?;
        let v: Value = resp.body_mut().read_json().unwrap_or(Value::Null);
        if v["valid"] != json!(true) {
            return Err(anyhow!("ListenBrainz doesn't know that token"));
        }
        db::kv_set_json("listenbrainz", &json!({ "token": tok, "user": v["user_name"], "since": now() - 3600 }));
        Ok(json!({ "user": v["user_name"] }))
    })
    .await
}

pub fn routes<S: Clone + Send + Sync + 'static>() -> Router<S> {
    Router::new()
        .route("/api/plays/log", post(log))
        .route("/api/plays/stats", get(stats))
        .route("/api/scrobble", get(status))
        .route("/api/scrobble/now", post(now_playing))
        .route("/api/scrobble/lastfm/start", post(lfm_start))
        .route("/api/scrobble/lastfm/finish", post(lfm_finish))
        .route("/api/scrobble/lastfm/off", post(lfm_off))
        .route("/api/scrobble/listenbrainz", post(lb_connect))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn signature() {
        let mut p = BTreeMap::new();
        p.insert("method".to_string(), "auth.getToken".to_string());
        p.insert("api_key".to_string(), "k".to_string());
        p.insert("format".to_string(), "json".to_string());
        // md5("api_keykmethodauth.getTokens")
        assert_eq!(sign(&p, "s"), format!("{:x}", Md5::digest(b"api_keykmethodauth.getTokens")));
    }
}
