//! Online metadata + cover lookup: MusicBrainz (+ Cover Art Archive), iTunes, Deezer.
//! Everything is normalised into `Hit` / `Release` so the UI treats sources the same.

use anyhow::{anyhow, Result};
use serde::Serialize;
use serde_json::Value;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const UA: &str = concat!("CDShelf/", env!("CARGO_PKG_VERSION"), " ( local music player; https://github.com/ )");
static MB_LAST: Mutex<Option<Instant>> = Mutex::new(None);
static AGENT: std::sync::OnceLock<ureq::Agent> = std::sync::OnceLock::new();

/// Shared HTTP agent that trusts the OS certificate store (works behind corporate proxies too).
fn agent() -> &'static ureq::Agent {
    AGENT.get_or_init(|| {
        use ureq::tls::{RootCerts, TlsConfig};
        ureq::Agent::config_builder()
            .tls_config(TlsConfig::builder().root_certs(RootCerts::PlatformVerifier).build())
            .timeout_global(Some(Duration::from_secs(45)))
            .build()
            .new_agent()
    })
}

#[derive(Serialize, Default, Clone)]
pub struct Hit {
    pub source: String,
    pub id: String,
    pub title: String,
    pub artist: String,
    pub date: String,
    pub country: String,
    pub label: String,
    pub track_count: Option<u64>,
    pub format: String,
    pub genre: String,
    pub cover_thumb: Option<String>,
    pub cover_full: Option<String>,
}

#[derive(Serialize, Default)]
pub struct LTrack {
    pub disc: u64,
    pub no: u64,
    pub title: String,
    pub artist: String,
    pub length_ms: Option<u64>,
}

#[derive(Serialize, Default)]
pub struct Release {
    #[serde(flatten)]
    pub hit: Hit,
    pub tracks: Vec<LTrack>,
    pub cover_alts: Vec<String>,
}

fn get_json(url: &str, query: &[(&str, &str)]) -> Result<Value> {
    if url.contains("musicbrainz.org") {
        // MusicBrainz asks for max ~1 request/second.
        let mut last = MB_LAST.lock().unwrap();
        if let Some(t) = *last {
            let el = t.elapsed();
            if el < Duration::from_millis(1100) {
                std::thread::sleep(Duration::from_millis(1100) - el);
            }
        }
        *last = Some(Instant::now());
    }
    let url = &super::online::imports::net(url);
    let mut req = agent().get(url).header("User-Agent", UA).header("Accept", "application/json");
    for (k, v) in query {
        req = req.query(*k, *v);
    }
    let mut resp = req.call().map_err(|e| anyhow!("{url}: {e}"))?;
    Ok(resp.body_mut().read_json::<Value>()?)
}

pub fn fetch_bytes(url: &str) -> Result<(Vec<u8>, String)> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err(anyhow!("bad url"));
    }
    let mut resp = agent().get(url).header("User-Agent", UA).call().map_err(|e| anyhow!("{url}: {e}"))?;
    let data = resp.body_mut().with_config().limit(30 * 1024 * 1024).read_to_vec()?;
    let mime = crate::tags::sniff_mime(&data).to_string();
    Ok((data, mime))
}

/// (v30) A picture's width and height from the start of its file (no need to fetch a 10 MB original
/// just to say how big it is): reads up to 512 KB, enough for the header of any JPEG, PNG, WebP or GIF.
pub fn image_size(url: &str) -> Result<(u32, u32)> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err(anyhow!("bad url"));
    }
    let mut resp = agent().get(url).header("User-Agent", UA).header("Range", "bytes=0-524287").call().map_err(|e| anyhow!("{url}: {e}"))?;
    let mut buf = Vec::with_capacity(64 * 1024);
    use std::io::Read;
    resp.body_mut().as_reader().take(512 * 1024).read_to_end(&mut buf)?;
    let r = image::ImageReader::new(std::io::Cursor::new(&buf)).with_guessed_format()?;
    Ok(r.into_dimensions()?)
}

