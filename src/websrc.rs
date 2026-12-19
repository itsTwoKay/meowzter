//! Songs from the open web, to play straight away: YouTube Music (asked for a song's audio the way
//! its own apps ask, so it starts almost at once), SoundCloud and Bandcamp. Also: their search, the
//! radio YouTube Music makes from a song, your SoundCloud likes and sets, your YouTube liked songs and
//! playlists (through your browser's sign-in), and the tools (yt-dlp, ffmpeg) fetched once in the
//! background.
//!
//! A song being played is fetched into a cache (not your library) as fast as the service sends it,
//! and played from there while it's still arriving; the next one is fetched ahead.

use super::fetchers::{has_ffmpeg, hide, save_dir, tools_dir, ytdl_exe};
use super::imports::{self, between, find_all, get_json, get_text, html_unescape, net, post_json, runs_text, track, yt_item, ytm_client, UA};
use super::{json, now, on, pct, web_long, Value};
use anyhow::{anyhow, Result};
use axum::{
    extract::Query,
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use parking_lot::Mutex;
use serde::Deserialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::Duration;

pub fn routes<S: Clone + Send + Sync + 'static>() -> Router<S> {
    Router::new()
        .route("/api/web/search", get(search))
        .route("/api/web/play", post(play))
        .route("/api/web/find", post(find_ahead))
        .route("/api/web/suggest", get(suggest))
        .route("/api/web/profile", get(profile))
        .route("/api/web/stream", get(stream))
        .route("/api/web/keep", post(keep))
        .route("/api/web/keep/commit", post(keep_commit))
        .route("/api/web/albums", get(album_list).post(album_start))
        .route("/api/web/albums/{id}", axum::routing::delete(album_cancel))
        .route("/api/web/albums/{id}/keep", post(album_keep))
        .route("/api/web/sc/sync", post(sc_sync))
        .route("/api/web/yt/sync", post(yt_sync))
        .route("/api/web/status", get(status))
        .route("/api/web/tools", post(tools_now))
        .route("/api/tools", get(tools_list))
        .route("/api/tools/update", post(tools_update))
        .route("/api/tools/settings", post(tools_settings))
        .route("/api/tools/youtube", post(yt_conf_now))
        .route("/api/tools/test", post(tools_test))
}

fn bad(code: StatusCode, msg: impl ToString) -> Response {
    (code, Json(json!({ "error": msg.to_string() }))).into_response()
}
fn norm(s: &str) -> String {
    s.to_lowercase().chars().filter(|c| c.is_alphanumeric() || c.is_whitespace()).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ")
}
/// "Song (Remastered 2011) - Live" → "song"
fn core(s: &str) -> String {
    let mut t = s.to_string();
    for (a, b) in [('(', ')'), ('[', ']')] {
        while let (Some(i), Some(j)) = (t.find(a), t.find(b)) {
            if j <= i {
                break;
            }
            t.replace_range(i..=j, " ");
        }
    }
    let t = t.split(" - ").next().unwrap_or(&t).to_string();
    norm(&t)
}

// ---------------------------------------------------------------- YouTube Music

pub(crate) fn ytm_post(endpoint: &str, body: Value) -> Result<Value> {
    let (ver, visitor) = ytm_client();
    let mut b = body;
    b["context"] = json!({ "client": { "clientName": "WEB_REMIX", "clientVersion": ver, "hl": "en", "gl": "US" }, "user": {} });
    let mut hdr = vec![("Origin", "https://music.youtube.com"), ("Referer", "https://music.youtube.com/"), ("X-Origin", "https://music.youtube.com")];
    if !visitor.is_empty() {
        hdr.push(("X-Goog-Visitor-Id", visitor.as_str()));
    }
    post_json(&format!("https://music.youtube.com/youtubei/v1/{endpoint}?alt=json&prettyPrint=false"), &b, &hdr)
}
/// Songs on YouTube Music for these words (its "Songs" filter: official audio, with the album).
pub fn ytm_search(q: &str, videos: bool) -> Result<Vec<Value>> {
    // the filter's own code, as music.youtube.com sends it: songs / videos
    let params = if videos { "EgWKAQIQAWoKEAkQChAFEAMQBA==" } else { "EgWKAQIIAWoKEAkQBRAKEAMQBA==" };
    let v = ytm_post("search", json!({ "query": q, "params": params }))?;
    let mut rows = vec![];
    find_all(&v, "musicResponsiveListItemRenderer", &mut rows);
    Ok(rows.iter().filter_map(|r| yt_item(r, "")).filter(|t| t["url"].as_str().is_some_and(|u| u.contains("v="))).map(|mut t| {
        let id = t["url"].as_str().unwrap_or_default().split("v=").nth(1).unwrap_or_default().to_string();
        t["src"] = json!("ytm");
        t["id"] = json!(id);
        t
    }).collect())
}
/// What YouTube Music suggests as you type: finished searches, and the artists, songs and albums they
/// most likely mean.
pub fn ytm_suggest(q: &str) -> Result<Value> {
    imports::cached(&format!("sugg:{}", norm(q)), || {
        let v = ytm_post("music/get_search_suggestions", json!({ "input": q }))?;
        let mut texts = vec![];
        let mut sr = vec![];
        find_all(&v, "searchSuggestionRenderer", &mut sr);
        for x in sr {
            let t = runs_text(&x["suggestion"]);
            if !t.is_empty() {
                texts.push(json!(t));
            }
        }
        let mut rows = vec![];
        find_all(&v, "musicResponsiveListItemRenderer", &mut rows);
        let mut items = vec![];
        for r in rows {
            let col = |i: usize| runs_text(&r["flexColumns"][i]["musicResponsiveListItemFlexColumnRenderer"]["text"]);
            let title = col(0);
            if title.is_empty() {
                continue;
            }
            let sub = col(1);
            let parts: Vec<&str> = sub.split(" • ").map(|x| x.trim()).collect();
            let kind = parts.first().map(|x| x.to_lowercase()).unwrap_or_default();
            let kind = match kind.as_str() {
                "artist" | "profile" => "artist",
                "song" => "song",
                "video" => "video",
                "album" | "single" | "ep" => "album",
                "playlist" => "playlist",
                _ => "other",
            };
            let thumbs = r["thumbnail"]["musicThumbnailRenderer"]["thumbnail"]["thumbnails"].as_array().cloned().unwrap_or_default();
            let thumb = thumbs.last().and_then(|t| t["url"].as_str()).unwrap_or("");
            let browse = r["navigationEndpoint"]["browseEndpoint"]["browseId"].as_str().unwrap_or("");
            let mut vid = String::new();
            let mut ws = vec![];
            find_all(r, "watchEndpoint", &mut ws);
            if let Some(w) = ws.first() {
                vid = w["videoId"].as_str().unwrap_or("").to_string();
            }
            let artist = if kind == "artist" { title.clone() } else { parts.get(1).map(|x| x.to_string()).unwrap_or_default() };
            items.push(json!({ "kind": kind, "title": title, "artist": artist, "sub": sub, "thumb": thumb, "browse": browse, "id": vid, "src": if vid.is_empty() { "" } else { "ytm" } }));
        }
        Ok(json!({ "texts": texts, "items": items }))
    })
}
#[derive(Deserialize)]
struct SuggestQ {
    q: String,
}
async fn suggest(Query(q): Query<SuggestQ>) -> Response {
    let r = tokio::task::spawn_blocking(move || ytm_suggest(q.q.trim())).await;
    match r {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
#[derive(Deserialize)]
struct ProfileQ {
    src: String,
    #[serde(default)]
    name: String,
    /// a page of theirs (a SoundCloud song's link leads to who posted it)
    #[serde(default)]
    url: String,
}
/// An artist as a streaming service has them: their picture, followers, songs and records there.
async fn profile(Query(q): Query<ProfileQ>) -> Response {
    let r = tokio::task::spawn_blocking(move || -> Result<Value> {
        match q.src.as_str() {
            "sc" => sc_profile(&q.name, &q.url),
            "ytm" => {
                let mut v = ytm_artist(&q.name)?;
                v["src"] = json!("ytm");
                v["name"] = json!(q.name);
                Ok(v)
            }
            _ => Err(anyhow!("No such place")),
        }
    })
    .await;
    match r {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
/// Someone on SoundCloud: from a link to them (or to a song they posted), or the account that best
/// matches a name (the one with the most followers).
pub fn sc_profile(name: &str, url: &str) -> Result<Value> {
    let key = format!("scprof:{}|{}", norm(name), url);
    imports::cached(&key, || {
        let user = if url.contains("soundcloud.com/") {
            let path = url.split("soundcloud.com/").nth(1).unwrap_or("");
            let who = path.split(['/', '?', '#']).next().unwrap_or("");
            sc_api(&format!("resolve?url={}", pct(&format!("https://soundcloud.com/{who}"))))?
        } else {
            let v = sc_api(&format!("search/users?q={}&limit=10", pct(name)))?;
            let list = v["collection"].as_array().cloned().unwrap_or_default();
            let want = norm(name);
            let same = |u: &Value| norm(u["username"].as_str().unwrap_or("")) == want || norm(u["full_name"].as_str().unwrap_or("")) == want || norm(u["permalink"].as_str().unwrap_or("")) == want.replace(' ', "");
            list.iter().filter(|u| same(u)).max_by_key(|u| u["followers_count"].as_u64().unwrap_or(0)).or(list.first()).cloned().ok_or_else(|| anyhow!("Not on SoundCloud"))?
        };
        let uid = user["id"].as_u64().ok_or_else(|| anyhow!("Not on SoundCloud"))?;
        let list = |path: &str| -> Vec<Value> { sc_api(path).ok().and_then(|v| v["collection"].as_array().cloned()).unwrap_or_default() };
        let mut top: Vec<Value> = list(&format!("users/{uid}/toptracks?limit=20")).iter().filter_map(sc_track).collect();
        let tracks: Vec<Value> = list(&format!("users/{uid}/tracks?limit=50")).iter().filter_map(sc_track).collect();
        if top.is_empty() {
            top = tracks.iter().take(10).cloned().collect();
        }
        let set = |p: &Value, kind: &str| {
            let art = p["artwork_url"].as_str().or_else(|| p["tracks"][0]["artwork_url"].as_str()).unwrap_or("").replace("-large.", "-t300x300.");
            let date = p["release_date"].as_str().or_else(|| p["published_at"].as_str()).or_else(|| p["created_at"].as_str()).unwrap_or("");
            let typ = match p["set_type"].as_str().unwrap_or(kind) {
                "ep" => "ep",
                "single" => "single",
                "compilation" => "compile",
                "album" => "album",
                _ => kind,
            };
            json!({ "title": p["title"], "cover": art, "url": p["permalink_url"], "count": p["track_count"], "year": date.get(..4).unwrap_or(""), "date": date, "type": typ })
        };
        let albums: Vec<Value> = list(&format!("users/{uid}/albums?limit=50")).iter().map(|p| set(p, "album")).collect();
        let playlists: Vec<Value> = list(&format!("users/{uid}/playlists_without_albums?limit=50")).iter().map(|p| set(p, "playlist")).collect();
        Ok(json!({
            "src": "sc",
            "name": user["username"], "full": user["full_name"], "url": user["permalink_url"],
            "picture": user["avatar_url"].as_str().unwrap_or("").replace("-large.", "-t500x500."),
            "followers": user["followers_count"], "about": user["description"], "city": user["city"],
            "top": top, "tracks": tracks, "albums": albums, "playlists": playlists,
        }))
    })
}
/// (v33) What makes a version a version: the words in a title's brackets or after " - " that aren't
/// only about the copy ("Salsa Version" → salsa, "Versión Acústica" → acustica, "Live" → live;
/// "Remastered 2011", "feat. X", "Explicit" → nothing).
fn version_words(s: &str) -> std::collections::BTreeSet<String> {
    const COPY: &[&str] = &["remaster", "remastered", "digital", "digitally", "explicit", "clean", "mono", "stereo", "bonus", "track", "deluxe", "edition", "album", "version", "versión", "original", "feat", "ft", "with", "featuring", "from", "the", "a", "de", "la", "el", "del", "official", "audio", "video", "lyric", "lyrics", "hd", "hq", "single", "mix" /* "mix" alone; remix stays */];
    let mut parts: Vec<String> = vec![];
    let mut t = s.to_string();
    for (a, b) in [('(', ')'), ('[', ']')] {
        while let (Some(i), Some(j)) = (t.find(a), t.find(b)) {
            if j <= i {
                break;
            }
            parts.push(t[i + a.len_utf8()..j].to_string());
            t.replace_range(i..=j, " ");
        }
    }
    if let Some((_, tail)) = t.split_once(" - ") {
        parts.push(tail.to_string());
    }
    let mut out = std::collections::BTreeSet::new();
    for p in parts {
        let n = norm(&p);
        if n.starts_with("feat ") || n.starts_with("ft ") || n.starts_with("with ") || n.starts_with("featuring ") {
            continue;
        }
        for w in n.split(' ').filter(|w| !w.is_empty()) {
            if !COPY.contains(&w) && !w.chars().all(|c| c.is_ascii_digit()) {
                out.insert(w.to_string());
            }
        }
    }
    out
}

/// The one that is this song: same title and artist, about the same length — and the same version.
fn best(items: &[Value], artist: &str, title: &str, ms: u64) -> Option<Value> {
    let (wa, wt) = (norm(artist), core(title));
    let first_artist = wa.split([',', '&']).next().unwrap_or(&wa).trim().to_string();
    let score = |t: &Value| -> i64 {
        let ht = core(t["title"].as_str().unwrap_or_default());
        let ha = norm(t["artist"].as_str().unwrap_or_default());
        let mut s = 0i64;
        if ht == wt {
            s += 60;
        } else if ht.contains(&wt) || wt.contains(&ht) {
            s += 30;
        } else if !wt.is_empty() && wt.split(' ').filter(|w| ht.contains(w)).count() * 2 >= wt.split(' ').count() {
            s += 10;
        } else {
            s -= 40;
        }
        if !first_artist.is_empty() && (ha.contains(&first_artist) || first_artist.contains(&ha)) {
            s += 40;
        } else if !wa.is_empty() {
            s -= 25;
        }
        let hm = t["ms"].as_u64().unwrap_or(0);
        if ms > 0 && hm > 0 {
            let d = (ms as i64 - hm as i64).abs() / 1000;
            s += if d <= 3 { 15 } else if d <= 10 { 5 } else if d > 40 { -30 } else { -5 };
        }
        // (v33) the version asked for (salsa, acoustic, a remix…), and not another one
        let want_v = version_words(title);
        let mut have_v = version_words(t["title"].as_str().unwrap_or_default());
        have_v.extend(version_words(t["album"].as_str().unwrap_or_default()));
        if !want_v.is_empty() {
            let hits = want_v.iter().filter(|w| have_v.contains(*w) || norm(t["title"].as_str().unwrap_or_default()).split(' ').any(|x| x == w.as_str())).count();
            s += if hits == want_v.len() { 40 } else { -50 };
        } else if have_v.iter().any(|w| !["live", "en", "vivo"].contains(&w.as_str())) {
            s -= 30; // you asked for the plain one
        }
        // a karaoke / cover / sped-up version isn't the song
        let ltitle = t["title"].as_str().unwrap_or_default().to_lowercase();
        // nor is a live recording, unless a live one was asked for
        let lalbum = t["album"].as_str().unwrap_or_default().to_lowercase();
        if (is_live(&ltitle) || is_live(&lalbum)) && !is_live(&title.to_lowercase()) {
            s -= 45;
        }
        for bad in ["karaoke", "instrumental", "sped up", "slowed", "8d audio", "cover", "nightcore", "reverb"] {
            if ltitle.contains(bad) && !title.to_lowercase().contains(bad) {
                s -= 35;
            }
        }
        s
    };
    items.iter().map(|t| (score(t), t)).filter(|(s, _)| *s > 20).max_by_key(|(s, _)| *s).map(|(_, t)| t.clone())
}
pub fn ytm_find(artist: &str, title: &str, ms: u64) -> Result<Value> {
    let key = format!("2|{}|{}", norm(artist), norm(title)); // (v33 "2|": the versions are told apart now)
    // which YouTube Music song a title is: remembered on disk for a month, so a song you've played
    // (or that was looked up ahead while its playlist was open) starts without a search
    if let Some(v) = finds().lock().map.get(&key).filter(|(at, _)| now() < at + 30 * 86_400).map(|(_, v)| v.clone()) {
        return Ok(v);
    }
    let v = imports::cached(&format!("ytfind2:{key}"), || {
        let q = format!("{} {}", artist.split([',', '&']).next().unwrap_or(artist).trim(), title);
        let songs = ytm_search(&q, false).unwrap_or_default();
        if let Some(b) = best(&songs, artist, title, ms) {
            return Ok(b);
        }
        let vids = ytm_search(&q, true)?;
        best(&vids, artist, title, ms).ok_or_else(|| anyhow!("Not on YouTube Music"))
    })?;
    let mut f = finds().lock();
    f.map.insert(key, (now(), v.clone()));
    f.dirty = true;
    Ok(v)
}
#[derive(Default)]
struct Finds {
    map: HashMap<String, (u64, Value)>,
    dirty: bool,
}
static FINDS: OnceLock<Mutex<Finds>> = OnceLock::new();
fn finds() -> &'static Mutex<Finds> {
    FINDS.get_or_init(|| {
        let path = on().dir.join("webfinds.json");
        let map: HashMap<String, (u64, Value)> = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        // written out a few seconds after something new is found
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_secs(5));
            let snap = {
                let mut f = finds().lock();
                if !f.dirty {
                    continue;
                }
                f.dirty = false;
                let t = now();
                f.map.retain(|_, (at, _)| t < *at + 30 * 86_400);
                serde_json::to_vec(&f.map).unwrap_or_default()
            };
            let tmp = path.with_extension("tmp");
            if std::fs::write(&tmp, snap).is_ok() {
                let _ = std::fs::rename(&tmp, &path);
            }
        });
        Mutex::new(Finds { map, dirty: false })
    })
}
#[derive(Deserialize)]
struct FindItem {
    #[serde(default)]
    artist: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    ms: u64,
}
/// Look songs up ahead (the rows of a playlist you just opened), two at a time in the background, so
/// clicking one only has to ask for its audio. Answers at once.
async fn find_ahead(Json(items): Json<Vec<FindItem>>) -> Response {
    static Q: OnceLock<Mutex<(std::collections::VecDeque<FindItem>, usize)>> = OnceLock::new();
    let q = Q.get_or_init(Default::default);
    let mut g = q.lock();
    for it in items.into_iter().take(60) {
        let k = format!("{}|{}", norm(&it.artist), norm(&it.title));
        if it.title.is_empty() || finds().lock().map.contains_key(&k) {
            continue;
        }
        g.0.push_back(it);
    }
    while g.0.len() > 120 {
        g.0.pop_front();
    }
    while g.1 < 2 && !g.0.is_empty() {
        g.1 += 1;
        std::thread::spawn(move || loop {
            let next = {
                let mut g = q.lock();
                let n = g.0.pop_front();
                if n.is_none() {
                    g.1 -= 1;
                }
                n
            };
            let Some(it) = next else { break };
            let _ = ytm_find(&it.artist, &it.title, it.ms);
            std::thread::sleep(Duration::from_millis(150));
        });
    }
    Json(json!({ "ok": true })).into_response()
}

