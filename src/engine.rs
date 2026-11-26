//! The Soulseek engine: Meowzter runs slskd (a well-tested Soulseek client) for you, out of sight.
//!
//! The first time you start Soulseek, the right slskd build for this computer is downloaded from its
//! GitHub releases (about 50 MB) into the data folder. Meowzter writes its settings — your Soulseek
//! name and password, the folders you share (your music folders), where downloads go (a "Soulseek
//! Downloads" folder inside your music, so finished albums land in the library), a private port and API
//! key that only this computer can use — then starts it hidden, keeps an eye on it, restarts it if it
//! falls over, and stops it when Meowzter closes (on Windows the system guarantees that, even after
//! a crash: the engine is tied to Meowzter with a job object).

use super::{json, now, on, random_bytes, save_conn, Value};
use anyhow::{anyhow, Result};
use parking_lot::Mutex;
use serde::Serialize;
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::OnceLock;
use std::time::Duration;

#[derive(Default, Clone, Serialize)]
pub struct EngineState {
    /// off | download | start | running | error
    pub phase: String,
    pub done: u64,
    pub total: u64,
    pub error: Option<String>,
    /// the last problem slskd reported (wrong password, no internet…), in plain words
    pub problem: Option<String>,
    pub version: String,
}

struct Engine {
    st: EngineState,
    child: Option<Child>,
    /// bumped on every start/stop, so a watcher of an old process knows to bow out
    generation: u64,
    log: VecDeque<String>,
    crashes: Vec<u64>,
}

static ENGINE: OnceLock<Mutex<Engine>> = OnceLock::new();
static ROOTS: Mutex<Vec<String>> = Mutex::new(Vec::new());
fn eng() -> &'static Mutex<Engine> {
    ENGINE.get_or_init(|| Mutex::new(Engine { st: EngineState { phase: "off".into(), ..Default::default() }, child: None, generation: 0, log: VecDeque::new(), crashes: vec![] }))
}

pub fn state() -> EngineState {
    eng().lock().st.clone()
}
pub fn log_tail(n: usize) -> Vec<String> {
    let e = eng().lock();
    e.log.iter().rev().take(n).rev().cloned().collect()
}

/// Which slskd build runs here.
fn rid() -> Option<&'static str> {
    if cfg!(all(windows, target_arch = "x86_64")) {
        Some("win-x64")
    } else if cfg!(all(windows, target_arch = "aarch64")) {
        Some("win-arm64")
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        Some("linux-x64")
    } else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
        Some("linux-arm64")
    } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        Some("osx-arm64")
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        Some("osx-x64")
    } else {
        None
    }
}
const EXE: &str = if cfg!(windows) { "slskd.exe" } else { "slskd" };

fn home() -> PathBuf {
    on().dir.join("slskd")
}
fn bin_root() -> PathBuf {
    home().join("bin")
}
pub fn app_dir() -> PathBuf {
    home().join("app")
}

/// The newest slskd already downloaded, and its version.
fn installed() -> Option<(PathBuf, String)> {
    let mut best: Option<(Vec<u32>, PathBuf, String)> = None;
    for e in std::fs::read_dir(bin_root()).ok()?.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let exe = e.path().join(EXE);
        if !exe.is_file() {
            continue;
        }
        let v: Vec<u32> = name.split('.').filter_map(|x| x.parse().ok()).collect();
        if best.as_ref().map(|b| v > b.0).unwrap_or(true) {
            best = Some((v, exe, name));
        }
    }
    best.map(|(_, p, n)| (p, n))
}

/// The latest release's version: from GitHub's API, or else from where its "latest" page redirects.
fn latest_version() -> Result<String> {
    if let Ok(mut r) = super::web().get("https://api.github.com/repos/slskd/slskd/releases/latest").header("User-Agent", "CDShelf").header("Accept", "application/vnd.github+json").call() {
        if r.status().as_u16() == 200 {
            if let Ok(v) = r.body_mut().read_json::<Value>() {
                if let Some(t) = v["tag_name"].as_str().filter(|t| !t.is_empty()) {
                    return Ok(t.to_string());
                }
            }
        }
    }
    let agent: ureq::Agent = ureq::Agent::config_builder().max_redirects(0).http_status_as_error(false).timeout_global(Some(Duration::from_secs(20))).build().new_agent();
    let r = agent.get("https://github.com/slskd/slskd/releases/latest").header("User-Agent", "CDShelf").call()?;
    let loc = r.headers().get("location").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
    loc.rsplit_once("/tag/").map(|(_, t)| t.trim_matches('/').to_string()).filter(|t| !t.is_empty()).ok_or_else(|| anyhow!("Couldn't find the latest Soulseek engine on GitHub"))
}