fn st(v: &Value) -> String {
    v.as_str().unwrap_or("").to_string()
}
fn lucene(s: &str) -> String {
    s.replace('\\', "").replace('"', "")
}
fn mb_credit(v: &Value) -> String {
    v.as_array()
        .map(|a| a.iter().map(|c| format!("{}{}", st(&c["name"]), st(&c["joinphrase"]))).collect::<String>())
        .unwrap_or_default()
}
fn title_case(s: &str) -> String {
    s.split(' ')
        .map(|w| {
            let mut c = w.chars();
            c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn search(source: &str, artist: &str, album: &str) -> Result<Vec<Hit>> {
    match source {
        "musicbrainz" => {
            let mut q = format!("release:\"{}\"", lucene(album));
            if !artist.trim().is_empty() && !artist.eq_ignore_ascii_case("various artists") {
                q += &format!(" AND artist:\"{}\"", lucene(artist));
            }
            let v = get_json("https://musicbrainz.org/ws/2/release/", &[("query", &q), ("fmt", "json"), ("limit", "15")])?;
            Ok(v["releases"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|r| {
                            let id = st(&r["id"]);
                            Hit {
                                source: source.into(),
                                title: st(&r["title"]),
                                artist: mb_credit(&r["artist-credit"]),
                                date: st(&r["date"]),
                                country: st(&r["country"]),
                                label: st(&r["label-info"][0]["label"]["name"]),
                                track_count: r["track-count"].as_u64(),
                                format: r["media"]
                                    .as_array()
                                    .map(|m| m.iter().map(|x| st(&x["format"])).collect::<Vec<_>>().join(" + "))
                                    .unwrap_or_default(),
                                cover_thumb: Some(format!("https://coverartarchive.org/release/{id}/front-250")),
                                cover_full: Some(format!("https://coverartarchive.org/release/{id}/front")),
                                id,
                                ..Default::default()
                            }
                        })
                        .collect()
                })
                .unwrap_or_default())
        }
        "itunes" => {
            let term = format!("{artist} {album}");
            let v = get_json(
                "https://itunes.apple.com/search",
                &[("term", term.trim()), ("entity", "album"), ("media", "music"), ("limit", "15")],
            )?;
            Ok(v["results"].as_array().map(|a| a.iter().map(itunes_hit).collect()).unwrap_or_default())
        }
        "deezer" => {
            let q = if artist.trim().is_empty() {
                format!("album:\"{album}\"")
            } else {
                format!("artist:\"{artist}\" album:\"{album}\"")
            };
            let mut v = get_json("https://api.deezer.com/search/album", &[("q", &q), ("limit", "15")])?;
            if v["data"].as_array().map(|a| a.is_empty()).unwrap_or(true) {
                let loose = format!("{artist} {album}");
                v = get_json("https://api.deezer.com/search/album", &[("q", loose.trim()), ("limit", "15")])?;
            }
            Ok(v["data"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|r| Hit {
                            source: source.into(),
                            id: r["id"].as_u64().map(|x| x.to_string()).unwrap_or_default(),
                            title: st(&r["title"]),
                            artist: st(&r["artist"]["name"]),
                            track_count: r["nb_tracks"].as_u64(),
                            format: st(&r["record_type"]),
                            cover_thumb: r["cover_medium"].as_str().map(String::from),
                            cover_full: r["cover_xl"].as_str().map(String::from),
                            ..Default::default()
                        })
                        .collect()
                })
                .unwrap_or_default())
        }
        _ => Err(anyhow!("unknown source")),
    }
}

fn itunes_art(v: &Value, size: u32) -> Option<String> {
    v["artworkUrl100"].as_str().map(|u| u.replace("100x100bb", &format!("{size}x{size}bb")))
}
/// The largest image Apple has: asking for an absurd size returns the original upload.
fn itunes_original(v: &Value) -> Option<String> {
    v["artworkUrl100"].as_str().map(|u| u.replace("100x100bb", "100000x100000-999"))
}

fn itunes_hit(r: &Value) -> Hit {
    Hit {
        source: "itunes".into(),
        id: r["collectionId"].as_u64().map(|x| x.to_string()).unwrap_or_default(),
        title: st(&r["collectionName"]),
        artist: st(&r["artistName"]),
        date: st(&r["releaseDate"]).chars().take(10).collect(),
        country: st(&r["country"]),
        label: st(&r["copyright"]).trim_start_matches(['℗', '©', ' ']).to_string(),
        track_count: r["trackCount"].as_u64(),
        genre: st(&r["primaryGenreName"]),
        cover_thumb: itunes_art(r, 300),
        cover_full: itunes_original(r),
        ..Default::default()
    }
}

