//! Playlists from other streaming services — YouTube Music / YouTube, Apple Music, Deezer, Spotify
//! (connected or not), and anything else as a CSV or a plain list — plus turning a link to an album or
//! a song on any of them into "artist + album" or "artist + title", for searching Soulseek.
//!
//! None of these services is asked for audio: only names, so the songs can be found among your own
//! files or on Soulseek.

use super::{json, now, on, web, Value};
use anyhow::{anyhow, Result};
use axum::{
    extract::Path as AxPath,
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use serde::Deserialize;
use std::sync::OnceLock;
use std::time::Duration;

pub const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/// Where the other services keep their pictures (shown through /api/spotify/img, which keeps a copy).
pub const IMG_HOSTS: &[&str] = &["dzcdn.net", "mzstatic.com", "ytimg.com", "googleusercontent.com", "ggpht.com", "bcbits.com", "sndcdn.com", "resources.tidal.com", "billboard.com", "officialcharts.com", "spotifycdn.com", "scdn.co"];

pub fn routes<S: Clone + Send + Sync + 'static>() -> Router<S> {
    Router::new()
        .route("/api/import/playlists", get(list))
        .route("/api/import/playlist", post(import_link))
        .route("/api/import/text", post(import_text))
        .route("/api/import/playlist/{id}", delete(remove).put(edit))
        .route("/api/import/refresh/{id}", post(refresh))
        .route("/api/resolve", post(resolve))
        .route("/api/import/album-of", post(albums_of))
        .route("/api/radio", post(radio))
        .route("/api/related-artists", get(related_artists))
        .route("/api/translate", post(translate))
        .route("/api/artist", get(artist_page))
        .route("/api/releases", get(releases))
        .route("/api/search/catalog", get(catalog))
        .route("/api/release/tracks", get(release_tracks))
        .route("/api/charts/{source}", get(super::charts::chart))
}

fn bad(code: StatusCode, msg: impl ToString) -> Response {
    (code, Json(json!({ "error": msg.to_string() }))).into_response()
}

// ---------------------------------------------------------------- fetching

/// For tests: every request to the outside world goes to a stand-in server instead.
pub fn net(u: &str) -> String {
    match std::env::var("CDSHELF_NET_MOCK") {
        Ok(m) if !m.is_empty() => format!("{m}/__/{}", u.split_once("://").map(|x| x.1).unwrap_or(u)),
        _ => u.to_string(),
    }
}
/// The value of `attr` in the first `tag` after the start of `chunk` (`<img … src="…">`).
pub fn attr_after(chunk: &str, tag: &str, attr: &str) -> Option<String> {
    let i = chunk.find(tag)?;
    let t = &chunk[i..];
    let t = &t[..t.find('>')?];
    let pat = format!(" {attr}=\"");
    let j = t.find(&pat)? + pat.len();
    Some(html_unescape(&t[j..j + t[j..].find('"')?]))
}
/// A public playlist's songs, from any service this file knows.
pub fn fetch_public(url: &str) -> Result<Vec<Value>> {
    Ok(fetch(url)?.tracks)
}
fn host(u: &str) -> &str {
    u.split_once("://").map(|x| x.1).unwrap_or(u).split(['/', '?', '#']).next().unwrap_or("")
}
pub fn get_text(url: &str) -> Result<String> {
    let send = || web().get(&net(url)).header("User-Agent", UA).header("Accept-Language", "en-US,en;q=0.9").call();
    let mut r = send().or_else(|e| if e.to_string().contains("isconnected") { send() } else { Err(e) }).map_err(|e| anyhow!("Couldn't reach {}: {e}", host(url)))?;
    let s = r.status().as_u16();
    if s == 404 {
        return Err(anyhow!("{} says that doesn't exist (or it's private)", host(url)));
    }
    if s >= 400 {
        return Err(anyhow!("{} answered {s}", host(url)));
    }
    Ok(r.body_mut().with_config().limit(40 * 1024 * 1024).read_to_string()?)
}
pub fn get_json(url: &str) -> Result<Value> {
    Ok(serde_json::from_str(&get_text(url)?)?)
}
pub fn post_json(url: &str, body: &Value, headers: &[(&str, &str)]) -> Result<Value> {
    let mut req = web().post(&net(url)).header("User-Agent", UA).header("Content-Type", "application/json");
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    let mut r = req.send_json(body).map_err(|e| anyhow!("Couldn't reach {}: {e}", host(url)))?;
    let s = r.status().as_u16();
    if s >= 400 {
        return Err(anyhow!("{} answered {s}", host(url)));
    }
    Ok(r.body_mut().with_config().limit(40 * 1024 * 1024).read_json::<Value>()?)
}
/// Short links (link.deezer.com/s/…, spotify.link/…, youtu.be/…) are followed to where they lead.
fn unshorten(url: &str) -> String {
    static NOREDIR: OnceLock<ureq::Agent> = OnceLock::new();
    let a = NOREDIR.get_or_init(|| ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(15))).max_redirects(0).http_status_as_error(false).build().new_agent());
    let mut u = url.to_string();
    for _ in 0..5 {
        let h = host(&u).to_lowercase();
        let short = ["link.deezer.com", "deezer.page.link", "spotify.link", "spoti.fi", "youtu.be", "on.soundcloud.com", "tidal.link", "amzn.to", "a.co"].iter().any(|s| h == *s);
        if !short {
            break;
        }
        if h == "youtu.be" {
            let id = u.split("youtu.be/").nth(1).unwrap_or("").split(['?', '&', '#']).next().unwrap_or("");
            return format!("https://www.youtube.com/watch?v={id}");
        }
        match a.get(&net(&u)).header("User-Agent", UA).call() {
            Ok(r) => match r.headers().get("location").and_then(|l| l.to_str().ok()) {
                Some(l) if l.starts_with("http") => u = l.to_string(),
                _ => break,
            },
            Err(_) => break,
        }
    }
    u
}

// ---------------------------------------------------------------- little parsers (no regex crate)

