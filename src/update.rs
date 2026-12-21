//! Updating itself: the builds published on GitHub (by .github/workflows/build.yml, for each tag) are
//! checked once a day; *Update* downloads the one for this computer, swaps the program file in place
//! (the running copy keeps going), and the next start is the new version. The repository is baked in
//! when GitHub builds it (CDSHELF_UPDATE_REPO), or set in Settings for builds made by hand.
//! (v34) A copy put there by the Windows setup program updates by running the new setup program
//! quietly instead: it keeps the choices made at install, and opens Meowzter again when it's done.

use crate::db;
use anyhow::{anyhow, Result};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use std::io::Read;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
fn build_tag() -> &'static str {
    option_env!("CDSHELF_BUILD_TAG").unwrap_or("")
}
fn repo() -> String {
    let set = db::kv_get("update_repo").unwrap_or_default();
    if !set.is_empty() {
        return set;
    }
    option_env!("CDSHELF_UPDATE_REPO").unwrap_or("").to_string()
}
const SETUP: &str = "meowzter-setup-windows-x64.exe";
/// Put there by the setup program (which leaves its uninstaller beside the app)?
fn installed() -> bool {
    cfg!(windows) && std::env::current_exe().ok().and_then(|e| e.parent().map(|d| d.join("unins000.exe").exists())).unwrap_or(false)
}
fn asset_name() -> &'static str {
    // (v39) the home server swaps its own program file, even where the setup program put it
    if installed() && !super::homeserver::on() {
        SETUP
    } else if cfg!(windows) {
        "cdshelf-windows-x64.zip"
    } else if cfg!(target_os = "macos") {
        "cdshelf-macos-arm64.zip"
    } else if cfg!(target_arch = "aarch64") {
        "cdshelf-linux-arm64.zip"
    } else {
        "cdshelf-linux-x64.zip"
    }
}
fn latest() -> Result<Value> {
    let repo = repo();
    if repo.is_empty() {
        return Err(anyhow!("no-repo"));
    }
    let url = crate::online::imports::net(&format!("https://api.github.com/repos/{repo}/releases/latest"));
    let mut r = ureq::get(&url).header("User-Agent", "CDShelf").header("Accept", "application/vnd.github+json").call()?;
    Ok(r.body_mut().read_json()?)
}
/// Is there a newer build than this one?
fn check() -> Result<Value> {
    // (v33) no release yet (a new repository), or GitHub not answering: nothing to offer, not an error
    let v = match latest() {
        Ok(v) => v,
        Err(e) => return Ok(json!({ "current": VERSION, "tag": build_tag(), "latest": "", "available": false, "note": e.to_string() })),
    };
    let tag = v["tag_name"].as_str().unwrap_or_default().to_string();
    let asset = v["assets"].as_array().and_then(|a| a.iter().find(|x| x["name"] == asset_name())).cloned();
    // builds made by hand have no tag: they're never offered an update over themselves unless asked
    let newer = !tag.is_empty() && asset.is_some() && (build_tag().is_empty() || tag != build_tag()) && !build_tag().is_empty();
    Ok(json!({ "current": VERSION, "tag": build_tag(), "latest": tag, "available": newer, "notes": v["body"].as_str().unwrap_or("").chars().take(2000).collect::<String>(), "url": v["html_url"] }))
}
fn apply() -> Result<Value> {
    let v = latest()?;
    let asset = v["assets"].as_array().and_then(|a| a.iter().find(|x| x["name"] == asset_name())).cloned().ok_or_else(|| anyhow!("No build for this computer in the latest release"))?;
    let url = asset["browser_download_url"].as_str().ok_or_else(|| anyhow!("No download link"))?;
    let mut r = ureq::get(url).header("User-Agent", "CDShelf").call()?;
    let bytes = r.body_mut().with_config().limit(400 * 1024 * 1024).read_to_vec()?;
    if installed() && !super::homeserver::on() {
        return run_setup(&bytes, &v);
    }
    let mut z = zip::ZipArchive::new(std::io::Cursor::new(bytes))?;
    let me = std::env::current_exe()?;
    let dir = me.parent().ok_or_else(|| anyhow!("Can't tell where Meowzter is"))?.to_path_buf();
    let my_name = me.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let mut done = vec![];
    for i in 0..z.len() {
        let mut f = z.by_index(i)?;
        let name = f.name().rsplit('/').next().unwrap_or("").to_string();
        if !name.starts_with("cdshelf") {
            continue;
        }
        let mut data = vec![];
        f.read_to_end(&mut data)?;
        let tmp = dir.join(format!(".{name}.new"));
        std::fs::write(&tmp, &data)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755));
        }
        if name == my_name {
            // the running program: swapped in a way the system allows while it runs
            self_replace::self_replace(&tmp)?;
            let _ = std::fs::remove_file(&tmp);
        } else {
            let dest = dir.join(&name);
            if dest.exists() {
                std::fs::rename(&tmp, &dest).or_else(|_| std::fs::copy(&tmp, &dest).map(|_| ()))?;
            } else {
                let _ = std::fs::remove_file(&tmp);
                continue;
            }
        }
        done.push(name);
    }
    if done.is_empty() {
        return Err(anyhow!("The download didn't have Meowzter in it"));
    }
    Ok(json!({ "updated": done, "to": v["tag_name"] }))
}
/// (v34) The new setup program, run quietly: it closes Meowzter, puts the new version in, and opens it
/// again (/relaunch=1). One that installed for everyone asks Windows for permission first.
fn run_setup(bytes: &[u8], v: &Value) -> Result<Value> {
    if bytes.len() < 1024 || &bytes[..2] != b"MZ" {
        return Err(anyhow!("The download wasn't a setup program"));
    }
    let path = std::env::temp_dir().join(format!("meowzter-setup-{}.exe", v["tag_name"].as_str().unwrap_or("new").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '.').collect::<String>()));
    std::fs::write(&path, bytes)?;
    let mut cmd = std::process::Command::new(&path);
    cmd.args(["/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/CLOSEAPPLICATIONS", "/SP-", "/relaunch=1"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0000_0008 | 0x0000_0200); // detached, its own process group: it outlives us
    }
    cmd.spawn().map_err(|e| anyhow!("Couldn't start the setup program: {e}"))?;
    Ok(json!({ "updated": ["Meowzter"], "to": v["tag_name"], "installer": true }))
}
/// (v39) For the home server: a newer release put in place, if there is one (its tag).
pub fn server_update() -> Result<Option<String>> {
    let c = check()?;
    if !c["available"].as_bool().unwrap_or(false) {
        return Ok(None);
    }
    let done = apply()?;
    Ok(Some(done["to"].as_str().unwrap_or("the latest version").to_string()))
}
async fn blocking(f: fn() -> Result<Value>) -> Response {
    match tokio::task::spawn_blocking(f).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) if e.to_string() == "no-repo" => Json(json!({ "current": VERSION, "tag": build_tag(), "available": false, "repo": false })).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": e.to_string(), "current": VERSION }))).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
async fn check_r() -> Response {
    blocking(check).await
}
async fn apply_r() -> Response {
    blocking(apply).await
}
async fn set_repo(Json(r): Json<Value>) -> Json<Value> {
    let s: String = r["repo"].as_str().unwrap_or_default().trim().trim_start_matches("https://github.com/").trim_end_matches('/').chars().filter(|c| c.is_ascii_alphanumeric() || "-_./".contains(*c)).take(100).collect();
    db::kv_set("update_repo", &s);
    Json(json!({ "repo": repo() }))
}
pub fn routes<S: Clone + Send + Sync + 'static>() -> Router<S> {
    Router::new().route("/api/update/check", get(check_r)).route("/api/update/apply", post(apply_r)).route("/api/update/repo", post(set_repo))
}