pub fn release(source: &str, id: &str) -> Result<Release> {
    match source {
        "musicbrainz" => {
            let url = format!("https://musicbrainz.org/ws/2/release/{id}");
            let r = get_json(&url, &[("inc", "recordings+artist-credits+labels+release-groups+genres"), ("fmt", "json")])?;
            let pick_genre = |g: &Value| -> String {
                g.as_array()
                    .and_then(|a| a.iter().max_by_key(|x| x["count"].as_u64().unwrap_or(0)))
                    .map(|x| title_case(&st(&x["name"])))
                    .unwrap_or_default()
            };
            let mut genre = pick_genre(&r["genres"]);
            if genre.is_empty() {
                genre = pick_genre(&r["release-group"]["genres"]);
            }
            let mut tracks = vec![];
            for (di, m) in r["media"].as_array().cloned().unwrap_or_default().iter().enumerate() {
                let disc = m["position"].as_u64().unwrap_or(di as u64 + 1);
                for (ti, t) in m["tracks"].as_array().cloned().unwrap_or_default().iter().enumerate() {
                    let ac = mb_credit(&t["artist-credit"]);
                    tracks.push(LTrack {
                        disc,
                        no: t["position"].as_u64().unwrap_or(ti as u64 + 1),
                        title: st(&t["title"]),
                        artist: if ac.is_empty() { mb_credit(&r["artist-credit"]) } else { ac },
                        length_ms: t["length"].as_u64(),
                    });
                }
            }
            let rg = st(&r["release-group"]["id"]);
            let mut date = st(&r["date"]);
            let first = st(&r["release-group"]["first-release-date"]);
            if !first.is_empty() && (date.is_empty() || first < date) {
                date = first;
            }
            Ok(Release {
                hit: Hit {
                    source: source.into(),
                    id: id.into(),
                    title: st(&r["title"]),
                    artist: mb_credit(&r["artist-credit"]),
                    date,
                    country: st(&r["country"]),
                    label: st(&r["label-info"][0]["label"]["name"]),
                    track_count: Some(tracks.len() as u64),
                    genre,
                    cover_thumb: Some(format!("https://coverartarchive.org/release/{id}/front-250")),
                    cover_full: Some(format!("https://coverartarchive.org/release/{id}/front")),
                    ..Default::default()
                },
                tracks,
                cover_alts: if rg.is_empty() { vec![] } else { vec![format!("https://coverartarchive.org/release/{}/front-1200", id), format!("https://coverartarchive.org/release-group/{rg}/front")] },
            })
        }
        "itunes" => {
            let v = get_json("https://itunes.apple.com/lookup", &[("id", id), ("entity", "song")])?;
            let res = v["results"].as_array().cloned().unwrap_or_default();
            let coll = res.iter().find(|r| r["wrapperType"] == "collection").ok_or_else(|| anyhow!("not found"))?;
            let mut tracks: Vec<LTrack> = res
                .iter()
                .filter(|r| r["wrapperType"] == "track")
                .map(|t| LTrack {
                    disc: t["discNumber"].as_u64().unwrap_or(1),
                    no: t["trackNumber"].as_u64().unwrap_or(0),
                    title: st(&t["trackName"]),
                    artist: st(&t["artistName"]),
                    length_ms: t["trackTimeMillis"].as_u64(),
                })
                .collect();
            tracks.sort_by_key(|t| (t.disc, t.no));
            Ok(Release { hit: itunes_hit(coll), tracks, cover_alts: itunes_art(coll, 1400).into_iter().collect() })
        }
        "deezer" => {
            let r = get_json(&format!("https://api.deezer.com/album/{id}"), &[])?;
            if r.get("error").is_some() {
                return Err(anyhow!("deezer: {}", r["error"]["message"]));
            }
            let tracks = r["tracks"]["data"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .enumerate()
                        .map(|(i, t)| LTrack {
                            disc: t["disk_number"].as_u64().unwrap_or(1),
                            no: t["track_position"].as_u64().unwrap_or(i as u64 + 1),
                            title: st(&t["title"]),
                            artist: st(&t["artist"]["name"]),
                            length_ms: t["duration"].as_u64().map(|d| d * 1000),
                        })
                        .collect()
                })
                .unwrap_or_default();
            Ok(Release {
                hit: Hit {
                    source: source.into(),
                    id: id.into(),
                    title: st(&r["title"]),
                    artist: st(&r["artist"]["name"]),
                    date: st(&r["release_date"]),
                    label: st(&r["label"]),
                    track_count: r["nb_tracks"].as_u64(),
                    genre: st(&r["genres"]["data"][0]["name"]),
                    format: st(&r["record_type"]),
                    cover_thumb: r["cover_medium"].as_str().map(String::from),
                    cover_full: r["cover_xl"].as_str().map(String::from),
                    ..Default::default()
                },
                tracks,
                cover_alts: vec![],
            })
        }
        _ => Err(anyhow!("unknown source")),
    }
}

