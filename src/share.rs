//! Sharing: a link to a song or an album on the service you pick (YouTube by default), what a link
//! someone sent you is (so a chat can show it as a card you can play), pictures for songs that came
//! without one, and Last.fm profiles.

use super::imports::{self, cached, find_all, get_json, runs_text};
use super::websrc;
use super::{api_base, bad, on, pct, sp_get};
use anyhow::{anyhow, Result};
use axum::{
    extract::{Path as AxPath, Query},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

pub fn routes<S: Clone + Send + Sync + 'static>() -> Router<S> {
    Router::new()
        .route("/api/share/link", post(link))
        .route("/api/share/info", get(info))
        .route("/api/web/art", post(art))
        .route("/api/lastfm/key", get(lastfm_key_get).post(lastfm_key_set))
        .route("/api/lastfm/user/{name}", get(lastfm_user))
}

fn norm(s: &str) -> String {
    s.to_lowercase().chars().filter(|c| c.is_alphanumeric() || c.is_whitespace()).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ")
}
fn first_artist(a: &str) -> &str {
    a.split([',', '&']).next().unwrap_or(a).trim()
}
async fn blocking<F: FnOnce() -> Result<Value> + Send + 'static>(f: F) -> Response {
    match tokio::task::spawn_blocking(f).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => bad(StatusCode::BAD_GATEWAY, e),
        Err(e) => bad(StatusCode::INTERNAL_SERVER_ERROR, e),
    }
}

// ---------------------------------------------------------------- a link to share

