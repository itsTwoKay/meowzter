//! (v39) Meowzter as a home server: `cdshelf --server` runs it with no window, on an always-on machine
//! at home (an old laptop, a Raspberry Pi, a mini PC). Being at home matters: YouTube and Soulseek
//! treat it like you, which a rented server isn't. The website reaches it as it reaches any of your
//! computers (Music from → its name), so your library plays anywhere with your own computer off.
//!
//! - `cdshelf --server --link CODE` signs it in once, with a code from the website (Account → Home
//!   server); started in a terminal without one, it asks for it.
//! - `cdshelf --server --install-service` makes it start with the machine and come back if it stops
//!   (systemd on Linux, launchd on macOS, Task Scheduler on Windows); `--uninstall-service` undoes it.
//! - It updates itself from the releases when no one has played anything for a while.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

static ON: OnceLock<bool> = OnceLock::new();
static LAST_USE: AtomicU64 = AtomicU64::new(0);
static EXE: OnceLock<PathBuf> = OnceLock::new();

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}
/// Running as a home server?
pub fn on() -> bool {
    *ON.get().unwrap_or(&false)
}
/// Something was played: an update waits until it's quiet.
pub fn touch() {
    LAST_USE.store(now(), Ordering::Relaxed);
}
/// The program's own path, read at the start (after an update replaces the file, Linux reports the
/// running copy as "(deleted)").
fn exe() -> PathBuf {
    EXE.get().cloned().unwrap_or_else(|| std::env::current_exe().unwrap_or_else(|_| PathBuf::from("cdshelf")))
}

