//! Everything the Hub keeps, in one SQLite file: accounts, sign-ins, the copies of Meowzter
//! (devices) signed in to each account, who each copy counts as a friend, friend requests waiting
//! for an answer, and open listening parties. No music, no messages, no libraries.

use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

pub fn open(dir: &Path) -> anyhow::Result<Connection> {
    std::fs::create_dir_all(dir)?;
    let c = Connection::open(dir.join("hub.sqlite"))?;
    c.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA foreign_keys = ON;
         CREATE TABLE IF NOT EXISTS users (
           id INTEGER PRIMARY KEY,
           username TEXT NOT NULL UNIQUE COLLATE NOCASE,
           email TEXT UNIQUE COLLATE NOCASE,
           pw TEXT NOT NULL,
           verified INTEGER NOT NULL DEFAULT 0,
           created INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS sessions (
           hash TEXT PRIMARY KEY,
           user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
           kind TEXT NOT NULL,
           created INTEGER NOT NULL,
           used INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS tokens (
           hash TEXT PRIMARY KEY,
           user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
           kind TEXT NOT NULL,
           expires INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS devices (
           id TEXT PRIMARY KEY,
           user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
           session TEXT NOT NULL,
           name TEXT NOT NULL,
           pk TEXT NOT NULL DEFAULT '',
           seen INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS claims (
           device TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
           friend TEXT NOT NULL,
           PRIMARY KEY (device, friend));
         CREATE TABLE IF NOT EXISTS requests (
           from_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
           to_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
           code TEXT NOT NULL,
           created INTEGER NOT NULL,
           PRIMARY KEY (from_user, to_user));
         CREATE TABLE IF NOT EXISTS parties (
           id TEXT PRIMARY KEY,
           device TEXT NOT NULL UNIQUE REFERENCES devices(id) ON DELETE CASCADE,
           code TEXT NOT NULL,
           created INTEGER NOT NULL);",
    )?;
    Ok(c)
}

pub struct User {
    pub username: String,
    pub email: Option<String>,
    pub verified: bool,
    pub created: i64,
}

pub fn user(c: &Connection, id: i64) -> Option<User> {
    c.query_row("SELECT username, email, verified, created FROM users WHERE id = ?", [id], |r| {
        Ok(User { username: r.get(0)?, email: r.get(1)?, verified: r.get::<_, i64>(2)? != 0, created: r.get(3)? })
    })
    .optional()
    .ok()
    .flatten()
}
pub fn user_by_name(c: &Connection, name: &str) -> Option<i64> {
    c.query_row("SELECT id FROM users WHERE username = ?", [name.trim()], |r| r.get(0)).optional().ok().flatten()
}
/// Signing in takes a username or an email.
pub fn login_lookup(c: &Connection, login: &str) -> Option<(i64, String)> {
    let l = login.trim();
    c.query_row("SELECT id, pw FROM users WHERE username = ?1 OR email = ?1", [l], |r| Ok((r.get(0)?, r.get(1)?))).optional().ok().flatten()
}
pub fn device_owner(c: &Connection, device: &str) -> Option<i64> {
    c.query_row("SELECT user FROM devices WHERE id = ?", [device], |r| r.get(0)).optional().ok().flatten()
}
/// Two copies are friends when each counts the other as one.
pub fn mutual(c: &Connection, a: &str, b: &str) -> bool {
    c.query_row(
        "SELECT COUNT(*) FROM claims x JOIN claims y ON x.device = y.friend AND x.friend = y.device WHERE x.device = ?1 AND x.friend = ?2",
        params![a, b],
        |r| r.get::<_, i64>(0),
    )
    .map(|n| n > 0)
    .unwrap_or(false)
}
/// The accounts a user is friends with (through any of their copies), with the copies involved.
pub fn friend_users(c: &Connection, user: i64) -> Vec<(i64, String, Vec<String>)> {
    let mut st = match c.prepare(
        "SELECT DISTINCT u.id, u.username, d2.id FROM devices d1
           JOIN claims x ON x.device = d1.id
           JOIN claims y ON y.device = x.friend AND y.friend = d1.id
           JOIN devices d2 ON d2.id = x.friend
           JOIN users u ON u.id = d2.user
         WHERE d1.user = ? ORDER BY u.username COLLATE NOCASE",
    ) {
        Ok(s) => s,
        Err(_) => return vec![],
    };
    let rows = st.query_map([user], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)));
    let mut out: Vec<(i64, String, Vec<String>)> = vec![];
    for (id, name, dev) in rows.into_iter().flatten().flatten() {
        match out.iter_mut().find(|x| x.0 == id) {
            Some(x) => x.2.push(dev),
            None => out.push((id, name, vec![dev])),
        }
    }
    out
}
pub fn are_friends(c: &Connection, a: i64, b: i64) -> bool {
    friend_users(c, a).iter().any(|x| x.0 == b)
}
pub fn devices_of(c: &Connection, user: i64) -> Vec<(String, String, i64)> {
    let Ok(mut st) = c.prepare("SELECT id, name, seen FROM devices WHERE user = ? ORDER BY seen DESC") else { return vec![] };
    st.query_map([user], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map(|r| r.flatten().collect()).unwrap_or_default()
}
