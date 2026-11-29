//! (v31) "Run your own Hub": puts Meowzter Hub on a DigitalOcean Droplet from inside the app.
//!
//! With a DigitalOcean token (used for this run only, never saved) it makes an SSH key for the
//! server, creates the smallest Droplet, points an address at it (a free DuckDNS name, or your own
//! domain — set automatically when its DNS is on DigitalOcean), uploads the Hub (the Linux build
//! that ships in hub/bin) with the system's own ssh/scp (built into Windows 10+, macOS, Linux),
//! runs hub/deploy/install.sh (HTTPS by Caddy, firewall, nightly backups), waits for HTTPS, makes
//! your account and signs this Meowzter in. What's kept afterwards: the server's address and the
//! SSH key (in the data folder), so updating the Hub later needs no token.

use anyhow::{anyhow, Result};
use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Command;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

#[cfg(hub_bin)]
const HUB_BIN: Option<&[u8]> = Some(include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/hub/bin/meowzter-hub")));
#[cfg(not(hub_bin))]
const HUB_BIN: Option<&[u8]> = None;
const INSTALL: &str = include_str!("../hub/deploy/install.sh");
const UPDATE: &str = include_str!("../hub/deploy/update.sh");
const SERVICE: &str = include_str!("../hub/deploy/meowzter-hub.service");
const CADDY: &str = include_str!("../hub/deploy/Caddyfile");
const AUTOUPD: &str = include_str!("../hub/deploy/autoupdate.sh");
const DOMAIN_SH: &str = include_str!("../hub/deploy/domain.sh");
const UPD_SVC: &str = include_str!("../hub/deploy/meowzter-hub-update.service");
const UPD_TIMER: &str = include_str!("../hub/deploy/meowzter-hub-update.timer");

/// The steps, as the page lists them.
const STEPS: [&str; 8] = ["Checking your DigitalOcean account", "Creating the server", "Pointing the address at it", "Waiting for it to start", "Installing the Hub", "Turning on HTTPS", "Making your account", "Signing in"];
const UPDATE_STEPS: [&str; 3] = ["Connecting to the server", "Updating the Hub", "Checking it's up"];

#[derive(Default)]
struct Job {
    running: bool,
    kind: &'static str,
    step: usize,
    steps: Vec<&'static str>,
    note: String,
    error: String,
    done_url: String,
}
struct Setup {
    dir: PathBuf,
    job: Mutex<Job>,
}
static SU: OnceLock<Setup> = OnceLock::new();
fn su() -> &'static Setup {
    SU.get().expect("hub setup started")
}
pub fn init(dir: PathBuf) {
    let _ = SU.set(Setup { dir, job: Mutex::new(Job::default()) });
}
fn info_path() -> PathBuf {
    su().dir.join("hub-server.json")
}
fn info() -> Option<Value> {
    std::fs::read(info_path()).ok().and_then(|b| serde_json::from_slice(&b).ok())
}
fn key_dir() -> PathBuf {
    su().dir.join("hub-ssh")
}
fn step(i: usize, note: &str) {
    let mut j = su().job.lock();
    j.step = i;
    j.note = note.to_string();
}
fn note(n: impl Into<String>) {
    su().job.lock().note = n.into();
}

// test hooks: a stand-in DigitalOcean, SSH on another port, and a pretend install (tests/test_hubsetup.py)
fn test_mode() -> bool {
    std::env::var("CDSHELF_TEST_DEPLOY").is_ok_and(|v| v == "1")
}
fn do_base() -> String {
    if test_mode() { "http://127.0.0.1:7801".into() } else { "https://api.digitalocean.com".into() }
}

// ---------------------------------------------------------------- DigitalOcean