/// Before anything starts: the arguments that are about this mode. Returns false when the program
/// should stop here (it was asked to install or remove the service).
pub fn early(args: &[String]) -> bool {
    let _ = EXE.set(std::env::current_exe().unwrap_or_else(|_| PathBuf::from("cdshelf")));
    let server = args.iter().any(|a| a == "--server" || a == "--headless");
    let _ = ON.set(server);
    if args.iter().any(|a| a == "--uninstall-service") {
        match service::uninstall() {
            Ok(m) => println!("{m}"),
            Err(e) => eprintln!("Couldn't remove the service: {e}"),
        }
        return false;
    }
    if args.iter().any(|a| a == "--install-service") {
        // what it runs: this program, as a server, with the same music folders (and nothing that
        // only made sense this once)
        let mut keep: Vec<String> = vec!["--server".into()];
        let mut it = args.iter();
        while let Some(a) = it.next() {
            match a.as_str() {
                "--install-service" | "--server" | "--headless" | "--no-open" | "--hidden" => {}
                // a code given with it signs in at the service's first start (then it's used up, and
                // later starts are already signed in)
                "--port" | "--hub" | "--link" => {
                    keep.push(a.clone());
                    if let Some(v) = it.next() {
                        keep.push(v.clone());
                    }
                }
                p if p.starts_with("--") => {}
                p => keep.push(std::fs::canonicalize(p).map(|x| x.to_string_lossy().trim_start_matches(r"\\?\").to_string()).unwrap_or_else(|_| p.to_string())),
            }
        }
        match service::install(&exe(), &keep) {
            Ok(m) => println!("{m}"),
            Err(e) => eprintln!("Couldn't set it to start with the computer: {e}"),
        }
        return false;
    }
    #[cfg(windows)]
    if server && args.iter().any(|a| a == "--hidden") {
        // started by Task Scheduler: no console window left open
        unsafe extern "system" {
            fn FreeConsole() -> i32;
        }
        unsafe {
            FreeConsole();
        }
    }
    true
}
fn arg(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned()
}

/// Once the server is listening: sign in if needed, say how to reach it, and keep it up to date.
pub async fn start(args: Vec<String>) {
    if !on() {
        return;
    }
    let hub = arg(&args, "--hub").unwrap_or_else(|| super::hub::DEFAULT_HUB.to_string());
    if let Some(code) = arg(&args, "--link").filter(|_| !super::hub::linked()) {
        match super::hub::link_with(&hub, code.trim()).await {
            Ok(u) => println!("  Signed in as {u}."),
            Err(e) => eprintln!("  Couldn't sign in with that code: {e}"),
        }
    }
    if !super::hub::linked() {
        use std::io::IsTerminal;
        if std::io::stdin().is_terminal() {
            let (h, rt) = (hub.clone(), tokio::runtime::Handle::current());
            let _ = tokio::task::spawn_blocking(move || loop {
                println!("  To play this library from the website, sign it in:");
                println!("  open {h}/account → Home server → Get a code, and type the code here.");
                print!("  Code: ");
                use std::io::Write;
                let _ = std::io::stdout().flush();
                let mut line = String::new();
                if std::io::stdin().read_line(&mut line).unwrap_or(0) == 0 {
                    break;
                }
                let code = line.trim().to_string();
                if code.is_empty() {
                    break;
                }
                match rt.block_on(super::hub::link_with(&h, &code)) {
                    Ok(u) => {
                        println!("  Signed in as {u}.");
                        break;
                    }
                    Err(e) => println!("  {e}. Try again (or press Enter to skip)."),
                }
            })
            .await;
        } else {
            eprintln!("  Not signed in. Get a code at {hub}/account → Home server, then run: cdshelf --server --link CODE");
        }
    }
    if super::hub::linked() {
        println!("  Ready. On any phone or computer: {hub}/app/ → the devices button → Music from → {}", super::hub::computer_name_pub());
    }
    tokio::spawn(update_loop(args));
}

/// Every few hours: a newer release is put in place once nothing has played for half an hour, and the
/// server starts again as the new version.
async fn update_loop(args: Vec<String>) {
    if std::env::var("CDSHELF_NO_UPDATE").is_ok() {
        return;
    }
    tokio::time::sleep(Duration::from_secs(15 * 60)).await;
    loop {
        let quiet = now().saturating_sub(LAST_USE.load(Ordering::Relaxed)) > 30 * 60;
        if quiet {
            match tokio::task::spawn_blocking(super::update::server_update).await {
                Ok(Ok(Some(to))) => {
                    println!("  Updated to {to}; starting again.");
                    restart(&args);
                }
                Ok(Ok(None)) => {}
                Ok(Err(e)) => eprintln!("  Update check: {e}"),
                Err(_) => {}
            }
            tokio::time::sleep(Duration::from_secs(6 * 3600)).await;
        } else {
            tokio::time::sleep(Duration::from_secs(10 * 60)).await;
        }
    }
}
/// Start again as the new version: the same process on Linux and macOS (so the service doesn't
/// notice), a new one on Windows.
fn restart(args: &[String]) -> ! {
    let keep: Vec<&String> = {
        let mut out = vec![];
        let mut it = args.iter();
        while let Some(a) = it.next() {
            if a == "--link" {
                it.next();
                continue;
            }
            out.push(a);
        }
        out
    };
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let e = std::process::Command::new(exe()).args(&keep).exec();
        eprintln!("  Couldn't start again ({e}); stopping so the service starts it.");
        std::process::exit(75);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new(exe()).args(&keep).creation_flags(0x0000_0008 | 0x0000_0200).spawn();
        std::process::exit(0);
    }
    #[allow(unreachable_code)]
    std::process::exit(0)
}

/// Starting with the computer.
mod service {
    use std::path::Path;
    use std::process::Command;

    fn run(cmd: &str, args: &[&str]) -> Result<String, String> {
        let o = Command::new(cmd).args(args).output().map_err(|e| format!("{cmd}: {e}"))?;
        if o.status.success() {
            Ok(String::from_utf8_lossy(&o.stdout).to_string())
        } else {
            Err(format!("{cmd} {}: {}", args.join(" "), String::from_utf8_lossy(&o.stderr).trim()))
        }
    }
    #[cfg(unix)]
    #[allow(dead_code)]
    fn quote(s: &str) -> String {
        if s.chars().all(|c| c.is_ascii_alphanumeric() || "/._-=:+,@".contains(c)) {
            s.to_string()
        } else {
            format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
        }
    }

    #[cfg(target_os = "linux")]
    pub fn install(exe: &Path, args: &[String]) -> Result<String, String> {
        let root = unsafe { libc_geteuid() } == 0;
        let line = std::iter::once(exe.to_string_lossy().to_string()).chain(args.iter().cloned()).map(|s| quote(&s)).collect::<Vec<_>>().join(" ");
        // installed with sudo: it runs as the person who ran sudo, with their home folder (and so their
        // Meowzter data); as root itself only when that's who ran it
        let who = if root {
            let u = std::env::var("SUDO_USER").ok().filter(|u| !u.is_empty() && u != "root").unwrap_or_else(|| "root".into());
            let home = run("getent", &["passwd", &u]).ok().and_then(|l| l.trim().split(':').nth(5).map(String::from)).unwrap_or_else(|| if u == "root" { "/root".into() } else { format!("/home/{u}") });
            format!("User={u}\nEnvironment=HOME={}\n", quote(&home))
        } else {
            String::new()
        };
        let unit = format!(
            "[Unit]\nDescription=Meowzter home server\nWants=network-online.target\nAfter=network-online.target\n\n[Service]\n{who}ExecStart={line}\nRestart=always\nRestartSec=10\nNice=5\n\n[Install]\nWantedBy={}\n",
            if root { "multi-user.target" } else { "default.target" }
        );
        if root {
            std::fs::write("/etc/systemd/system/meowzter.service", unit).map_err(|e| e.to_string())?;
            run("systemctl", &["daemon-reload"])?;
            run("systemctl", &["enable", "--now", "meowzter.service"])?;
            return Ok("Meowzter starts with this computer now (systemd: meowzter.service). See it with: systemctl status meowzter".into());
        }
        let dir = dirs::config_dir().ok_or("No config folder")?.join("systemd/user");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        std::fs::write(dir.join("meowzter.service"), unit).map_err(|e| e.to_string())?;
        run("systemctl", &["--user", "daemon-reload"])?;
        run("systemctl", &["--user", "enable", "--now", "meowzter.service"])?;
        // without this, a user's services stop when they log out (and don't start until they log in)
        let user = std::env::var("USER").unwrap_or_default();
        let linger = run("loginctl", &["enable-linger", &user]).is_ok();
        Ok(format!(
            "Meowzter starts with this computer now (systemd user service). See it with: systemctl --user status meowzter{}",
            if linger { String::new() } else { format!("\nTo keep it running while you're logged out, run once: sudo loginctl enable-linger {user}") }
        ))
    }
    #[cfg(target_os = "linux")]
    pub fn uninstall() -> Result<String, String> {
        if unsafe { libc_geteuid() } == 0 && Path::new("/etc/systemd/system/meowzter.service").exists() {
            let _ = run("systemctl", &["disable", "--now", "meowzter.service"]);
            let _ = std::fs::remove_file("/etc/systemd/system/meowzter.service");
            let _ = run("systemctl", &["daemon-reload"]);
        } else {
            let _ = run("systemctl", &["--user", "disable", "--now", "meowzter.service"]);
            if let Some(d) = dirs::config_dir() {
                let _ = std::fs::remove_file(d.join("systemd/user/meowzter.service"));
            }
            let _ = run("systemctl", &["--user", "daemon-reload"]);
        }
        Ok("Meowzter no longer starts with this computer.".into())
    }
    #[cfg(target_os = "linux")]
    unsafe extern "C" {
        #[link_name = "geteuid"]
        fn libc_geteuid() -> u32;
    }

    #[cfg(target_os = "macos")]
    fn plist() -> Result<std::path::PathBuf, String> {
        Ok(dirs::home_dir().ok_or("No home folder")?.join("Library/LaunchAgents/org.meowzter.server.plist"))
    }
    #[cfg(target_os = "macos")]
    pub fn install(exe: &Path, args: &[String]) -> Result<String, String> {
        let esc = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
        let items: String = std::iter::once(exe.to_string_lossy().to_string()).chain(args.iter().cloned()).map(|a| format!("<string>{}</string>", esc(&a))).collect();
        let log = dirs::home_dir().unwrap_or_default().join("Library/Logs/Meowzter-server.log");
        let body = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>org.meowzter.server</string>
<key>ProgramArguments</key><array>{items}</array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ProcessType</key><string>Background</string>
<key>StandardOutPath</key><string>{l}</string><key>StandardErrorPath</key><string>{l}</string>
</dict></plist>
"#,
            l = esc(&log.to_string_lossy())
        );
        let p = plist()?;
        std::fs::create_dir_all(p.parent().unwrap()).map_err(|e| e.to_string())?;
        let _ = run("launchctl", &["unload", &p.to_string_lossy()]);
        std::fs::write(&p, body).map_err(|e| e.to_string())?;
        run("launchctl", &["load", "-w", &p.to_string_lossy()])?;
        Ok(format!("Meowzter starts when you log in now, and runs in the background. Its log: {}", log.display()))
    }
    #[cfg(target_os = "macos")]
    pub fn uninstall() -> Result<String, String> {
        let p = plist()?;
        let _ = run("launchctl", &["unload", "-w", &p.to_string_lossy()]);
        let _ = std::fs::remove_file(&p);
        Ok("Meowzter no longer starts when you log in.".into())
    }

    #[cfg(windows)]
    pub fn install(exe: &Path, args: &[String]) -> Result<String, String> {
        let q = |s: &str| if s.contains(' ') { format!("\\\"{s}\\\"") } else { s.to_string() };
        let tr = std::iter::once(format!("\"{}\"", exe.display())).chain(args.iter().map(|a| q(a))).chain(std::iter::once("--hidden".to_string())).collect::<Vec<_>>().join(" ");
        run("schtasks", &["/Create", "/F", "/TN", "Meowzter server", "/SC", "ONLOGON", "/RL", "LIMITED", "/TR", &tr])?;
        let _ = run("schtasks", &["/Run", "/TN", "Meowzter server"]);
        Ok("Meowzter starts in the background when you sign in to Windows now (Task Scheduler: \"Meowzter server\").".into())
    }
    #[cfg(windows)]
    pub fn uninstall() -> Result<String, String> {
        let _ = run("schtasks", &["/End", "/TN", "Meowzter server"]);
        run("schtasks", &["/Delete", "/F", "/TN", "Meowzter server"])?;
        Ok("Meowzter no longer starts when you sign in.".into())
    }
}