/* Which YouTube app to ask for a song's audio. These are the profiles the Metrolist project
   (innertubex) currently measures as quickest and most reliable for music: the visionOS app first
   (direct audio, no signature puzzle, normal and explicit songs, needs the visitor id YouTube Music's
   own page hands out), then the Android VR builds. An app that fails — or whose address stops working
   part-way through a song (YouTube cuts some of them off after the first few hundred kilobytes) — is
   set aside for a while and the next one is asked. yt-dlp is the last resort. */
#[derive(Clone, serde::Serialize, Deserialize)]
struct YtApp {
    tag: String,
    name: String,
    id: String,
    ver: String,
    ua: String,
    os: String,
    os_ver: String,
    #[serde(default)]
    make: String,
    #[serde(default)]
    model: String,
    #[serde(default)]
    sdk: Option<u32>,
    #[serde(default)]
    platform: Option<String>,
    #[serde(default)]
    ua_in_ctx: bool,
    #[serde(default)]
    needs_visitor: bool,
}
#[allow(clippy::too_many_arguments)]
fn app(tag: &str, name: &str, id: &str, ver: &str, ua: &str, os: &str, os_ver: &str, make: &str, model: &str, sdk: Option<u32>, platform: Option<&str>, ua_in_ctx: bool, needs_visitor: bool) -> YtApp {
    YtApp { tag: tag.into(), name: name.into(), id: id.into(), ver: ver.into(), ua: ua.into(), os: os.into(), os_ver: os_ver.into(), make: make.into(), model: model.into(), sdk, platform: platform.map(String::from), ua_in_ctx, needs_visitor }
}
fn builtin_apps() -> Vec<YtApp> {
    vec![
        app("visionos-0.1", "VISIONOS", "101", "0.1", "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15", "VISION_OS", "1.3", "Apple", "RealityDevice14,1", None, Some("MOBILE"), false, true),
        app("visionos", "VISIONOS", "101", "1.02", "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15", "visionOS", "26.5.23O471", "Apple", "RealityDevice17,1", None, None, false, false),
        app("vr-1.43", "ANDROID_VR", "28", "1.43.32", "com.google.android.apps.youtube.vr.oculus/1.43.32 (Linux; U; Android 12; en_US; Quest 3; Build/SQ3A.220605.009.A1; Cronet/107.0.5284.2)", "Android", "12", "Oculus", "Quest 3", Some(32), None, true, false),
        app("vr-1.61", "ANDROID_VR", "28", "1.61.48", "com.google.android.apps.youtube.vr.oculus/1.61.48 (Linux; U; Android 12; en_US; Quest 3; Build/SQ3A.220605.009.A1; Cronet/132.0.6808.3)", "Android", "12", "Oculus", "Quest 3", Some(32), None, true, false),
        app("vr-1.65", "ANDROID_VR", "28", "1.65.10", "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip", "Android", "12L", "Oculus", "Quest 3", Some(32), None, true, false),
    ]
}
/* (v38) How Meowzter gets songs from YouTube, kept up to date without a new release: the app profiles
   to ask, whether yt-dlp goes first, and any extra yt-dlp options. Fetched from the project's own
   GitHub (data/youtube.json) when Meowzter starts and every few hours, kept for the next start, and
   replaced only by a newer copy. When YouTube changes something, fixing that file fixes everyone. */
#[derive(Clone, serde::Serialize, Deserialize)]
struct YtConf {
    #[serde(default)]
    v: u64,
    #[serde(default)]
    apps: Vec<YtApp>,
    #[serde(default)]
    ytdlp_first: bool,
    #[serde(default)]
    ytdlp_args: Vec<String>,
    #[serde(default)]
    format: String,
    /// when this copy was fetched (0: built in)
    #[serde(default)]
    at: u64,
}
const YT_CONF_URL: &str = "https://raw.githubusercontent.com/itsTwoKay/meowzter/main/data/youtube.json";
const YT_FORMAT: &str = "140/bestaudio[ext=m4a][protocol^=http]/bestaudio[ext=mp3][protocol^=http]/bestaudio[protocol^=http]/bestaudio";
fn yt_conf_cell() -> &'static Mutex<YtConf> {
    static C: OnceLock<Mutex<YtConf>> = OnceLock::new();
    C.get_or_init(|| {
        let saved = std::fs::read(on().dir.join("youtube.json")).ok().and_then(|b| serde_json::from_slice::<YtConf>(&b).ok());
        Mutex::new(saved.unwrap_or(YtConf { v: 0, apps: vec![], ytdlp_first: false, ytdlp_args: vec![], format: String::new(), at: 0 }))
    })
}
fn yt_conf() -> YtConf {
    let mut c = yt_conf_cell().lock().clone();
    if c.apps.is_empty() {
        c.apps = builtin_apps();
    }
    if c.format.is_empty() {
        c.format = YT_FORMAT.into();
    }
    c
}
/// Ask GitHub for the newest settings. Ok(true) when they changed.
fn refresh_yt_conf() -> Result<bool> {
    let url = std::env::var("CDSHELF_YT_CONF_URL").unwrap_or_else(|_| YT_CONF_URL.into());
    let mut r = web_long().get(&net(&url)).header("User-Agent", "Meowzter").call()?;
    if r.status().as_u16() != 200 {
        return Err(anyhow!("GitHub answered {}", r.status().as_u16()));
    }
    let mut c: YtConf = serde_json::from_slice(&r.body_mut().with_config().limit(1 << 20).read_to_vec()?)?;
    c.at = now();
    let mut cur = yt_conf_cell().lock();
    let changed = c.v > cur.v;
    if c.v >= cur.v {
        let _ = std::fs::write(on().dir.join("youtube.json"), serde_json::to_vec_pretty(&c)?);
        if changed {
            // a new list: give every app a fresh chance
            benched().lock().clear();
        }
        *cur = c;
    }
    Ok(changed)
}
/// Every few hours, quietly.
pub fn keep_yt_conf_fresh() {
    if std::env::var("CDSHELF_NO_TOOLS").is_ok() && std::env::var("CDSHELF_YT_CONF_URL").is_err() {
        return;
    }
    std::thread::spawn(|| loop {
        let _ = refresh_yt_conf();
        std::thread::sleep(Duration::from_secs(6 * 3600));
    });
}
/// Apps set aside until this time (they failed, or their addresses stopped part-way through a song).
fn benched() -> &'static Mutex<HashMap<String, u64>> {
    static B: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    B.get_or_init(Default::default)
}
fn bench(tag: &str, secs: u64) {
    benched().lock().insert(tag.to_string(), now() + secs);
}
/// Which app each song's address came from, so a cut-off can be blamed on the right one.
fn used_app() -> &'static Mutex<HashMap<String, String>> {
    static U: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    U.get_or_init(Default::default)
}
fn player_agent() -> &'static ureq::Agent {
    static A: OnceLock<ureq::Agent> = OnceLock::new();
    A.get_or_init(|| {
        use ureq::tls::{RootCerts, TlsConfig};
        ureq::Agent::config_builder()
            .tls_config(TlsConfig::builder().root_certs(RootCerts::PlatformVerifier).build())
            .timeout_global(Some(Duration::from_secs(8)))
            .http_status_as_error(false)
            .build()
            .new_agent()
    })
}
fn loud() -> &'static Mutex<HashMap<String, f64>> {
    static L: OnceLock<Mutex<HashMap<String, f64>>> = OnceLock::new();
    L.get_or_init(Default::default)
}
fn ask_app(app: &YtApp, id: &str, visitor: &str) -> Result<(String, String, u64)> {
    let mut client = json!({ "clientName": app.name, "clientVersion": app.ver, "osName": app.os, "osVersion": app.os_ver, "hl": "en", "gl": "US" });
    if !app.make.is_empty() {
        client["deviceMake"] = json!(app.make);
        client["deviceModel"] = json!(app.model);
    }
    if let Some(sdk) = app.sdk {
        client["androidSdkVersion"] = json!(sdk);
    }
    if let Some(p) = &app.platform {
        client["platform"] = json!(p);
    }
    if app.ua_in_ctx {
        client["userAgent"] = json!(app.ua);
    }
    if !visitor.is_empty() {
        client["visitorData"] = json!(visitor);
    }
    let body = json!({ "context": { "client": client, "user": {} }, "videoId": id, "contentCheckOk": true, "racyCheckOk": true });
    let mut req = player_agent()
        .post(&net("https://music.youtube.com/youtubei/v1/player?prettyPrint=false"))
        .header("User-Agent", &app.ua)
        .header("Content-Type", "application/json")
        .header("X-Goog-Api-Format-Version", "1")
        .header("X-YouTube-Client-Name", &app.id)
        .header("X-YouTube-Client-Version", &app.ver)
        .header("Origin", "https://music.youtube.com")
        .header("X-Origin", "https://music.youtube.com")
        .header("Referer", "https://music.youtube.com/");
    if !visitor.is_empty() {
        req = req.header("X-Goog-Visitor-Id", visitor);
    }
    let mut r = req.send_json(&body)?;
    if r.status().as_u16() >= 400 {
        return Err(anyhow!("YouTube answered {}", r.status().as_u16()));
    }
    let v: Value = r.body_mut().with_config().limit(8 * 1024 * 1024).read_json()?;
    let st = v["playabilityStatus"]["status"].as_str().unwrap_or("");
    if st != "OK" {
        return Err(anyhow!("YouTube won't play it here ({})", v["playabilityStatus"]["reason"].as_str().unwrap_or(st)));
    }
    // how loud YouTube measured it (dB from its reference): used to even out the volume of streamed songs
    if let Some(db) = v["playerConfig"]["audioConfig"]["loudnessDb"].as_f64() {
        loud().lock().insert(id.to_string(), db);
    }
    let fmts = v["streamingData"]["adaptiveFormats"].as_array().cloned().unwrap_or_default();
    let pick = fmts.iter().find(|f| f["itag"] == 140 && f["url"].is_string()).or_else(|| fmts.iter().filter(|f| f["mimeType"].as_str().is_some_and(|m| m.starts_with("audio/mp4")) && f["url"].is_string()).max_by_key(|f| f["bitrate"].as_u64().unwrap_or(0)));
    let f = pick.ok_or_else(|| anyhow!("No audio YouTube would hand over"))?;
    let size = f["contentLength"].as_str().and_then(|s| s.parse().ok()).unwrap_or(0);
    Ok((f["url"].as_str().unwrap_or_default().to_string(), "audio/mp4".into(), size))
}
/// A song's audio address, from the first app that hands one over and whose address really gives
/// the first bytes (some hand over addresses YouTube then refuses). Returns that app's user agent too
/// (the audio has to be fetched as that app).
fn yt_direct(key: &str, id: &str) -> Result<(String, String, u64, String)> {
    let visitor = imports::ytm_client().1;
    let mut last = anyhow!("YouTube wouldn't play it");
    let t = now();
    let bad = benched().lock().clone();
    let apps: Vec<YtApp> = yt_conf().apps.into_iter().filter(|a| bad.get(&a.tag).is_none_or(|u| *u <= t)).collect();
    // every app set aside: yt-dlp's turn (it knows tricks these don't)
    if apps.is_empty() {
        return Err(anyhow!("YouTube's apps aren't handing over this song right now"));
    }
    for app in apps {
        if app.needs_visitor && visitor.is_empty() {
            continue;
        }
        match ask_app(&app, id, &visitor) {
            Ok((u, m, s)) => {
                // refused outright (not just a hiccup): this app's addresses don't work now
                let mut refused = false;
                for i in 0..3 {
                    match get_range(&u, &app.ua, 0, 1023) {
                        Ok(_) => break,
                        Err(e) if e.to_string() == "expired" => {
                            refused = true;
                            break;
                        }
                        Err(_) => std::thread::sleep(Duration::from_millis(150 * (i + 1))),
                    }
                }
                if refused {
                    bench(&app.tag, 1800);
                    last = anyhow!("YouTube refused the audio it pointed to");
                    continue;
                }
                used_app().lock().insert(key.to_string(), app.tag.clone());
                return Ok((u, m, s, app.ua));
            }
            Err(e) => {
                // "won't play it" is about this song; anything else is about the app
                if !e.to_string().contains("won't play") {
                    bench(&app.tag, 600);
                }
                last = e;
            }
        }
    }
    Err(last)
}
/// yt-dlp's options for a JavaScript runtime: YouTube needs one now (Deno, fetched with the other tools).
pub fn js_runtime_args() -> Vec<String> {
    let d = tools_dir().join(if cfg!(windows) { "deno.exe" } else { "deno" });
    if d.is_file() {
        vec!["--js-runtimes".into(), format!("deno:{}", d.display())]
    } else {
        vec![]
    }
}
fn mime_of(ext: &str) -> &'static str {
    match ext {
        "mp3" => "audio/mpeg",
        "m4a" | "mp4" | "aac" => "audio/mp4",
        "webm" | "weba" => "audio/webm",
        "opus" | "ogg" => "audio/ogg",
        "flac" => "audio/flac",
        _ => "audio/mpeg",
    }
}
fn ext_of(mime: &str) -> &'static str {
    match mime {
        "audio/mp4" => "m4a",
        "audio/webm" => "webm",
        "audio/ogg" => "ogg",
        "audio/flac" => "flac",
        _ => "mp3",
    }
}