pub fn between<'a>(s: &'a str, a: &str, b: &str) -> Option<&'a str> {
    let i = s.find(a)? + a.len();
    let j = s[i..].find(b)? + i;
    Some(&s[i..j])
}
pub fn query_param(url: &str, k: &str) -> Option<String> {
    let q = url.split_once('?')?.1.split('#').next().unwrap_or("");
    q.split('&').find_map(|kv| {
        let (a, b) = kv.split_once('=')?;
        (a == k).then(|| pct_decode(b))
    })
}
fn pct_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(std::str::from_utf8(&b[i + 1..i + 3]).unwrap_or(""), 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(if b[i] == b'+' { b' ' } else { b[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}
pub fn html_unescape(s: &str) -> String {
    s.replace("&amp;", "&").replace("&quot;", "\"").replace("&#39;", "'").replace("&#x27;", "'").replace("&lt;", "<").replace("&gt;", ">").replace("&nbsp;", " ")
}
/// `<meta property="og:title" content="…">` (either attribute order).
pub fn meta(html: &str, name: &str) -> Option<String> {
    for tag in html.split("<meta").skip(1) {
        let tag = tag.split('>').next().unwrap_or("");
        let named = [format!("property=\"{name}\""), format!("name=\"{name}\""), format!("property='{name}'"), format!("name='{name}'")].iter().any(|p| tag.contains(p.as_str()));
        if named {
            if let Some(c) = between(tag, "content=\"", "\"").or_else(|| between(tag, "content='", "'")) {
                return Some(html_unescape(c).trim().to_string());
            }
        }
    }
    None
}
/// All the digits that follow each occurrence of `pat` (in order, without repeats).
fn ids_after(s: &str, pat: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    let mut rest = s;
    while let Some(i) = rest.find(pat) {
        rest = &rest[i + pat.len()..];
        let d: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !d.is_empty() && !out.contains(&d) {
            out.push(d);
        }
    }
    out
}
/// Every object in a JSON tree that has key `k`, depth first, in document order.
pub fn find_all<'a>(v: &'a Value, k: &str, out: &mut Vec<&'a Value>) {
    match v {
        Value::Object(m) => {
            if let Some(x) = m.get(k) {
                out.push(x);
            }
            for (_, x) in m {
                find_all(x, k, out);
            }
        }
        Value::Array(a) => {
            for x in a {
                find_all(x, k, out);
            }
        }
        _ => {}
    }
}
pub fn runs_text(v: &Value) -> String {
    if let Some(s) = v["simpleText"].as_str() {
        return s.to_string();
    }
    v["runs"].as_array().map(|r| r.iter().filter_map(|x| x["text"].as_str()).collect::<String>()).unwrap_or_default()
}
pub fn mmss(s: &str) -> Option<u64> {
    let p: Vec<u64> = s.trim().split(':').map(|x| x.parse().ok()).collect::<Option<Vec<_>>>()?;
    Some(match p.len() {
        2 => (p[0] * 60 + p[1]) * 1000,
        3 => (p[0] * 3600 + p[1] * 60 + p[2]) * 1000,
        _ => return None,
    })
}

pub fn track(title: &str, artist: &str, album: &str, ms: u64, url: &str, thumb: &str) -> Value {
    json!({ "title": title.trim(), "artist": artist.trim(), "album": album.trim(), "ms": ms, "url": url, "thumb": thumb })
}

// ---------------------------------------------------------------- the services

pub struct Got {
    pub service: &'static str,
    pub kind: &'static str, // playlist | album | track
    pub id: String,
    pub name: String,
    pub owner: String,
    pub description: String,
    pub image: String,
    pub url: String,
    pub tracks: Vec<Value>,
    pub note: String,
}
impl Got {
    pub fn new(service: &'static str, kind: &'static str, id: String, url: &str) -> Self {
        Got { service, kind, id, name: String::new(), owner: String::new(), description: String::new(), image: String::new(), url: url.to_string(), tracks: vec![], note: String::new() }
    }
}

/// Deezer: an open API, no sign-in needed.
fn deezer(url: &str) -> Result<Got> {
    let path = url.split_once("deezer.com").map(|x| x.1).unwrap_or("");
    let seg: Vec<&str> = path.split(['/', '?', '#']).filter(|s| !s.is_empty()).collect();
    let (kind, id) = ["playlist", "album", "track"].iter().find_map(|k| seg.iter().position(|s| s == k).and_then(|i| seg.get(i + 1)).map(|id| (*k, id.to_string()))).ok_or_else(|| anyhow!("That Deezer link isn't a playlist, album or song"))?;
    let api = "https://api.deezer.com";
    let mut g = Got::new("deezer", if kind == "playlist" { "playlist" } else if kind == "album" { "album" } else { "track" }, id.clone(), url);
    let to_track = |t: &Value, album: &str| track(t["title"].as_str().unwrap_or_default(), t["artist"]["name"].as_str().unwrap_or_default(), t["album"]["title"].as_str().unwrap_or(album), t["duration"].as_u64().unwrap_or(0) * 1000, t["link"].as_str().unwrap_or_default(), t["album"]["cover_small"].as_str().unwrap_or_default());
    match kind {
        "track" => {
            let t = get_json(&format!("{api}/track/{id}"))?;
            if t["error"].is_object() {
                return Err(anyhow!("Deezer doesn't know that song"));
            }
            g.name = t["title"].as_str().unwrap_or_default().to_string();
            g.tracks.push(to_track(&t, ""));
        }
        "album" => {
            let a = get_json(&format!("{api}/album/{id}"))?;
            if a["error"].is_object() {
                return Err(anyhow!("Deezer doesn't know that album"));
            }
            g.name = a["title"].as_str().unwrap_or_default().to_string();
            g.owner = a["artist"]["name"].as_str().unwrap_or_default().to_string();
            g.image = a["cover_medium"].as_str().unwrap_or_default().to_string();
            for t in a["tracks"]["data"].as_array().cloned().unwrap_or_default() {
                g.tracks.push(to_track(&t, &g.name));
            }
        }
        _ => {
            let p = get_json(&format!("{api}/playlist/{id}"))?;
            if p["error"].is_object() {
                return Err(anyhow!("Deezer doesn't show that playlist (is it private?)"));
            }
            g.name = p["title"].as_str().unwrap_or_default().to_string();
            g.owner = p["creator"]["name"].as_str().unwrap_or_default().to_string();
            g.description = p["description"].as_str().unwrap_or_default().to_string();
            g.image = p["picture_medium"].as_str().unwrap_or_default().to_string();
            let total = p["nb_tracks"].as_u64().unwrap_or(0) as usize;
            let mut next = Some(format!("{api}/playlist/{id}/tracks?index=0&limit=100"));
            while let Some(u) = next.take() {
                let page = get_json(&u)?;
                for t in page["data"].as_array().cloned().unwrap_or_default() {
                    g.tracks.push(to_track(&t, ""));
                }
                next = page["next"].as_str().map(|s| s.replace("http://", "https://")).filter(|_| g.tracks.len() < total.max(1) && g.tracks.len() < 10_000);
            }
        }
    }
    Ok(g)
}

/// Apple Music: the web page names the songs; iTunes' open lookup gives each one's album and length.
fn apple(url: &str) -> Result<Got> {
    let path = url.split_once("music.apple.com").map(|x| x.1).unwrap_or("");
    let seg: Vec<&str> = path.split(['/', '?', '#']).filter(|s| !s.is_empty()).collect();
    let cc = seg.first().filter(|s| s.len() == 2).copied().unwrap_or("us").to_string();
    let lookup = |ids: &[String]| -> Result<Vec<Value>> {
        let mut out = vec![];
        for chunk in ids.chunks(150) {
            let v = get_json(&format!("https://itunes.apple.com/lookup?id={}&country={cc}&entity=song", chunk.join(",")))?;
            out.extend(v["results"].as_array().cloned().unwrap_or_default());
        }
        Ok(out)
    };
    let it_track = |r: &Value| track(r["trackName"].as_str().unwrap_or_default(), r["artistName"].as_str().unwrap_or_default(), r["collectionName"].as_str().unwrap_or_default(), r["trackTimeMillis"].as_u64().unwrap_or(0), r["trackViewUrl"].as_str().unwrap_or_default(), r["artworkUrl60"].as_str().unwrap_or_default());
    if let Some(song) = query_param(url, "i").filter(|s| s.chars().all(|c| c.is_ascii_digit())) {
        let mut g = Got::new("apple", "track", song.clone(), url);
        let r = lookup(&[song])?;
        let t = r.iter().find(|x| x["wrapperType"] == "track").ok_or_else(|| anyhow!("Apple doesn't know that song"))?;
        g.name = t["trackName"].as_str().unwrap_or_default().to_string();
        g.tracks.push(it_track(t));
        return Ok(g);
    }
    let kind = if seg.contains(&"playlist") { "playlist" } else if seg.contains(&"album") { "album" } else if seg.contains(&"song") { "track" } else { return Err(anyhow!("That Apple Music link isn't a playlist, album or song")) };
    let last = seg.last().copied().unwrap_or_default().to_string();
    let mut g = Got::new("apple", kind, last.clone(), url);
    if kind == "album" || kind == "track" {
        let r = lookup(&[last])?;
        if kind == "album" {
            let c = r.iter().find(|x| x["wrapperType"] == "collection").ok_or_else(|| anyhow!("Apple doesn't know that album"))?;
            g.name = c["collectionName"].as_str().unwrap_or_default().to_string();
            g.owner = c["artistName"].as_str().unwrap_or_default().to_string();
            g.image = c["artworkUrl100"].as_str().unwrap_or_default().to_string();
        }
        g.tracks = r.iter().filter(|x| x["wrapperType"] == "track").map(it_track).collect();
        if kind == "track" {
            g.name = g.tracks.first().and_then(|t| t["title"].as_str()).unwrap_or_default().to_string();
        }
        return Ok(g);
    }
    // a playlist: its page lists the songs (as links to each one)
    let html = get_text(url)?;
    g.name = meta(&html, "og:title").or_else(|| meta(&html, "apple:title")).unwrap_or_else(|| "Apple Music playlist".into());
    g.name = g.name.trim_end_matches(" on Apple Music").trim_end_matches(" - Apple Music").trim().to_string();
    g.description = meta(&html, "og:description").unwrap_or_default();
    g.image = meta(&html, "og:image").unwrap_or_default();
    let mut ids = vec![];
    for pat in ["/song/", "\\/song\\/"] {
        let mut rest = html.as_str();
        while let Some(i) = rest.find(pat) {
            rest = &rest[i + pat.len()..];
            // …/song/<slug>/<id>
            let end = rest.find(['"', '\'', '<', ' ', '?']).unwrap_or(rest.len());
            let id = rest[..end].trim_end_matches('\\').rsplit('/').next().unwrap_or("").to_string();
            if !id.is_empty() && id.chars().all(|c| c.is_ascii_digit()) && !ids.contains(&id) {
                ids.push(id);
            }
        }
    }
    for id in ids_after(&html, "\"songId\":\"").into_iter().chain(ids_after(&html, "\"storeAdamID\":\"")) {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    if ids.is_empty() {
        return Err(anyhow!("Couldn't read that playlist's songs from Apple Music (is it shared publicly?)"));
    }
    let found = lookup(&ids)?;
    for id in &ids {
        if let Some(r) = found.iter().find(|x| x["wrapperType"] == "track" && x["trackId"].as_u64().map(|n| n.to_string()).as_deref() == Some(id.as_str())) {
            g.tracks.push(it_track(r));
        }
    }
    if ids.len() >= 100 {
        g.note = "Apple's web page only lists the first songs of a long playlist.".into();
    }
    Ok(g)
}

/// What music.youtube.com's own page says about itself: its client version and a visitor id, which
/// its API wants to see (as ytmusicapi does it). Looked up once a run.
pub fn ytm_client() -> (String, String) {
    static C: OnceLock<(String, String)> = OnceLock::new();
    C.get_or_init(|| {
        let page = get_text("https://music.youtube.com/").unwrap_or_default();
        let ver = between(&page, "\"INNERTUBE_CLIENT_VERSION\":\"", "\"").map(String::from).unwrap_or_else(|| {
            // 1.YYYYMMDD.01.00, today's date (days → civil date, Howard Hinnant's method)
            let z = (now() / 86400) as i64 + 719_468;
            let era = z.div_euclid(146_097);
            let doe = z - era * 146_097;
            let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
            let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
            let mp = (5 * doy + 2) / 153;
            let d = doy - (153 * mp + 2) / 5 + 1;
            let m = if mp < 10 { mp + 3 } else { mp - 9 };
            let y = yoe + era * 400 + i64::from(m <= 2);
            format!("1.{y:04}{m:02}{d:02}.01.00")
        });
        let visitor = between(&page, "\"VISITOR_DATA\":\"", "\"").unwrap_or("").to_string();
        (ver, visitor)
    })
    .clone()
}
/// The next page's token at the end of a list of rows (in either of the shapes YouTube has used).
fn yt_token(rows: &[Value]) -> Option<String> {
    let last = rows.last()?;
    if !last["continuationItemRenderer"].is_object() {
        return None;
    }
    let mut c = vec![];
    find_all(last, "continuationCommand", &mut c);
    c.iter().find_map(|t| t["token"].as_str().map(String::from))
}

/// YouTube Music (and YouTube playlists): asked the way music.youtube.com asks itself.
fn youtube(url: &str) -> Result<Got> {
    let list = query_param(url, "list").or_else(|| url.split("/browse/VL").nth(1).map(|s| s.split(['?', '&', '#']).next().unwrap_or("").to_string()));
    let video = query_param(url, "v");
    let Some(list) = list.filter(|l| !l.is_empty() && !l.starts_with("RD")) else {
        // a single video / song (or an endless "radio" mix, which isn't a playlist): the video itself
        let id = video.ok_or_else(|| anyhow!("That YouTube link isn't a playlist or a song"))?;
        let o = get_json(&format!("https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D{id}"))?;
        let mut g = Got::new("youtube", "track", id.clone(), url);
        let (artist, title) = split_video_title(o["title"].as_str().unwrap_or_default(), o["author_name"].as_str().unwrap_or_default());
        g.name = title.clone();
        g.tracks.push(track(&title, &artist, "", 0, url, o["thumbnail_url"].as_str().unwrap_or_default()));
        return Ok(g);
    };
    let (ver, visitor) = ytm_client();
    let ctx = json!({ "client": { "clientName": "WEB_REMIX", "clientVersion": ver, "hl": "en", "gl": "US" }, "user": {} });
    let mut hdr = vec![("Origin", "https://music.youtube.com"), ("Referer", "https://music.youtube.com/"), ("X-Origin", "https://music.youtube.com")];
    if !visitor.is_empty() {
        hdr.push(("X-Goog-Visitor-Id", visitor.as_str()));
    }
    let endpoint = "https://music.youtube.com/youtubei/v1/browse?alt=json";
    let mut g = Got::new("youtube", "playlist", list.clone(), url);
    let browse_id = if list.starts_with("VL") { list.clone() } else { format!("VL{list}") };
    let v = post_json(endpoint, &json!({ "context": ctx, "browseId": browse_id }), &hdr)?;
    // the title, from whichever header the page uses
    for k in ["musicResponsiveHeaderRenderer", "musicDetailHeaderRenderer", "musicEditablePlaylistDetailHeaderRenderer", "musicImmersiveHeaderRenderer"] {
        let mut hs = vec![];
        find_all(&v, k, &mut hs);
        let Some(h) = hs.first() else { continue };
        let mut t = runs_text(&h["title"]);
        if t.is_empty() {
            let mut inner = vec![];
            find_all(h, "title", &mut inner);
            t = inner.iter().map(|x| runs_text(x)).find(|s| !s.is_empty()).unwrap_or_default();
        }
        if t.is_empty() {
            continue;
        }
        g.name = t;
        g.owner = runs_text(&h["straplineTextOne"]);
        if g.owner.is_empty() {
            g.owner = runs_text(&h["subtitle"]).split(" • ").last().unwrap_or("").to_string();
        }
        let mut d = vec![];
        find_all(h, "musicDescriptionShelfRenderer", &mut d);
        g.description = d.first().map(|x| runs_text(&x["description"])).unwrap_or_default();
        let mut th = vec![];
        find_all(h, "thumbnails", &mut th);
        g.image = th.iter().filter_map(|t| t.as_array()?.last()?["url"].as_str()).next().unwrap_or("").to_string();
        break;
    }
    let album_playlist = list.starts_with("OLAK5uy_") || list.starts_with("VLOLAK5uy_");
    // the songs: the playlist shelf's rows, then more rows a page at a time
    let mut shelves = vec![];
    find_all(&v, "musicPlaylistShelfRenderer", &mut shelves);
    if shelves.is_empty() {
        find_all(&v, "musicShelfRenderer", &mut shelves);
    }
    let mut rows: Vec<Value> = shelves.first().and_then(|s| s["contents"].as_array().cloned()).unwrap_or_default();
    let mut old_token = shelves.first().and_then(|s| s["continuations"][0]["nextContinuationData"]["continuation"].as_str().map(String::from));
    let mut seen = std::collections::HashSet::new();
    let hint = if album_playlist { g.name.clone() } else { String::new() };
    for _ in 0..200 {
        for r in &rows {
            if let Some(t) = r.get("musicResponsiveListItemRenderer").and_then(|it| yt_item(it, &hint)) {
                g.tracks.push(t);
            }
        }
        let Some(tok) = yt_token(&rows).or_else(|| old_token.take()).filter(|t| seen.insert(t.clone())) else { break };
        let Ok(next) = post_json(endpoint, &json!({ "context": ctx, "continuation": tok }), &hdr) else { break };
        rows = next["onResponseReceivedActions"][0]["appendContinuationItemsAction"]["continuationItems"].as_array().cloned().unwrap_or_default();
        if rows.is_empty() {
            let c = &next["continuationContents"]["musicPlaylistShelfContinuation"];
            rows = c["contents"].as_array().cloned().unwrap_or_default();
            old_token = c["continuations"][0]["nextContinuationData"]["continuation"].as_str().map(String::from);
        }
        if rows.is_empty() {
            break;
        }
    }
    if g.name.is_empty() {
        if let Ok(o) = get_json(&format!("https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fplaylist%3Flist%3D{list}")) {
            g.name = o["title"].as_str().unwrap_or_default().to_string();
            g.owner = o["author_name"].as_str().unwrap_or_default().to_string();
        }
    }
    if g.tracks.is_empty() {
        return Err(anyhow!("Couldn't read that playlist's songs from YouTube (is it public or unlisted?)"));
    }
    if album_playlist {
        g.kind = "album";
        if g.owner.is_empty() {
            g.owner = g.tracks[0]["artist"].as_str().unwrap_or_default().to_string();
        }
        let owner = g.owner.clone();
        for t in g.tracks.iter_mut().filter(|t| t["artist"].as_str().is_none_or(str::is_empty)) {
            t["artist"] = json!(owner);
        }
    }
    Ok(g)
}
/// One row of a YouTube Music list: title, artists, album, length.
pub fn yt_item(it: &Value, album_hint: &str) -> Option<Value> {
    let cols = it["flexColumns"].as_array()?;
    let col = |i: usize| &cols.get(i).map(|c| &c["musicResponsiveListItemFlexColumnRenderer"]["text"]).unwrap_or(&Value::Null)["runs"];
    let title: String = col(0).as_array()?.iter().filter_map(|r| r["text"].as_str()).collect();
    if title.trim().is_empty() {
        return None;
    }
    let (mut artists, mut album) = (vec![], String::new());
    let mut plain: Vec<String> = vec![];
    let mut flex_dur = 0u64;
    for i in 1..cols.len() {
        for r in col(i).as_array().cloned().unwrap_or_default() {
            let text = r["text"].as_str().unwrap_or_default().to_string();
            let kind = r["navigationEndpoint"]["browseEndpoint"]["browseEndpointContextSupportedConfigs"]["browseEndpointContextMusicConfig"]["pageType"].as_str().unwrap_or_default();
            match kind {
                "MUSIC_PAGE_TYPE_ARTIST" | "MUSIC_PAGE_TYPE_USER_CHANNEL" => artists.push(text),
                "MUSIC_PAGE_TYPE_ALBUM" => album = text,
                _ => {
                    let t = text.trim();
                    if let Some(d) = mmss(t) {
                        flex_dur = d;
                    }
                    if !t.is_empty() && t != "•" && t != "&" && t != "," && mmss(t).is_none() && !t.ends_with("views") && !t.ends_with("plays") {
                        plain.push(t.to_string());
                    }
                }
            }
        }
    }
    let mut artist = if artists.is_empty() { plain.first().cloned().unwrap_or_default() } else { artists.join(", ") };
    if album.is_empty() && !album_hint.is_empty() {
        album = album_hint.to_string();
    }
    let mut title = title;
    if artist.ends_with(" - Topic") {
        artist = artist.trim_end_matches(" - Topic").to_string();
    } else if album.is_empty() && title.contains(" - ") {
        // an ordinary upload: "Artist - Song (Official Video)"
        let (a, t) = split_video_title(&title, &artist);
        artist = a;
        title = t;
    }
    let dur = it["fixedColumns"].as_array().and_then(|f| f.first()).map(|f| runs_text(&f["musicResponsiveListItemFixedColumnRenderer"]["text"])).and_then(|s| mmss(&s)).unwrap_or(flex_dur);
    let vid = it["playlistItemData"]["videoId"].as_str().map(String::from).or_else(|| {
        let mut w = vec![];
        find_all(it, "watchEndpoint", &mut w);
        w.iter().find_map(|x| x["videoId"].as_str().map(String::from))
    });
    let mut th = vec![];
    find_all(it, "thumbnails", &mut th);
    let thumb = th.iter().filter_map(|t| t.as_array()?.first()?["url"].as_str()).next().unwrap_or("");
    let url = vid.map(|v| format!("https://music.youtube.com/watch?v={v}")).unwrap_or_default();
    Some(track(&title, &artist, &album, dur, &url, thumb))
}
/// "Artist - Song (Official Music Video)" → ("Artist", "Song").
pub fn split_video_title(title: &str, channel: &str) -> (String, String) {
    let clean = |s: &str| {
        let mut s = s.to_string();
        for junk in ["(Official Music Video)", "(Official Video)", "(Official Audio)", "[Official Music Video]", "[Official Video]", "[Official Audio]", "(Lyric Video)", "(Lyrics)", "[Lyrics]", "(Visualizer)", "(Audio)", "(HD)", "[HD]", "(4K)", "(Official Lyric Video)"] {
            s = s.replace(junk, "");
        }
        s.trim().to_string()
    };
    let ch = channel.trim_end_matches(" - Topic").trim_end_matches("VEVO").trim();
    if let Some((a, t)) = title.split_once(" - ").or_else(|| title.split_once(" – ")).or_else(|| title.split_once(" — ")) {
        return (a.trim().to_string(), clean(t));
    }
    (ch.to_string(), clean(title))
}

/// Spotify: through the connected account when there is one, else the public embed page.
fn spotify(url: &str) -> Result<Got> {
    let path = url.split_once("spotify.com").map(|x| x.1).unwrap_or("");
    let seg: Vec<&str> = path.split(['/', '?', '#']).filter(|s| !s.is_empty() && !s.starts_with("intl-")).collect();
    let (kind, id) = ["playlist", "album", "track"].iter().find_map(|k| seg.iter().position(|s| s == k).and_then(|i| seg.get(i + 1)).map(|id| (*k, id.to_string()))).ok_or_else(|| anyhow!("That Spotify link isn't a playlist, album or song"))?;
    if !super::safe_id(&id) {
        return Err(anyhow!("That Spotify link looks wrong"));
    }
    let mut g = Got::new("spotify", kind, id.clone(), url);
    let connected = on().conn.lock().spotify.is_some();
    if connected {
        let base = super::api_base();
        let ok = (|| -> Result<()> {
            match kind {
                "playlist" => {
                    let p = super::sp_get(&format!("{base}/v1/playlists/{id}?fields=name,description,owner,images"))?;
                    g.name = p["name"].as_str().unwrap_or_default().into();
                    g.owner = p["owner"]["display_name"].as_str().unwrap_or_default().into();
                    g.description = p["description"].as_str().unwrap_or_default().into();
                    g.image = p["images"][0]["url"].as_str().unwrap_or_default().into();
                    g.tracks = super::playlist_tracks(&id)?.into_iter().map(|t| track(t["title"].as_str().unwrap_or_default(), t["artist"].as_str().unwrap_or_default(), t["album"].as_str().unwrap_or_default(), t["ms"].as_u64().unwrap_or(0), t["url"].as_str().unwrap_or_default(), t["thumb"].as_str().unwrap_or_default())).collect();
                }
                "album" => {
                    let a = super::sp_get(&format!("{base}/v1/albums/{id}"))?;
                    g.name = a["name"].as_str().unwrap_or_default().into();
                    g.owner = super::artists(&a["artists"]);
                    g.image = a["images"][0]["url"].as_str().unwrap_or_default().into();
                    for t in a["tracks"]["items"].as_array().cloned().unwrap_or_default() {
                        g.tracks.push(track(t["name"].as_str().unwrap_or_default(), &super::artists(&t["artists"]), &g.name, t["duration_ms"].as_u64().unwrap_or(0), t["external_urls"]["spotify"].as_str().unwrap_or_default(), ""));
                    }
                }
                _ => {
                    let t = super::sp_get(&format!("{base}/v1/tracks/{id}"))?;
                    g.name = t["name"].as_str().unwrap_or_default().into();
                    g.tracks.push(track(&g.name, &super::artists(&t["artists"]), t["album"]["name"].as_str().unwrap_or_default(), t["duration_ms"].as_u64().unwrap_or(0), url, ""));
                }
            }
            Ok(())
        })();
        if ok.is_ok() && (!g.tracks.is_empty() || kind != "playlist") {
            return Ok(g);
        }
    }
    // the public embed page carries a small JSON description of the playlist / album / song
    let html = get_text(&format!("https://open.spotify.com/embed/{kind}/{id}"))?;
    let data = between(&html, "<script id=\"__NEXT_DATA__\" type=\"application/json\">", "</script>").ok_or_else(|| anyhow!("Couldn't read that from Spotify — connect Spotify in Settings for playlists"))?;
    let v: Value = serde_json::from_str(data)?;
    let mut ents = vec![];
    find_all(&v, "entity", &mut ents);
    let e = ents.into_iter().find(|e| e.is_object()).ok_or_else(|| anyhow!("Couldn't read that from Spotify"))?;
    g.name = e["name"].as_str().or(e["title"].as_str()).unwrap_or_default().into();
    g.owner = e["subtitle"].as_str().unwrap_or_default().into();
    g.image = e["coverArt"]["sources"][0]["url"].as_str().unwrap_or_default().into();
    let album = if kind == "album" { g.name.clone() } else { String::new() };
    for t in e["trackList"].as_array().cloned().unwrap_or_default() {
        let uri = t["uri"].as_str().unwrap_or_default();
        let turl = uri.strip_prefix("spotify:track:").map(|i| format!("https://open.spotify.com/track/{i}")).unwrap_or_default();
        g.tracks.push(track(t["title"].as_str().unwrap_or_default(), &t["subtitle"].as_str().unwrap_or_default().replace('\u{a0}', " "), &album, t["duration"].as_u64().unwrap_or(0), &turl, ""));
    }
    if kind == "track" && g.tracks.is_empty() {
        let artist = e["artists"].as_array().map(|a| a.iter().filter_map(|x| x["name"].as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_else(|| g.owner.clone());
        g.tracks.push(track(&g.name, &artist, "", e["duration"].as_u64().unwrap_or(0), url, ""));
    }
    if kind == "playlist" && !connected {
        g.note = "Spotify's public page doesn't name each song's album; connect Spotify in Settings for albums.".into();
    }
    Ok(g)
}

/// Any other link (Tidal, Amazon Music, Qobuz, Bandcamp, SoundCloud, …): Odesli names what it points
/// at; failing that, the page's own title.
fn other(url: &str) -> Result<Got> {
    let mut g = Got::new("other", "track", String::new(), url);
    if let Ok(v) = get_json(&format!("https://api.song.link/v1-alpha.1/links?userCountry=US&url={}", super::pct(url))) {
        let key = v["entityUniqueId"].as_str().unwrap_or_default();
        let e = &v["entitiesByUniqueId"][key];
        if e.is_object() {
            g.kind = if e["type"] == "album" { "album" } else { "track" };
            g.name = e["title"].as_str().unwrap_or_default().into();
            let artist = e["artistName"].as_str().unwrap_or_default();
            if g.kind == "album" {
                g.owner = artist.into();
            } else {
                g.tracks.push(track(&g.name, artist, "", 0, url, ""));
            }
            g.image = e["thumbnailUrl"].as_str().unwrap_or_default().into();
            return Ok(g);
        }
    }
    let html = get_text(url)?;
    let title = meta(&html, "og:title").or_else(|| between(&html, "<title>", "</title>").map(|s| html_unescape(s.trim()))).ok_or_else(|| anyhow!("Couldn't tell what that link is"))?;
    let musician = meta(&html, "music:musician_description").or_else(|| meta(&html, "twitter:audio:artist_name"));
    let desc = meta(&html, "og:description").unwrap_or_default();
    // "Album, by Artist" (Bandcamp) · "Album by Artist" · "Artist - Album"
    let (name, artist) = if let Some((a, b)) = title.split_once(", by ") { (a.to_string(), b.to_string()) } else if let Some((a, b)) = title.rsplit_once(" by ") { (a.to_string(), b.to_string()) } else if let Some(m) = musician { (title.clone(), m) } else if let Some((a, b)) = title.split_once(" - ") { (b.to_string(), a.to_string()) } else { (title.clone(), String::new()) };
    let album_like = url.contains("/album") || desc.to_lowercase().contains("album");
    g.kind = if album_like { "album" } else { "track" };
    g.name = name.trim().into();
    g.image = meta(&html, "og:image").unwrap_or_default();
    if album_like {
        g.owner = artist.trim().into();
    } else {
        g.tracks.push(track(&g.name, &artist, "", 0, url, ""));
    }
    Ok(g)
}

pub(crate) fn fetch(url: &str) -> Result<Got> {
    let url = unshorten(url.trim());
    let h = host(&url).to_lowercase();
    if !url.starts_with("http") {
        return Err(anyhow!("Paste a link that starts with https://"));
    }
    if h.ends_with("deezer.com") {
        deezer(&url)
    } else if h == "music.apple.com" || h == "itunes.apple.com" || h == "geo.music.apple.com" {
        apple(&url.replace("itunes.apple.com", "music.apple.com").replace("geo.music.apple.com", "music.apple.com"))
    } else if h.ends_with("youtube.com") {
        youtube(&url)
    } else if h.ends_with("spotify.com") {
        spotify(&url)
    } else if h.ends_with("soundcloud.com") {
        super::websrc::sc_playlist(&url)
    } else if h.ends_with("bandcamp.com") && (url.contains("/album/") || url.contains("/track/")) {
        super::websrc::bc_album(&url)
    } else if h.contains("tidal.com") && url.contains("/playlist/") {
        Err(anyhow!("Tidal only shows playlists to apps you sign in to. Export it as a CSV (TuneMyMusic or Soundiiz do this for free) and import the file instead."))
    } else if (h.contains("music.amazon.") || h.contains("amazon.")) && url.contains("playlist") {
        Err(anyhow!("Amazon Music only shows playlists to apps you sign in to. Export it as a CSV (TuneMyMusic or Soundiiz do this for free) and import the file instead."))
    } else {
        other(&url)
    }
}

/// The cover of the album a song is on (for charts and songs that come without a picture).
pub fn song_cover(artist: &str, title: &str) -> Option<String> {
    let first = artist.split([',', '&']).next().unwrap_or(artist).trim();
    let strict = super::pct(&format!("artist:\"{}\" track:\"{}\"", first.replace('"', ""), title.replace('"', "")));
    let loose = super::pct(&format!("{first} {title}"));
    for q in [strict, loose] {
        if let Ok(v) = get_json(&format!("https://api.deezer.com/search?limit=3&q={q}")) {
            if let Some(u) = v["data"].as_array().and_then(|a| a.iter().find_map(|t| t["album"]["cover_medium"].as_str().filter(|s| !s.is_empty()).map(String::from))) {
                return Some(super::lookup::upsize(&u, 600)); // (v29) 600 px, not Deezer's 250 px "medium"
            }
        }
    }
    // YouTube Music has nearly everything (its pictures come small; ask for a bigger one)
    let hit = super::websrc::ytm_search(&format!("{first} {title}"), false).ok()?.into_iter().next()?;
    let t = hit["thumb"].as_str()?.to_string();
    Some(super::lookup::upsize(&t, 600))
}

/// A song's album, when the service didn't say: asked of Deezer's open search.
fn album_of(artist: &str, title: &str) -> Option<String> {
    let q = super::pct(&format!("artist:\"{}\" track:\"{}\"", artist.replace('"', ""), title.replace('"', "")));
    let v = get_json(&format!("https://api.deezer.com/search?limit=3&q={q}")).ok()?;
    v["data"].as_array()?.iter().find_map(|t| t["album"]["title"].as_str().filter(|s| !s.is_empty()).map(String::from))
}

// ---------------------------------------------------------------- stored playlists

fn store_path() -> std::path::PathBuf {
    on().dir.join("imported-playlists.json")
}
pub fn load() -> Vec<Value> {
    std::fs::read(store_path()).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v["playlists"].as_array().cloned()).unwrap_or_default()
}
pub fn save(list: &[Value]) {
    let p = store_path();
    let tmp = p.with_extension("json.tmp");
    if std::fs::write(&tmp, serde_json::to_vec_pretty(&json!({ "playlists": list })).unwrap_or_default()).is_ok() {
        let _ = std::fs::rename(&tmp, &p);
    }
}
pub fn as_playlist(g: Got) -> Value {
    json!({
        "id": format!("{}:{}", g.service, if g.id.is_empty() { super::uuid4() } else { g.id }),
        "service": g.service, "kind": g.kind, "name": if g.name.is_empty() { "Imported playlist".to_string() } else { g.name },
        "owner": g.owner, "description": g.description, "image": g.image, "url": g.url, "note": g.note,
        "tracks": g.tracks, "imported_at": now(),
    })
}
pub fn upsert(p: Value) -> Value {
    let mut list = load();
    let id = p["id"].clone();
    list.retain(|x| x["id"] != id);
    list.insert(0, p.clone());
    save(&list);
    p
}

async fn list() -> Json<Value> {
    Json(json!({ "playlists": tokio::task::spawn_blocking(load).await.unwrap_or_default() }))
}

#[derive(Deserialize)]
struct LinkReq {
    url: String,
    /// just look it up, don't keep it
    #[serde(default)]
    peek: bool,
}
async fn import_link(Json(r): Json<LinkReq>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<Value> {
        let g = fetch(&r.url)?;
        if g.tracks.is_empty() {
            return Err(anyhow!("That {} has no songs that could be read", if g.kind == "album" { "album" } else { "playlist" }));
        }
        let p = as_playlist(g);
        Ok(if r.peek { p } else { upsert(p) })
    })
    .await;
    match res {
        Ok(Ok(p)) => Json(p).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct TextReq {
    name: String,
    text: String,
}
/// A CSV export (Exportify, TuneMyMusic, Soundiiz, …) or a plain list, one song a line:
/// "Artist - Title", "Title by Artist", or "Artist, Title, Album".
pub fn parse_list(text: &str) -> Vec<Value> {
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let Some(first) = lines.first() else { return vec![] };
    let sep = if first.matches('\t').count() >= 1 { '\t' } else if first.matches(';').count() > first.matches(',').count() { ';' } else { ',' };
    let head: Vec<String> = split_csv(first, sep).iter().map(|h| h.trim().to_lowercase()).collect();
    let col = |names: &[&str]| head.iter().position(|h| names.iter().any(|n| h == n || h.starts_with(n)));
    let (ct, ca, cal, cd) = (
        col(&["track name", "track title", "title", "song", "name", "track"]),
        col(&["artist name(s)", "artist name", "artists", "artist"]),
        col(&["album name", "album title", "album"]),
        col(&["duration (ms)", "track duration (ms)", "duration_ms", "duration"]),
    );
    let mut out = vec![];
    if let (Some(ct), Some(ca)) = (ct, ca) {
        for l in &lines[1..] {
            let f = split_csv(l, sep);
            let g = |i: Option<usize>| i.and_then(|i| f.get(i)).map(|s| s.trim().to_string()).unwrap_or_default();
            let title = g(Some(ct));
            if title.is_empty() {
                continue;
            }
            let artist = g(Some(ca)).replace(';', ", ");
            let dur = g(cd);
            let ms = dur.parse::<u64>().ok().map(|n| if n < 10_000 { n * 1000 } else { n }).or_else(|| mmss(&dur)).unwrap_or(0);
            out.push(track(&title, &artist, &g(cal), ms, "", ""));
        }
        return out;
    }
    for l in lines {
        let l = l.trim_start_matches(|c: char| c.is_ascii_digit() || c == '.' || c == ')' || c == ' ' || false);
        let (artist, title) = if let Some((a, t)) = l.split_once(" - ").or_else(|| l.split_once(" – ")).or_else(|| l.split_once(" — ")) {
            (a.to_string(), t.to_string())
        } else if let Some((t, a)) = l.rsplit_once(" by ") {
            (a.to_string(), t.to_string())
        } else if l.contains('\t') || l.matches(',').count() >= 1 {
            let f = split_csv(l, if l.contains('\t') { '\t' } else { ',' });
            (f.first().cloned().unwrap_or_default(), f.get(1).cloned().unwrap_or_default())
        } else {
            (String::new(), l.to_string())
        };
        if !title.trim().is_empty() {
            out.push(track(&title, &artist, "", 0, "", ""));
        }
    }
    out
}
fn split_csv(line: &str, sep: char) -> Vec<String> {
    let mut out = vec![];
    let mut cur = String::new();
    let mut q = false;
    let mut it = line.chars().peekable();
    while let Some(c) = it.next() {
        match c {
            '"' if q && it.peek() == Some(&'"') => {
                cur.push('"');
                it.next();
            }
            '"' => q = !q,
            c if c == sep && !q => out.push(std::mem::take(&mut cur)),
            c => cur.push(c),
        }
    }
    out.push(cur);
    out
}
async fn import_text(Json(r): Json<TextReq>) -> Response {
    let tracks = parse_list(&r.text);
    if tracks.is_empty() {
        return bad(StatusCode::BAD_REQUEST, "No songs found in that — one song a line, like “Artist - Title”, or a CSV with title and artist columns.");
    }
    let mut g = Got::new("list", "playlist", super::uuid4(), "");
    g.name = if r.name.trim().is_empty() { "Imported list".into() } else { r.name.trim().into() };
    g.tracks = tracks;
    Json(upsert(as_playlist(g))).into_response()
}
/// Change a kept playlist in place: its songs (a new order, or songs added) or its name.
async fn edit(AxPath(id): AxPath<String>, Json(r): Json<Value>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<Value> {
        let mut l = load();
        let p = l.iter_mut().find(|x| x["id"].as_str() == Some(&id)).ok_or_else(|| anyhow!("Not found"))?;
        if let Some(t) = r.get("tracks").filter(|t| t.is_array()) {
            p["tracks"] = t.clone();
        }
        if let Some(n) = r.get("name").and_then(|n| n.as_str()).filter(|n| !n.trim().is_empty()) {
            p["name"] = json!(n.trim());
        }
        for k in ["shared", "members"] {
            if let Some(v) = r.get(k) {
                p[k] = v.clone();
            }
        }
        let out = p.clone();
        save(&l);
        Ok(out)
    })
    .await;
    match res {
        Ok(Ok(p)) => Json(p).into_response(),
        Ok(Err(e)) => bad(StatusCode::NOT_FOUND, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
async fn remove(AxPath(id): AxPath<String>) -> Json<Value> {
    let _ = tokio::task::spawn_blocking(move || {
        let mut l = load();
        l.retain(|x| x["id"].as_str() != Some(&id));
        save(&l);
    })
    .await;
    Json(json!({ "ok": true }))
}
async fn refresh(AxPath(id): AxPath<String>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<Value> {
        let old = load().into_iter().find(|x| x["id"].as_str() == Some(&id)).ok_or_else(|| anyhow!("Not found"))?;
        let url = old["url"].as_str().unwrap_or_default().to_string();
        if url.is_empty() {
            return Err(anyhow!("This list was pasted in, so there's nothing to update it from"));
        }
        let browser = old["cookies"].as_str().unwrap_or_default().to_string();
        let mut p = as_playlist(if browser.is_empty() { fetch(&url)? } else { super::websrc::yt_refresh(&url, &browser)? });
        if !browser.is_empty() {
            p["cookies"] = json!(browser);
            p["id"] = old["id"].clone();
            p["name"] = old["name"].clone();
        }
        Ok(upsert(p))
    })
    .await;
    match res {
        Ok(Ok(p)) => Json(p).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// ---------------------------------------------------------------- links → what to search Soulseek for

#[derive(Deserialize)]
struct ResolveReq {
    url: String,
}
/// What a link points at, in the words a Soulseek search needs: for a song, its artist, title and (if
/// it can be found) album; for an album, artist and title; for a playlist, its songs.
async fn resolve(Json(r): Json<ResolveReq>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<Value> {
        let g = fetch(&r.url)?;
        Ok(match g.kind {
            "playlist" => json!({ "kind": "playlist", "service": g.service, "playlist": as_playlist(g) }),
            "album" => {
                let artist = if g.owner.is_empty() { g.tracks.first().and_then(|t| t["artist"].as_str()).unwrap_or_default().to_string() } else { g.owner.clone() };
                let (service, name, image, n) = (g.service, g.name.clone(), g.image.clone(), g.tracks.len());
                // its songs too, for showing it as a list (a SoundCloud artist's album)
                json!({ "kind": "album", "service": service, "artist": artist, "album": name, "image": image, "tracks": n, "playlist": as_playlist(g) })
            }
            _ => {
                let t = g.tracks.first().cloned().unwrap_or(Value::Null);
                let (artist, title) = (t["artist"].as_str().unwrap_or_default().to_string(), t["title"].as_str().unwrap_or(&g.name).to_string());
                let mut album = t["album"].as_str().unwrap_or_default().to_string();
                if album.is_empty() && !artist.is_empty() {
                    album = album_of(&artist, &title).unwrap_or_default();
                }
                json!({ "kind": "track", "service": g.service, "artist": artist, "title": title, "album": album, "ms": t["ms"] })
            }
        })
    })
    .await;
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct AlbumsReq {
    tracks: Vec<Value>,
}
/// The albums of songs whose service didn't name them (`{artist, title}` each → album or "").
async fn albums_of(Json(r): Json<AlbumsReq>) -> Json<Value> {
    let out = tokio::task::spawn_blocking(move || {
        r.tracks.iter().take(400).map(|t| json!(album_of(t["artist"].as_str().unwrap_or_default(), t["title"].as_str().unwrap_or_default()).unwrap_or_default())).collect::<Vec<_>>()
    })
    .await
    .unwrap_or_default();
    Json(json!({ "albums": out }))
}

// ---------------------------------------------------------------- an artist's records, a release's songs

static CACHE: OnceLock<parking_lot::Mutex<std::collections::HashMap<String, (u64, Value)>>> = OnceLock::new();
/// Remembered answers (a day), so opening the same album or artist again asks nobody.
pub fn cached(key: &str, f: impl FnOnce() -> Result<Value>) -> Result<Value> {
    let c = CACHE.get_or_init(Default::default);
    if let Some((at, v)) = c.lock().get(key) {
        if now() < at + 86_400 {
            return Ok(v.clone());
        }
    }
    let v = f()?;
    // (v30) "found nothing" isn't remembered: the next try asks again
    if v.get("tracks").is_some_and(|t| t.as_array().is_some_and(|a| a.is_empty())) { return Ok(v); }
    c.lock().insert(key.to_string(), (now(), v.clone()));
    Ok(v)
}
pub fn same(a: &str, b: &str) -> bool {
    let n = |s: &str| s.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect::<String>();
    n(a) == n(b)
}

/// New albums, EPs and singles from the artists in your library (Deezer's catalogue): everything out in
/// the last `days` days (60 unless asked), newest first. Each artist is looked up once a day.
async fn releases(axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>) -> Response {
    let artists: Vec<String> = q.get("artists").map(|a| a.split('|').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).take(600).collect()).unwrap_or_default();
    let days: i64 = q.get("days").and_then(|d| d.parse().ok()).unwrap_or(60).clamp(1, 365);
    let r = tokio::task::spawn_blocking(move || {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
        let cutoff = {
            // yyyy-mm-dd of `days` ago
            let z = (now - days * 86400).div_euclid(86400) + 719468;
            let era = z.div_euclid(146097);
            let doe = z - era * 146097;
            let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
            let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
            let mp = (5 * doy + 2) / 153;
            let d = doy - (153 * mp + 2) / 5 + 1;
            let m = if mp < 10 { mp + 3 } else { mp - 9 };
            let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
            format!("{y:04}-{m:02}-{d:02}")
        };
        let day = now / 86400;
        let out = parking_lot::Mutex::new(Vec::<Value>::new());
        let next = std::sync::atomic::AtomicUsize::new(0);
        std::thread::scope(|sc| {
            for _ in 0..4 {
                sc.spawn(|| loop {
                    let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let Some(name) = artists.get(i) else { break };
                    let got = cached(&format!("rel:{}:{day}", name.to_lowercase()), || {
                        let found = get_json(&format!("https://api.deezer.com/search/artist?limit=10&q={}", super::pct(name)))?;
                        let list = found["data"].as_array().cloned().unwrap_or_default();
                        let Some(a) = list.iter().filter(|a| same(a["name"].as_str().unwrap_or_default(), name)).max_by_key(|a| a["nb_fan"].as_u64().unwrap_or(0)).cloned() else { return Ok(json!([])) };
                        let page = get_json(&format!("https://api.deezer.com/artist/{}/albums?limit=50", a["id"]))?;
                        Ok(json!(page["data"].as_array().cloned().unwrap_or_default().iter().map(|x| json!({ "artist": a["name"], "id": x["id"], "title": x["title"], "date": x["release_date"], "type": x["record_type"], "cover": x["cover_medium"], "cover_big": x["cover_xl"] })).collect::<Vec<_>>()))
                    });
                    if let Ok(v) = got {
                        let mut o = out.lock();
                        for x in v.as_array().cloned().unwrap_or_default() {
                            if x["date"].as_str().is_some_and(|d| *d >= *cutoff.as_str()) {
                                o.push(x);
                            }
                        }
                    }
                    std::thread::sleep(std::time::Duration::from_millis(120));
                });
            }
        });
        let mut v = out.into_inner();
        v.sort_by(|a, b| b["date"].as_str().unwrap_or_default().cmp(a["date"].as_str().unwrap_or_default()));
        json!({ "albums": v, "since": cutoff })
    })
    .await
    .unwrap_or(json!({ "albums": [] }));
    Json(r).into_response()
}

#[derive(Deserialize)]
struct ArtistQ {
    name: String,
}
/// Everything an artist has put out (from Deezer's open catalogue): albums, EPs and singles, newest first.
async fn artist_page(axum::extract::Query(q): axum::extract::Query<ArtistQ>) -> Response {
    let name = q.name.trim().to_string();
    let r = tokio::task::spawn_blocking(move || {
        cached(&format!("artist:{}", name.to_lowercase()), || {
            let found = get_json(&format!("https://api.deezer.com/search/artist?limit=25&q={}", super::pct(&name)))?;
            let list = found["data"].as_array().cloned().unwrap_or_default();
            // the same name can belong to several acts: the real one is the one people listen to
            let a = list.iter().filter(|a| same(a["name"].as_str().unwrap_or_default(), &name)).max_by_key(|a| a["nb_fan"].as_u64().unwrap_or(0)).or(list.first()).cloned().ok_or_else(|| anyhow!("Couldn't find {name} online"))?;
            let id = a["id"].as_u64().unwrap_or(0);
            let mut albums = vec![];
            let mut next = Some(format!("https://api.deezer.com/artist/{id}/albums?limit=100"));
            while let Some(u) = next.take() {
                let page = get_json(&u)?;
                for x in page["data"].as_array().cloned().unwrap_or_default() {
                    albums.push(json!({
                        "id": x["id"], "title": x["title"], "year": x["release_date"].as_str().and_then(|d| d.get(..4)).unwrap_or(""),
                        "date": x["release_date"], "type": x["record_type"], "cover": x["cover_medium"], "cover_big": x["cover_xl"], "explicit": x["explicit_lyrics"],
                    }));
                }
                next = page["next"].as_str().map(|s| s.replace("http://", "https://")).filter(|_| albums.len() < 400);
            }
            albums.sort_by(|a, b| b["date"].as_str().unwrap_or_default().cmp(a["date"].as_str().unwrap_or_default()));
            let s = |v: &Value| v.as_str().unwrap_or_default().to_string();
            let top: Vec<Value> = get_json(&format!("https://api.deezer.com/artist/{id}/top?limit=10"))
                .ok()
                .and_then(|v| v["data"].as_array().cloned())
                .unwrap_or_default()
                .iter()
                .map(|t| track(&s(&t["title"]), &s(&t["artist"]["name"]), &s(&t["album"]["title"]), t["duration"].as_u64().unwrap_or(0) * 1000, &s(&t["link"]), &s(&t["album"]["cover_medium"])))
                .collect();
            let related: Vec<Value> = get_json(&format!("https://api.deezer.com/artist/{id}/related?limit=10"))
                .ok()
                .and_then(|v| v["data"].as_array().cloned())
                .unwrap_or_default()
                .iter()
                .map(|r| json!({ "name": s(&r["name"]), "picture": s(&r["picture_medium"]) }))
                .collect();
            // YouTube Music lists the newest releases sooner, and what they're featured on
            let mut appears = vec![];
            let mut top = top;
            let yr = super::websrc::ytm_artist(&name);
            if let Err(e) = &yr {
                eprintln!("  (YouTube Music artist page for {name}: {e})");
            }
            if let Ok(y) = yr {
                for x in y["albums"].as_array().cloned().unwrap_or_default() {
                    let t = x["title"].as_str().unwrap_or_default();
                    if !albums.iter().any(|a| same(a["title"].as_str().unwrap_or_default(), t)) {
                        albums.push(json!({ "title": t, "year": x["year"], "date": x["year"], "type": x["type"], "cover": x["cover"], "yt": x["yt"] }));
                    }
                }
                albums.sort_by(|a, b| b["date"].as_str().unwrap_or_default().cmp(a["date"].as_str().unwrap_or_default()));
                appears = y["appears"].as_array().cloned().unwrap_or_default();
                let yt_top = y["top"].as_array().cloned().unwrap_or_default();
                if yt_top.len() >= 3 {
                    top = yt_top;
                }
            }
            Ok(json!({ "artist": { "name": a["name"], "picture": a["picture_big"], "fans": a["nb_fan"], "albums": a["nb_album"] }, "albums": albums, "appears": appears, "top": top, "related": related }))
        })
    })
    .await;
    match r {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct CatQ {
    q: String,
}
/// One search across the open catalogue: songs, albums, artists and playlists, asked side by side.
async fn catalog(axum::extract::Query(q): axum::extract::Query<CatQ>) -> Response {
    let text = q.q.trim().to_string();
    if text.is_empty() {
        return Json(json!({ "tracks": [], "albums": [], "artists": [], "playlists": [] })).into_response();
    }
    let r = tokio::task::spawn_blocking(move || {
        cached(&format!("cat:{}", text.to_lowercase()), || {
            let api = "https://api.deezer.com";
            let qq = super::pct(&text);
            let urls = [
                format!("{api}/search?limit=20&q={qq}"),
                format!("{api}/search/album?limit=16&q={qq}"),
                format!("{api}/search/artist?limit=10&q={qq}"),
                format!("{api}/search/playlist?limit=16&q={qq}"),
            ];
            let got: Vec<Value> = std::thread::scope(|s| {
                let hs: Vec<_> = urls.iter().map(|u| s.spawn(move || get_json(u).ok())).collect();
                hs.into_iter().map(|h| h.join().ok().flatten().map(|v| v["data"].clone()).unwrap_or(Value::Null)).collect()
            });
            if got.iter().all(|v| v.is_null()) {
                return Err(anyhow!("The catalogue didn't answer"));
            }
            let arr = |v: &Value| v.as_array().cloned().unwrap_or_default();
            let s = |v: &Value| v.as_str().unwrap_or_default().to_string();
            let tracks: Vec<Value> = arr(&got[0])
                .iter()
                .map(|t| {
                    let mut x = track(&s(&t["title"]), &s(&t["artist"]["name"]), &s(&t["album"]["title"]), t["duration"].as_u64().unwrap_or(0) * 1000, &s(&t["link"]), &s(&t["album"]["cover_medium"]));
                    x["explicit"] = json!(t["explicit_lyrics"].as_bool().unwrap_or(false));
                    x
                })
                .collect();
            let albums: Vec<Value> = arr(&got[1])
                .iter()
                .map(|a| json!({ "id": a["id"], "title": s(&a["title"]), "artist": s(&a["artist"]["name"]), "cover": s(&a["cover_medium"]), "tracks": a["nb_tracks"], "type": s(&a["record_type"]), "url": s(&a["link"]) }))
                .collect();
            let artists: Vec<Value> = arr(&got[2])
                .iter()
                .map(|a| json!({ "id": a["id"], "name": s(&a["name"]), "picture": s(&a["picture_medium"]), "fans": a["nb_fan"] }))
                .collect();
            let playlists: Vec<Value> = arr(&got[3])
                .iter()
                .map(|p| json!({ "id": p["id"], "name": s(&p["title"]), "owner": s(&p["user"]["name"]), "cover": s(&p["picture_medium"]), "tracks": p["nb_tracks"], "url": format!("https://www.deezer.com/playlist/{}", p["id"]) }))
                .collect();
            Ok(json!({ "tracks": tracks, "albums": albums, "artists": artists, "playlists": playlists }))
        })
    })
    .await;
    match r {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[derive(Deserialize)]
struct TrReq {
    lines: Vec<String>,
    to: String,
    /// when the lyrics are already in `to`: this language instead (Spanish ⇄ English, say)
    #[serde(default)]
    alt: String,
}
fn lang_ok(l: &str) -> bool {
    (2..=5).contains(&l.len()) && l.chars().all(|c| c.is_ascii_alphabetic() || c == '-')
}
/// One go at Google's free translator: the lines (joined by line breaks) and the language it heard.
fn gtx(lines: &[String], to: &str) -> Result<(Vec<String>, String)> {
    let mut out = vec![];
    let mut from = String::new();
    // in pieces short enough for a web address
    let mut chunks: Vec<Vec<String>> = vec![vec![]];
    let mut len = 0;
    for l in lines {
        if len + l.len() > 1500 && !chunks.last().unwrap().is_empty() {
            chunks.push(vec![]);
            len = 0;
        }
        len += l.len() + 1;
        chunks.last_mut().unwrap().push(l.clone());
    }
    for ch in chunks {
        let q = ch.join("\n");
        let v = get_json(&format!("https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl={to}&dt=t&q={}", super::pct(&q)))?;
        let text: String = v[0].as_array().map(|a| a.iter().filter_map(|s| s[0].as_str()).collect()).unwrap_or_default();
        if from.is_empty() {
            from = v[2].as_str().unwrap_or_default().to_string();
        }
        let mut got: Vec<String> = text.split('\n').map(|x| x.trim().to_string()).collect();
        if got.len() != ch.len() {
            // the line breaks didn't survive: line by line instead
            got = ch.iter().map(|l| if l.trim().is_empty() { String::new() } else { get_json(&format!("https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl={to}&dt=t&q={}", super::pct(l))).ok().and_then(|v| v[0].as_array().map(|a| a.iter().filter_map(|s| s[0].as_str()).collect::<String>())).unwrap_or_default() }).collect();
        }
        out.extend(got);
    }
    Ok((out, from))
}
/// (v37) Lyrics, line by line, in another language (kept, so each song is translated once).
async fn translate(Json(r): Json<TrReq>) -> Response {
    if r.lines.is_empty() || r.lines.len() > 400 || !lang_ok(&r.to) || (!r.alt.is_empty() && !lang_ok(&r.alt)) {
        return bad(StatusCode::BAD_REQUEST, "Nothing to translate");
    }
    use std::hash::{Hash, Hasher};
    let mut hs = std::collections::hash_map::DefaultHasher::new();
    (&r.lines, &r.to, &r.alt).hash(&mut hs);
    let key = format!("{:016x}", hs.finish());
    let file = on().dir.join("translations.json");
    static MEM: OnceLock<parking_lot::Mutex<Option<serde_json::Map<String, Value>>>> = OnceLock::new();
    let mem = MEM.get_or_init(Default::default);
    {
        let mut m = mem.lock();
        let map = m.get_or_insert_with(|| std::fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default());
        if let Some(v) = map.get(&key) {
            return Json(v.clone()).into_response();
        }
    }
    let res = tokio::task::spawn_blocking(move || -> Result<Value> {
        let (mut lines, from) = gtx(&r.lines, &r.to)?;
        let mut to = r.to.clone();
        if !r.alt.is_empty() && from.split('-').next() == r.to.split('-').next() && r.alt != r.to {
            (lines, _) = gtx(&r.lines, &r.alt)?;
            to = r.alt.clone();
        }
        Ok(json!({ "lines": lines, "from": from, "to": to }))
    })
    .await;
    match res {
        Ok(Ok(v)) => {
            let mut m = mem.lock();
            let map = m.get_or_insert_with(Default::default);
            if map.len() > 3000 {
                map.clear();
            }
            map.insert(key, v.clone());
            let _ = std::fs::write(&file, serde_json::to_vec(&*map).unwrap_or_default());
            Json(v).into_response()
        }
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, &format!("Couldn't translate: {e}")),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string()),
    }
}

#[derive(Deserialize)]
struct RelQ {
    #[serde(default)]
    artist: String,
    #[serde(default)]
    album: String,
    /// a Deezer album id, when already known
    #[serde(default)]
    id: Option<u64>,
    /// a YouTube Music album (its browse id)
    #[serde(default)]
    yt: String,
}
/// The full list of songs on a release — to show the ones your copy is missing.
/// An album's songs in order (by name, from Deezer): for numbering a song downloaded on its own.
pub fn release_list(artist: &str, album: &str) -> Result<Value> {
    release_lookup(RelQ { id: None, yt: String::new(), artist: artist.to_string(), album: album.to_string() })
}
async fn release_tracks(axum::extract::Query(q): axum::extract::Query<RelQ>) -> Response {
    let r = tokio::task::spawn_blocking(move || release_lookup(q)).await;
    match r {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}
/// (v30) The ways an album's credit and name can be written: the whole credit and its first name
/// ("Fifth House Ensemble, Eric Roth, Chris Opperman" → "Fifth House Ensemble"), the name and its
/// plain version ("DAMN. COLLECTORS EDITION." → "DAMN.").
fn credit_names(artist: &str) -> Vec<String> {
    let mut v = vec![artist.trim().to_string()];
    let first = artist.split(|c: char| c == ',' || c == ';' || c == '/' || c == '&').next().unwrap_or("").split(" feat").next().unwrap_or("").split(" ft.").next().unwrap_or("").trim().to_string();
    if !first.is_empty() && !v.contains(&first) { v.push(first); }
    v
}
fn album_names(album: &str) -> Vec<String> {
    let mut v = vec![album.trim().to_string()];
    let ed = |s: &str| { let l = s.to_lowercase(); ["deluxe", "edition", "remaster", "anniversary", "expanded", "bonus", "version", "collector", "special", "japan", "reissue"].iter().any(|w| l.contains(w)) };
    let mut b = album.to_string();
    // "(Deluxe Edition)", "[Japan]" … and " - 2011 Remaster"
    loop {
        let t = b.trim_end().to_string();
        let cut = if t.ends_with(')') || t.ends_with(']') { t.rfind(|c| c == '(' || c == '[').filter(|&i| ed(&t[i..])) } else { None }
            .or_else(|| t.rfind(" - ").filter(|&i| ed(&t[i..])));
        match cut { Some(i) => b = t[..i].to_string(), None => break }
    }
    let b = b.trim().to_string();
    if !b.is_empty() && !v.contains(&b) { v.push(b); }
    v
}
fn deezer_album_id(artist: &str, album: &str) -> Option<u64> {
    let norm = |s: &str| s.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect::<String>();
    for al in album_names(album) {
        for ar in credit_names(artist) {
            let query = super::pct(&format!("artist:\"{}\" album:\"{}\"", ar.replace('"', ""), al.replace('"', "")));
            let Ok(v) = get_json(&format!("https://api.deezer.com/search/album?limit=10&q={query}")) else { continue };
            let list = v["data"].as_array().cloned().unwrap_or_default();
            let title_ok = |x: &Value| { let t = x["title"].as_str().unwrap_or_default(); same(t, &al) || album_names(t).iter().any(|n| same(n, &al)) };
            let hit = list.iter().find(|x| title_ok(x) && norm(&artist).contains(&norm(x["artist"]["name"].as_str().unwrap_or("-"))))
                .or_else(|| list.iter().find(|x| title_ok(x)));
            if let Some(h) = hit.and_then(|h| h["id"].as_u64()) { return Some(h); }
        }
    }
    None
}
/// An album's songs from MusicBrainz or iTunes, in the same shape as Deezer's.
fn other_tracklist(artist: &str, album: &str) -> Result<Value> {
    for src in ["musicbrainz", "itunes"] {
        for al in album_names(album) {
            for ar in credit_names(artist) {
                let Ok(hits) = super::lookup::search(src, &ar, &al) else { continue };
                let mut hits: Vec<_> = hits.into_iter().filter(|h| same(&h.title, &al) || album_names(&h.title).iter().any(|n| same(n, &al))).collect();
                // the fullest edition, so the songs it's missing really are missing
                hits.sort_by_key(|h| std::cmp::Reverse(h.track_count.unwrap_or(0)));
                if let Some(h) = hits.first() {
                    if let Ok(r) = super::lookup::release(src, &h.id) {
                        if !r.tracks.is_empty() {
                            let tracks: Vec<Value> = r.tracks.iter().map(|t| json!({ "no": t.no, "disc": t.disc.max(1), "title": t.title, "ms": t.length_ms.unwrap_or(0), "artist": t.artist })).collect();
                            return Ok(json!({ "title": r.hit.title, "artist": r.hit.artist, "year": r.hit.date.get(..4).unwrap_or(""), "cover": r.hit.cover_thumb, "tracks": tracks, "source": src }));
                        }
                    }
                }
            }
        }
    }
    Ok(json!({ "tracks": [] }))
}
fn release_lookup(q: RelQ) -> Result<Value> {
    {
        cached(&format!("rel:{}:{}:{}:{}", q.id.unwrap_or(0), q.yt, q.artist.to_lowercase(), q.album.to_lowercase()), || {
            if !q.yt.is_empty() {
                return super::websrc::ytm_album(&q.yt);
            }
            let id = match q.id {
                Some(id) => id,
                None => match deezer_album_id(&q.artist, &q.album) {
                    Some(id) => id,
                    // (v30) not on Deezer under that name: MusicBrainz, then iTunes
                    None => return other_tracklist(&q.artist, &q.album),
                },
            };
            let a = get_json(&format!("https://api.deezer.com/album/{id}"))?;
            let mut tracks = vec![];
            let mut next = Some(format!("https://api.deezer.com/album/{id}/tracks?limit=200"));
            while let Some(u) = next.take() {
                let page = get_json(&u)?;
                for t in page["data"].as_array().cloned().unwrap_or_default() {
                    tracks.push(json!({ "no": t["track_position"], "disc": t["disk_number"], "title": t["title"], "ms": t["duration"].as_u64().unwrap_or(0) * 1000, "artist": t["artist"]["name"] }));
                }
                next = page["next"].as_str().map(|s| s.replace("http://", "https://")).filter(|_| tracks.len() < 400);
            }
            Ok(json!({ "id": id, "title": a["title"], "artist": a["artist"]["name"], "year": a["release_date"].as_str().and_then(|d| d.get(..4)).unwrap_or(""), "cover": a["cover_medium"], "tracks": tracks }))
        })
    }
}


#[derive(Deserialize)]
struct RadioReq {
    artist: String,
    #[serde(default)]
    title: String,
    /// an album's radio instead of a song's
    #[serde(default)]
    album: String,
}
/// YouTube Music's own radio (what its "Start radio" plays): from the song, or for an album, from a
/// few of its songs woven together.
fn ytm_radio_for(r: &RadioReq) -> Result<Value> {
    use super::websrc::{ytm_find, ytm_search};
    let name;
    let mut lists: Vec<Vec<Value>> = vec![];
    if r.title.trim().is_empty() && !r.album.trim().is_empty() {
        name = format!("{} Radio", r.album);
        let songs = ytm_search(&format!("{} {}", r.artist, r.album), false)?;
        let on_it: Vec<&Value> = songs.iter().filter(|t| same(t["album"].as_str().unwrap_or_default(), &r.album)).take(3).collect();
        let seeds: Vec<&Value> = if on_it.is_empty() { songs.iter().take(2).collect() } else { on_it };
        for s in seeds {
            if let Some(id) = s["id"].as_str() {
                if let Ok(l) = super::websrc::ytm_radio_keep(id, Some(false)) {
                    lists.push(l);
                }
            }
        }
    } else {
        name = format!("{} Radio", r.title);
        let seed = ytm_find(&r.artist, &r.title, 0)?;
        let keep = super::websrc::is_live(&r.title);
        let mut l = super::websrc::ytm_radio_keep(seed["id"].as_str().unwrap_or_default(), Some(keep))?;
        // the radio starts with the song you asked for — that very one (YouTube's seed can be a remix of it)
        if let Some(first) = l.first_mut() {
            if !keep && first["title"].as_str().is_some_and(|t| t.to_lowercase() != r.title.to_lowercase()) {
                first["title"] = json!(r.title);
                first["artist"] = json!(r.artist);
                if let Some(o) = first.as_object_mut() {
                    o.remove("src");
                    o.remove("id");
                    o.insert("url".into(), json!(""));
                }
            }
        }
        lists.push(l);
    }
    let mut out = vec![];
    let mut seen = std::collections::HashSet::new();
    let longest = lists.iter().map(|l| l.len()).max().unwrap_or(0);
    for i in 0..longest {
        for l in &lists {
            if let Some(t) = l.get(i) {
                let k = format!("{}|{}", t["artist"].as_str().unwrap_or_default().to_lowercase(), t["title"].as_str().unwrap_or_default().to_lowercase());
                if out.len() < 50 && seen.insert(k) {
                    out.push(t.clone());
                }
            }
        }
    }
    if out.len() < 10 {
        return Err(anyhow!("too short"));
    }
    Ok(json!({ "name": name, "seed": { "artist": r.artist, "title": r.title, "album": r.album }, "tracks": out, "from": "YouTube Music" }))
}
#[derive(Deserialize)]
struct RelArtQ {
    artist: String,
}
/// (v37) Artists like this one (Deezer's "related"), for the library radio: names only, kept for a day.
async fn related_artists(axum::extract::Query(q): axum::extract::Query<RelArtQ>) -> Response {
    static C: OnceLock<parking_lot::Mutex<std::collections::HashMap<String, (u64, Vec<String>)>>> = OnceLock::new();
    let key = q.artist.trim().to_lowercase();
    if let Some((at, v)) = C.get_or_init(Default::default).lock().get(&key) {
        if now() < at + 86400 {
            return Json(json!({ "artists": v })).into_response();
        }
    }
    let first = q.artist.split([',', '&']).next().unwrap_or(&q.artist).trim().to_string();
    let names = tokio::task::spawn_blocking(move || -> Vec<String> {
        let api = "https://api.deezer.com";
        let Some(id) = get_json(&format!("{api}/search/artist?limit=1&q={}", super::pct(&first))).ok().and_then(|v| v["data"][0]["id"].as_u64()) else { return vec![] };
        get_json(&format!("{api}/artist/{id}/related?limit=25")).ok().and_then(|v| v["data"].as_array().map(|a| a.iter().filter_map(|x| x["name"].as_str().map(String::from)).collect())).unwrap_or_default()
    })
    .await
    .unwrap_or_default();
    C.get_or_init(Default::default).lock().insert(key, (now(), names.clone()));
    Json(json!({ "artists": names })).into_response()
}

/// A song radio: fifty songs that go with this one — the artist's own radio on Deezer, then the top
/// songs of related artists, no artist more than a few times, the seed first.
async fn radio(Json(r): Json<RadioReq>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<Value> {
        if let Ok(v) = ytm_radio_for(&r) {
            return Ok(v);
        }
        let api = "https://api.deezer.com";
        let first = r.artist.split([',', '&']).next().unwrap_or(&r.artist).trim().to_string();
        let q = if r.title.trim().is_empty() { super::pct(&format!("artist:\"{}\" album:\"{}\"", first.replace('"', ""), r.album.replace('"', ""))) } else { super::pct(&format!("artist:\"{}\" track:\"{}\"", first.replace('"', ""), r.title.replace('"', ""))) };
        let found = get_json(&format!("{api}/search?limit=5&q={q}"))?;
        let seed = found["data"].as_array().and_then(|a| a.first().cloned());
        let artist_id = match &seed {
            Some(t) => t["artist"]["id"].as_u64(),
            None => get_json(&format!("{api}/search/artist?limit=1&q={}", super::pct(&first)))?["data"][0]["id"].as_u64(),
        }
        .ok_or_else(|| anyhow!("Couldn't find {first} to start a radio from"))?;
        let as_track = |t: &Value| track(t["title"].as_str().unwrap_or_default(), t["artist"]["name"].as_str().unwrap_or_default(), t["album"]["title"].as_str().unwrap_or_default(), t["duration"].as_u64().unwrap_or(0) * 1000, t["link"].as_str().unwrap_or_default(), t["album"]["cover_medium"].as_str().unwrap_or_default());
        let mut pool: Vec<Value> = vec![];
        if let Ok(v) = get_json(&format!("{api}/artist/{artist_id}/radio?limit=40")) {
            pool.extend(v["data"].as_array().cloned().unwrap_or_default().iter().map(as_track));
        }
        let mut related: Vec<u64> = get_json(&format!("{api}/artist/{artist_id}/related?limit=12")).ok().and_then(|v| v["data"].as_array().map(|a| a.iter().filter_map(|x| x["id"].as_u64()).collect())).unwrap_or_default();
        related.truncate(10);
        let mut tops: Vec<Vec<Value>> = vec![];
        for id in related {
            if let Ok(v) = get_json(&format!("{api}/artist/{id}/top?limit=5")) {
                tops.push(v["data"].as_array().cloned().unwrap_or_default().iter().map(as_track).collect());
            }
        }
        // interleave: a radio song, then a related artist's song, round and round
        let mut mixed = vec![];
        let (mut i, mut k) = (0usize, 0usize);
        while mixed.len() < 200 && (i < pool.len() || tops.iter().any(|t| k / tops.len().max(1) < t.len())) {
            if i < pool.len() {
                mixed.push(pool[i].clone());
                i += 1;
            }
            if !tops.is_empty() {
                let (a, b) = (k % tops.len(), k / tops.len());
                if let Some(t) = tops[a].get(b) {
                    mixed.push(t.clone());
                }
                k += 1;
                if k > tops.len() * 6 && i >= pool.len() {
                    break;
                }
            }
        }
        let mut out = vec![];
        let mut seen = std::collections::HashSet::new();
        let mut per = std::collections::HashMap::<String, usize>::new();
        let key = |t: &Value| format!("{}|{}", t["artist"].as_str().unwrap_or_default().to_lowercase(), t["title"].as_str().unwrap_or_default().to_lowercase());
        if let Some(t) = &seed {
            let t = as_track(t);
            seen.insert(key(&t));
            *per.entry(t["artist"].as_str().unwrap_or_default().to_lowercase()).or_default() += 1;
            out.push(t);
        } else {
            out.push(track(&r.title, &r.artist, "", 0, "", ""));
            seen.insert(format!("{}|{}", r.artist.to_lowercase(), r.title.to_lowercase()));
        }
        for t in mixed {
            if out.len() >= 50 {
                break;
            }
            let a = t["artist"].as_str().unwrap_or_default().to_lowercase();
            let lim = if a == first.to_lowercase() { 6 } else { 3 };
            if *per.get(&a).unwrap_or(&0) >= lim || !seen.insert(key(&t)) {
                continue;
            }
            *per.entry(a).or_default() += 1;
            out.push(t);
        }
        Ok(json!({ "name": format!("{} Radio", if r.title.trim().is_empty() { &r.album } else { &r.title }), "seed": { "artist": r.artist, "title": r.title, "album": r.album }, "tracks": out }))
    })
    .await;
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lists_and_csv() {
        let t = parse_list("Track Name,Artist Name(s),Album Name,Duration (ms)\n\"Hey, Jude\",The Beatles,Past Masters,431000\nRain,The Beatles;Billy Preston,Rarities,182000\n");
        assert_eq!(t.len(), 2);
        assert_eq!(t[0]["title"], "Hey, Jude");
        assert_eq!(t[1]["artist"], "The Beatles, Billy Preston");
        assert_eq!(t[0]["ms"], 431000);
        let t = parse_list("1. Radiohead - Reckoner\nTeardrop by Massive Attack\n");
        assert_eq!(t[0]["artist"], "Radiohead");
        assert_eq!(t[0]["title"], "Reckoner");
        assert_eq!(t[1]["artist"], "Massive Attack");
        let (a, s) = split_video_title("Daft Punk - Something About Us (Official Video)", "DaftPunkVEVO");
        assert_eq!((a.as_str(), s.as_str()), ("Daft Punk", "Something About Us"));
        assert_eq!(query_param("https://music.youtube.com/playlist?list=PLx_1&si=a", "list").as_deref(), Some("PLx_1"));
        assert_eq!(meta("<meta content=\"Hi &amp; bye\" property=\"og:title\">", "og:title").as_deref(), Some("Hi & bye"));
        assert_eq!(ids_after("\"songId\":\"12\" \"songId\":\"7\" \"songId\":\"12\"", "\"songId\":\""), vec!["12", "7"]);
    }
}

#[cfg(test)]
mod names_tests {
    use super::{album_names, credit_names};
    #[test]
    fn variants() {
        assert_eq!(credit_names("Fifth House Ensemble, Eric Roth, Chris Opperman"), vec!["Fifth House Ensemble, Eric Roth, Chris Opperman", "Fifth House Ensemble"]);
        assert_eq!(credit_names("Adele"), vec!["Adele"]);
        assert_eq!(album_names("Rumours (Deluxe Edition)"), vec!["Rumours (Deluxe Edition)", "Rumours"]);
        assert_eq!(album_names("30 [Japan]"), vec!["30 [Japan]", "30"]);
        assert_eq!(album_names("Abbey Road - 2019 Remaster"), vec!["Abbey Road - 2019 Remaster", "Abbey Road"]);
        assert_eq!(album_names("Hasta la Raíz"), vec!["Hasta la Raíz"]);
        assert_eq!(album_names("Songs (Live) [Deluxe]"), vec!["Songs (Live) [Deluxe]", "Songs (Live)"]);
    }
}
