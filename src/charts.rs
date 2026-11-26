//! What's popular this week: the charts from a few public places, as lists of songs or albums that can
//! be played (if you have them) or found on Soulseek / your torrent sources.

use super::imports::{get_json, get_text};
use super::{json, now, Value};
use anyhow::{anyhow, Result};
use axum::{
    extract::{Path as AxPath, Query},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use std::sync::OnceLock;

/// The charts on offer: id, name, what it lists.
pub const SOURCES: &[(&str, &str, &str)] = &[
    ("spotify-global", "Spotify · Top songs today", "songs"),
    ("spotify-weekly", "Spotify · Top songs this week", "songs"),
    ("spotify-viral", "Spotify Viral 50 · Global", "songs"),
    ("billboard-hot100", "Billboard Hot 100", "songs"),
    ("billboard-200", "Billboard 200", "albums"),
    ("billboard-global200", "Billboard Global 200", "songs"),
    ("billboard-latin", "Billboard Hot Latin Songs", "songs"),
    ("billboard-rap", "Billboard Hot R&B/Hip-Hop", "songs"),
    ("billboard-dance", "Billboard Dance/Electronic", "songs"),
    ("billboard-rock", "Billboard Rock & Alternative", "songs"),
    ("billboard-country", "Billboard Hot Country", "songs"),
    ("apple-songs", "Apple Music · Top songs", "songs"),
    ("apple-albums", "Apple Music · Top albums", "albums"),
    ("deezer-songs", "Deezer · Top songs", "songs"),
    ("deezer-albums", "Deezer · Top albums", "albums"),
    ("deezer-hiphop", "Deezer · Hip-hop", "songs"),
    ("deezer-latin", "Deezer · Latin", "songs"),
    ("deezer-dance", "Deezer · Dance", "songs"),
    ("deezer-rock", "Deezer · Rock", "songs"),
    ("uk-singles", "UK Official Singles Chart", "songs"),
    ("uk-albums", "UK Official Albums Chart", "albums"),
];

#[derive(Deserialize, Default)]
pub struct ChartQ {
    /// two-letter country, where the chart has versions per country
    #[serde(default)]
    cc: Option<String>,
}

fn item(rank: usize, title: &str, artist: &str, album: &str, image: &str, url: &str) -> Value {
    json!({ "rank": rank, "title": title.trim(), "artist": artist.trim(), "album": album.trim(), "image": image, "url": url })
}
fn strip_tags(s: &str) -> String {
    let mut out = String::new();
    let mut inside = false;
    for c in s.chars() {
        match c {
            '<' => inside = true,
            '>' => inside = false,
            c if !inside => out.push(c),
            _ => {}
        }
    }
    out.replace("&amp;", "&").replace("&#039;", "'").replace("&#39;", "'").replace("&quot;", "\"").replace("&nbsp;", " ").split_whitespace().collect::<Vec<_>>().join(" ")
}
/// The text of the first element after `marker` (up to its closing `close` tag).
fn text_after(chunk: &str, marker: &str, close: &str) -> Option<String> {
    let i = chunk.find(marker)?;
    let rest = &chunk[i..];
    let open_end = rest.find('>')? + 1;
    let end = rest[open_end..].find(close)? + open_end;
    Some(strip_tags(&rest[open_end..end]))
}

fn billboard(path: &str) -> Result<Vec<Value>> {
    let html = get_text(&format!("https://www.billboard.com/charts/{path}/"))?;
    let mut out = vec![];
    for chunk in html.split("o-chart-results-list-row-container").skip(1) {
        let title = text_after(chunk, "id=\"title-of-a-story\"", "</h3>").unwrap_or_default();
        // the title's own tag carries the same class, so the artist is looked for after it
        let after = chunk.find("</h3>").map(|i| &chunk[i..]).unwrap_or(chunk);
        let artist = text_after(after, "a-no-trucate", "</span>").unwrap_or_default();
        let img = super::imports::attr_after(chunk, "<img", "data-lazy-src").or_else(|| super::imports::attr_after(chunk, "<img", "src")).unwrap_or_default();
        if !title.is_empty() {
            let img = if img.contains("lazyload") || img.starts_with("data:") { String::new() } else { img };
            out.push(item(out.len() + 1, &title, &artist, "", &img, ""));
        }
    }
    if out.is_empty() {
        return Err(anyhow!("Billboard's page didn't list anything just now"));
    }
    Ok(out)
}
fn uk(path: &str) -> Result<Vec<Value>> {
    let html = get_text(&format!("https://www.officialcharts.com/charts/{path}/"))?;
    let mut out = vec![];
    for chunk in html.split("class=\"chart-name").skip(1) {
        let title = text_after(chunk, "<span", "</span>").unwrap_or_default();
        let artist = chunk.find("chart-artist").and_then(|i| text_after(&chunk[i..], "<span", "</span>")).unwrap_or_default();
        if !title.is_empty() {
            out.push(item(out.len() + 1, &title, &artist, "", "", ""));
        }
    }
    if out.is_empty() {
        return Err(anyhow!("The Official Charts page didn't list anything just now"));
    }
    Ok(out)
}
fn apple(kind: &str, cc: &str) -> Result<Vec<Value>> {
    let v = get_json(&format!("https://rss.applemarketingtools.com/api/v2/{cc}/music/most-played/100/{kind}.json"))?;
    Ok(v["feed"]["results"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let name = r["name"].as_str().unwrap_or_default();
            let img = r["artworkUrl100"].as_str().unwrap_or_default().replace("100x100", "300x300");
            if kind == "albums" {
                item(i + 1, name, r["artistName"].as_str().unwrap_or_default(), name, &img, r["url"].as_str().unwrap_or_default())
            } else {
                item(i + 1, name, r["artistName"].as_str().unwrap_or_default(), "", &img, r["url"].as_str().unwrap_or_default())
            }
        })
        .collect())
}
fn deezer(kind: &str) -> Result<Vec<Value>> {
    let v = get_json(&format!("https://api.deezer.com/chart/0/{kind}?limit=100"))?;
    Ok(v["data"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .enumerate()
        .map(|(i, r)| {
            if kind == "albums" {
                item(i + 1, r["title"].as_str().unwrap_or_default(), r["artist"]["name"].as_str().unwrap_or_default(), r["title"].as_str().unwrap_or_default(), r["cover_medium"].as_str().unwrap_or_default(), r["link"].as_str().unwrap_or_default())
            } else {
                item(i + 1, r["title"].as_str().unwrap_or_default(), r["artist"]["name"].as_str().unwrap_or_default(), r["album"]["title"].as_str().unwrap_or_default(), r["album"]["cover_medium"].as_str().unwrap_or_default(), r["link"].as_str().unwrap_or_default())
            }
        })
        .collect())
}
/// Spotify's own charts, as kworb.net keeps them (a plain table, updated every day): "Artist - Title
/// (w/ Guest, Guest)".
fn kworb(page: &str) -> Result<Vec<Value>> {
    parse_kworb(&get_text(&format!("https://kworb.net/spotify/country/{page}.html"))?)
}
fn parse_kworb(html: &str) -> Result<Vec<Value>> {
    let mut out = vec![];
    for row in html.split("<tr").skip(1) {
        let Some(cell) = text_after(row, "class=\"text mp\"", "</td>") else { continue };
        let Some((artist, rest)) = cell.split_once(" - ") else { continue };
        let (title, guests) = match rest.rsplit_once(" (w/ ") {
            Some((t, g)) => (t.to_string(), g.trim_end_matches(')').to_string()),
            None => (rest.to_string(), String::new()),
        };
        let who = if guests.is_empty() { artist.to_string() } else { format!("{artist}, {guests}") };
        out.push(item(out.len() + 1, &title, &who, "", "", ""));
        if out.len() >= 200 {
            break;
        }
    }
    if out.is_empty() {
        return Err(anyhow!("kworb.net didn't list anything just now"));
    }
    Ok(out)
}
fn deezer_genre(genre: u32) -> Result<Vec<Value>> {
    let v = get_json(&format!("https://api.deezer.com/chart/{genre}/tracks?limit=100"))?;
    Ok(v["data"].as_array().cloned().unwrap_or_default().iter().enumerate().map(|(i, r)| item(i + 1, r["title"].as_str().unwrap_or_default(), r["artist"]["name"].as_str().unwrap_or_default(), r["album"]["title"].as_str().unwrap_or_default(), r["album"]["cover_medium"].as_str().unwrap_or_default(), r["link"].as_str().unwrap_or_default())).collect())
}
fn spotify(playlist: &str) -> Result<Vec<Value>> {
    let g = super::imports::fetch_public(&format!("https://open.spotify.com/playlist/{playlist}"))?;
    Ok(g.iter().enumerate().map(|(i, t)| item(i + 1, t["title"].as_str().unwrap_or_default(), t["artist"].as_str().unwrap_or_default(), t["album"].as_str().unwrap_or_default(), t["thumb"].as_str().unwrap_or_default(), t["url"].as_str().unwrap_or_default())).collect())
}

fn load(source: &str, cc: &str) -> Result<Vec<Value>> {
    match source {
        "spotify-global" => {
            let c = if cc.is_empty() { "global".to_string() } else { cc.to_string() };
            kworb(&format!("{c}_daily")).or_else(|_| spotify("37i9dQZEVXbMDoHDwVN2tF"))
        }
        "spotify-weekly" => {
            let c = if cc.is_empty() { "global".to_string() } else { cc.to_string() };
            kworb(&format!("{c}_weekly"))
        }
        "spotify-viral" => spotify("37i9dQZEVXbLiRSasKsNU9").or_else(|_| kworb("global_daily")),
        "billboard-hot100" => billboard("hot-100"),
        "billboard-200" => billboard("billboard-200"),
        "billboard-global200" => billboard("billboard-global-200"),
        "billboard-latin" => billboard("hot-latin-songs"),
        "billboard-rap" => billboard("hot-r-and-b-hip-hop-songs"),
        "billboard-dance" => billboard("hot-dance-electronic-songs"),
        "billboard-rock" => billboard("hot-rock-and-alternative-songs"),
        "billboard-country" => billboard("hot-country-songs"),
        "deezer-hiphop" => deezer_genre(116),
        "deezer-latin" => deezer_genre(197),
        "deezer-dance" => deezer_genre(113),
        "deezer-rock" => deezer_genre(152),
        "apple-songs" => apple("songs", if cc.is_empty() { "us" } else { cc }),
        "apple-albums" => apple("albums", if cc.is_empty() { "us" } else { cc }),
        "deezer-songs" => deezer("tracks"),
        "deezer-albums" => deezer("albums"),
        "uk-singles" => uk("singles-chart"),
        "uk-albums" => uk("albums-chart"),
        _ => Err(anyhow!("No such chart")),
    }
}

static CACHE: OnceLock<parking_lot::Mutex<std::collections::HashMap<String, (u64, Value)>>> = OnceLock::new();

pub async fn chart(AxPath(source): AxPath<String>, Query(q): Query<ChartQ>) -> Response {
    if source == "list" {
        return Json(json!({ "sources": SOURCES.iter().map(|(id, name, kind)| json!({ "id": id, "name": name, "kind": kind })).collect::<Vec<_>>() })).into_response();
    }
    let Some((_, name, kind)) = SOURCES.iter().find(|(id, _, _)| *id == source) else {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "No such chart" }))).into_response();
    };
    let cc = q.cc.filter(|c| c.len() == 2 && c.chars().all(|x| x.is_ascii_alphabetic())).unwrap_or_default().to_lowercase();
    let key = format!("{source}:{cc}");
    let cache = CACHE.get_or_init(Default::default);
    if let Some((at, v)) = cache.lock().get(&key) {
        if now() < at + 3600 {
            return Json(v.clone()).into_response();
        }
    }
    let src = source.clone();
    let r = tokio::task::spawn_blocking(move || load(&src, &cc)).await;
    match r {
        Ok(Ok(items)) => {
            let v = json!({ "id": source, "name": name, "kind": kind, "items": items, "at": now() });
            cache.lock().insert(key, (now(), v.clone()));
            Json(v).into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e.to_string() }))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn kworb_rows() {
        let html = r#"<table><tr><th>Pos</th></tr><tr><td class="np">1</td><td class="text mp"><div><a href="../artist/a.html">KAROL G</a> - <a href="../track/t.html">BbY WOW</a> (w/ <a href="../artist/b.html">Judeline</a>, <a href="../artist/c.html">rusowsky</a>)</div></td><td>88</td></tr>
<tr><td class="np">2</td><td class="text mp"><div><a href="../artist/d.html">Tate McRae</a> - <a href="../track/e.html">Housewife</a></div></td></tr></table>"#;
        let r = parse_kworb(html).unwrap();
        assert_eq!(r.len(), 2);
        assert_eq!(r[0]["title"], "BbY WOW");
        assert_eq!(r[0]["artist"], "KAROL G, Judeline, rusowsky");
        assert_eq!(r[1]["artist"], "Tate McRae");
        assert_eq!(r[1]["title"], "Housewife");
    }
}