fn agent() -> &'static ureq::Agent {
    static A: OnceLock<ureq::Agent> = OnceLock::new();
    A.get_or_init(|| ureq::Agent::config_builder().timeout_global(Some(Duration::from_secs(40))).http_status_as_error(false).build().new_agent())
}
fn dob(token: &str, method: &str, path: &str, body: Option<Value>) -> Result<Value> {
    let url = format!("{}{path}", do_base());
    let auth = format!("Bearer {token}");
    let send = || match method {
        "GET" => agent().get(&url).header("Authorization", &auth).call(),
        "DELETE" => agent().delete(&url).header("Authorization", &auth).call(),
        _ => agent().post(&url).header("Authorization", &auth).send_json(body.clone().unwrap_or(json!({}))),
    };
    // a connection the other end had already closed: once more, on a fresh one
    let mut resp = match send() {
        Ok(r) => r,
        Err(_) => {
            std::thread::sleep(Duration::from_millis(400));
            send().map_err(|e| anyhow!("Can't reach DigitalOcean ({e})"))?
        }
    };
    let st = resp.status().as_u16();
    let v: Value = resp.body_mut().read_json().unwrap_or(Value::Null);
    match st {
        200..=299 => Ok(v),
        401 => Err(anyhow!("DigitalOcean didn't accept that token. Make one with read and write access.")),
        403 => Err(anyhow!("That token can only read. Make one with read and write access.")),
        _ => Err(anyhow!("DigitalOcean: {}", v["message"].as_str().unwrap_or("something went wrong"))),
    }
}

/// The cheapest plan in the region with at least `mb` of memory (the $4 one is only in some regions).
fn pick_size(token: &str, region: &str, mb: u64) -> Result<(String, f64, u64)> {
    let v = dob(token, "GET", "/v2/sizes?per_page=200", None)?;
    let mut best: Option<(String, f64, u64)> = None;
    for s in v["sizes"].as_array().cloned().unwrap_or_default() {
        let slug = s["slug"].as_str().unwrap_or_default();
        let ok = s["available"].as_bool() != Some(false)
            && slug.starts_with("s-")
            && s["memory"].as_u64().unwrap_or(0) >= mb
            && s["regions"].as_array().is_some_and(|r| r.iter().any(|x| x == region));
        let price = s["price_monthly"].as_f64().unwrap_or(f64::MAX);
        if ok && best.as_ref().is_none_or(|b| price < b.1) {
            best = Some((slug.to_string(), price, s["memory"].as_u64().unwrap_or(0)));
        }
    }
    best.ok_or_else(|| anyhow!("No plan with {mb} MB is offered in {region}. Pick another region."))
}

// ---------------------------------------------------------------- SSH (the system's own ssh / scp)

