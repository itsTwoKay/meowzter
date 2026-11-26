//! `cdshelf.db` (SQLite): the scan cache (one row per song, so a rescan writes only what changed),
//! every play with its time (for the year in review and scrobbling), and small settings that
//! don't belong in a JSON file (scrobbling sessions, which new releases have been seen…).

use crate::library::Track;
use parking_lot::Mutex;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::OnceLock;

static DB: OnceLock<Mutex<Connection>> = OnceLock::new();

pub fn open(dir: &Path) {
    let path = dir.join("cdshelf.db");
    let c = match Connection::open(&path) {
        Ok(c) => c,
        Err(_) => Connection::open_in_memory().expect("sqlite"),
    };
    let _ = c.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
         CREATE TABLE IF NOT EXISTS tracks (id TEXT PRIMARY KEY, mtime INTEGER, data TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS plays (n INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, track TEXT, artist TEXT NOT NULL,
             title TEXT NOT NULL, album TEXT, album_artist TEXT, ms INTEGER, listened INTEGER, src TEXT, lfm INTEGER DEFAULT 0, lb INTEGER DEFAULT 0);
         CREATE INDEX IF NOT EXISTS plays_ts ON plays(ts);
         CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);",
    );
    let _ = DB.set(Mutex::new(c));
    // the old JSON cache moves in once
    let old = dir.join("library-cache.json");
    if old.exists() && count_tracks() == 0 {
        if let Some(ts) = std::fs::read(&old).ok().and_then(|b| serde_json::from_slice::<Vec<Track>>(&b).ok()) {
            save_tracks(&ts.iter().collect::<Vec<_>>());
        }
        let _ = std::fs::rename(&old, dir.join("library-cache.json.bak"));
    }
}
fn db() -> parking_lot::MutexGuard<'static, Connection> {
    DB.get_or_init(|| Mutex::new(Connection::open_in_memory().expect("sqlite"))).lock()
}

fn count_tracks() -> i64 {
    db().query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0)).unwrap_or(0)
}
pub fn load_tracks() -> Vec<Track> {
    let c = db();
    let Ok(mut q) = c.prepare("SELECT data FROM tracks") else { return vec![] };
    q.query_map([], |r| r.get::<_, String>(0)).map(|rows| rows.flatten().filter_map(|s| serde_json::from_str(&s).ok()).collect()).unwrap_or_default()
}
/// Only songs that are new or changed are written; songs gone from disk are dropped.
pub fn save_tracks(tracks: &[&Track]) {
    let mut c = db();
    let have: HashMap<String, i64> = c
        .prepare("SELECT id, mtime FROM tracks")
        .and_then(|mut q| q.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))).map(|m| m.flatten().collect()))
        .unwrap_or_default();
    let Ok(tx) = c.transaction() else { return };
    {
        let mut ins = tx.prepare("INSERT OR REPLACE INTO tracks (id, mtime, data) VALUES (?1, ?2, ?3)").expect("prepare");
        for t in tracks {
            // the mtime and size together say whether the file (or its tags) changed
            let stamp = (t.mtime as i64) ^ ((t.size as i64) << 20) ^ (t.added as i64);
            if have.get(&t.id) == Some(&stamp) {
                continue;
            }
            if let Ok(s) = serde_json::to_string(t) {
                let _ = ins.execute(params![t.id, stamp, s]);
            }
        }
        let keep: std::collections::HashSet<&str> = tracks.iter().map(|t| t.id.as_str()).collect();
        let mut del = tx.prepare("DELETE FROM tracks WHERE id = ?1").expect("prepare");
        for id in have.keys() {
            if !keep.contains(id.as_str()) {
                let _ = del.execute(params![id]);
            }
        }
    }
    let _ = tx.commit();
}
/// Re-write one song (after its tags were edited, say), whatever its stamp.
pub fn touch(id: &str) {
    let _ = db().execute("UPDATE tracks SET mtime = -1 WHERE id = ?1", params![id]);
}

