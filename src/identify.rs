//! Identifying songs by how they sound: Chromaprint's `fpcalc` makes an audio fingerprint (fetched
//! into the tools folder the first time it's needed), and AcoustID says which recording it is —
//! title, artist, album and year from MusicBrainz — however the file is named or tagged.
//! AcoustID asks every app for its own key (free at acoustid.org/new-application).

use super::{App, Value};
use crate::db;
use anyhow::{anyhow, Result};
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::json;
use std::io::Read;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;

const VER: &str = "1.5.1";

fn tools() -> PathBuf {
    crate::online::fetchers::tools_dir()
}
fn exe_name() -> &'static str {
    if cfg!(windows) { "fpcalc.exe" } else { "fpcalc" }
}
fn find_fpcalc() -> Option<PathBuf> {
    let mine = tools().join(exe_name());
    if mine.is_file() {
        return Some(mine);
    }
    Command::new(exe_name()).arg("-version").output().ok().filter(|o| o.status.success()).map(|_| PathBuf::from(exe_name()))
}
/// Chromaprint's own release for this computer, unpacked into the tools folder.
fn fetch_fpcalc() -> Result<PathBuf> {
    if std::env::var("CDSHELF_NO_TOOLS").is_ok() {
        return Err(anyhow!("fpcalc isn't installed"));
    }
    let plat = if cfg!(windows) { "windows-x86_64.zip" } else if cfg!(target_os = "macos") { "macos-universal.tar.gz" } else if cfg!(target_arch = "aarch64") { "linux-arm64.tar.gz" } else { "linux-x86_64.tar.gz" };
    let url = format!("https://github.com/acoustid/chromaprint/releases/download/v{VER}/chromaprint-fpcalc-{VER}-{plat}");
    let mut r = ureq::get(&url).header("User-Agent", "CDShelf").call()?;
    let bytes = r.body_mut().with_config().limit(60 * 1024 * 1024).read_to_vec()?;
    std::fs::create_dir_all(tools())?;
    let dest = tools().join(exe_name());
    let mut found = false;
    if plat.ends_with(".zip") {
        let mut z = zip::ZipArchive::new(std::io::Cursor::new(bytes))?;
        for i in 0..z.len() {
            let mut f = z.by_index(i)?;
            if f.name().ends_with(exe_name()) {
                let mut out = vec![];
                f.read_to_end(&mut out)?;
                std::fs::write(&dest, out)?;
                found = true;
                break;
            }
        }
    } else {
        let mut a = tar::Archive::new(flate2::read::GzDecoder::new(std::io::Cursor::new(bytes)));
        for e in a.entries()? {
            let mut e = e?;
            if e.path()?.file_name().is_some_and(|n| n == exe_name()) {
                e.unpack(&dest)?;
                found = true;
                break;
            }
        }
    }
    if !found {
        return Err(anyhow!("Chromaprint's download didn't have fpcalc in it"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o755));
    }
    Ok(dest)
}
fn fingerprint(exe: &PathBuf, path: &str) -> Result<(f64, String)> {
    let mut c = Command::new(exe);
    c.arg("-json").arg(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000);
    }
    let o = c.output()?;
    let v: Value = serde_json::from_slice(&o.stdout).map_err(|_| anyhow!("Couldn't read the sound of that file"))?;
    Ok((v["duration"].as_f64().unwrap_or(0.0), v["fingerprint"].as_str().unwrap_or_default().to_string()))
}
fn lookup(key: &str, dur: f64, fp: &str) -> Result<Value> {
    let url = crate::online::imports::net("https://api.acoustid.org/v2/lookup");
    let form = [("client", key), ("meta", "recordings releasegroups compress"), ("duration", &format!("{}", dur.round() as i64)), ("fingerprint", fp)];
    let mut r = ureq::post(&url).send_form(form)?;
    let v: Value = r.body_mut().read_json()?;
    if v["status"] != "ok" {
        return Err(anyhow!("AcoustID: {}", v["error"]["message"].as_str().unwrap_or("error")));
    }
    // the best-scoring match that has a recording with a name
    for res in v["results"].as_array().cloned().unwrap_or_default() {
        for rec in res["recordings"].as_array().cloned().unwrap_or_default() {
            let Some(title) = rec["title"].as_str() else { continue };
            let artist = rec["artists"].as_array().map(|a| a.iter().filter_map(|x| x["name"].as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default();
            // an album rather than a single or a compilation, when there is one
            let rgs = rec["releasegroups"].as_array().cloned().unwrap_or_default();
            let rg = rgs.iter().find(|g| g["type"] == "Album" && g["secondarytypes"].is_null()).or(rgs.first()).cloned().unwrap_or(Value::Null);
            return Ok(json!({ "score": res["score"], "title": title, "artist": artist, "album": rg["title"], "mbid": rec["id"] }));
        }
    }
    Err(anyhow!("AcoustID doesn't know this one"))
}

async fn identify(State(app): State<Arc<App>>, Json(r): Json<Value>) -> Response {
    let ids: Vec<String> = r["ids"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).take(100).collect()).unwrap_or_default();
    let paths: Vec<(String, String)> = {
        let lib = app.lib.read();
        ids.iter().filter_map(|id| lib.tracks.get(id).map(|t| (id.clone(), t.path.clone()))).collect()
    };
    let res = tokio::task::spawn_blocking(move || -> Result<Value> {
        let key = db::kv_get("acoustid_key").unwrap_or_default();
        if key.is_empty() {
            return Err(anyhow!("needs-key"));
        }
        let exe = match find_fpcalc() {
            Some(e) => e,
            None => fetch_fpcalc()?,
        };
        let mut out = vec![];
        for (i, (id, path)) in paths.iter().enumerate() {
            if i > 0 {
                std::thread::sleep(std::time::Duration::from_millis(340)); // AcoustID: three a second at most
            }
            let r = fingerprint(&exe, path).and_then(|(d, fp)| lookup(&key, d, &fp));
            out.push(match r {
                Ok(mut v) => {
                    v["id"] = json!(id);
                    v
                }
                Err(e) => json!({ "id": id, "error": e.to_string() }),
            });
        }
        Ok(json!({ "results": out }))
    })
    .await;
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e.to_string() }))).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
async fn set_key(Json(r): Json<Value>) -> Json<Value> {
    let k: String = r["key"].as_str().unwrap_or_default().trim().chars().filter(|c| c.is_ascii_alphanumeric()).take(40).collect();
    db::kv_set("acoustid_key", &k);
    Json(json!({ "set": !k.is_empty() }))
}
pub fn routes() -> Router<Arc<App>> {
    Router::new().route("/api/identify", post(identify)).route("/api/identify/key", post(set_key))
}