fn hide(c: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // no console window
    }
    c
}
fn key_path() -> PathBuf {
    key_dir().join("id_ed25519")
}
/// Who to sign in as: root on a server (a test signs in as whoever runs it).
fn ssh_user() -> String {
    if test_mode() { std::env::var("USER").ok().filter(|u| !u.is_empty()).unwrap_or_else(|| "root".into()) } else { "root".into() }
}
fn ssh_port() -> String {
    if test_mode() { "2222".into() } else { "22".into() }
}
/// This computer's key for the server, made once.
fn ensure_key() -> Result<String> {
    let k = key_path();
    if !k.exists() {
        std::fs::create_dir_all(key_dir())?;
        let out = hide(Command::new("ssh-keygen").args(["-q", "-t", "ed25519", "-N", "", "-C", "meowzter-hub", "-f"]).arg(&k)).output().map_err(|_| anyhow!("SSH isn't installed. On Windows: Settings → System → Optional features → OpenSSH Client."))?;
        if !out.status.success() {
            return Err(anyhow!("Couldn't make an SSH key: {}", String::from_utf8_lossy(&out.stderr).trim()));
        }
        // Windows' ssh refuses a key others can read
        #[cfg(windows)]
        {
            let user = std::env::var("USERNAME").unwrap_or_default();
            let _ = hide(Command::new("icacls").arg(&k).args(["/inheritance:r", "/grant:r", &format!("{user}:F")])).output();
        }
    }
    Ok(std::fs::read_to_string(k.with_extension("pub"))?.trim().to_string())
}
fn ssh_base(c: &mut Command) -> &mut Command {
    let kh = key_dir().join("known_hosts");
    hide(c)
        .arg("-i")
        .arg(key_path())
        .args(["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15"])
        .arg("-o")
        // (quoted, forward slashes: a Windows user name with a space in it must not split the option)
        .arg(format!("UserKnownHostsFile=\"{}\"", kh.display().to_string().replace('\\', "/")))
}
fn ssh(ip: &str, cmd: &str) -> Result<String> {
    let out = ssh_base(&mut Command::new("ssh")).args(["-p", &ssh_port()]).arg(format!("{}@{ip}", ssh_user())).arg(cmd).output().map_err(|_| anyhow!("SSH isn't installed. On Windows: Settings → System → Optional features → OpenSSH Client."))?;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    if out.status.success() { Ok(text) } else { Err(anyhow!("{}", last_lines(&text, 4))) }
}
fn scp(ip: &str, files: &[PathBuf], to: &str) -> Result<()> {
    // run from the files' folder with bare names, so a Windows drive letter (C:) is never taken for a host
    let dir = files.first().and_then(|f| f.parent()).map(PathBuf::from).unwrap_or_default();
    let names: Vec<String> = files.iter().filter_map(|f| f.file_name().map(|n| n.to_string_lossy().into_owned())).collect();
    let out = ssh_base(&mut Command::new("scp")).current_dir(&dir).args(["-P", &ssh_port()]).args(&names).arg(format!("{}@{ip}:{to}", ssh_user())).output()?;
    if out.status.success() { Ok(()) } else { Err(anyhow!("Upload failed: {}", last_lines(&String::from_utf8_lossy(&out.stderr), 3))) }
}
fn last_lines(s: &str, n: usize) -> String {
    let l: Vec<&str> = s.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    l[l.len().saturating_sub(n)..].join(" · ")
}
fn remote_dir() -> String {
    if test_mode() { std::env::var("CDSHELF_TEST_DEPLOY_DIR").unwrap_or_else(|_| "/tmp/hubtest-remote".into()) } else { "/root/hub".into() }
}
/// The Hub and its install files, written out for upload.
fn stage_files() -> Result<Vec<PathBuf>> {
    let bin = HUB_BIN.map(|b| b.to_vec()).or_else(|| {
        // built without hub/bin: look for it next to the app or in the project folder
        let exe = std::env::current_exe().ok()?;
        let d = exe.parent()?;
        [d.join("meowzter-hub"), d.join("../../hub/bin/meowzter-hub"), PathBuf::from("hub/bin/meowzter-hub")].into_iter().find_map(|p| std::fs::read(p).ok())
    });
    let bin = bin.ok_or_else(|| anyhow!("The Hub program (hub/bin/meowzter-hub) isn't in this copy of Meowzter."))?;
    let d = std::env::temp_dir().join("meowzter-hub-upload");
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d)?;
    let files = [("meowzter-hub", bin), ("install.sh", INSTALL.replace("\r\n", "\n").into_bytes()), ("update.sh", UPDATE.replace("\r\n", "\n").into_bytes()), ("meowzter-hub.service", SERVICE.replace("\r\n", "\n").into_bytes()), ("Caddyfile", CADDY.replace("\r\n", "\n").into_bytes()), ("autoupdate.sh", AUTOUPD.replace("\r\n", "\n").into_bytes()), ("domain.sh", DOMAIN_SH.replace("\r\n", "\n").into_bytes()), ("meowzter-hub-update.service", UPD_SVC.replace("\r\n", "\n").into_bytes()), ("meowzter-hub-update.timer", UPD_TIMER.replace("\r\n", "\n").into_bytes())];
    let mut out = vec![];
    for (n, b) in files {
        let p = d.join(n);
        std::fs::write(&p, b)?;
        out.push(p);
    }
    Ok(out)
}
fn upload(ip: &str) -> Result<()> {
    let dir = remote_dir();
    ssh(ip, &format!("mkdir -p {dir}"))?;
    scp(ip, &stage_files()?, &format!("{dir}/"))?;
    ssh(ip, &format!("chmod +x {dir}/meowzter-hub {dir}/install.sh {dir}/update.sh {dir}/autoupdate.sh"))?;
    Ok(())
}
fn install_cmd(host: &str) -> String {
    let dir = remote_dir();
    if test_mode() {
        // pretend: run the Hub straight away on a local port instead of installing it as a service
        format!("cd {dir}; pkill -x hub-run; cp meowzter-hub hub-run.new && mv -f hub-run.new hub-run; sleep 0.3; (HUB_ADDR=127.0.0.1:7802 HUB_DATA={dir}/data HUB_PUBLIC_URL=http://{host}:7802 setsid {dir}/hub-run > {dir}/hub.log 2>&1 < /dev/null &); sleep 1; echo installed")
    } else {
        format!("cd {dir} && DEBIAN_FRONTEND=noninteractive bash install.sh {host} {} 2>&1 | tail -n 30", repo())
    }
}
/// (v33) The GitHub repository this build came from (its releases are what the Hub's download page offers).
fn repo() -> String {
    let r = option_env!("CDSHELF_UPDATE_REPO").unwrap_or("");
    if r.chars().all(|c| c.is_ascii_alphanumeric() || "-_./".contains(c)) { r.to_string() } else { String::new() }
}
fn site(host: &str) -> String {
    if test_mode() { format!("http://{host}:7802") } else { format!("https://{host}") }
}
fn wait_ssh(ip: &str, secs: u64) -> Result<()> {
    let end = Instant::now() + Duration::from_secs(secs);
    let mut last = anyhow!("The server didn't answer");
    while Instant::now() < end {
        // (and the first boot's own setup finished, so installing doesn't trip over it)
        match ssh(ip, "cloud-init status --wait >/dev/null 2>&1; echo ready") {
            Ok(o) if o.contains("ready") => return Ok(()),
            Ok(_) => {}
            Err(e) => last = e,
        }
        std::thread::sleep(Duration::from_secs(4));
    }
    Err(last)
}
fn wait_https(host: &str, secs: u64) -> Result<()> {
    let end = Instant::now() + Duration::from_secs(secs);
    let url = format!("{}/api/health", site(host));
    while Instant::now() < end {
        if agent().get(&url).call().is_ok_and(|r| r.status().as_u16() == 200) {
            return Ok(());
        }
        std::thread::sleep(Duration::from_secs(4));
    }
    Err(anyhow!("HTTPS isn't working yet at {host}. Check that the address points at the server, then press Try again."))
}
fn resolves_to(host: &str, ip: &str) -> bool {
    use std::net::ToSocketAddrs;
    (host, 80).to_socket_addrs().is_ok_and(|mut a| a.any(|x| x.ip().to_string() == ip))
}