/// YouTube Music's radio from a song: what its own "Start radio" plays next.
/// A concert recording: "(Live)", "Live at …", "En Vivo", "Ao Vivo", "MTV Unplugged"… Only the notes
/// count — "(…)", "[…]", "- …" and album names like "Live at Wembley" — so "Live Forever" is a song.
/// Also any other version that isn't the record itself: remixes, extended and dance mixes, edits,
/// acoustic, instrumental, sped-up, slowed, demos…
fn live_words(s: &str) -> bool {
    let s = s.to_lowercase();
    let w: Vec<&str> = s.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
    let any = |xs: &[&str]| xs.iter().any(|x| w.contains(x));
    any(&["live", "remix", "rmx", "remixed", "extended", "edit", "acoustic", "instrumental", "karaoke", "nightcore", "demo", "rework", "bootleg", "vip", "acapella", "reverb", "8d"])
        || ["en vivo", "ao vivo", "en directo", "unplugged", "in concert", "sped up", "slowed", "a cappella", "dance mix", "club mix", "12\" mix", "dub mix", "megamix"].iter().any(|x| s.contains(x))
        || (w.contains(&"mix") && !w.contains(&"original"))
}
pub fn is_live(s: &str) -> bool {
    let l = s.to_lowercase();
    let mut notes = String::new();
    let mut depth = 0;
    for c in l.chars() {
        match c {
            '(' | '[' => { depth += 1; notes.push(' '); }
            ')' | ']' => { depth -= 1; notes.push(' '); }
            _ if depth > 0 => notes.push(c),
            _ => {}
        }
    }
    if let Some(i) = l.find(" - ") {
        notes.push(' ');
        notes.push_str(&l[i..]);
    }
    if live_words(&notes) {
        return true;
    }
    // album names: "Live at …", "Live in …", "Live from …", "… Live", "En Vivo", "Unplugged"
    ["live at ", "live in ", "live from ", "live on "].iter().any(|p| l.starts_with(p) || l.contains(&format!(": {p}")))
        || l.ends_with(" live") || l == "live" || l.contains("remixes") || l.contains("remixed") || l.contains("en vivo") || l.contains("ao vivo") || l.contains("en directo") || l.contains("unplugged") || l.contains("in concert")
}
/// A title without its live note ("Song (Live at Wembley)" → "Song").
fn unlive(title: &str) -> String {
    let mut out = String::new();
    let mut rest = title;
    while let Some(a) = rest.find(['(', '[']) {
        let close = if rest[a..].starts_with('(') { ')' } else { ']' };
        let Some(b) = rest[a..].find(close).map(|x| a + x) else { break };
        out.push_str(&rest[..a]);
        if !live_words(&rest[a..=b]) {
            out.push_str(&rest[a..=b]);
        }
        rest = &rest[b + 1..];
    }
    out.push_str(rest);
    if let Some(i) = out.find(" - ") {
        if live_words(&out[i..]) {
            out.truncate(i);
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}
/// `keep_versions`: the radio is of a live song or a remix itself, so its kind stay as they are.
pub fn ytm_radio_keep(seed_id: &str, keep_versions: Option<bool>) -> Result<Vec<Value>> {
    let v = ytm_post("next", json!({ "videoId": seed_id, "playlistId": format!("RDAMVM{seed_id}"), "isAudioOnly": true, "tunerSettingValue": "AUTOMIX_SETTING_NORMAL" }))?;
    let mut rows = vec![];
    find_all(&v, "playlistPanelVideoRenderer", &mut rows);
    let mut out = vec![];
    let seed_live = keep_versions.unwrap_or_else(|| rows.first().map(|r| is_live(&runs_text(&r["title"]))).unwrap_or(false));
    let mut seen = std::collections::HashSet::new();
    for (i, r) in rows.into_iter().enumerate() {
        let title = runs_text(&r["title"]);
        let id = r["videoId"].as_str().unwrap_or_default();
        if title.is_empty() || id.is_empty() {
            continue;
        }
        // "Artist • Album • 1999" (a video: "Artist • 12M views")
        let by = runs_text(&r["longBylineText"]);
        let parts: Vec<&str> = by.split(" • ").collect();
        let artist = parts.first().copied().unwrap_or("").trim_end_matches(" - Topic");
        let album = parts.get(1).filter(|p| !p.ends_with("views") && !p.ends_with("plays") && p.parse::<u32>().is_err()).copied().unwrap_or("");
        let ms = imports::mmss(&runs_text(&r["lengthText"])).unwrap_or(0);
        let mut th = vec![];
        find_all(&r, "thumbnails", &mut th);
        let thumb = th.iter().filter_map(|t| t.as_array()?.last()?["url"].as_str()).next().unwrap_or("");
        // the radio mixes in concert recordings and fan uploads: those are played as the studio song
        // instead (found the usual way, as a song), unless the radio is of a live song itself
        let kind = r["navigationEndpoint"]["watchEndpoint"]["watchEndpointMusicSupportedConfigs"]["watchEndpointMusicConfig"]["musicVideoType"].as_str().unwrap_or("");
        let live = !seed_live && (is_live(&title) || is_live(album));
        let fan = i > 0 && kind == "MUSIC_VIDEO_TYPE_UGC";
        let clean = if live { unlive(&title) } else { title.clone() };
        if !seen.insert(format!("{}|{}", norm(artist), norm(&clean))) {
            continue;
        }
        let page = if live || fan { String::new() } else { format!("https://music.youtube.com/watch?v={id}") };
        let mut t = track(&clean, artist, if live { "" } else { album }, if live { 0 } else { ms }, &page, thumb);
        if !(live || fan) {
            t["src"] = json!("ytm");
            t["id"] = json!(id);
        }
        out.push(t);
    }
    if out.is_empty() {
        return Err(anyhow!("YouTube Music had no radio for that"));
    }
    Ok(out)
}

// ---------------------------------------------------------------- YouTube Music artists and albums

fn two_row(it: &Value) -> Option<Value> {
    let title = runs_text(&it["title"]);
    if title.is_empty() {
        return None;
    }
    let sub = runs_text(&it["subtitle"]);
    let mut th = vec![];
    find_all(&it["thumbnailRenderer"], "thumbnails", &mut th);
    let thumb = th.iter().filter_map(|t| t.as_array()?.last()?["url"].as_str()).next().unwrap_or("");
    let browse = it["navigationEndpoint"]["browseEndpoint"]["browseId"].as_str().unwrap_or("");
    let year = sub.split(" • ").find(|p| p.len() == 4 && p.chars().all(|c| c.is_ascii_digit())).unwrap_or("");
    let kind = sub.split(" • ").next().unwrap_or("").to_lowercase();
    let artist = sub.split(" • ").nth(1).filter(|p| p.len() != 4 || !p.chars().all(|c| c.is_ascii_digit())).unwrap_or("");
    Some(json!({ "title": title, "sub": sub, "year": year, "type": if kind.contains("single") { "single" } else if kind == "ep" { "ep" } else { "album" }, "cover": thumb, "yt": browse, "artist": artist }))
}
/// An artist's page on YouTube Music: their releases (newest first, as it lists them), what they're
/// featured on, and their popular songs.
pub fn ytm_artist(name: &str) -> Result<Value> {
    // the "Artists" filter
    let v = ytm_post("search", json!({ "query": name, "params": "EgWKAQIgAWoKEAkQChAFEAMQBA==" }))?;
    let mut rows = vec![];
    find_all(&v, "musicResponsiveListItemRenderer", &mut rows);
    let want = norm(name);
    let id = rows
        .iter()
        .find(|r| {
            let t = r["flexColumns"][0]["musicResponsiveListItemFlexColumnRenderer"]["text"]["runs"][0]["text"].as_str().unwrap_or("");
            norm(t) == want
        })
        .or(rows.first())
        .and_then(|r| r["navigationEndpoint"]["browseEndpoint"]["browseId"].as_str())
        .ok_or_else(|| anyhow!("Not on YouTube Music"))?
        .to_string();
    let page = ytm_post("browse", json!({ "browseId": id }))?;
    let mut shelves = vec![];
    find_all(&page, "musicCarouselShelfRenderer", &mut shelves);
    let (mut albums, mut appears) = (vec![], vec![]);
    for sh in shelves {
        let head = runs_text(&sh["header"]["musicCarouselShelfBasicHeaderRenderer"]["title"]).to_lowercase();
        let items: Vec<Value> = sh["contents"].as_array().cloned().unwrap_or_default().iter().filter_map(|c| two_row(&c["musicTwoRowItemRenderer"])).collect();
        if head.starts_with("albums") || head.starts_with("singles") || head.starts_with("eps") {
            albums.extend(items.into_iter().map(|mut x| {
                if head.starts_with("singles") && x["type"] == "album" {
                    x["type"] = json!("single");
                }
                x
            }));
        } else if head.contains("featured") || head.contains("appears") {
            appears.extend(items.into_iter().map(|mut x| {
                x["type"] = json!("appears");
                x
            }));
        }
    }
    let mut songs = vec![];
    let mut shelf = vec![];
    find_all(&page, "musicShelfRenderer", &mut shelf);
    if let Some(sh) = shelf.first() {
        for r in sh["contents"].as_array().cloned().unwrap_or_default() {
            if let Some(mut t) = r.get("musicResponsiveListItemRenderer").and_then(|it| yt_item(it, "")) {
                let id = t["url"].as_str().unwrap_or_default().split("v=").nth(1).unwrap_or_default().to_string();
                t["src"] = json!("ytm");
                t["id"] = json!(id);
                songs.push(t);
            }
        }
    }
    Ok(json!({ "albums": albums, "appears": appears, "top": songs }))
}
/// A YouTube Music album's songs.
pub fn ytm_album(browse_id: &str) -> Result<Value> {
    let v = ytm_post("browse", json!({ "browseId": browse_id }))?;
    let mut hs = vec![];
    find_all(&v, "musicResponsiveHeaderRenderer", &mut hs);
    let h = hs.first().map(|x| (*x).clone()).unwrap_or(Value::Null);
    let title = runs_text(&h["title"]);
    let artist = runs_text(&h["straplineTextOne"]);
    let year = runs_text(&h["subtitle"]).split(" • ").find(|p| p.len() == 4 && p.chars().all(|c| c.is_ascii_digit())).unwrap_or("").to_string();
    let mut th = vec![];
    find_all(&h, "thumbnails", &mut th);
    let cover = th.iter().filter_map(|t| t.as_array()?.last()?["url"].as_str()).next().unwrap_or("").to_string();
    let mut rows = vec![];
    find_all(&v, "musicResponsiveListItemRenderer", &mut rows);
    let tracks: Vec<Value> = rows
        .iter()
        .enumerate()
        .filter_map(|(i, r)| {
            let t = yt_item(r, &title)?;
            let id = t["url"].as_str().unwrap_or_default().split("v=").nth(1).unwrap_or_default().to_string();
            Some(json!({ "no": i + 1, "disc": 1, "title": t["title"], "ms": t["ms"], "artist": if t["artist"].as_str().unwrap_or("").is_empty() { json!(artist) } else { t["artist"].clone() }, "src": "ytm", "id": id }))
        })
        .collect();
    Ok(json!({ "title": title, "artist": artist, "year": year, "cover": cover, "tracks": tracks }))
}

// ---------------------------------------------------------------- SoundCloud

/// SoundCloud's web player carries a key for its own API in one of its scripts (as yt-dlp finds it).
fn sc_key(fresh: bool) -> Result<String> {
    static KEY: OnceLock<Mutex<(String, u64)>> = OnceLock::new();
    let k = KEY.get_or_init(Default::default);
    {
        let g = k.lock();
        if !fresh && !g.0.is_empty() && now() < g.1 + 6 * 3600 {
            return Ok(g.0.clone());
        }
    }
    let page = get_text("https://soundcloud.com/")?;
    let mut scripts: Vec<String> = page.split("<script crossorigin src=\"").skip(1).filter_map(|s| s.split('"').next().map(String::from)).filter(|s| s.contains("sndcdn.com")).collect();
    scripts.reverse();
    for s in scripts {
        let Ok(js) = get_text(&s) else { continue };
        for pat in ["client_id:\"", "client_id=\"", "\"client_id\":\""] {
            if let Some(id) = between(&js, pat, "\"").filter(|x| x.len() == 32 && x.chars().all(|c| c.is_ascii_alphanumeric())) {
                *k.lock() = (id.to_string(), now());
                return Ok(id.to_string());
            }
        }
    }
    Err(anyhow!("SoundCloud didn't answer"))
}
pub(crate) fn sc_api(path: &str) -> Result<Value> {
    let sep = if path.contains('?') { '&' } else { '?' };
    match get_json(&format!("https://api-v2.soundcloud.com/{path}{sep}client_id={}", sc_key(false)?)) {
        Ok(v) => Ok(v),
        Err(e) if e.to_string().contains("401") || e.to_string().contains("403") => get_json(&format!("https://api-v2.soundcloud.com/{path}{sep}client_id={}", sc_key(true)?)),
        Err(e) => Err(e),
    }
}
fn sc_track(t: &Value) -> Option<Value> {
    let title = t["title"].as_str()?;
    let pm = &t["publisher_metadata"];
    let artist = pm["artist"].as_str().filter(|s| !s.is_empty()).or_else(|| t["user"]["username"].as_str()).unwrap_or("");
    let album = pm["album_title"].as_str().unwrap_or("");
    let art = t["artwork_url"].as_str().or_else(|| t["user"]["avatar_url"].as_str()).unwrap_or("").replace("-large.", "-t300x300.");
    let mut x = track(title, artist, album, t["full_duration"].as_u64().or_else(|| t["duration"].as_u64()).unwrap_or(0), t["permalink_url"].as_str().unwrap_or(""), &art);
    x["src"] = json!("sc");
    x["id"] = json!(t["id"].as_u64().map(|n| n.to_string()).unwrap_or_default());
    Some(x)
}
pub fn sc_search(q: &str) -> Result<Vec<Value>> {
    let v = sc_api(&format!("search/tracks?q={}&limit=24", pct(q)))?;
    Ok(v["collection"].as_array().cloned().unwrap_or_default().iter().filter_map(sc_track).collect())
}
/// A SoundCloud song's audio: the plain MP3 when it has one (most do), else let yt-dlp fetch it.
fn sc_direct(id: &str, page: &str) -> Result<(String, String, u64)> {
    let t = sc_api(&format!("tracks/{id}"))?;
    let tc = t["media"]["transcodings"].as_array().cloned().unwrap_or_default();
    let prog = tc.iter().find(|x| x["format"]["protocol"] == "progressive").ok_or_else(|| anyhow!("only in pieces"))?;
    let mut u = format!("{}?client_id={}", prog["url"].as_str().unwrap_or_default(), sc_key(false)?);
    if let Some(a) = t["track_authorization"].as_str() {
        u.push_str(&format!("&track_authorization={a}"));
    }
    let r = get_json(&u)?;
    let url = r["url"].as_str().ok_or_else(|| anyhow!("SoundCloud didn't hand it over"))?;
    let _ = page;
    Ok((url.to_string(), "audio/mpeg".into(), 0))
}
/// A SoundCloud set (or someone's likes) as a playlist.
pub fn sc_playlist(url: &str) -> Result<imports::Got> {
    let r = sc_api(&format!("resolve?url={}", pct(url)))?;
    let mut g = imports::Got::new("soundcloud", "playlist", r["id"].as_u64().map(|n| n.to_string()).unwrap_or_default(), url);
    if r["kind"] == "track" {
        g.kind = "track";
        g.name = r["title"].as_str().unwrap_or_default().into();
        g.tracks = sc_track(&r).into_iter().collect();
        return Ok(g);
    }
    if r["kind"] == "user" {
        // someone's likes
        let uid = r["id"].as_u64().unwrap_or(0);
        g.name = format!("{} · Likes", r["username"].as_str().unwrap_or("SoundCloud"));
        g.owner = r["username"].as_str().unwrap_or_default().into();
        g.image = r["avatar_url"].as_str().unwrap_or_default().replace("-large.", "-t300x300.");
        g.id = format!("likes-{uid}");
        let mut next = format!("users/{uid}/track_likes?limit=200");
        for _ in 0..20 {
            let v = sc_api(&next)?;
            for x in v["collection"].as_array().cloned().unwrap_or_default() {
                if let Some(t) = sc_track(&x["track"]) {
                    g.tracks.push(t);
                }
            }
            match v["next_href"].as_str() {
                Some(n) if !n.is_empty() => next = n.split("api-v2.soundcloud.com/").nth(1).unwrap_or("").to_string(),
                _ => break,
            }
        }
        return Ok(g);
    }
    g.name = r["title"].as_str().unwrap_or_default().into();
    g.owner = r["user"]["username"].as_str().unwrap_or_default().into();
    g.image = r["artwork_url"].as_str().unwrap_or_default().replace("-large.", "-t300x300.");
    g.kind = if r["is_album"].as_bool().unwrap_or(false) { "album" } else { "playlist" };
    // a set lists only its first few songs in full; the rest by number
    let all = r["tracks"].as_array().cloned().unwrap_or_default();
    let (full, ids): (Vec<_>, Vec<_>) = all.iter().partition(|t| t["title"].is_string());
    let mut by_id: HashMap<u64, Value> = full.iter().filter_map(|t| Some((t["id"].as_u64()?, (*t).clone()))).collect();
    for chunk in ids.iter().filter_map(|t| t["id"].as_u64()).collect::<Vec<_>>().chunks(50) {
        let list = chunk.iter().map(|n| n.to_string()).collect::<Vec<_>>().join(",");
        if let Ok(Value::Array(v)) = sc_api(&format!("tracks?ids={list}")) {
            for t in v {
                if let Some(n) = t["id"].as_u64() {
                    by_id.insert(n, t);
                }
            }
        }
    }
    for t in &all {
        if let Some(x) = t["id"].as_u64().and_then(|n| by_id.get(&n)).and_then(sc_track) {
            g.tracks.push(x);
        }
    }
    Ok(g)
}

// ---------------------------------------------------------------- Bandcamp

pub fn bc_search(q: &str) -> Result<Vec<Value>> {
    let v = post_json("https://bandcamp.com/api/bcsearch_public_api/1/autocomplete_elastic", &json!({ "search_text": q, "search_filter": "t", "full_page": false, "fan_id": null }), &[])?;
    let list = v["auto"]["results"].as_array().cloned().unwrap_or_default();
    Ok(list
        .iter()
        .filter(|r| r["type"] == "t")
        .map(|r| {
            let url = r["item_url_path"].as_str().unwrap_or_default();
            let mut t = track(r["name"].as_str().unwrap_or_default(), r["band_name"].as_str().unwrap_or_default(), r["album_name"].as_str().unwrap_or_default(), 0, url, r["img"].as_str().unwrap_or_default());
            t["src"] = json!("bc");
            t["id"] = json!(url);
            t
        })
        .collect())
}
/// The page's own player data (`data-tralbum`): every song's 128k MP3.
fn bc_tralbum(url: &str) -> Result<Value> {
    let html = get_text(url)?;
    let raw = between(&html, "data-tralbum=\"", "\"").ok_or_else(|| anyhow!("Bandcamp's page didn't have its player"))?;
    Ok(serde_json::from_str(&html_unescape(raw))?)
}
fn bc_direct(url: &str) -> Result<(String, String, u64)> {
    let t = bc_tralbum(url)?;
    let f = t["trackinfo"].as_array().and_then(|a| a.iter().find_map(|x| x["file"]["mp3-128"].as_str().map(String::from))).ok_or_else(|| anyhow!("That one can't be played without buying it"))?;
    Ok((f, "audio/mpeg".into(), 0))
}
pub fn bc_album(url: &str) -> Result<imports::Got> {
    let t = bc_tralbum(url)?;
    let mut g = imports::Got::new("bandcamp", if url.contains("/track/") { "track" } else { "album" }, t["id"].as_u64().map(|n| n.to_string()).unwrap_or_default(), url);
    let artist = t["artist"].as_str().unwrap_or_default().to_string();
    g.name = t["current"]["title"].as_str().unwrap_or_default().into();
    g.owner = artist.clone();
    let art = t["art_id"].as_u64().map(|a| format!("https://f4.bcbits.com/img/a{a:010}_9.jpg")).unwrap_or_default();
    g.image = art.clone();
    let base = url.split("/album/").next().unwrap_or(url).split("/track/").next().unwrap_or(url).to_string();
    for x in t["trackinfo"].as_array().cloned().unwrap_or_default() {
        let path = x["title_link"].as_str().unwrap_or_default();
        let link = if path.starts_with("http") { path.to_string() } else { format!("{base}{path}") };
        let mut tr = track(x["title"].as_str().unwrap_or_default(), x["artist"].as_str().filter(|s| !s.is_empty()).unwrap_or(&artist), &g.name, (x["duration"].as_f64().unwrap_or(0.0) * 1000.0) as u64, &link, &art);
        tr["src"] = json!("bc");
        tr["id"] = json!(link);
        g.tracks.push(tr);
    }
    Ok(g)
}

// ---------------------------------------------------------------- the cache: fetch, play while arriving

#[derive(Clone, Default)]
struct Entry {
    part: PathBuf,
    done: PathBuf,
    size: u64,
    mime: String,
    finished: bool,
    failed: String,
    used: u64,
    /// how much of the start of the song is in the file (the rest may still be arriving)
    have: u64,
}
static ENTRIES: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
fn entries() -> &'static Mutex<HashMap<String, Entry>> {
    ENTRIES.get_or_init(Default::default)
}
fn cache_dir() -> PathBuf {
    on().dir.join("webcache")
}
fn key_of(src: &str, id: &str) -> String {
    let safe: String = id.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
    let short = if safe.len() > 80 { format!("{:x}", md5_ish(&safe)) } else { safe };
    format!("{src}-{short}")
}
fn md5_ish(s: &str) -> u64 {
    // FNV-1a: only to keep file names short and stable
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}
/// Start fetching a song into the cache (or find it already there). Returns once the service has
/// started sending, so the size and type are known.
fn open(src: &str, id: &str, page: &str) -> Result<(String, Entry)> {
    let key = key_of(src, id);
    if let Some(e) = entries().lock().get_mut(&key) {
        if e.failed.is_empty() {
            e.used = now();
            return Ok((key, e.clone()));
        }
    }
    let _ = std::fs::create_dir_all(cache_dir());
    for ext in ["m4a", "mp3", "webm", "ogg"] {
        let f = cache_dir().join(format!("{key}.{ext}"));
        if let Ok(m) = std::fs::metadata(&f) {
            if m.len() > 0 {
                let e = Entry { part: f.clone(), done: f, size: m.len(), mime: mime_of(ext).into(), finished: true, failed: String::new(), used: now(), have: m.len() };
                entries().lock().insert(key.clone(), e.clone());
                return Ok((key, e));
            }
        }
    }
    // (v38) the quick way (straight from the service) first; when that fails, yt-dlp fetches the song
    // itself, as it knows how (sending it on as it arrives). Mid-song, only the quick way is asked again.
    let resolve = {
        let (src, id, page) = (src.to_string(), id.to_string(), page.to_string());
        let key = key.clone();
        move || -> Result<(String, String, u64, String)> {
            let ua = |r: Result<(String, String, u64)>| r.map(|(u, m, s)| (u, m, s, UA.to_string()));
            match src.as_str() {
                "ytm" if yt_conf().ytdlp_first && ytdl_exe().is_some() => Err(anyhow!("yt-dlp goes first")),
                "ytm" => yt_direct(&key, &id),
                "sc" => ua(sc_direct(&id, &page)),
                "bc" => ua(bc_direct(&page)),
                _ => Err(anyhow!("No quick way for this one")),
            }
        }
    };
    let (url, mime, size0, ua) = match resolve() {
        Ok(x) => x,
        Err(e) => {
            let page = if src == "ytm" { format!("https://music.youtube.com/watch?v={id}") } else { page.to_string() };
            return ytdl_open(&key, &page).map_err(|e2| if ["ytm", "sc", "bc"].contains(&src) { anyhow!("{e} (and yt-dlp: {e2})") } else { e2 });
        }
    };
    let ext = ext_of(&mime);
    let done = cache_dir().join(format!("{key}.{ext}"));
    let part = cache_dir().join(format!("{key}.{ext}.part"));
    // the size: from the service's own listing, or by asking for the first byte
    let size = if size0 > 0 { size0 } else { probe_size(&url, &ua).unwrap_or(0) };
    let e = Entry { part: part.clone(), done: done.clone(), size, mime: mime.clone(), finished: false, failed: String::new(), used: now(), have: 0 };
    entries().lock().insert(key.clone(), e.clone());
    let k = key.clone();
    std::thread::spawn(move || {
        let r = if size > 0 { fetch_chunked(&k, url, ua, size, &part, resolve) } else { fetch_whole(&k, &url, &ua, &part) };
        let mut l = entries().lock();
        let Some(e) = l.get_mut(&k) else { return };
        match r {
            Ok(n) if n > 0 => {
                drop(l);
                let _ = std::fs::rename(&part, &done);
                let mut l = entries().lock();
                if let Some(e) = l.get_mut(&k) {
                    e.finished = true;
                    e.size = n;
                    e.have = n;
                    e.part = done.clone();
                }
            }
            Ok(_) => e.failed = "Nothing came".into(),
            Err(er) => e.failed = er.to_string(),
        }
    });
    std::thread::spawn(trim_cache);
    Ok((key, e))
}
/// yt-dlp fetches the song itself into the cache, start first, and it's sent on as it arrives. The
/// size comes from yt-dlp before it starts (or isn't known, and the player waits for the whole song).
fn ytdl_open(key: &str, page: &str) -> Result<(String, Entry)> {
    use std::io::BufRead;
    let exe = ytdl_exe().ok_or_else(|| anyhow!("yt-dlp isn't ready yet"))?;
    let conf = yt_conf();
    let base = cache_dir().join(format!("{key}.dl"));
    for ext in ["m4a", "mp3", "webm", "ogg", "opus", "mp4"] {
        let _ = std::fs::remove_file(cache_dir().join(format!("{key}.dl.{ext}")));
    }
    let mut c = Command::new(exe);
    c.arg(page)
        .args(["--no-warnings", "--no-playlist", "--no-part", "--no-continue", "--no-mtime", "--no-progress", "--fixup", "never", "--no-cache-dir", "-f", &conf.format, "--no-simulate", "--print", "before_dl:%(ext)s\t%(filesize|0)s", "-o"])
        .arg(format!("{}.%(ext)s", base.display()))
        .args(js_runtime_args())
        .args(&conf.ytdlp_args);
    c.stdout(Stdio::piped()).stderr(Stdio::piped()).stdin(Stdio::null());
    hide(&mut c);
    let mut child = c.spawn()?;
    let out = child.stdout.take().ok_or_else(|| anyhow!("yt-dlp didn't start"))?;
    let err = child.stderr.take().ok_or_else(|| anyhow!("yt-dlp didn't start"))?;
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    std::thread::spawn(move || {
        for l in std::io::BufReader::new(out).lines().map_while(Result::ok) {
            if tx.send(l).is_err() {
                break;
            }
        }
    });
    let errs = std::sync::Arc::new(Mutex::new(String::new()));
    {
        let errs = errs.clone();
        std::thread::spawn(move || {
            for l in std::io::BufReader::new(err).lines().map_while(Result::ok) {
                if l.contains("ERROR") {
                    *errs.lock() = l.replace("ERROR: ", "");
                }
            }
        });
    }
    let first = loop {
        match rx.recv_timeout(Duration::from_secs(45)) {
            Ok(l) if l.contains('\t') => break Some(l),
            Ok(_) => continue,
            Err(_) => break None,
        }
    };
    let Some(line) = first else {
        let _ = child.kill();
        let _ = child.wait();
        std::thread::sleep(Duration::from_millis(100));
        let e = errs.lock().clone();
        return Err(anyhow!(if e.is_empty() { "yt-dlp couldn't get it".to_string() } else { e }));
    };
    let mut p = line.splitn(2, '\t');
    let ext = p.next().unwrap_or("m4a").trim().to_string();
    let size = p.next().unwrap_or("0").trim().parse::<f64>().unwrap_or(0.0) as u64;
    let part = cache_dir().join(format!("{key}.dl.{ext}"));
    let done = cache_dir().join(format!("{key}.{ext}"));
    let e = Entry { part: part.clone(), done: done.clone(), size, mime: mime_of(&ext).into(), finished: false, failed: String::new(), used: now(), have: 0 };
    entries().lock().insert(key.to_string(), e.clone());
    let k = key.to_string();
    std::thread::spawn(move || {
        let ok = loop {
            match child.try_wait() {
                Ok(Some(st)) => break st.success(),
                Ok(None) => {
                    let len = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
                    let mut l = entries().lock();
                    match l.get_mut(&k) {
                        Some(e) => e.have = if size > 0 { len.min(size) } else { 0 },
                        None => {
                            drop(l);
                            let _ = child.kill();
                            let _ = child.wait();
                            let _ = std::fs::remove_file(&part);
                            return;
                        }
                    }
                    drop(l);
                    std::thread::sleep(Duration::from_millis(120));
                }
                Err(_) => break false,
            }
        };
        let len = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
        let fine = ok && len > 0 && std::fs::rename(&part, &done).is_ok();
        let mut l = entries().lock();
        if let Some(e) = l.get_mut(&k) {
            if fine {
                e.finished = true;
                e.size = len;
                e.have = len;
                e.part = done.clone();
            } else {
                let er = errs.lock().clone();
                e.failed = if er.is_empty() { "yt-dlp stopped".into() } else { er };
            }
        }
        if !fine {
            let _ = std::fs::remove_file(&part);
        }
    });
    std::thread::spawn(trim_cache);
    Ok((key.to_string(), e))
}
fn chunk_agent() -> &'static ureq::Agent {
    static A: OnceLock<ureq::Agent> = OnceLock::new();
    A.get_or_init(|| {
        use ureq::tls::{RootCerts, TlsConfig};
        ureq::Agent::config_builder()
            .tls_config(TlsConfig::builder().root_certs(RootCerts::PlatformVerifier).build())
            .timeout_connect(Some(Duration::from_secs(6)))
            // a piece is at most 1.5 MB: one that's stuck for this long is asked for again
            .timeout_global(Some(Duration::from_secs(9)))
            .http_status_as_error(false)
            .build()
            .new_agent()
    })
}
fn probe_size(url: &str, ua: &str) -> Option<u64> {
    let r = chunk_agent().get(&net(url)).header("User-Agent", ua).header("Range", "bytes=0-0").call().ok()?;
    r.headers().get("content-range").and_then(|v| v.to_str().ok()).and_then(|s| s.rsplit('/').next()).and_then(|s| s.parse().ok())
}
/// One piece of the song. Err("expired") when the address has run out (it's asked for again).
fn get_range(url: &str, ua: &str, a: u64, b: u64) -> Result<Vec<u8>> {
    let mut r = chunk_agent().get(&net(url)).header("User-Agent", ua).header("Range", &format!("bytes={a}-{b}")).call()?;
    let st = r.status().as_u16();
    if st == 403 || st == 410 {
        return Err(anyhow!("expired"));
    }
    if st >= 400 {
        return Err(anyhow!("The service answered {st}"));
    }
    let v = r.body_mut().with_config().limit(64 * 1024 * 1024).read_to_vec()?;
    if st == 200 {
        // a server that ignores ranges sends it all: take our piece
        let (a, b) = (a as usize, ((b + 1) as usize).min(v.len()));
        return Ok(if a < b { v[a..b].to_vec() } else { vec![] });
    }
    Ok(v)
}
/* The song fetched in pieces, several at once, start first: playing can begin after the first
   ~300 KB, a dropped connection only costs one piece (asked again), and services that slow down
   or cut off one long download don't get the chance. The player reads only the unbroken start. */