// ---------- lyrics: synced (LRC) first, plain as a fallback ----------

#[derive(Serialize, serde::Deserialize, Clone, Default)]
pub struct Lyrics {
    pub source: String,
    pub synced: bool,
    pub text: String,
}

pub fn is_lrc(s: &str) -> bool {
    s.lines().filter(|l| {
        let l = l.trim_start();
        l.len() > 6 && l.starts_with('[') && l.as_bytes()[1].is_ascii_digit() && l[1..].contains(':')
    }).count() >= 2
}

/// Drop "(feat. …)", "[Remastered]", " - 2011 Remaster" and the like for looser searches.
fn clean_title(t: &str) -> String {
    let mut s = t.to_string();
    for (open, close) in [('(', ')'), ('[', ']')] {
        while let (Some(a), Some(b)) = (s.find(open), s.find(close)) {
            if b <= a { break; }
            let inner = s[a + 1..b].to_lowercase();
            if ["feat", "ft.", "remaster", "live", "version", "edit", "mix", "mono", "stereo", "bonus", "deluxe"].iter().any(|k| inner.contains(k)) {
                s.replace_range(a..=b, "");
            } else { break; }
        }
    }
    if let Some(i) = s.to_lowercase().find(" - ") {
        let tail = s[i + 3..].to_lowercase();
        if ["remaster", "live", "version", "edit", "mono", "stereo"].iter().any(|k| tail.contains(k)) { s.truncate(i); }
    }
    s.trim().to_string()
}

fn lrclib(artist: &str, title: &str, album: &str, dur: f64) -> (Option<String>, Option<String>) {
    let d = format!("{}", dur.round() as i64);
    let pick = |v: &Value| (v["syncedLyrics"].as_str().map(String::from).filter(|s| !s.trim().is_empty()), v["plainLyrics"].as_str().map(String::from).filter(|s| !s.trim().is_empty()));
    if let Ok(v) = get_json("https://lrclib.net/api/get", &[("artist_name", artist), ("track_name", title), ("album_name", album), ("duration", &d)]) {
        let (s, p) = pick(&v);
        if s.is_some() { return (s, p); }
        if p.is_some() { return (None, p); }
    }
    let ct = clean_title(title);
    let mut plain = None;
    if let Ok(v) = get_json("https://lrclib.net/api/search", &[("track_name", &ct), ("artist_name", artist)]) {
        let mut best: Option<(f64, String)> = None;
        for it in v.as_array().cloned().unwrap_or_default() {
            let diff = (it["duration"].as_f64().unwrap_or(0.0) - dur).abs();
            if dur > 0.0 && diff > 6.0 { continue; }
            let (s, p) = pick(&it);
            if let Some(s) = s { if best.as_ref().map(|b| diff < b.0).unwrap_or(true) { best = Some((diff, s)); } }
            if plain.is_none() { plain = p; }
        }
        if let Some((_, s)) = best { return (Some(s), plain); }
    }
    (None, plain)
}

fn netease(artist: &str, title: &str, dur: f64) -> Option<String> {
    let q = format!("{} {}", clean_title(title), artist);
    let mut resp = agent().get("https://music.163.com/api/search/get/web")
        .header("Referer", "https://music.163.com/").header("User-Agent", UA)
        .query("s", &q).query("type", "1").query("limit", "8").call().ok()?;
    let v: Value = resp.body_mut().read_json().ok()?;
    let want = clean_title(title).to_lowercase();
    let song = v["result"]["songs"].as_array()?.iter().find(|s| {
        let name = s["name"].as_str().unwrap_or("").to_lowercase();
        let d = s["duration"].as_f64().unwrap_or(0.0) / 1000.0;
        (name.contains(&want) || want.contains(&name)) && (dur <= 0.0 || (d - dur).abs() < 4.5)
    })?.clone();
    let id = song["id"].as_u64()?.to_string();
    let mut resp = agent().get("https://music.163.com/api/song/lyric")
        .header("Referer", "https://music.163.com/").header("User-Agent", UA)
        .query("id", &id).query("lv", "1").query("kv", "1").query("tv", "-1").call().ok()?;
    let v: Value = resp.body_mut().read_json().ok()?;
    let lrc = v["lrc"]["lyric"].as_str()?.to_string();
    is_lrc(&lrc).then_some(lrc)
}