// ---------------------------------------------------------------- the run

struct Plan {
    token: String,
    region: String,
    memory: u64,
    addr: Value,
    username: String,
    password: String,
    email: String,
}

fn create(p: &Plan) -> Result<String> {
    // 1. the account, and a server from before?
    step(0, "");
    dob(&p.token, "GET", "/v2/account", None)?;
    let existing = dob(&p.token, "GET", "/v2/droplets?tag_name=meowzter-hub&per_page=50", None)?["droplets"].as_array().and_then(|d| d.first().cloned());
    let pubkey = ensure_key()?;
    let keys = dob(&p.token, "GET", "/v2/account/keys?per_page=200", None)?;
    let key_id = match keys["ssh_keys"].as_array().and_then(|k| k.iter().find(|k| k["public_key"].as_str().map(str::trim) == Some(&pubkey))).and_then(|k| k["id"].as_u64()) {
        Some(id) => id,
        None => dob(&p.token, "POST", "/v2/account/keys", Some(json!({ "name": "Meowzter Hub", "public_key": pubkey })))?["ssh_key"]["id"].as_u64().ok_or_else(|| anyhow!("DigitalOcean didn't take the SSH key"))?,
    };

    // 2. the server (or the one already there)
    step(1, "");
    let id = match existing {
        Some(d) => {
            note("Using the Meowzter Hub server you already have");
            d["id"].as_u64().unwrap_or(0)
        }
        None => {
            let (size, price, mem) = pick_size(&p.token, &p.region, p.memory)?;
            note(if mem >= 1024 { format!("{} GB, ${price:.0} a month", mem / 1024) } else { format!("{mem} MB, ${price:.0} a month") });
            let _ = std::fs::remove_file(key_dir().join("known_hosts")); // a new server, a new host key
            let body = json!({ "name": "meowzter-hub", "region": p.region, "size": size, "image": "ubuntu-24-04-x64", "ssh_keys": [key_id], "tags": ["meowzter-hub"], "ipv6": true });
            dob(&p.token, "POST", "/v2/droplets", Some(body))?["droplet"]["id"].as_u64().ok_or_else(|| anyhow!("DigitalOcean didn't make the server"))?
        }
    };
    let end = Instant::now() + Duration::from_secs(300);
    let ip = loop {
        let d = dob(&p.token, "GET", &format!("/v2/droplets/{id}"), None)?;
        let ip = d["droplet"]["networks"]["v4"].as_array().and_then(|n| n.iter().find(|x| x["type"] == "public")).and_then(|x| x["ip_address"].as_str()).map(String::from);
        if d["droplet"]["status"] == "active" {
            if let Some(ip) = ip {
                break ip;
            }
        }
        if Instant::now() > end {
            return Err(anyhow!("The server is taking too long to start. Press Try again."));
        }
        std::thread::sleep(Duration::from_secs(3));
    };
    save_info(&json!({ "droplet": id, "ip": ip, "region": p.region }));

    // 3. the address
    step(2, &ip);
    let host = match p.addr["kind"].as_str() {
        Some("duckdns") => {
            let sub = p.addr["name"].as_str().unwrap_or_default().trim().trim_end_matches(".duckdns.org").to_lowercase();
            let tok = p.addr["token"].as_str().unwrap_or_default().trim().to_string();
            let url = format!("https://www.duckdns.org/update?domains={sub}&token={tok}&ip={ip}");
            let ok = agent().get(&url).call().ok().and_then(|mut r| r.body_mut().read_to_string().ok()).is_some_and(|t| t.trim() == "OK");
            if !ok {
                return Err(anyhow!("DuckDNS didn't accept that name and token. Check both on duckdns.org."));
            }
            format!("{sub}.duckdns.org")
        }
        _ => {
            let host = p.addr["host"].as_str().unwrap_or_default().trim().trim_end_matches('.').to_lowercase();
            if host.is_empty() {
                return Err(anyhow!("Type the address"));
            }
            // a domain whose DNS is on DigitalOcean: the record is made here
            let doms = dob(&p.token, "GET", "/v2/domains?per_page=200", None).unwrap_or(Value::Null);
            if let Some(dom) = doms["domains"].as_array().and_then(|d| d.iter().filter_map(|x| x["name"].as_str()).filter(|n| host == *n || host.ends_with(&format!(".{n}"))).max_by_key(|n| n.len()).map(String::from)) {
                let name = if host == dom { "@".to_string() } else { host.trim_end_matches(&format!(".{dom}")).to_string() };
                let recs = dob(&p.token, "GET", &format!("/v2/domains/{dom}/records?type=A&per_page=200"), None).unwrap_or(Value::Null);
                for r in recs["domain_records"].as_array().cloned().unwrap_or_default().iter().filter(|r| r["name"] == name.as_str()) {
                    let _ = dob(&p.token, "DELETE", &format!("/v2/domains/{dom}/records/{}", r["id"]), None);
                }
                dob(&p.token, "POST", &format!("/v2/domains/{dom}/records"), Some(json!({ "type": "A", "name": name, "data": ip, "ttl": 300 })))?;
            } else {
                note(format!("Point an A record for {host} at {ip}"));
            }
            host
        }
    };
    let end = Instant::now() + Duration::from_secs(900);
    while !resolves_to(&host, &ip) {
        if Instant::now() > end {
            return Err(anyhow!("{host} doesn't point at {ip} yet. Set its A record, then press Try again."));
        }
        std::thread::sleep(Duration::from_secs(5));
    }
    save_info(&json!({ "droplet": id, "ip": ip, "host": host, "region": p.region }));

    // 4–6. start, install, HTTPS
    step(3, "");
    wait_ssh(&ip, 420)?;
    step(4, "");
    upload(&ip)?;
    let out = ssh(&ip, &install_cmd(&host))?;
    if !out.contains("running") && !out.contains("installed") {
        return Err(anyhow!("Installing didn't finish: {}", last_lines(&out, 3)));
    }
    step(5, "");
    wait_https(&host, 240)?;

    // 7. your account
    step(6, "");
    let url = site(&host);
    let mut r = agent().post(&format!("{url}/api/signup")).send_json(json!({ "username": p.username, "email": p.email, "password": p.password }))?;
    let st = r.status().as_u16();
    let v: Value = r.body_mut().read_json().unwrap_or(Value::Null);
    if st >= 300 && st != 409 {
        return Err(anyhow!("{}", v["error"].as_str().unwrap_or("Couldn't make the account")));
    }
    Ok(url)
}
fn save_info(v: &Value) {
    let mut cur = info().unwrap_or(json!({}));
    for (k, x) in v.as_object().into_iter().flatten() {
        cur[k] = x.clone();
    }
    let _ = std::fs::write(info_path(), serde_json::to_vec_pretty(&cur).unwrap_or_default());
}