/// Download and unpack slskd. Progress shows in the status while it runs.
fn download() -> Result<(PathBuf, String)> {
    let rid = rid().ok_or_else(|| anyhow!("The Soulseek engine doesn't come for this kind of computer"))?;
    set_phase("download", None);
    // (CDSHELF_SLSKD_TAG / CDSHELF_SLSKD_ZIP point the download somewhere else, for testing)
    let tag = match std::env::var("CDSHELF_SLSKD_TAG") { Ok(t) => t, Err(_) => latest_version()? };
    let url = std::env::var("CDSHELF_SLSKD_ZIP").unwrap_or_else(|_| format!("https://github.com/slskd/slskd/releases/download/{tag}/slskd-{tag}-{rid}.zip"));
    let mut resp = super::web_long().get(&url).header("User-Agent", "CDShelf").call()?;
    if resp.status().as_u16() != 200 {
        return Err(anyhow!("Downloading the Soulseek engine failed ({})", resp.status()));
    }
    let total = resp.headers().get("content-length").and_then(|v| v.to_str().ok()).and_then(|s| s.parse().ok()).unwrap_or(0u64);
    eng().lock().st.total = total;
    std::fs::create_dir_all(bin_root())?;
    let zip_path = bin_root().join(format!("{tag}.zip.part"));
    {
        let mut out = std::fs::File::create(&zip_path)?;
        let mut body = resp.body_mut().with_config().limit(400 * 1024 * 1024).reader();
        let mut buf = vec![0u8; 256 * 1024];
        let mut done = 0u64;
        loop {
            let n = body.read(&mut buf)?;
            if n == 0 {
                break;
            }
            out.write_all(&buf[..n])?;
            done += n as u64;
            eng().lock().st.done = done;
        }
    }
    let dest = bin_root().join(&tag);
    let _ = std::fs::remove_dir_all(&dest);
    std::fs::create_dir_all(&dest)?;
    {
        let f = std::fs::File::open(&zip_path)?;
        let mut zip = zip::ZipArchive::new(f)?;
        for i in 0..zip.len() {
            let mut entry = zip.by_index(i)?;
            let Some(rel) = entry.enclosed_name() else { continue }; // never write outside the folder
            let path = dest.join(rel);
            if entry.is_dir() {
                std::fs::create_dir_all(&path)?;
                continue;
            }
            if let Some(p) = path.parent() {
                std::fs::create_dir_all(p)?;
            }
            let mut out = std::fs::File::create(&path)?;
            std::io::copy(&mut entry, &mut out)?;
            #[cfg(unix)]
            if let Some(mode) = entry.unix_mode() {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode | 0o600));
            }
        }
    }
    let _ = std::fs::remove_file(&zip_path);
    let exe = dest.join(EXE);
    if !exe.is_file() {
        return Err(anyhow!("The Soulseek engine download didn't contain {EXE}"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755));
    }
    // older versions can go
    if let Ok(rd) = std::fs::read_dir(bin_root()) {
        for e in rd.flatten() {
            if e.path() != dest && e.path().is_dir() {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }
    Ok((exe, tag))
}

/// Where downloads go: a "Soulseek Downloads" folder inside your first music folder (so finished
/// albums are part of the library), unless you picked somewhere else.
pub fn downloads_dir() -> PathBuf {
    let chosen = on().conn.lock().slsk_dir.clone();
    if !chosen.is_empty() {
        return PathBuf::from(chosen);
    }
    default_downloads_dir()
}
/// Where downloads go when no folder was chosen: "Soulseek Downloads" inside the first music folder.
pub fn default_downloads_dir() -> PathBuf {
    let roots = ROOTS.lock().clone();
    let base = roots.iter().map(PathBuf::from).find(|p| p.is_dir()).or_else(|| dirs::audio_dir().filter(|d| d.is_dir())).unwrap_or_else(|| on().dir.clone());
    base.join("Soulseek Downloads")
}

fn q(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".into()) // a JSON string is a valid YAML string
}

fn free_port() -> u16 {
    (5031..5130).find(|p| std::net::TcpListener::bind(("127.0.0.1", *p)).is_ok()).unwrap_or(5031)
}

fn write_config(port: u16, key: &str) -> Result<PathBuf> {
    let c = on().conn.lock().clone();
    let dl = downloads_dir();
    std::fs::create_dir_all(&dl)?;
    std::fs::create_dir_all(app_dir().join("incomplete"))?;
    let shares: Vec<String> = if c.slsk_share { ROOTS.lock().iter().filter(|r| Path::new(r).is_dir()).cloned().collect() } else { vec![] };
    let share_yaml = if shares.is_empty() { "  directories: []\n".to_string() } else { format!("  directories:\n{}", shares.iter().map(|s| format!("    - {}\n", q(s))).collect::<String>()) };
    let web_pass = if c.slsk_web_pass.is_empty() { super::b64url(&random_bytes::<18>()) } else { c.slsk_web_pass.clone() };
    let yml = format!(
        "# Written by Meowzter — changes here are replaced the next time it starts the engine.\n\
headless: true\n\
flags:\n  no_logo: true\n  no_version_check: true\n\
web:\n  port: {port}\n  ip_address: 127.0.0.1\n  https:\n    disabled: true\n  authentication:\n    username: cdshelf\n    password: {wp}\n    api_keys:\n      cdshelf:\n        key: {key}\n        role: administrator\n        cidr: 127.0.0.1/32,::1/128\n\
directories:\n  downloads: {dl}\n  incomplete: {inc}\n\
shares:\n{share_yaml}\
soulseek:\n  username: {user}\n  password: {pass}\n  description: {desc}\n\
{groups}",
        groups = groups_yaml(&c.slsk_lists),
        wp = q(&web_pass),
        key = q(key),
        dl = q(&dl.to_string_lossy()),
        inc = q(&app_dir().join("incomplete").to_string_lossy()),
        user = q(&c.slsk_user),
        pass = q(&c.slsk_pass),
        desc = q("Sharing my music with Meowzter."),
    );
    let path = home().join("slskd.yml");
    std::fs::create_dir_all(home())?;
    std::fs::write(&path, yml)?;
    {
        let mut c = on().conn.lock();
        c.slsk_web_pass = web_pass;
        c.slsk_dir_auto = dl.to_string_lossy().to_string();
        save_conn(&c);
    }
    Ok(path)
}

/// Bans and blocked addresses go to slskd's blacklist; buddies get a group of their own that's served
/// first when they download from you, as Soulseek buddies expect.
fn groups_yaml(l: &super::SlLists) -> String {
    let list = |v: Vec<String>| if v.is_empty() { " []\n".to_string() } else { format!("\n{}", v.iter().map(|x| format!("        - {}\n", q(x))).collect::<String>()) };
    let mut y = format!(
        "transfers:\n  groups:\n    blacklisted:\n      members:{}      cidrs:{}",
        list(l.banned.clone()),
        list(l.blocked_ips.iter().filter(|x| !x.ip.is_empty()).map(|x| if x.ip.contains(':') { format!("{}/128", x.ip) } else { format!("{}/32", x.ip) }).collect()),
    );
    if !l.buddies.is_empty() {
        y.push_str(&format!(
            "    user_defined:\n      buddies:\n        upload:\n          priority: 250\n          strategy: firstinfirstout\n          slots: 10\n        members:{}",
            list(l.buddies.clone()).replace("\n        - ", "\n          - ")
        ));
    }
    y
}

/// The lists changed: write the engine's settings again (it notices and re-reads them by itself).
pub fn rewrite_config() {
    let (managed, url, key) = {
        let c = on().conn.lock();
        (c.slsk_managed, c.slskd_url.clone(), c.slskd_key.clone())
    };
    if !managed || key.is_empty() {
        return;
    }
    if let Some(port) = url.rsplit(':').next().and_then(|p| p.trim_end_matches('/').parse::<u16>().ok()) {
        let _ = write_config(port, &key);
    }
}

fn set_phase(p: &str, err: Option<String>) {
    let mut e = eng().lock();
    e.st.phase = p.into();
    e.st.error = err;
    if p != "download" {
        e.st.done = 0;
        e.st.total = 0;
    }
}

fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c == '\u{1b}' {
            while let Some(&n) = it.peek() {
                it.next();
                if n.is_ascii_alphabetic() {
                    break;
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}
/// A line from slskd's log, in words someone can act on (None when it's not a problem).
fn problem_of(line: &str) -> Option<String> {
    let l = line.to_lowercase();
    if l.contains("invalid username or password") {
        Some("Soulseek turned down that username and password. The name may belong to someone else — pick another, or fix the password.".into())
    } else if l.contains("another client logged in using the same username") {
        Some("Someone else signed in to Soulseek with this username (another computer of yours?).".into())
    } else if l.contains("failed to resolve") || l.contains("no such host") || l.contains("network is unreachable") {
        Some("Can't reach the Soulseek server. Check the internet connection — Meowzter keeps trying.".into())
    } else if l.contains("address already in use") || l.contains("failed to bind") {
        Some("Another program is using Soulseek's network port. Close any other Soulseek client and restart the engine.".into())
    } else {
        None
    }
}

fn reader<R: Read + Send + 'static>(r: R, generation: u64) {
    std::thread::spawn(move || {
        for line in BufReader::new(r).lines().map_while(|l| l.ok()) {
            let line = strip_ansi(&line);
            let mut e = eng().lock();
            if e.generation != generation {
                continue;
            }
            if let Some(p) = problem_of(&line) {
                e.st.problem = Some(p);
            } else if line.contains("Logged in as") || line.contains("Connected to the Soulseek server") {
                e.st.problem = None;
            }
            e.log.push_back(line);
            while e.log.len() > 300 {
                e.log.pop_front();
            }
        }
    });
}

/// Tie the engine to this process so the system closes it when Meowzter goes away, crash or not.
#[cfg(windows)]
fn tie_to_us(child: &Child) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::JobObjects::{AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE};
    static JOB: OnceLock<usize> = OnceLock::new();
    let job = *JOB.get_or_init(|| unsafe {
        let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if h.is_null() {
            return 0;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(h, JobObjectExtendedLimitInformation, &info as *const _ as *const _, std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32);
        h as usize
    });
    if job != 0 {
        unsafe {
            AssignProcessToJobObject(job as _, child.as_raw_handle() as _);
        }
    }
}
#[cfg(not(windows))]
fn tie_to_us(_child: &Child) {}

fn pid_file() -> PathBuf {
    home().join("engine.pid")
}
/// An engine left running by a Meowzter that didn't get to close it (a crash on Linux/macOS).
fn stop_stale() {
    let Ok(pid) = std::fs::read_to_string(pid_file()) else { return };
    let pid = pid.trim();
    if pid.is_empty() {
        return;
    }
    #[cfg(unix)]
    {
        // only if it's really our slskd
        let cmd = std::fs::read_to_string(format!("/proc/{pid}/cmdline")).unwrap_or_default();
        if cmd.contains("slskd") || !Path::new("/proc").exists() {
            let _ = Command::new("kill").arg(pid).status();
            std::thread::sleep(Duration::from_millis(600));
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill").args(["/PID", pid, "/T", "/F"]).creation_flags(0x0800_0000).status();
    }
    let _ = std::fs::remove_file(pid_file());
}

fn spawn(exe: &Path, config: &Path, generation: u64) -> Result<()> {
    let mut cmd = Command::new(exe);
    cmd.arg("--app-dir").arg(app_dir()).arg("--config").arg(config).current_dir(exe.parent().unwrap_or(Path::new("."))).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console window popping up
    }
    let mut child = cmd.spawn().map_err(|e| anyhow!("Couldn't start the Soulseek engine: {e}"))?;
    tie_to_us(&child);
    let _ = std::fs::write(pid_file(), child.id().to_string());
    if let Some(o) = child.stdout.take() {
        reader(o, generation);
    }
    if let Some(o) = child.stderr.take() {
        reader(o, generation);
    }
    eng().lock().child = Some(child);
    Ok(())
}

/// Start (or restart) the engine in the background: download it if needed, write its settings, run it,
/// and watch it.
pub fn start() {
    let generation = {
        let mut e = eng().lock();
        e.generation += 1;
        if let Some(mut c) = e.child.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
        e.st = EngineState { phase: "start".into(), version: e.st.version.clone(), ..Default::default() };
        e.generation
    };
    std::thread::Builder::new()
        .name("soulseek-engine".into())
        .spawn(move || {
            if let Err(e) = run(generation) {
                if eng().lock().generation == generation {
                    set_phase("error", Some(e.to_string()));
                }
            }
        })
        .ok();
}

fn run(generation: u64) -> Result<()> {
    stop_stale();
    let (exe, version) = match installed() {
        Some(x) => x,
        None => download()?,
    };
    if eng().lock().generation != generation {
        return Ok(());
    }
    eng().lock().st.version = version;
    set_phase("start", None);
    let port = free_port();
    let key = super::b64url(&random_bytes::<24>());
    let config = write_config(port, &key)?;
    {
        let mut c = on().conn.lock();
        c.slskd_url = format!("http://127.0.0.1:{port}");
        c.slskd_key = key;
        save_conn(&c);
    }
    spawn(&exe, &config, generation)?;
    // watch it: running once its API answers; if it stops on its own, start it again (a few times)
    let started = now();
    loop {
        std::thread::sleep(Duration::from_millis(700));
        let mut e = eng().lock();
        if e.generation != generation {
            return Ok(());
        }
        let exited = e.child.as_mut().and_then(|c| c.try_wait().ok().flatten());
        if let Some(status) = exited {
            e.child = None;
            let t = now();
            e.crashes.retain(|c| t - *c < 600);
            e.crashes.push(t);
            let last = e.log.iter().rev().find(|l| l.contains("ERR") || l.contains("FTL")).cloned();
            if e.crashes.len() >= 4 {
                e.st.phase = "error".into();
                e.st.error = Some(format!("The Soulseek engine keeps stopping ({status}).{}", last.map(|l| format!(" Last message: {l}")).unwrap_or_default()));
                return Ok(());
            }
            drop(e);
            std::thread::sleep(Duration::from_secs(2));
            if eng().lock().generation == generation {
                start();
            }
            return Ok(());
        }
        if e.st.phase != "running" {
            drop(e);
            let up = super::slsk_call("GET", "application", None).map(|(s, _)| s == 200).unwrap_or(false);
            let mut e = eng().lock();
            if e.generation != generation {
                return Ok(());
            }
            if up {
                e.st.phase = "running".into();
            } else if now() - started > 90 {
                e.st.problem = Some("The Soulseek engine is taking unusually long to start.".into());
            }
        }
    }
}

pub fn stop() {
    let mut e = eng().lock();
    e.generation += 1;
    if let Some(mut c) = e.child.take() {
        let _ = c.kill();
        let _ = c.wait();
    }
    let _ = std::fs::remove_file(pid_file());
    e.st = EngineState { phase: "off".into(), version: e.st.version.clone(), ..Default::default() };
}

/// Your music folders: shared on Soulseek (if you said so), and where downloads go by default.
pub fn set_roots(roots: Vec<String>) {
    let changed = *ROOTS.lock() != roots;
    *ROOTS.lock() = roots;
    let running = matches!(eng().lock().st.phase.as_str(), "running" | "start");
    if changed && running && on().conn.lock().slsk_managed {
        start(); // new shares: write the settings again and restart
    }
}

/// When Meowzter starts: bring the engine up if Soulseek was set up here before.
pub fn autostart() {
    let c = on().conn.lock().clone();
    if c.slsk_managed && !c.slsk_user.is_empty() {
        start();
    }
}

pub fn status_json() -> Value {
    let st = state();
    json!({ "phase": st.phase, "done": st.done, "total": st.total, "error": st.error, "problem": st.problem, "version": st.version })
}

#[cfg(test)]
mod tests {
    #[test]
    fn groups_yaml_shape() {
        let l = super::super::SlLists {
            buddies: vec!["kay".into(), "mo".into()],
            banned: vec!["leech".into()],
            ignored: vec![],
            blocked_ips: vec![super::super::SlIp { ip: "10.1.2.3".into(), user: "x".into() }],
            ignored_ips: vec![],
        };
        let y = super::groups_yaml(&l);
        println!("{y}");
        assert!(y.contains("members:\n        - \"leech\""));
        assert!(y.contains("cidrs:\n        - \"10.1.2.3/32\""));
        assert!(y.contains("    user_defined:\n      buddies:"));
        assert!(y.contains("        members:\n          - \"kay\"\n          - \"mo\""));
        let e = super::groups_yaml(&Default::default());
        assert!(e.contains("members: []") && !e.contains("user_defined"));
    }
}