/// Find lyrics for a track. Synced sources win over plain text.
pub fn find_lyrics(artist: &str, title: &str, album: &str, dur: f64, embedded: &str) -> Option<Lyrics> {
    let emb = embedded.trim();
    if is_lrc(emb) { return Some(Lyrics { source: "Your file".into(), synced: true, text: emb.into() }); }
    let (synced, plain) = lrclib(artist, title, album, dur);
    if let Some(s) = synced { return Some(Lyrics { source: "LRCLIB".into(), synced: true, text: s }); }
    if let Some(s) = netease(artist, title, dur) { return Some(Lyrics { source: "NetEase".into(), synced: true, text: s }); }
    if !emb.is_empty() { return Some(Lyrics { source: "Your file".into(), synced: false, text: emb.into() }); }
    plain.map(|p| Lyrics { source: "LRCLIB".into(), synced: false, text: p })
}

/// (v29) The same picture at about `px` pixels, for the services whose links say the size: Deezer
/// (`…/250x250-000000-80-0-0.jpg`), iTunes (`…/100x100bb.jpg`) and YouTube Music / Google
/// (`…=w60-h60-l90-rj`, `…=s120`). Anything else comes back as it is.
pub fn upsize(u: &str, px: u32) -> String {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let (head, tail) = match u.rfind('/') { Some(i) => (&u[..=i], &u[i + 1..]), None => return u.to_string() };
    if u.contains("dzcdn.net/images/") {
        if let Some(d) = tail.find('-') {
            if let Some((w, h)) = tail[..d].split_once('x') {
                if digits(w) && digits(h) {
                    return format!("{head}{px}x{px}{}", &tail[d..]);
                }
            }
        }
    }
    if u.contains("mzstatic.com") {
        if let Some((w, rest)) = tail.split_once('x') {
            let n = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
            if digits(w) && n > 0 {
                return format!("{head}{px}x{px}{}", &rest[n..]);
            }
        }
    }
    if u.contains("googleusercontent.com") || u.contains("ggpht.com") {
        if let Some(i) = u.rfind('=') {
            let p = &u[i + 1..];
            if (p.starts_with('w') || p.starts_with('s')) && p[1..].starts_with(|c: char| c.is_ascii_digit()) {
                return format!("{}=w{px}-h{px}-l90-rj", &u[..i]);
            }
        }
    }
    if u.contains("i.ytimg.com/vi/") {
        for small in ["/default.jpg", "/mqdefault.jpg"] {
            if let Some(i) = u.find(small) {
                return format!("{}/hqdefault.jpg{}", &u[..i], &u[i + small.len()..]);
            }
        }
    }
    u.to_string()
}

#[cfg(test)]
mod upsize_tests {
    use super::upsize;
    #[test]
    fn sizes() {
        assert_eq!(upsize("https://e-cdns-images.dzcdn.net/images/cover/abc123/250x250-000000-80-0-0.jpg", 600), "https://e-cdns-images.dzcdn.net/images/cover/abc123/600x600-000000-80-0-0.jpg");
        assert_eq!(upsize("https://is1-ssl.mzstatic.com/image/thumb/Music/x/y/100x100bb.jpg", 600), "https://is1-ssl.mzstatic.com/image/thumb/Music/x/y/600x600bb.jpg");
        assert_eq!(upsize("https://lh3.googleusercontent.com/AbC=w60-h60-l90-rj", 600), "https://lh3.googleusercontent.com/AbC=w600-h600-l90-rj");
        assert_eq!(upsize("https://yt3.ggpht.com/AbC=s88-c-k", 600), "https://yt3.ggpht.com/AbC=w600-h600-l90-rj");
        assert_eq!(upsize("https://i.ytimg.com/vi/xyz/mqdefault.jpg?sqp=1", 600), "https://i.ytimg.com/vi/xyz/hqdefault.jpg?sqp=1");
        assert_eq!(upsize("https://example.com/a.jpg", 600), "https://example.com/a.jpg");
    }
}