fn update() -> Result<String> {
    let i = info().ok_or_else(|| anyhow!("No server set up from here"))?;
    let (ip, host) = (i["ip"].as_str().unwrap_or_default().to_string(), i["host"].as_str().unwrap_or_default().to_string());
    step(0, &host);
    wait_ssh(&ip, 60)?;
    step(1, "");
    upload(&ip)?;
    let cmd = if test_mode() { install_cmd(&host) } else { format!("cd {} && bash update.sh {}", remote_dir(), repo()) };
    ssh(&ip, &cmd)?;
    step(2, "");
    wait_https(&host, 60)?;
    Ok(site(&host))
}

fn begin(kind: &'static str, steps: &[&'static str]) -> bool {
    let mut j = su().job.lock();
    if j.running {
        return false;
    }
    *j = Job { running: true, kind, steps: steps.to_vec(), ..Default::default() };
    true
}
fn finish(res: Result<String>) {
    let mut j = su().job.lock();
    j.running = false;
    match res {
        Ok(url) => {
            j.done_url = url;
            j.step = j.steps.len();
            j.note.clear();
        }
        Err(e) => j.error = e.to_string(),
    }
}

/// (v36) The Meowzter that set up the server keeps it up to date by itself: a little after start, if
/// the Hub out there is an older version than the one this app carries, it's updated quietly (the Hub
/// also fetches new releases from GitHub on its own; this covers the first step to that, and builds
/// that aren't released).
pub fn auto_update_later() {
    if test_mode() {
        return;
    }
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(90));
        let Some(i) = info() else { return };
        if HUB_BIN.is_none() {
            return;
        }
        let host = i["host"].as_str().unwrap_or_default().to_string();
        if host.is_empty() {
            return;
        }
        let theirs = ureq::get(&format!("https://{host}/api/config")).call().ok().and_then(|mut r| r.body_mut().read_json::<Value>().ok()).and_then(|v| v["version"].as_str().map(String::from)).unwrap_or_default();
        let ours = env!("CARGO_PKG_VERSION");
        let older = |a: &str, b: &str| {
            let p = |s: &str| s.split('.').map(|x| x.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
            p(a) < p(b)
        };
        if theirs.is_empty() || older(&theirs, ours) {
            if begin("update", &UPDATE_STEPS) {
                finish(update());
            }
        }
    });
}