fn fetch_chunked(key: &str, url: String, ua: String, size: u64, part: &PathBuf, resolve: impl Fn() -> Result<(String, String, u64, String)> + Send + Sync) -> Result<u64> {
    let f = std::fs::OpenOptions::new().create(true).write(true).truncate(true).open(part)?;
    f.set_len(size)?;
    // pieces: a small first one (quick start), then bigger
    let mut cuts = vec![];
    let mut a = 0u64;
    let mut n = 0;
    while a < size {
        let len = match n { 0 => 320 * 1024, 1 => 768 * 1024, _ => 1536 * 1024 };
        let b = (a + len - 1).min(size - 1);
        cuts.push((a, b));
        a = b + 1;
        n += 1;
    }
    let done = Mutex::new(vec![false; cuts.len()]);
    let next = std::sync::atomic::AtomicUsize::new(0);
    let url = Mutex::new((url, ua));
    let failed = Mutex::new(None::<String>);
    let resolve = &resolve;
    std::thread::scope(|sc| {
        for _ in 0..4 {
            sc.spawn(|| loop {
                if failed.lock().is_some() || !entries().lock().contains_key(key) {
                    return;
                }
                let i = next.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let Some(&(a, b)) = cuts.get(i) else { return };
                let mut tries = 0;
                let bytes = loop {
                    let (u, ua) = url.lock().clone();
                    match get_range(&u, &ua, a, b) {
                        Ok(v) if v.len() as u64 == b - a + 1 => break Some(v),
                        Ok(_) | Err(_) if tries >= 6 => break None,
                        Err(e) if e.to_string() == "expired" => {
                            // this app's addresses stop working part-way: set it aside, ask the next
                            let stale = url.lock().0 == u;
                            if stale {
                                if let Some(tag) = used_app().lock().get(key).cloned() {
                                    bench(&tag, 1800);
                                }
                                match resolve() {
                                    // the same file from another app: carry on where we are
                                    Ok((u2, _, s2, ua2)) if s2 == size || s2 == 0 => *url.lock() = (u2, ua2),
                                    // a different file: this download can't be finished; start afresh
                                    _ => {
                                        *failed.lock() = Some("The service changed the file".into());
                                        return;
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                    tries += 1;
                    std::thread::sleep(Duration::from_millis(250 * tries));
                };
                let Some(v) = bytes else {
                    *failed.lock() = Some("The service stopped sending".into());
                    return;
                };
                if write_at(&f, &v, a).is_err() {
                    *failed.lock() = Some("Couldn't write to the cache".into());
                    return;
                }
                // how much of the start is now unbroken
                let mut d = done.lock();
                d[i] = true;
                let first_gap = d.iter().position(|x| !x).unwrap_or(d.len());
                let have = if first_gap == d.len() { size } else { cuts[first_gap].0 };
                drop(d);
                if let Some(e) = entries().lock().get_mut(key) {
                    e.have = e.have.max(have);
                }
            });
        }
    });
    let _ = f.sync_data();
    fn write_at(f: &std::fs::File, v: &[u8], at: u64) -> std::io::Result<()> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::FileExt;
            f.write_all_at(v, at)
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::FileExt;
            let mut off = 0usize;
            while off < v.len() {
                let n = f.seek_write(&v[off..], at + off as u64)?;
                if n == 0 {
                    return Err(std::io::ErrorKind::WriteZero.into());
                }
                off += n;
            }
            Ok(())
        }
    }
    if let Some(e) = failed.into_inner() {
        return Err(anyhow!(e));
    }
    if done.into_inner().iter().any(|x| !x) {
        return Err(anyhow!("Stopped"));
    }
    Ok(size)
}
/// When the size isn't known: one long download, picked up again where it broke off.
fn fetch_whole(key: &str, url: &str, ua: &str, part: &PathBuf) -> Result<u64> {
    let mut out = std::fs::File::create(part)?;
    let mut got = 0u64;
    let mut tries = 0;
    loop {
        let mut req = web_long().get(&net(url)).header("User-Agent", ua);
        if got > 0 {
            req = req.header("Range", &format!("bytes={got}-"));
        }
        let res = (|| -> Result<bool> {
            let mut resp = req.call()?;
            let st = resp.status().as_u16();
            if st >= 400 {
                return Err(anyhow!("The service answered {st}"));
            }
            if got > 0 && st == 200 {
                // no ranges here: start over
                out = std::fs::File::create(part)?;
                got = 0;
            }
            let mut body = resp.body_mut().with_config().limit(400 * 1024 * 1024).reader();
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                let n = body.read(&mut buf)?;
                if n == 0 {
                    return Ok(true);
                }
                out.write_all(&buf[..n])?;
                got += n as u64;
                if let Some(e) = entries().lock().get_mut(key) {
                    e.have = got;
                }
            }
        })();
        match res {
            Ok(_) => break,
            Err(e) if tries >= 5 => return Err(e),
            Err(_) => {
                tries += 1;
                std::thread::sleep(Duration::from_millis(400 * tries));
            }
        }
    }
    out.flush()?;
    Ok(got)
}
/// Keep the cache under ~700 MB, dropping the songs played longest ago.
fn trim_cache() {
    let Ok(rd) = std::fs::read_dir(cache_dir()) else { return };
    let mut files: Vec<(std::time::SystemTime, u64, PathBuf)> = rd.filter_map(|e| e.ok()).filter_map(|e| {
        let m = e.metadata().ok()?;
        Some((m.accessed().or_else(|_| m.modified()).ok()?, m.len(), e.path()))
    }).filter(|(_, _, p)| p.extension().is_some_and(|x| x != "part")).collect();
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    files.sort_by_key(|f| f.0);
    let busy: Vec<PathBuf> = entries().lock().values().filter(|e| !e.finished).map(|e| e.done.clone()).collect();
    for (_, len, p) in files {
        if total < 700 * 1024 * 1024 {
            break;
        }
        if busy.contains(&p) {
            continue;
        }
        if std::fs::remove_file(&p).is_ok() {
            total -= len;
            entries().lock().retain(|_, e| e.done != p);
        }
    }
}

#[derive(Deserialize, Default)]
struct PlayReq {
    #[serde(default)]
    src: String,
    #[serde(default)]
    id: String,
    /// the song's page (SoundCloud, Bandcamp, a YouTube link)
    #[serde(default)]
    url: String,
    #[serde(default)]
    artist: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    ms: u64,
}
/// Find a song (YouTube Music unless it says where it's from) and start fetching it.
async fn play(Json(r): Json<PlayReq>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<Value> {
        let (mut src, mut id, mut page) = (r.src.clone(), r.id.clone(), r.url.clone());
        let mut meta = json!({});
        if src.is_empty() && page.contains("youtube.com") {
            if let Some(v) = page.split("v=").nth(1) {
                src = "ytm".into();
                id = v.split(['&', '#']).next().unwrap_or("").to_string();
            }
        } else if src.is_empty() && page.contains("soundcloud.com") {
            src = "sc".into();
            let t = sc_api(&format!("resolve?url={}", pct(&page)))?;
            id = t["id"].as_u64().map(|n| n.to_string()).unwrap_or_default();
        } else if src.is_empty() && page.contains("bandcamp.com") {
            src = "bc".into();
            id = page.clone();
        }
        if src.is_empty() || id.is_empty() {
            let f = ytm_find(&r.artist, &r.title, r.ms)?;
            src = "ytm".into();
            id = f["id"].as_str().unwrap_or_default().to_string();
            page = f["url"].as_str().unwrap_or_default().to_string();
            meta = f;
        }
        let (key, e) = open(&src, &id, &page)?;
        let loudness = loud().lock().get(&id).copied();
        Ok(json!({ "key": key, "size": e.size, "mime": e.mime, "src": src, "id": id, "page": page, "url": format!("/api/web/stream?key={key}"), "found": meta, "ready": e.finished, "loudness": loudness }))
    })
    .await;
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => bad(StatusCode::NOT_FOUND, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct StreamQ {
    key: String,
}
/// The song from the cache, while it's still arriving: the player can start at once and seek
/// anywhere already fetched.
async fn stream(Query(q): Query<StreamQ>, headers: HeaderMap) -> Response {
    let Some(e) = entries().lock().get(&q.key).cloned() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let known = e.size > 0;
    let size = e.size.max(1);
    let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok()).and_then(|r| r.strip_prefix("bytes=")).map(String::from);
    let start = if known { range.as_deref().and_then(|r| r.split('-').next()).and_then(|s| s.parse::<u64>().ok()).unwrap_or(0).min(size - 1) } else { 0 };
    let end = if known { range.as_deref().and_then(|r| r.split('-').nth(1)).and_then(|s| s.parse::<u64>().ok()).map(|x| x.min(size - 1)).unwrap_or(size - 1) } else { u64::MAX - 1 };
    let want = end + 1;
    let key = q.key.clone();
    struct St {
        pos: u64,
        want: u64,
        key: String,
        idle: std::time::Instant,
    }
    let body = futures_util::stream::unfold(St { pos: start, want, key, idle: std::time::Instant::now() }, |mut st| async move {
        loop {
            if st.pos >= st.want {
                return None;
            }
            let (k, pos, want) = (st.key.clone(), st.pos, st.want);
            // (data, finished, failed)
            let got = tokio::task::spawn_blocking(move || -> (Vec<u8>, bool, bool) {
                use std::io::{Seek, SeekFrom};
                let Some(e) = entries().lock().get(&k).cloned() else { return (vec![], true, true) };
                let path = if e.finished { &e.done } else { &e.part };
                let limit = if e.finished { u64::MAX } else { e.have };
                if pos >= limit {
                    return (vec![], e.finished, !e.failed.is_empty());
                }
                let Ok(mut fh) = std::fs::File::open(path).or_else(|_| std::fs::File::open(&e.done)) else { return (vec![], e.finished, !e.failed.is_empty()) };
                if fh.seek(SeekFrom::Start(pos)).is_err() {
                    return (vec![], e.finished, !e.failed.is_empty());
                }
                let mut buf = vec![0u8; (want - pos).min(limit - pos).min(256 * 1024) as usize];
                let n = fh.read(&mut buf).unwrap_or(0);
                buf.truncate(n);
                (buf, e.finished, !e.failed.is_empty())
            })
            .await
            .unwrap_or((vec![], true, true));
            match got {
                (b, _, _) if !b.is_empty() => {
                    st.pos += b.len() as u64;
                    st.idle = std::time::Instant::now();
                    return Some((Ok::<_, std::io::Error>(axum::body::Bytes::from(b)), st));
                }
                (_, true, _) | (_, _, true) => return None,
                _ => {
                    if st.idle.elapsed() > Duration::from_secs(120) {
                        return None;
                    }
                    tokio::time::sleep(Duration::from_millis(60)).await;
                }
            }
        }
    });
    let mut r = axum::body::Body::from_stream(body).into_response();
    let partial = known && (start > 0 || want < size);
    *r.status_mut() = if partial { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK };
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, e.mime.parse().unwrap_or(header::HeaderValue::from_static("audio/mpeg")));
    h.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    if known {
        h.insert(header::ACCEPT_RANGES, "bytes".parse().unwrap());
        h.insert(header::CONTENT_LENGTH, (want - start).to_string().parse().unwrap());
        if partial {
            h.insert(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}").parse().unwrap());
        }
    }
    r
}

#[derive(Deserialize, Clone)]
struct KeepReq {
    key: String,
    #[serde(default)]
    artist: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    album: String,
    /// part of an album being downloaded: kept aside until every song is in (see keep_commit)
    #[serde(default)]
    stage: String,
    #[serde(default)]
    track: u32,
    #[serde(default)]
    album_artist: String,
    /// straight into this folder (an album you have, getting its missing songs)
    #[serde(default)]
    dir: String,
}
/// Where an album waits while its songs come in (outside your library, so a half-done album never
/// shows up in the library).
fn stage_dir(stage: &str) -> PathBuf {
    let clean: String = stage.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(60).collect();
    on().dir.join("staging").join(clean)
}
/// Keep a played song: the cached file goes into your library, tagged.
async fn keep(Json(r): Json<KeepReq>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<Value> {
        for _ in 0..600 {
            let e = entries().lock().get(&r.key).cloned().ok_or_else(|| anyhow!("That song isn't in the cache any more"))?;
            if !e.failed.is_empty() {
                return Err(anyhow!(e.failed));
            }
            if e.finished {
                // a song kept on its own with only its album's name: its place on the album is looked up,
                // so an album collected song by song plays (and sorts) in order, not alphabetically
                let mut r = r.clone();
                if r.track == 0 && !r.album.trim().is_empty() {
                    let who = if r.album_artist.is_empty() { r.artist.split([',', '&']).next().unwrap_or(&r.artist).trim().to_string() } else { r.album_artist.clone() };
                    if let Ok(v) = super::imports::release_list(&who, &r.album) {
                        let n = |s: &str| s.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect::<String>();
                        let want = n(&unlive(&r.title));
                        if let Some(t) = v["tracks"].as_array().and_then(|l| l.iter().find(|t| n(&unlive(t["title"].as_str().unwrap_or_default())) == want)) {
                            r.track = t["no"].as_u64().unwrap_or(0) as u32;
                        }
                    }
                }
                let dir = if r.stage.is_empty() { save_dir("ytdl") } else { stage_dir(&r.stage) };
                std::fs::create_dir_all(&dir)?;
                let clean = |s: &str| s.chars().map(|c| if "\\/:*?\"<>|".contains(c) { '_' } else { c }).collect::<String>().trim().to_string();
                let ext = e.done.extension().map(|x| x.to_string_lossy().to_string()).unwrap_or_else(|| "m4a".into());
                let name = if r.track > 0 { format!("{:02} - {} - {}.{ext}", r.track, clean(&r.artist), clean(&r.title)) } else { format!("{} - {}.{ext}", clean(&r.artist), clean(&r.title)) };
                let into = PathBuf::from(&r.dir);
                let to = if !r.dir.is_empty() && into.is_dir() { into.join(&name) } else { dir.join(if r.album.trim().is_empty() { PathBuf::from(&name) } else { PathBuf::from(clean(&r.album)).join(&name) }) };
                if let Some(p) = to.parent() {
                    std::fs::create_dir_all(p)?;
                }
                std::fs::copy(&e.done, &to)?;
                let t = crate::tags::TagEdit {
                    artist: Some(r.artist.clone()).filter(|s| !s.is_empty()),
                    title: Some(r.title.clone()).filter(|s| !s.is_empty()),
                    album: Some(r.album.clone()).filter(|s| !s.is_empty()),
                    album_artist: Some(r.album_artist.clone()).filter(|s| !s.is_empty()),
                    track: (r.track > 0).then(|| r.track.to_string()),
                    ..Default::default()
                };
                let _ = crate::tags::write_tags(&to, &t, None);
                return Ok(json!({ "path": to.to_string_lossy() }));
            }
            std::thread::sleep(Duration::from_millis(200));
        }
        Err(anyhow!("It's taking too long to arrive"))
    })
    .await;
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct CommitReq {
    stage: String,
    /// false: throw away what came in
    #[serde(default = "yes")]
    keep: bool,
}
fn yes() -> bool {
    true
}
/// An album that's finished (or that you stopped and kept as it is): its songs move into your library
/// together.
async fn keep_commit(Json(r): Json<CommitReq>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<Value> {
        let from = stage_dir(&r.stage);
        if !from.is_dir() {
            return Ok(json!({ "moved": 0 }));
        }
        if !r.keep {
            let _ = std::fs::remove_dir_all(&from);
            return Ok(json!({ "moved": 0 }));
        }
        let to = save_dir("ytdl");
        let mut moved = 0;
        for e in walkdir::WalkDir::new(&from).into_iter().flatten().filter(|e| e.file_type().is_file()) {
            let rel = e.path().strip_prefix(&from).unwrap_or(e.path());
            let dest = to.join(rel);
            if let Some(p) = dest.parent() {
                std::fs::create_dir_all(p)?;
            }
            if std::fs::rename(e.path(), &dest).is_err() {
                std::fs::copy(e.path(), &dest)?;
                let _ = std::fs::remove_file(e.path());
            }
            moved += 1;
        }
        let _ = std::fs::remove_dir_all(&from);
        Ok(json!({ "moved": moved }))
    })
    .await;
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct SearchQ {
    src: String,
    q: String,
}
async fn search(Query(q): Query<SearchQ>) -> Response {
    let r = tokio::task::spawn_blocking(move || {
        let key = format!("web:{}:{}", q.src, norm(&q.q));
        imports::cached(&key, || {
            let items = match q.src.as_str() {
                "ytm" => ytm_search(&q.q, false)?,
                "ytv" => ytm_search(&q.q, true)?,
                "sc" => sc_search(&q.q)?,
                "bc" => bc_search(&q.q)?,
                _ => return Err(anyhow!("No such place")),
            };
            Ok(json!({ "items": items }))
        })
    })
    .await;
    match r {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// ---------------------------------------------------------------- your SoundCloud and YouTube

#[derive(Deserialize)]
struct ScSync {
    /// a profile link or just the name
    user: String,
}
/// Someone's SoundCloud: their likes and their sets, into the sidebar with your other playlists.
async fn sc_sync(Json(r): Json<ScSync>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<Value> {
        let u = r.user.trim().trim_end_matches('/');
        let profile = if u.starts_with("http") { u.to_string() } else { format!("https://soundcloud.com/{}", u.trim_start_matches('@')) };
        let user = sc_api(&format!("resolve?url={}", pct(&profile)))?;
        let uid = user["id"].as_u64().ok_or_else(|| anyhow!("SoundCloud doesn't know that name"))?;
        let mut out = vec![];
        if let Ok(g) = sc_playlist(&profile) {
            if !g.tracks.is_empty() {
                out.push(imports::upsert(imports::as_playlist(g)));
            }
        }
        let sets = sc_api(&format!("users/{uid}/playlists?limit=50"))?;
        for p in sets["collection"].as_array().cloned().unwrap_or_default() {
            if let Some(link) = p["permalink_url"].as_str() {
                if let Ok(g) = sc_playlist(link) {
                    out.push(imports::upsert(imports::as_playlist(g)));
                }
            }
        }
        Ok(json!({ "user": user["username"], "playlists": out }))
    })
    .await;
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

/// yt-dlp, signed in with the cookies of the browser you use for YouTube, listing a playlist.
fn yt_flat(url: &str, browser: &str) -> Result<Value> {
    let exe = ytdl_exe().ok_or_else(|| anyhow!("yt-dlp isn't ready yet — try again in a minute"))?;
    let mut c = Command::new(exe);
    c.arg(url).args(["--flat-playlist", "-J", "--no-warnings"]).args(js_runtime_args()).args(&yt_conf().ytdlp_args);
    if !browser.is_empty() {
        c.args(["--cookies-from-browser", browser]);
    }
    c.stdout(Stdio::piped()).stderr(Stdio::piped());
    hide(&mut c);
    let o = c.output()?;
    if !o.status.success() {
        let e = String::from_utf8_lossy(&o.stderr).lines().find(|l| l.contains("ERROR")).unwrap_or("YouTube didn't answer").replace("ERROR: ", "");
        return Err(anyhow!(e));
    }
    Ok(serde_json::from_slice(&o.stdout)?)
}
fn flat_tracks(v: &Value) -> Vec<Value> {
    v["entries"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter_map(|e| {
            let id = e["id"].as_str()?;
            let title = e["title"].as_str().unwrap_or_default();
            let ch = e["channel"].as_str().or_else(|| e["uploader"].as_str()).unwrap_or_default().trim_end_matches(" - Topic");
            let (artist, t) = if title.contains(" - ") && !e["channel"].as_str().unwrap_or("").ends_with("Topic") { imports::split_video_title(title, ch) } else { (ch.to_string(), title.to_string()) };
            let thumb = e["thumbnails"].as_array().and_then(|a| a.last()).and_then(|x| x["url"].as_str()).unwrap_or("");
            let mut x = track(&t, &artist, "", (e["duration"].as_f64().unwrap_or(0.0) * 1000.0) as u64, &format!("https://music.youtube.com/watch?v={id}"), thumb);
            x["src"] = json!("ytm");
            x["id"] = json!(id);
            Some(x)
        })
        .collect()
}
#[derive(Deserialize)]
struct YtSync {
    /// firefox, chrome, edge, brave, opera, vivaldi, safari, chromium
    browser: String,
}
/// Your YouTube: liked music and your playlists, read through the browser you're signed in with.
async fn yt_sync(Json(r): Json<YtSync>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<Value> {
        let b = r.browser.trim().to_lowercase();
        let liked = yt_flat("https://music.youtube.com/playlist?list=LM", &b)?;
        let mut out = vec![];
        let mut g = imports::Got::new("youtube", "playlist", "LM".into(), "https://music.youtube.com/playlist?list=LM");
        g.name = "Liked Music".into();
        g.owner = "YouTube Music".into();
        g.tracks = flat_tracks(&liked);
        let mut p = imports::as_playlist(g);
        p["cookies"] = json!(b);
        out.push(imports::upsert(p));
        if let Ok(feed) = yt_flat("https://www.youtube.com/feed/playlists", &b) {
            for e in feed["entries"].as_array().cloned().unwrap_or_default().iter().take(60) {
                let Some(id) = e["id"].as_str() else { continue };
                if id == "LM" || id == "LL" || id.starts_with("WL") {
                    continue;
                }
                let url = format!("https://www.youtube.com/playlist?list={id}");
                let Ok(v) = yt_flat(&url, &b) else { continue };
                let mut g = imports::Got::new("youtube", "playlist", id.to_string(), &url);
                g.name = v["title"].as_str().or_else(|| e["title"].as_str()).unwrap_or("YouTube playlist").into();
                g.owner = v["channel"].as_str().unwrap_or_default().into();
                g.image = v["thumbnails"].as_array().and_then(|a| a.last()).and_then(|x| x["url"].as_str()).unwrap_or_default().into();
                g.tracks = flat_tracks(&v);
                let mut p = imports::as_playlist(g);
                p["cookies"] = json!(b);
                out.push(imports::upsert(p));
            }
        }
        let mut c = super::fetchers::conf_get();
        c.yt_browser = b;
        super::fetchers::conf_put(c);
        Ok(json!({ "playlists": out }))
    })
    .await;
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
/// Refreshing a YouTube playlist that needed your sign-in.
pub fn yt_refresh(url: &str, browser: &str) -> Result<imports::Got> {
    let v = yt_flat(url, browser)?;
    let id = url.split("list=").nth(1).unwrap_or("").to_string();
    let mut g = imports::Got::new("youtube", "playlist", id.clone(), url);
    g.name = if id == "LM" { "Liked Music".into() } else { v["title"].as_str().unwrap_or("YouTube playlist").into() };
    g.tracks = flat_tracks(&v);
    Ok(g)
}

// ---------------------------------------------------------------- the tools, fetched once

#[derive(Default, Clone)]
struct Tools {
    busy: String,
    error: String,
}
static TOOLS: OnceLock<Mutex<Tools>> = OnceLock::new();
fn tools() -> &'static Mutex<Tools> {
    TOOLS.get_or_init(Default::default)
}
async fn status() -> Json<Value> {
    let (y, f) = tokio::task::spawn_blocking(|| (ytdl_exe().is_some(), has_ffmpeg())).await.unwrap_or((false, false));
    let t = tools().lock().clone();
    Json(json!({ "ytdlp": y, "ffmpeg": f, "busy": t.busy, "error": t.error, "browser": super::fetchers::conf_get().yt_browser }))
}
async fn tools_now() -> Json<Value> {
    ensure_tools();
    Json(json!({ "ok": true }))
}
fn download_to(url: &str, to: &PathBuf) -> Result<()> {
    let mut resp = web_long().get(url).header("User-Agent", "CDShelf").call()?;
    if resp.status().as_u16() != 200 {
        return Err(anyhow!("{} answered {}", url.split('/').nth(2).unwrap_or(""), resp.status()));
    }
    let part = to.with_extension("part");
    {
        let mut out = std::fs::File::create(&part)?;
        let mut body = resp.body_mut().with_config().limit(600 * 1024 * 1024).reader();
        std::io::copy(&mut body, &mut out)?;
    }
    std::fs::rename(part, to)?;
    Ok(())
}
/// yt-dlp and ffmpeg, in the background, the first time Meowzter runs without them.
pub fn ensure_tools() {
    // YouTube Music's client details, fetched once now so the first song you stream doesn't wait for them
    if std::env::var("CDSHELF_NO_TOOLS").is_err() {
        std::thread::spawn(|| {
            let _ = imports::ytm_client();
        });
    }
    if std::env::var("CDSHELF_NO_TOOLS").is_ok() {
        return;
    }
    {
        let mut t = tools().lock();
        if !t.busy.is_empty() {
            return;
        }
        t.busy = "checking".into();
        t.error.clear();
    }
    std::thread::spawn(|| {
        let dir = tools_dir();
        let _ = std::fs::create_dir_all(&dir);
        let mut err = String::new();
        if ytdl_exe().is_none() {
            tools().lock().busy = "yt-dlp".into();
            let file = if cfg!(windows) { "yt-dlp.exe" } else if cfg!(target_os = "macos") { "yt-dlp_macos" } else if cfg!(target_arch = "aarch64") { "yt-dlp_linux_aarch64" } else { "yt-dlp_linux" };
            let exe = dir.join(if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" });
            match download_to(&format!("https://github.com/yt-dlp/yt-dlp/releases/latest/download/{file}"), &exe) {
                Ok(()) => {
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        let _ = std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755));
                    }
                }
                Err(e) => err = format!("yt-dlp: {e}"),
            }
        } else if let Some(exe) = ytdl_exe() {
            // keep it current (YouTube changes often); quietly, at most once a day
            let stamp = dir.join("yt-dlp.updated");
            let old = std::fs::metadata(&stamp).and_then(|m| m.modified()).map(|t| t.elapsed().unwrap_or_default() > Duration::from_secs(86_400)).unwrap_or(true);
            if old && exe.starts_with(&dir) && tool_prefs().auto {
                if tool_latest("ytdlp").is_some_and(|l| tool_version("ytdlp").is_none_or(|v| v != l)) {
                    let _ = update_tool("ytdlp");
                }
                let _ = std::fs::write(&stamp, b"");
            }
        }
        // (v38) YouTube needs a JavaScript runtime for yt-dlp now: Deno, fetched the same way
        if ytdl_exe().is_some() && !deno_path().is_file() {
            tools().lock().busy = "Deno".into();
            if let Err(e) = update_tool("deno") {
                err = if err.is_empty() { format!("Deno: {e}") } else { format!("{err} · Deno: {e}") };
            }
        }
        if !has_ffmpeg() {
            tools().lock().busy = "ffmpeg".into();
            if let Err(e) = fetch_ffmpeg(&dir) {
                err = if err.is_empty() { format!("ffmpeg: {e}") } else { format!("{err} · ffmpeg: {e}") };
            }
        }
        let mut t = tools().lock();
        t.busy.clear();
        t.error = err;
    });
}
// ---------------------------------------------------------------- (v38) the helper tools, from Settings
/* yt-dlp (YouTube and hundreds of other sites), Deno (which yt-dlp needs to read YouTube's player now)
   and ffmpeg (converting). Each shows its version and the newest one, and updates with a click — or
   by itself (yt-dlp daily) — so when YouTube changes something it's fixed without a new Meowzter. */
#[derive(Clone, serde::Serialize, Deserialize)]
struct ToolPrefs {
    /// "stable" or "nightly" (yt-dlp's daily builds: fixes for YouTube land there first)
    #[serde(default = "stable")]
    channel: String,
    #[serde(default = "yes")]
    auto: bool,
}
fn stable() -> String {
    "stable".into()
}
fn tool_prefs() -> ToolPrefs {
    std::fs::read(tools_dir().join("settings.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(ToolPrefs { channel: stable(), auto: true })
}
fn deno_path() -> PathBuf {
    tools_dir().join(if cfg!(windows) { "deno.exe" } else { "deno" })
}
fn ffmpeg_path() -> PathBuf {
    let mine = tools_dir().join(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" });
    if mine.is_file() {
        mine
    } else {
        PathBuf::from(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" })
    }
}
#[derive(Default, Clone, serde::Serialize)]
struct ToolJob {
    busy: bool,
    error: String,
    done: u64,
    total: u64,
    ok_at: u64,
}
fn tool_jobs() -> &'static Mutex<HashMap<String, ToolJob>> {
    static J: OnceLock<Mutex<HashMap<String, ToolJob>>> = OnceLock::new();
    J.get_or_init(Default::default)
}
fn run_version(exe: &std::path::Path, arg: &str) -> Option<String> {
    let mut c = Command::new(exe);
    c.arg(arg).stdout(Stdio::piped()).stderr(Stdio::null()).stdin(Stdio::null());
    hide(&mut c);
    let o = c.output().ok()?;
    let first = String::from_utf8_lossy(&o.stdout).lines().next()?.trim().to_string();
    (!first.is_empty()).then_some(first)
}
/// The version a tool says it is (just the number).
fn tool_version(id: &str) -> Option<String> {
    match id {
        "ytdlp" => run_version(&ytdl_exe()?, "--version"),
        "deno" => {
            let p = deno_path();
            let exe = if p.is_file() { p } else { PathBuf::from("deno") };
            run_version(&exe, "--version").map(|l| l.split_whitespace().nth(1).unwrap_or(&l).to_string())
        }
        "ffmpeg" => run_version(&ffmpeg_path(), "-version").map(|l| l.trim_start_matches("ffmpeg version ").split_whitespace().next().unwrap_or("").to_string()),
        _ => None,
    }
}
/// The newest release (asked of GitHub at most once an hour).
fn tool_latest(id: &str) -> Option<String> {
    static C: OnceLock<Mutex<HashMap<String, (u64, String)>>> = OnceLock::new();
    let repo = match id {
        "ytdlp" if tool_prefs().channel == "nightly" => "yt-dlp/yt-dlp-nightly-builds",
        "ytdlp" => "yt-dlp/yt-dlp",
        "deno" => "denoland/deno",
        _ => return None,
    };
    let cache = C.get_or_init(Default::default);
    if let Some((at, v)) = cache.lock().get(repo) {
        if now() < at + 3600 {
            return Some(v.clone());
        }
    }
    let v: Value = web_long().get(&net(&format!("https://api.github.com/repos/{repo}/releases/latest"))).header("User-Agent", "Meowzter").header("Accept", "application/vnd.github+json").call().ok()?.body_mut().read_json().ok()?;
    let tag = v["tag_name"].as_str()?.trim_start_matches('v').to_string();
    cache.lock().insert(repo.into(), (now(), tag.clone()));
    Some(tag)
}
/// Download into a file, counting for the progress ring.
fn fetch_counted(id: &str, url: &str, to: &std::path::Path) -> Result<()> {
    let mut resp = web_long().get(&net(url)).header("User-Agent", "Meowzter").call()?;
    if resp.status().as_u16() != 200 {
        return Err(anyhow!("{} answered {}", url.split('/').nth(2).unwrap_or(""), resp.status()));
    }
    let total = resp.headers().get("content-length").and_then(|v| v.to_str().ok()).and_then(|s| s.parse().ok()).unwrap_or(0);
    if let Some(j) = tool_jobs().lock().get_mut(id) {
        j.total = total;
        j.done = 0;
    }
    let mut out = std::fs::File::create(to)?;
    let mut body = resp.body_mut().with_config().limit(900 * 1024 * 1024).reader();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = body.read(&mut buf)?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n])?;
        if let Some(j) = tool_jobs().lock().get_mut(id) {
            j.done += n as u64;
        }
    }
    Ok(())
}
/// Put a new copy in place of the old: beside it first, then swapped (a running copy can't be
/// overwritten on Windows; it's moved aside instead).
fn swap_in(new: &std::path::Path, to: &std::path::Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(new, std::fs::Permissions::from_mode(0o755));
    }
    if to.exists() && std::fs::remove_file(to).is_err() {
        let old = to.with_extension("old");
        let _ = std::fs::remove_file(&old);
        std::fs::rename(to, &old).map_err(|_| anyhow!("It's in use right now; try again in a moment"))?;
    }
    std::fs::rename(new, to)?;
    Ok(())
}
/// Get the newest copy of a tool (blocking).
fn update_tool(id: &str) -> Result<()> {
    let dir = tools_dir();
    std::fs::create_dir_all(&dir)?;
    {
        let mut j = tool_jobs().lock();
        let e = j.entry(id.to_string()).or_default();
        if e.busy {
            return Ok(());
        }
        *e = ToolJob { busy: true, ..Default::default() };
    }
    let r = (|| -> Result<()> {
        match id {
            "ytdlp" => {
                let file = if cfg!(windows) { "yt-dlp.exe" } else if cfg!(target_os = "macos") { "yt-dlp_macos" } else if cfg!(target_arch = "aarch64") { "yt-dlp_linux_aarch64" } else { "yt-dlp_linux" };
                let repo = if tool_prefs().channel == "nightly" { "yt-dlp/yt-dlp-nightly-builds" } else { "yt-dlp/yt-dlp" };
                let exe = dir.join(if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" });
                let new = dir.join("yt-dlp.new");
                fetch_counted(id, &format!("https://github.com/{repo}/releases/latest/download/{file}"), &new)?;
                swap_in(&new, &exe)?;
                let _ = std::fs::write(dir.join("yt-dlp.updated"), b"");
            }
            "deno" => {
                let target = if cfg!(windows) {
                    "x86_64-pc-windows-msvc"
                } else if cfg!(target_os = "macos") {
                    if cfg!(target_arch = "aarch64") { "aarch64-apple-darwin" } else { "x86_64-apple-darwin" }
                } else if cfg!(target_arch = "aarch64") {
                    "aarch64-unknown-linux-gnu"
                } else {
                    "x86_64-unknown-linux-gnu"
                };
                let zipf = dir.join("deno.zip");
                fetch_counted(id, &format!("https://github.com/denoland/deno/releases/latest/download/deno-{target}.zip"), &zipf)?;
                let name = if cfg!(windows) { "deno.exe" } else { "deno" };
                let new = dir.join("deno.new");
                {
                    let mut z = zip::ZipArchive::new(std::fs::File::open(&zipf)?)?;
                    let mut e = z.by_name(name)?;
                    let mut out = std::fs::File::create(&new)?;
                    std::io::copy(&mut e, &mut out)?;
                }
                let _ = std::fs::remove_file(&zipf);
                swap_in(&new, &deno_path())?;
            }
            "ffmpeg" => fetch_ffmpeg(&dir)?,
            _ => return Err(anyhow!("No such tool")),
        }
        Ok(())
    })();
    let mut j = tool_jobs().lock();
    let e = j.entry(id.to_string()).or_default();
    e.busy = false;
    match &r {
        Ok(()) => {
            e.error.clear();
            e.ok_at = now();
        }
        Err(er) => e.error = er.to_string(),
    }
    r
}
async fn tools_list() -> Json<Value> {
    let v = tokio::task::spawn_blocking(|| {
        let jobs = tool_jobs().lock().clone();
        let one = |id: &str, name: &str, what: &str| {
            let have = tool_version(id);
            let latest = if id == "ffmpeg" { None } else { tool_latest(id) };
            let job = jobs.get(id).cloned().unwrap_or_default();
            json!({ "id": id, "name": name, "what": what, "version": have, "latest": latest, "current": have.is_some() && (latest.is_none() || latest == have), "busy": job.busy, "done": job.done, "total": job.total, "error": job.error })
        };
        let c = yt_conf();
        json!({
            "tools": [
                one("ytdlp", "yt-dlp", "Plays and downloads songs from YouTube and other sites"),
                one("deno", "Deno", "Lets yt-dlp read YouTube's player"),
                one("ffmpeg", "ffmpeg", "Converts audio"),
            ],
            "prefs": tool_prefs(),
            "youtube": { "v": c.v, "at": c.at, "ytdlp_first": c.ytdlp_first, "apps": c.apps.len() },
        })
    })
    .await
    .unwrap_or_else(|_| json!({ "tools": [] }));
    Json(v)
}
#[derive(Deserialize)]
struct ToolReq {
    id: String,
}
async fn tools_update(Json(r): Json<ToolReq>) -> Json<Value> {
    let ids: Vec<String> = if r.id == "all" { vec!["ytdlp".into(), "deno".into()] } else { vec![r.id] };
    std::thread::spawn(move || {
        for id in ids {
            let _ = update_tool(&id);
        }
    });
    Json(json!({ "ok": true }))
}
async fn tools_settings(Json(p): Json<ToolPrefs>) -> Json<Value> {
    let _ = std::fs::create_dir_all(tools_dir());
    let _ = std::fs::write(tools_dir().join("settings.json"), serde_json::to_vec(&p).unwrap_or_default());
    Json(json!({ "ok": true }))
}
/// (v39) Settings → Helper tools → Test: every step of getting a song from YouTube, tried on one
/// short, long-lived video, each with what went wrong. Says where streaming is stuck.
async fn tools_test() -> Json<Value> {
    let steps = tokio::task::spawn_blocking(|| {
        let mut out = vec![];
        let id = "jNQXAC9IVRw";
        let ytv = tool_version("ytdlp");
        out.push(json!({ "step": "yt-dlp", "ok": ytv.is_some(), "detail": ytv.clone().unwrap_or_else(|| "Not here yet: Update gets it".into()) }));
        let dv = tool_version("deno");
        out.push(json!({ "step": "Deno (for YouTube)", "ok": dv.is_some(), "detail": dv.unwrap_or_else(|| "Not here yet: Update gets it".into()) }));
        let c = yt_conf();
        out.push(json!({ "step": "YouTube settings", "ok": true, "detail": if c.v > 0 { format!("v{} from GitHub{}", c.v, if c.ytdlp_first { ", yt-dlp first" } else { "" }) } else { "built in".to_string() } }));
        benched().lock().clear();
        match yt_direct("__test", id) {
            Ok(_) => out.push(json!({ "step": "YouTube directly", "ok": true, "detail": "Works" })),
            Err(e) => out.push(json!({ "step": "YouTube directly", "ok": false, "detail": e.to_string() })),
        }
        benched().lock().clear();
        if let Some(exe) = ytdl_exe() {
            let mut cmd = Command::new(exe);
            cmd.arg(format!("https://music.youtube.com/watch?v={id}")).args(["--no-warnings", "--no-playlist", "--simulate", "--print", "%(format_id)s %(ext)s", "-f", &c.format]).args(js_runtime_args()).args(&c.ytdlp_args);
            cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).stdin(Stdio::null());
            hide(&mut cmd);
            match cmd.output() {
                Ok(o) if o.status.success() => out.push(json!({ "step": "YouTube through yt-dlp", "ok": true, "detail": format!("Works ({})", String::from_utf8_lossy(&o.stdout).trim()) })),
                Ok(o) => {
                    let e = String::from_utf8_lossy(&o.stderr);
                    let line = e.lines().rev().find(|l| l.contains("ERROR")).unwrap_or(e.lines().last().unwrap_or("It stopped")).replace("ERROR: ", "");
                    out.push(json!({ "step": "YouTube through yt-dlp", "ok": false, "detail": line.chars().take(300).collect::<String>() }));
                }
                Err(e) => out.push(json!({ "step": "YouTube through yt-dlp", "ok": false, "detail": e.to_string() })),
            }
        }
        out
    })
    .await
    .unwrap_or_default();
    Json(json!({ "steps": steps }))
}
async fn yt_conf_now() -> Response {
    match tokio::task::spawn_blocking(refresh_yt_conf).await {
        Ok(Ok(changed)) => Json(json!({ "ok": true, "changed": changed, "v": yt_conf().v })).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
/// ffmpeg's static builds: BtbN's for Windows and Linux, evermeet's for macOS. Only ffmpeg and
/// ffprobe are kept.
fn fetch_ffmpeg(dir: &PathBuf) -> Result<()> {
    let (url, arch) = if cfg!(windows) {
        ("https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip", "zip")
    } else if cfg!(target_os = "macos") {
        ("https://evermeet.cx/ffmpeg/getrelease/zip", "zip")
    } else if cfg!(target_arch = "aarch64") {
        ("https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linuxarm64-gpl.tar.xz", "tar.xz")
    } else {
        ("https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz", "tar.xz")
    };
    let tmp = dir.join("ffmpeg-dl");
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp)?;
    let file = tmp.join(format!("ffmpeg.{arch}"));
    download_to(url, &file)?;
    // Windows 10+ and macOS ship bsdtar, which opens zips too
    let mut c = Command::new("tar");
    c.arg(if arch == "zip" { "-xf" } else { "-xJf" }).arg(&file).arg("-C").arg(&tmp);
    hide(&mut c);
    let ok = c.status().map(|s| s.success()).unwrap_or(false);
    if !ok && cfg!(windows) {
        let mut p = Command::new("powershell");
        p.args(["-NoProfile", "-Command", &format!("Expand-Archive -Force -LiteralPath '{}' -DestinationPath '{}'", file.display(), tmp.display())]);
        hide(&mut p);
        p.status()?;
    }
    let names = if cfg!(windows) { ["ffmpeg.exe", "ffprobe.exe"] } else { ["ffmpeg", "ffprobe"] };
    let mut found = false;
    let mut stack = vec![tmp.clone()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d)?.flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else if let Some(n) = p.file_name().and_then(|n| n.to_str()) {
                if names.contains(&n) {
                    let to = dir.join(n);
                    let _ = std::fs::remove_file(&to);
                    std::fs::rename(&p, &to).or_else(|_| std::fs::copy(&p, &to).map(|_| ()))?;
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        let _ = std::fs::set_permissions(&to, std::fs::Permissions::from_mode(0o755));
                    }
                    found |= n.starts_with("ffmpeg");
                }
            }
        }
    }
    let _ = std::fs::remove_dir_all(&tmp);
    if !found {
        return Err(anyhow!("the download didn't have ffmpeg in it"));
    }
    Ok(())
}