pub fn kv_get(k: &str) -> Option<String> {
    db().query_row("SELECT v FROM kv WHERE k = ?1", params![k], |r| r.get(0)).optional().ok().flatten()
}
pub fn kv_set(k: &str, v: &str) {
    let _ = db().execute("INSERT OR REPLACE INTO kv (k, v) VALUES (?1, ?2)", params![k, v]);
}
pub fn kv_json(k: &str) -> Value {
    kv_get(k).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null)
}
pub fn kv_set_json(k: &str, v: &Value) {
    kv_set(k, &v.to_string());
}

pub struct Play {
    pub ts: i64,
    pub track: String,
    pub artist: String,
    pub title: String,
    pub album: String,
    pub album_artist: String,
    pub ms: i64,
    pub listened: i64,
    pub src: String,
}
pub fn log_play(p: &Play) {
    let _ = db().execute(
        "INSERT INTO plays (ts, track, artist, title, album, album_artist, ms, listened, src) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![p.ts, p.track, p.artist, p.title, p.album, p.album_artist, p.ms, p.listened, p.src],
    );
}
/// Plays not yet sent to a scrobbling service (`lfm` or `lb`), oldest first.
pub fn unsent(col: &str, since: i64, max: usize) -> Vec<(i64, Value)> {
    let col = if col == "lb" { "lb" } else { "lfm" };
    let c = db();
    let Ok(mut q) = c.prepare(&format!("SELECT n, ts, artist, title, album, album_artist, ms FROM plays WHERE {col} = 0 AND ts >= ?1 ORDER BY n LIMIT ?2")) else { return vec![] };
    q.query_map(params![since, max as i64], |r| {
        Ok((r.get::<_, i64>(0)?, json!({ "ts": r.get::<_, i64>(1)?, "artist": r.get::<_, String>(2)?, "title": r.get::<_, String>(3)?, "album": r.get::<_, Option<String>>(4)?.unwrap_or_default(), "album_artist": r.get::<_, Option<String>>(5)?.unwrap_or_default(), "ms": r.get::<_, Option<i64>>(6)?.unwrap_or(0) })))
    })
    .map(|m| m.flatten().collect())
    .unwrap_or_default()
}
pub fn mark_sent(col: &str, ns: &[i64]) {
    let col = if col == "lb" { "lb" } else { "lfm" };
    let mut c = db();
    let Ok(tx) = c.transaction() else { return };
    for n in ns {
        let _ = tx.execute(&format!("UPDATE plays SET {col} = 1 WHERE n = ?1"), params![n]);
    }
    let _ = tx.commit();
}