// ---------------------------------------------------------------- for the page

pub fn routes<St: Clone + Send + Sync + 'static>() -> Router<St> {
    Router::new()
        .route("/api/hubsetup/state", get(state))
        .route("/api/hubsetup/start", post(start))
        .route("/api/hubsetup/update", post(start_update))
        .route("/api/hubsetup/remove", post(remove))
        .route("/api/hubsetup/address", post(start_address))
}
async fn state() -> Json<Value> {
    let j = su().job.lock();
    Json(json!({
        "running": j.running, "kind": j.kind, "step": j.step, "steps": j.steps, "note": j.note, "error": j.error, "done": j.done_url,
        "server": info(), "can": HUB_BIN.is_some() || stage_files().is_ok(),
    }))
}
fn bad(msg: &str) -> Response {
    (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response()
}
async fn start(Json(r): Json<Value>) -> Response {
    let s = |k: &str| r[k].as_str().unwrap_or_default().trim().to_string();
    let p = Plan {
        token: s("token"),
        region: if s("region").is_empty() { "nyc3".into() } else { s("region") },
        memory: r["memory"].as_u64().unwrap_or(512),
        addr: r["addr"].clone(),
        username: s("username"),
        password: r["password"].as_str().unwrap_or_default().to_string(),
        email: s("email"),
    };
    if p.token.is_empty() {
        return bad("Paste your DigitalOcean token");
    }
    if p.username.len() < 3 || p.password.chars().count() < 8 {
        return bad("Choose a username (3+ characters) and a password (8+)");
    }
    if !begin("create", &STEPS) {
        return bad("Already setting up");
    }
    tokio::spawn(async move {
        let (user, pw) = (p.username.clone(), p.password.clone());
        let res = tokio::task::spawn_blocking(move || create(&p)).await.unwrap_or_else(|e| Err(anyhow!("{e}")));
        let res = match res {
            Ok(url) => {
                step(7, "");
                super::hub::sign_in_with(&url, &user, &pw).await.map(|_| url).map_err(|e| anyhow!("{e}"))
            }
            Err(e) => Err(e),
        };
        finish(res);
    });
    state().await.into_response()
}
async fn start_update() -> Response {
    if info().is_none() {
        return bad("No server set up from here");
    }
    if !begin("update", &UPDATE_STEPS) {
        return bad("Already busy");
    }
    tokio::spawn(async move {
        let res = tokio::task::spawn_blocking(update).await.unwrap_or_else(|e| Err(anyhow!("{e}")));
        finish(res);
    });
    state().await.into_response()
}
/// (v36) The server gets a new address (a domain bought for it); the old one keeps working.
async fn start_address(Json(r): Json<Value>) -> Response {
    let new = r["host"].as_str().unwrap_or_default().trim().trim_start_matches("https://").trim_end_matches('/').to_lowercase();
    if new.is_empty() || !new.contains('.') || new.contains(' ') || !new.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') {
        return bad("Type the new address, like music.example.com");
    }
    let Some(i) = info() else { return bad("No server set up from here") };
    if !begin("address", &UPDATE_STEPS) {
        return bad("Already busy");
    }
    tokio::spawn(async move {
        let res = tokio::task::spawn_blocking(move || -> Result<String> {
            let (ip, old) = (i["ip"].as_str().unwrap_or_default().to_string(), i["host"].as_str().unwrap_or_default().to_string());
            step(0, &new);
            wait_ssh(&ip, 60)?;
            step(1, "");
            upload(&ip)?;
            ssh(&ip, &format!("cd {} && bash update.sh {} && bash domain.sh {new} {old}", remote_dir(), repo()))?;
            step(2, "");
            wait_https(&new, 180)?;
            let mut v = i.clone();
            v["host"] = json!(new);
            save_info(&v);
            Ok(site(&new))
        })
        .await
        .unwrap_or_else(|e| Err(anyhow!("{e}")));
        finish(res);
    });
    state().await.into_response()
}
/// Deletes the server (and with it the Hub and its accounts). Needs the token again.
async fn remove(Json(r): Json<Value>) -> Response {
    let token = r["token"].as_str().unwrap_or_default().trim().to_string();
    let Some(i) = info() else { return bad("No server set up from here") };
    let id = i["droplet"].as_u64().unwrap_or(0);
    let res = tokio::task::spawn_blocking(move || dob(&token, "DELETE", &format!("/v2/droplets/{id}"), None)).await;
    match res {
        Ok(Ok(_)) => {
            let _ = std::fs::remove_file(info_path());
            *su().job.lock() = Job::default();
            state().await.into_response()
        }
        Ok(Err(e)) => bad(&e.to_string()),
        Err(e) => bad(&e.to_string()),
    }
}