#[derive(Deserialize, Clone)]
struct LinkReq {
    /// song | album
    #[serde(default)]
    kind: String,
    #[serde(default)]
    artist: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    album: String,
    #[serde(default)]
    ms: u64,
    /// youtube | ytmusic | spotify | deezer | apple | soundcloud
    #[serde(default)]
    platform: String,
    /// what's already known about where the song streams from
    #[serde(default)]
    src: String,
    #[serde(default)]
    id: String,
    #[serde(default)]
    url: String,
}
async fn link(Json(r): Json<LinkReq>) -> Response {
    blocking(move || {
        let want = if r.platform.is_empty() { "youtube".to_string() } else { r.platform.clone() };
        match share_link(&r, &want) {
            Ok(u) => Ok(json!({ "url": u, "platform": want })),
            // a service that hasn't got it (or isn't connected): YouTube, which has nearly everything
            Err(e) if want != "youtube" => share_link(&r, "youtube").map(|u| json!({ "url": u, "platform": "youtube", "note": e.to_string() })),
            Err(e) => Err(e),
        }
    })
    .await
}
fn share_link(r: &LinkReq, platform: &str) -> Result<String> {
    let album = r.kind == "album";
    let key = format!("share:{platform}:{}:{}|{}|{}", r.kind, norm(&r.artist), norm(if album { &r.album } else { &r.title }), r.id);
    let v = cached(&key, || -> Result<Value> {
        let u = match platform {
            "youtube" | "ytmusic" => {
                let music = platform == "ytmusic";
                if album {
                    let (browse, list) = ytm_album(&r.artist, &r.album)?;
                    match (music, list) {
                        (false, Some(l)) => format!("https://www.youtube.com/playlist?list={l}"),
                        _ => format!("https://music.youtube.com/browse/{browse}"),
                    }
                } else {
                    let id = if r.src == "ytm" && !r.id.is_empty() { r.id.clone() } else { websrc::ytm_find(&r.artist, &r.title, r.ms)?["id"].as_str().unwrap_or_default().to_string() };
                    if id.is_empty() {
                        return Err(anyhow!("Not on YouTube"));
                    }
                    if music { format!("https://music.youtube.com/watch?v={id}") } else { format!("https://www.youtube.com/watch?v={id}") }
                }
            }
            "spotify" => {
                let base = api_base();
                let (t, q) = if album { ("album", format!("album:{} artist:{}", r.album, first_artist(&r.artist))) } else { ("track", format!("track:{} artist:{}", r.title, first_artist(&r.artist))) };
                let v = sp_get(&format!("{base}/v1/search?type={t}&limit=1&q={}", pct(&q.replace('"', ""))))?;
                v[format!("{t}s")]["items"][0]["external_urls"]["spotify"].as_str().map(String::from).ok_or_else(|| anyhow!("Not on Spotify"))?
            }
            "deezer" => {
                let q = if album { format!("artist:\"{}\" album:\"{}\"", first_artist(&r.artist), r.album) } else { format!("artist:\"{}\" track:\"{}\"", first_artist(&r.artist), r.title) };
                let v = get_json(&format!("https://api.deezer.com/search{}?q={}&limit=1", if album { "/album" } else { "" }, pct(&q)))?;
                v["data"][0]["link"].as_str().map(String::from).ok_or_else(|| anyhow!("Not on Deezer"))?
            }
            "apple" => {
                let term = if album { format!("{} {}", first_artist(&r.artist), r.album) } else { format!("{} {}", first_artist(&r.artist), r.title) };
                let v = get_json(&format!("https://itunes.apple.com/search?term={}&entity={}&limit=1", pct(&term), if album { "album" } else { "song" }))?;
                let x = &v["results"][0];
                x[if album { "collectionViewUrl" } else { "trackViewUrl" }].as_str().map(|s| s.split('?').next().unwrap_or(s).to_string()).ok_or_else(|| anyhow!("Not on Apple Music"))?
            }
            "soundcloud" => {
                if r.src == "sc" && r.url.contains("soundcloud.com/") {
                    r.url.clone()
                } else {
                    let q = format!("{} {}", first_artist(&r.artist), if album { &r.album } else { &r.title });
                    let v = websrc::sc_api(&format!("search/{}?q={}&limit=1", if album { "albums" } else { "tracks" }, pct(&q)))?;
                    v["collection"][0]["permalink_url"].as_str().map(String::from).ok_or_else(|| anyhow!("Not on SoundCloud"))?
                }
            }
            _ => return Err(anyhow!("No such service")),
        };
        Ok(json!(u))
    })?;
    Ok(v.as_str().unwrap_or_default().to_string())
}
/// An album on YouTube Music: its page, and (if it has one) the YouTube playlist of its songs.
fn ytm_album(artist: &str, album: &str) -> Result<(String, Option<String>)> {
    let v = websrc::ytm_post("search", json!({ "query": format!("{} {}", first_artist(artist), album), "params": "EgWKAQIYAWoKEAkQBRAKEAMQBA==" }))?;
    let mut rows = vec![];
    find_all(&v, "musicResponsiveListItemRenderer", &mut rows);
    let want = norm(album);
    let mut best: Option<String> = None;
    for r in &rows {
        let title = runs_text(&r["flexColumns"][0]["musicResponsiveListItemFlexColumnRenderer"]["text"]);
        let Some(id) = r["navigationEndpoint"]["browseEndpoint"]["browseId"].as_str().filter(|b| b.starts_with("MPRE")) else { continue };
        if norm(&title) == want || best.is_none() {
            best = Some(id.to_string());
            if norm(&title) == want {
                break;
            }
        }
    }
    let browse = best.ok_or_else(|| anyhow!("Not on YouTube Music"))?;
    let page = websrc::ytm_post("browse", json!({ "browseId": browse })).ok().map(|v| v.to_string()).unwrap_or_default();
    let list = page.find("OLAK5uy_").map(|i| page[i..].chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').collect::<String>());
    Ok((browse, list))
}

// ---------------------------------------------------------------- what a link is

#[derive(Deserialize)]
struct InfoQ {
    url: String,
}
/// A link from a chat, as a card: song / album / playlist, its artist and title, a picture, and how to
/// play the very same recording.
async fn info(Query(q): Query<InfoQ>) -> Response {
    blocking(move || {
        let url = q.url.trim().to_string();
        cached(&format!("linkinfo:{url}"), || {
            if let Some(id) = yt_video(&url) {
                // a YouTube video: its title and channel, the way YouTube's own embeds get them
                let o = get_json(&format!("https://www.youtube.com/oembed?format=json&url={}", pct(&format!("https://www.youtube.com/watch?v={id}"))))?;
                let mut artist = o["author_name"].as_str().unwrap_or_default().trim_end_matches(" - Topic").to_string();
                let mut title = o["title"].as_str().unwrap_or_default().to_string();
                if let Some((a, t)) = title.split_once(" - ") {
                    if norm(a).contains(&norm(&artist)) || artist.ends_with("VEVO") || artist.is_empty() {
                        artist = a.trim().to_string();
                        title = t.trim().to_string();
                    }
                }
                for junk in [" (Official Video)", " (Official Music Video)", " (Official Audio)", " (Lyrics)", " [Official Video]", " (Visualizer)", " (Lyric Video)"] {
                    title = title.replace(junk, "");
                }
                return Ok(json!({ "kind": "song", "service": "youtube", "artist": artist, "title": title, "image": format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"), "src": "ytm", "id": id, "url": url }));
            }
            let g = imports::fetch(&url)?;
            let image = g.image.clone();
            Ok(match g.kind {
                "track" => {
                    let t = g.tracks.first().cloned().unwrap_or(Value::Null);
                    let src = if g.service == "soundcloud" { "sc" } else if g.service == "bandcamp" { "bc" } else { "" };
                    json!({ "kind": "song", "service": g.service, "artist": t["artist"], "title": t["title"].as_str().unwrap_or(&g.name), "album": t["album"], "ms": t["ms"], "image": if image.is_empty() { t["thumb"].clone() } else { json!(image) }, "src": src, "url": url })
                }
                kind => {
                    let artist = if g.owner.is_empty() { g.tracks.first().and_then(|t| t["artist"].as_str()).unwrap_or_default().to_string() } else { g.owner.clone() };
                    json!({ "kind": kind, "service": g.service, "artist": artist, "title": g.name, "album": g.name, "image": image, "count": g.tracks.len(), "url": url })
                }
            })
        })
    })
    .await
}
fn yt_video(url: &str) -> Option<String> {
    let id = if let Some(i) = url.find("v=") {
        &url[i + 2..]
    } else if let Some(i) = url.find("youtu.be/") {
        &url[i + 9..]
    } else if let Some(i) = url.find("/shorts/") {
        &url[i + 8..]
    } else {
        return None;
    };
    if !(url.contains("youtube.com") || url.contains("youtu.be")) {
        return None;
    }
    let id: String = id.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').collect();
    (id.len() == 11).then_some(id)
}

// ---------------------------------------------------------------- pictures for songs without one

#[derive(Deserialize, Clone)]
struct ArtItem {
    #[serde(default)]
    artist: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    ms: u64,
}
/// A picture for each song (from YouTube Music, where the song is found anyway to play it), a few at a
/// time. Remembered like the songs themselves, so it's asked once.
async fn art(Json(items): Json<Vec<ArtItem>>) -> Json<Value> {
    let items: Vec<ArtItem> = items.into_iter().take(40).collect();
    let out = tokio::task::spawn_blocking(move || {
        let mut res = vec![Value::Null; items.len()];
        std::thread::scope(|s| {
            let chunks: Vec<Vec<(usize, ArtItem)>> = {
                let mut c = vec![vec![]; 4];
                for (i, it) in items.iter().cloned().enumerate() {
                    c[i % 4].push((i, it));
                }
                c
            };
            let hs: Vec<_> = chunks
                .into_iter()
                .map(|c| {
                    s.spawn(move || {
                        c.into_iter()
                            .map(|(i, it)| (i, websrc::ytm_find(&it.artist, &it.title, it.ms).ok().and_then(|v| v["thumb"].as_str().map(String::from)).unwrap_or_default()))
                            .collect::<Vec<_>>()
                    })
                })
                .collect();
            for h in hs {
                for (i, t) in h.join().unwrap_or_default() {
                    res[i] = json!(t);
                }
            }
        });
        res
    })
    .await
    .unwrap_or_default();
    Json(json!({ "thumbs": out }))
}

// ---------------------------------------------------------------- Last.fm

fn lastfm_file() -> std::path::PathBuf {
    on().dir.join("lastfm.json")
}
fn lastfm_key() -> String {
    std::fs::read(lastfm_file()).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v["key"].as_str().map(String::from)).unwrap_or_default()
}
async fn lastfm_key_get() -> Json<Value> {
    Json(json!({ "set": !lastfm_key().is_empty() }))
}
async fn lastfm_key_set(Json(r): Json<Value>) -> Json<Value> {
    let key: String = r["key"].as_str().unwrap_or_default().trim().chars().filter(|c| c.is_ascii_alphanumeric()).take(64).collect();
    let _ = std::fs::write(lastfm_file(), json!({ "key": key }).to_string());
    Json(json!({ "set": !key.is_empty() }))
}
/// Someone's Last.fm: how much they've played, their artists and albums of the month, what they played
/// last and the songs they love. Needs a Last.fm API key (free, last.fm/api).
async fn lastfm_user(AxPath(name): AxPath<String>) -> Response {
    blocking(move || {
        let key = lastfm_key();
        if key.is_empty() {
            return Err(anyhow!("Add a Last.fm API key in Settings → Friends"));
        }
        let name: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').take(40).collect();
        // asked again every ten minutes at most
        let slot = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() / 600).unwrap_or(0);
        cached(&format!("lastfm:{name}:{slot}"), || {
            let call = |m: &str, extra: &str| get_json(&format!("https://ws.audioscrobbler.com/2.0/?method={m}&user={name}&api_key={key}&format=json{extra}"));
            let i = call("user.getinfo", "")?;
            if i["error"].is_number() {
                return Err(anyhow!("{}", i["message"].as_str().unwrap_or("Last.fm doesn't know that name")));
            }
            let img = |v: &Value| v.as_array().and_then(|a| a.last()).and_then(|x| x["#text"].as_str()).unwrap_or("").to_string();
            let artists: Vec<Value> = call("user.gettopartists", "&period=1month&limit=8").ok().and_then(|v| v["topartists"]["artist"].as_array().cloned()).unwrap_or_default().iter().map(|a| json!({ "name": a["name"], "plays": a["playcount"] })).collect();
            let albums: Vec<Value> = call("user.gettopalbums", "&period=1month&limit=6").ok().and_then(|v| v["topalbums"]["album"].as_array().cloned()).unwrap_or_default().iter().map(|a| json!({ "title": a["name"], "artist": a["artist"]["name"], "plays": a["playcount"], "image": img(&a["image"]) })).collect();
            let recent: Vec<Value> = call("user.getrecenttracks", "&limit=8").ok().and_then(|v| v["recenttracks"]["track"].as_array().cloned()).unwrap_or_default().iter().map(|t| json!({ "title": t["name"], "artist": t["artist"]["#text"], "album": t["album"]["#text"], "image": img(&t["image"]), "now": t["@attr"]["nowplaying"] == "true", "at": t["date"]["uts"] })).collect();
            let loved: Vec<Value> = call("user.getlovedtracks", "&limit=8").ok().and_then(|v| v["lovedtracks"]["track"].as_array().cloned()).unwrap_or_default().iter().map(|t| json!({ "title": t["name"], "artist": t["artist"]["name"] })).collect();
            let u = &i["user"];
            Ok(json!({ "name": u["name"], "url": u["url"], "plays": u["playcount"], "artists_n": u["artist_count"], "since": u["registered"]["unixtime"], "country": u["country"], "image": img(&u["image"]), "top_artists": artists, "top_albums": albums, "recent": recent, "loved": loved }))
        })
    })
    .await
}