#[cfg(test)]
mod live_tests {
    use super::*;
    #[test]
    fn live_titles() {
        assert!(is_live("Yellow (Live at Glastonbury 2016)"));
        assert!(is_live("Me Niego Estar Solo - En Vivo"));
        assert!(is_live("About a Girl (MTV Unplugged)"));
        assert!(!is_live("Olive Tree"));
        assert!(!is_live("Live Forever"));
        assert!(is_live("Easy Lover (Extended Dance Remix)"));
        assert!(is_live("Song - Radio Edit"));
        assert!(!is_live("Song (Original Mix)"));
        assert_eq!(unlive("Easy Lover (Extended Dance Remix)"), "Easy Lover");
        assert!(!is_live("Live and Let Die"));
        assert!(is_live("Live at Wembley Stadium"));
        assert!(!is_live("Live Through This"));
        assert_eq!(unlive("Yellow (Live at Glastonbury 2016)"), "Yellow");
        assert_eq!(unlive("Me Niego Estar Solo - En Vivo"), "Me Niego Estar Solo");
        assert_eq!(unlive("Song [Live] (Remastered)"), "Song (Remastered)");
        assert_eq!(unlive("Delivery"), "Delivery");
        assert_eq!(unlive("Song (Remastered) (Live)"), "Song (Remastered)");
    }
}

