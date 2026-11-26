//! Small JSON-backed stores: user data (ratings, plays, playlists, folders) and the scan cache.

use crate::library::Track;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, Clone)]
pub struct Playlist {
    pub id: String,
    pub name: String,
    pub tracks: Vec<String>,
    pub created: u64,
}

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct UserData {
    #[serde(default)]
    pub roots: Vec<String>,
    #[serde(default)]
    pub ratings: HashMap<String, u8>,
    #[serde(default)]
    pub plays: HashMap<String, u32>,
    #[serde(default)]
    pub skips: HashMap<String, u32>,
    #[serde(default)]
    pub last_played: HashMap<String, u64>,
    #[serde(default)]
    pub playlists: Vec<Playlist>,
}

pub struct Store {
    pub dir: PathBuf,
    pub user: UserData,
    /// The app's own preferences (theme, volume, lyrics style, tabs…), kept here rather than in the browser.
    pub settings: serde_json::Value,
}

fn atomic_write(path: &Path, bytes: &[u8]) {
    let tmp = path.with_extension("tmp");
    if std::fs::write(&tmp, bytes).is_ok() {
        let _ = std::fs::rename(&tmp, path);
    }
}

impl Store {
    pub fn open(dir: PathBuf) -> Store {
        let _ = std::fs::create_dir_all(dir.join("thumbs"));
        crate::db::open(&dir);
        let user = std::fs::read(dir.join("user.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let settings = std::fs::read(dir.join("settings.json"))
            .ok()
            .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
            .filter(|v| v.is_object())
            .unwrap_or_else(|| serde_json::json!({}));
        Store { dir, user, settings }
    }
    pub fn save_settings(&self) {
        if let Ok(b) = serde_json::to_vec_pretty(&self.settings) {
            atomic_write(&self.dir.join("settings.json"), &b);
        }
    }
    pub fn save(&self) {
        if let Ok(b) = serde_json::to_vec_pretty(&self.user) {
            atomic_write(&self.dir.join("user.json"), &b);
        }
    }
    pub fn load_cache(&self) -> Vec<Track> {
        crate::db::load_tracks()
    }
    pub fn save_cache(&self, tracks: &[&Track]) {
        crate::db::save_tracks(tracks)
    }
}