/// A year (or all time, year 0) of listening: totals, top songs/artists/albums, the busiest day,
/// the longest streak of days in a row, and minutes per month.
pub fn stats(year: i32, tz_offset_min: i64) -> Value {
    let c = db();
    let (from, to) = if year > 0 { (year_start(year) - tz_offset_min * 60, year_start(year + 1) - tz_offset_min * 60) } else { (0, i64::MAX) };
    let rows: Vec<(i64, String, String, String, String, i64)> = c
        .prepare("SELECT ts, artist, title, COALESCE(album,''), COALESCE(track,''), COALESCE(NULLIF(listened,0), ms, 0) FROM plays WHERE ts >= ?1 AND ts < ?2")
        .and_then(|mut q| q.query_map(params![from, to], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))).map(|m| m.flatten().collect()))
        .unwrap_or_default();
    let years: Vec<i64> = c
        .prepare("SELECT DISTINCT CAST(strftime('%Y', ts + ?1, 'unixepoch') AS INTEGER) FROM plays ORDER BY 1 DESC")
        .and_then(|mut q| q.query_map(params![tz_offset_min * 60], |r| r.get(0)).map(|m| m.flatten().collect()))
        .unwrap_or_default();
    drop(c);
    let mut songs: HashMap<(String, String), (i64, i64, String, String)> = HashMap::new();
    let mut artists: HashMap<String, (i64, i64)> = HashMap::new();
    let mut albums: HashMap<(String, String), (i64, i64)> = HashMap::new();
    let mut days: HashMap<i64, i64> = HashMap::new();
    let mut months = [0i64; 12];
    let mut hours = [0i64; 24];
    let mut total_ms = 0i64;
    for (ts, artist, title, album, track, ms) in &rows {
        let ms = (*ms).max(0);
        total_ms += ms;
        let local = ts + tz_offset_min * 60;
        let day = local.div_euclid(86400);
        *days.entry(day).or_default() += 1;
        months[month_of(local) as usize] += ms;
        hours[(local.rem_euclid(86400) / 3600) as usize] += 1;
        let k = (artist.to_lowercase(), title.to_lowercase());
        let e = songs.entry(k).or_insert((0, 0, artist.clone(), title.clone()));
        e.0 += 1;
        e.1 += ms;
        if e.3.is_empty() {
            e.3 = track.clone();
        }
        let a = artists.entry(artist.clone()).or_default();
        a.0 += 1;
        a.1 += ms;
        if !album.is_empty() {
            let b = albums.entry((artist.clone(), album.clone())).or_default();
            b.0 += 1;
            b.1 += ms;
        }
    }
    let mut top_songs: Vec<_> = songs.into_values().collect();
    top_songs.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)));
    let mut top_artists: Vec<_> = artists.into_iter().collect();
    top_artists.sort_by(|a, b| b.1 .0.cmp(&a.1 .0));
    let mut top_albums: Vec<_> = albums.into_iter().collect();
    top_albums.sort_by(|a, b| b.1 .0.cmp(&a.1 .0));
    let mut ds: Vec<i64> = days.keys().copied().collect();
    ds.sort();
    let (mut best, mut run, mut best_end) = (0, 0, 0);
    for (i, d) in ds.iter().enumerate() {
        run = if i > 0 && ds[i - 1] == d - 1 { run + 1 } else { 1 };
        if run > best {
            best = run;
            best_end = *d;
        }
    }
    let busiest = days.iter().max_by_key(|(_, n)| **n).map(|(d, n)| json!({ "day": d * 86400, "plays": n }));
    json!({
        "year": year, "years": years, "plays": rows.len(), "minutes": total_ms / 60000, "days": days.len(),
        "songs": top_songs.iter().take(25).map(|s| json!({ "artist": s.2, "title": s.3, "plays": s.0, "minutes": s.1 / 60000 })).collect::<Vec<_>>(),
        "artists": top_artists.iter().take(25).map(|(a, (n, ms))| json!({ "artist": a, "plays": n, "minutes": ms / 60000 })).collect::<Vec<_>>(),
        "albums": top_albums.iter().take(25).map(|((a, b), (n, ms))| json!({ "artist": a, "album": b, "plays": n, "minutes": ms / 60000 })).collect::<Vec<_>>(),
        "streak": { "days": best, "until": best_end * 86400 },
        "busiest": busiest,
        "months": months.iter().map(|m| m / 60000).collect::<Vec<_>>(),
        "hours": hours,
    })
}
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}
fn year_start(y: i32) -> i64 {
    days_from_civil(y as i64, 1, 1) * 86400
}
fn month_of(ts: i64) -> i64 {
    let z = ts.div_euclid(86400) + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    (if mp < 10 { mp + 3 } else { mp - 9 }) - 1
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn calendar() {
        assert_eq!(year_start(1970), 0);
        assert_eq!(year_start(2026), 1767225600);
        assert_eq!(month_of(1767225600), 0);
        assert_eq!(month_of(1767225600 + 40 * 86400), 1);
        assert_eq!(month_of(year_start(2027) - 1), 11);
    }
}