// ---------------------------------------------------------------- whole albums, downloaded by the server

/// An album fetched from the streaming sources: three songs at a time into a holding folder, onto
/// the library once every song is in. It runs here, not in the window, so closing the window (or
/// reloading it) doesn't stop it.
#[derive(Clone, serde::Serialize)]
pub struct AlbumJob {
    pub id: String,
    pub album: String,
    pub artist: String,
    pub cover: String,
    pub total: usize,
    pub done: usize,
    pub failed: Vec<String>,
    /// active | done | held (some didn't come; waiting for keep or ×) | cancelled
    pub state: String,
    pub started: u64,
    #[serde(skip)]
    stage: String,
}
fn ajobs() -> &'static Mutex<Vec<AlbumJob>> {
    static J: OnceLock<Mutex<Vec<AlbumJob>>> = OnceLock::new();
    J.get_or_init(|| Mutex::new(vec![]))
}
pub fn album_jobs() -> Vec<AlbumJob> {
    let mut l = ajobs().lock();
    l.retain(|j| j.state == "active" || j.state == "held" || now() < j.started + 6 * 3600);
    l.clone()
}
async fn json_of(r: Response) -> Value {
    let ok = r.status().is_success();
    let b = axum::body::to_bytes(r.into_body(), 4 * 1024 * 1024).await.unwrap_or_default();
    let v: Value = serde_json::from_slice(&b).unwrap_or(Value::Null);
    if ok { v } else { json!({ "error": v["error"].as_str().unwrap_or("failed") }) }
}
async fn commit(stage: &str, keep: bool) -> Value {
    json_of(keep_commit(Json(CommitReq { stage: stage.to_string(), keep })).await).await
}
async fn album_start(Json(r): Json<Value>) -> Response {
    let tracks: Vec<Value> = r["tracks"].as_array().cloned().unwrap_or_default();
    if tracks.is_empty() {
        return bad(StatusCode::BAD_REQUEST, "No songs");
    }
    let s = |k: &str| r[k].as_str().unwrap_or_default().to_string();
    let id = format!("{:x}", now() * 1000 + (tracks.len() as u64) + rand_u16() as u64);
    let job = AlbumJob { id: id.clone(), album: s("album"), artist: s("artist"), cover: s("cover"), total: tracks.len(), done: 0, failed: vec![], state: "active".into(), started: now(), stage: format!("web-{id}") };
    let (stage, artist, album) = (job.stage.clone(), job.artist.clone(), job.album.clone());
    ajobs().lock().insert(0, job);
    let jid = id.clone();
    tokio::spawn(async move {
        let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(3));
        let mut hs = vec![];
        for (i, t) in tracks.into_iter().enumerate() {
            let (sem, jid, stage, artist, album) = (sem.clone(), jid.clone(), stage.clone(), artist.clone(), album.clone());
            hs.push(tokio::spawn(async move {
                let _p = sem.acquire().await;
                let live = |jid: &str| ajobs().lock().iter().any(|j| j.id == jid && j.state == "active");
                if !live(&jid) {
                    return;
                }
                let g = |k: &str| t[k].as_str().unwrap_or_default().to_string();
                let title = g("title");
                let p = json_of(play(Json(PlayReq { src: g("src"), id: g("id"), url: g("url"), artist: if g("artist").is_empty() { artist.clone() } else { g("artist") }, title: title.clone(), ms: t["ms"].as_u64().unwrap_or(0) })).await).await;
                let ok = match p["key"].as_str() {
                    Some(key) if live(&jid) => {
                        let k = json_of(keep(Json(KeepReq { key: key.to_string(), artist: if g("artist").is_empty() { artist.clone() } else { g("artist") }, title: title.clone(), album: album.clone(), stage, track: t["no"].as_u64().unwrap_or(i as u64 + 1) as u32, album_artist: artist.clone(), dir: String::new() })).await).await;
                        k["error"].is_null()
                    }
                    _ => false,
                };
                if let Some(j) = ajobs().lock().iter_mut().find(|j| j.id == jid) {
                    if ok {
                        j.done += 1;
                    } else if j.state == "active" {
                        j.failed.push(title);
                    }
                }
            }));
        }
        for h in hs {
            let _ = h.await;
        }
        let (state, stage) = {
            let l = ajobs().lock();
            let Some(j) = l.iter().find(|j| j.id == jid) else { return };
            (j.state.clone(), j.stage.clone())
        };
        if state != "active" {
            return;
        }
        let all = ajobs().lock().iter().find(|j| j.id == jid).map(|j| j.failed.is_empty()).unwrap_or(false);
        if all {
            commit(&stage, true).await;
        }
        if let Some(j) = ajobs().lock().iter_mut().find(|j| j.id == jid) {
            j.state = if all { "done".into() } else { "held".into() };
        }
    });
    Json(json!({ "id": id })).into_response()
}
fn rand_u16() -> u16 {
    let mut b = [0u8; 2];
    let _ = getrandom::getrandom(&mut b);
    u16::from_le_bytes(b)
}
/// `keep`: what came goes into the library; otherwise it's stopped and thrown away.
pub async fn album_end(id: &str, keep_it: bool) -> Value {
    let stage = {
        let mut l = ajobs().lock();
        let Some(j) = l.iter_mut().find(|j| j.id == id) else { return json!({ "ok": true }) };
        if keep_it && j.done == 0 {
            j.state = "cancelled".into();
        } else {
            j.state = if keep_it { "done".into() } else { "cancelled".into() };
        }
        j.stage.clone()
    };
    let v = commit(&stage, keep_it).await;
    if !keep_it {
        ajobs().lock().retain(|j| j.id != id);
    }
    v
}
async fn album_list() -> Json<Value> {
    Json(json!({ "jobs": album_jobs() }))
}
async fn album_cancel(axum::extract::Path(id): axum::extract::Path<String>) -> Json<Value> {
    Json(album_end(&id, false).await)
}
async fn album_keep(axum::extract::Path(id): axum::extract::Path<String>) -> Json<Value> {
    Json(album_end(&id, true).await)
}

#[cfg(test)]
mod version_tests {
    #[test]
    fn versions() {
        use super::version_words as v;
        assert_eq!(v("Ahora Quien - Salsa Version").into_iter().collect::<Vec<_>>(), vec!["salsa"]);
        assert_eq!(v("Desvelado (Versión Acústica)").len(), 1); // (acústica: the version word, not "versión")
        assert!(v("Song (Remastered 2011)").is_empty());
        assert!(v("Song (feat. Someone)").is_empty());
        assert!(v("Song").is_empty());
    }
    #[test]
    fn picks_the_version() {
        let items = vec![
            serde_json::json!({"title": "Ahora Quien", "artist": "Marc Anthony", "ms": 300000}),
            serde_json::json!({"title": "Ahora Quien (Salsa Version)", "artist": "Marc Anthony", "ms": 290000}),
        ];
        let b = super::best(&items, "Marc Anthony", "Ahora Quien - Salsa Version", 290000).unwrap();
        assert_eq!(b["title"], "Ahora Quien (Salsa Version)");
        let b = super::best(&items, "Marc Anthony", "Ahora Quien", 300000).unwrap();
        assert_eq!(b["title"], "Ahora Quien");
    }
}
