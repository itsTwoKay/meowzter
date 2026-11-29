//! `cdshelf-desktop` — Meowzter in its own window.
//!
//! The same local server runs inside this process; a native window shows it through the system
//! web view (WebView2 on Windows, which is Chromium, GPU-accelerated). Settings and window size live
//! in the data folder (%APPDATA%\CDShelf on Windows), next to ratings, playlists and caches.
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use tao::{
    dpi::{LogicalSize, PhysicalPosition, PhysicalSize},
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget},
    window::{Fullscreen, Icon, ResizeDirection, Theme, Window, WindowBuilder, WindowId},
};
use wry::{WebContext, WebView, WebViewBuilder};

#[derive(Debug)]
enum UserEvent {
    /// a message from a page, and which window it came from
    Ipc(WindowId, String),
    Loaded,
    /// the page has drawn the library (fonts, library and the first covers in): show the window
    Show,
    Quit,
}

/// A separate window the page asked for (tag editor, auto-tagger, lyrics, queue…).
struct Child {
    key: String,
    window: Window,
    webview: WebView,
}

#[derive(Deserialize)]
struct OpenReq {
    key: String,
    url: String,
    title: String,
    w: f64,
    h: f64,
    /// the app's theme, so the window's title bar matches it
    #[serde(default)]
    dark: Option<bool>,
}

/// Where each kind of separate window was last, so it reopens there (on whichever monitor).
fn child_states_path() -> PathBuf {
    cdshelf::server::data_dir().join("windows.json")
}
fn load_child_states() -> HashMap<String, WindowState> {
    std::fs::read(child_states_path()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}
fn save_child_state(key: &str, w: &Window) {
    let mut all = load_child_states();
    let size = w.inner_size();
    let pos = w.outer_position().ok();
    all.insert(key.to_string(), WindowState { width: size.width, height: size.height, x: pos.map(|p| p.x), y: pos.map(|p| p.y), maximized: w.is_maximized() });
    if let Ok(b) = serde_json::to_vec_pretty(&all) {
        let _ = std::fs::write(child_states_path(), b);
    }
}

/// Links to other sites open in the normal browser; the app's own pages stay in the window.
fn keep_inside(home: String) -> impl Fn(String) -> bool + 'static {
    move |to: String| {
        if to.starts_with(&home) || to.starts_with("about:") || to.starts_with("blob:") || to.starts_with("data:") {
            return true;
        }
        let _ = open::that_detached(&to);
        false
    }
}

/// Chromium switches for every web view. WebView2 only lets web views share a profile folder when
/// they were all started with exactly the same switches — a separate window started with different
/// ones fails to open at all — so the main window and every separate window use this one string.
#[cfg(windows)]
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
     --enable-gpu-rasterization --enable-zero-copy --ignore-gpu-blocklist \
     --enable-features=CanvasOopRasterization \
     --autoplay-policy=no-user-gesture-required";

/// Note what went wrong in the data folder (the app has no console to print to on Windows).
fn log_problem(what: &str) {
    use std::io::Write;
    eprintln!("{what}");
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(cdshelf::server::data_dir().join("desktop.log")) {
        let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let _ = writeln!(f, "[{secs}] {what}");
    }
}

/// Square corners on Windows 11, like the rest of the app (older Windows ignores this).
#[cfg(windows)]
fn square_corners(window: &Window) {
    use tao::platform::windows::WindowExtWindows;
    use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND};
    let pref: i32 = DWMWCP_DONOTROUND;
    unsafe {
        DwmSetWindowAttribute(window.hwnd() as _, DWMWA_WINDOW_CORNER_PREFERENCE as u32, &pref as *const i32 as *const _, std::mem::size_of::<i32>() as u32);
    }
}
#[cfg(not(windows))]
fn square_corners(_window: &Window) {}

fn resize_dir(s: &str) -> Option<ResizeDirection> {
    Some(match s {
        "n" => ResizeDirection::North,
        "s" => ResizeDirection::South,
        "e" => ResizeDirection::East,
        "w" => ResizeDirection::West,
        "ne" => ResizeDirection::NorthEast,
        "nw" => ResizeDirection::NorthWest,
        "se" => ResizeDirection::SouthEast,
        "sw" => ResizeDirection::SouthWest,
        _ => return None,
    })
}

fn open_child(target: &EventLoopWindowTarget<UserEvent>, context: &mut WebContext, proxy: &EventLoopProxy<UserEvent>, home: &str, req: &OpenReq) -> Result<Child, String> {
    let saved = load_child_states().remove(&req.key);
    // an ordinary window with the system's own title bar, light or dark like the app
    let dark = req.dark.unwrap_or(true);
    let bg = if dark { (7, 7, 8, 255) } else { (255, 255, 255, 255) };
    let mut wb = WindowBuilder::new()
        .with_title(&req.title)
        .with_window_icon(disc_icon())
        .with_min_inner_size(LogicalSize::new(320.0, 240.0))
        .with_theme(Some(if dark { Theme::Dark } else { Theme::Light }))
        .with_background_color(bg);
    match saved {
        Some(s) if s.width >= 200 && s.height >= 150 => {
            wb = wb.with_inner_size(PhysicalSize::new(s.width, s.height)).with_maximized(s.maximized);
            if let (Some(x), Some(y)) = (s.x, s.y) {
                wb = wb.with_position(PhysicalPosition::new(x, y));
            }
        }
        _ => wb = wb.with_inner_size(LogicalSize::new(req.w, req.h)),
    }
    let window = wb.build(target).map_err(|e| format!("couldn't create the window: {e}"))?;
    square_corners(&window);
    let id = window.id();
    let ipc = proxy.clone();
    let builder = WebViewBuilder::new_with_web_context(context)
        .with_url(&req.url)
        .with_background_color(bg)
        .with_devtools(cfg!(debug_assertions))
        .with_initialization_script("window.__cdshelfDesktop = true")
        // (v33) it's your own app: the clipboard (copy, paste a cover) and automatic downloads never ask
        .with_clipboard(true)
        .with_permission_handler(|k| match k {
            wry::PermissionKind::ClipboardRead | wry::PermissionKind::AutomaticDownloads | wry::PermissionKind::Autoplay => wry::PermissionResponse::Allow,
            _ => wry::PermissionResponse::Default,
        })
        .with_ipc_handler(move |r| {
            let _ = ipc.send_event(UserEvent::Ipc(id, r.body().clone()));
        })
        .with_navigation_handler(keep_inside(home.to_string()))
        .with_new_window_req_handler(|to, _| {
            let _ = open::that_detached(&to);
            wry::NewWindowResponse::Deny
        });
    #[cfg(windows)]
    let builder = {
        use wry::WebViewBuilderExtWindows;
        builder.with_additional_browser_args(BROWSER_ARGS).with_browser_accelerator_keys(false)
    };
    #[cfg(any(windows, target_os = "macos"))]
    let webview = builder.build(&window).map_err(|e| format!("couldn't start the web view: {e}"))?;
    #[cfg(not(any(windows, target_os = "macos")))]
    let webview = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        builder.build_gtk(window.default_vbox().ok_or("no GTK box")?).map_err(|e| format!("couldn't start the web view: {e}"))?
    };
    Ok(Child { key: req.key.clone(), window, webview })
}

/// Window placement, remembered between runs.
#[derive(Serialize, Deserialize, Default)]
struct WindowState {
    width: u32,
    height: u32,
    x: Option<i32>,
    y: Option<i32>,
    maximized: bool,
}

fn state_path() -> PathBuf {
    cdshelf::server::data_dir().join("window.json")
}
fn load_state() -> Option<WindowState> {
    serde_json::from_slice(&std::fs::read(state_path()).ok()?).ok()
}
fn save_state(s: &WindowState) {
    if let Ok(b) = serde_json::to_vec_pretty(s) {
        let _ = std::fs::write(state_path(), b);
    }
}

/// A small disc for the title bar and taskbar, drawn rather than shipped as a file.
fn disc_icon() -> Option<Icon> {
    const N: u32 = 64;
    let mut px = vec![0u8; (N * N * 4) as usize];
    let c = N as f32 / 2.0 - 0.5;
    for y in 0..N {
        for x in 0..N {
            let (dx, dy) = (x as f32 - c, y as f32 - c);
            let r = (dx * dx + dy * dy).sqrt() / (N as f32 / 2.0);
            let a = dy.atan2(dx);
            let i = ((y * N + x) * 4) as usize;
            let (rgb, alpha): ([f32; 3], f32) = if r > 1.0 {
                ([0.0; 3], 0.0)
            } else if r < 0.14 {
                ([0.0; 3], 0.0) // the hole
            } else if r < 0.32 {
                ([0.93, 0.94, 0.96], 1.0)
            } else {
                // silver with a rainbow sheen
                let t = (a * 2.0).sin() * 0.5 + 0.5;
                let hue = [
                    0.75 + 0.25 * (a * 2.0).cos(),
                    0.78 + 0.22 * (a * 2.0 + 2.1).cos(),
                    0.82 + 0.18 * (a * 2.0 + 4.2).cos(),
                ];
                (
                    [
                        hue[0] * (0.8 + 0.2 * t),
                        hue[1] * (0.8 + 0.2 * t),
                        hue[2] * (0.8 + 0.2 * t),
                    ],
                    1.0,
                )
            };
            let edge = ((1.0 - r) * N as f32 / 2.0).clamp(0.0, 1.0)
                * ((r - 0.14) * N as f32 / 2.0).clamp(0.0, 1.0);
            px[i] = (rgb[0] * 255.0) as u8;
            px[i + 1] = (rgb[1] * 255.0) as u8;
            px[i + 2] = (rgb[2] * 255.0) as u8;
            px[i + 3] = (alpha * edge * 255.0) as u8;
        }
    }
    Icon::from_rgba(px, N, N).ok()
}

/// Make cdshelf:// links (listening parties) open Meowzter. Per user, nothing needs admin rights;
/// written each start so it follows the app if it's moved.
#[cfg(windows)]
fn register_links() {
    use std::os::windows::process::CommandExt;
    let Ok(exe) = std::env::current_exe() else { return };
    let cmd = format!("\"{}\" \"%1\"", exe.display());
    let k = r"HKCU\Software\Classes\cdshelf";
    for args in [
        vec!["add", k, "/ve", "/d", "URL:Meowzter", "/f"],
        vec!["add", k, "/v", "URL Protocol", "/d", "", "/f"],
        vec!["add", &format!(r"{k}\shell\open\command"), "/ve", "/d", &cmd, "/f"],
    ] {
        let _ = std::process::Command::new("reg").args(&args).creation_flags(0x0800_0000).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status();
    }
}
#[cfg(not(windows))]
fn register_links() {}

/// A cdshelf:// link given to a second copy: handed to the one that's already open (which joins the
/// party). True if it was taken.
fn hand_over(link: &str) -> bool {
    let agent = ureq::Agent::config_builder().timeout_global(Some(std::time::Duration::from_secs(4))).http_status_as_error(false).build().new_agent();
    for port in 7790..7800 {
        let base = format!("http://127.0.0.1:{port}");
        if agent.get(&format!("{base}/api/buddy/state")).call().is_ok_and(|r| r.status().as_u16() == 200) {
            return agent.post(&format!("{base}/api/buddy/join")).send_json(serde_json::json!({ "link": link })).is_ok();
        }
    }
    false
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let link = args.iter().find(|a| a.starts_with("cdshelf:")).cloned();
    if let Some(l) = &link {
        if hand_over(l) {
            return;
        }
    }
    std::thread::spawn(register_links);
    let Some(mut opts) = cdshelf::server::parse_args(args.into_iter().filter(|a| !a.starts_with("cdshelf:")), 7790) else {
        return;
    };
    opts.open_browser = false;
    let data_dir = cdshelf::server::data_dir();
    let _ = std::fs::create_dir_all(&data_dir);

    // the server runs on its own threads; the window waits until it's listening
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .enable_all()
            .build()
            .expect("tokio runtime")
            .block_on(cdshelf::server::run(opts, Some(tx)));
    });
    let Ok(url) = rx.recv_timeout(std::time::Duration::from_secs(20)) else {
        eprintln!("Meowzter couldn't start its local server.");
        return;
    };
    // opened by a party link: join once the server's up (the page picks it up)
    if let Some(l) = link {
        let base = url.trim_end_matches('/').to_string();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(2));
            let _ = ureq::post(&format!("{base}/api/buddy/join")).send_json(serde_json::json!({ "link": l }));
        });
    }

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    let child_proxy = proxy.clone();
    let saved = load_state();
    #[allow(unused_mut)]
    let mut wb = WindowBuilder::new()
        .with_title("Meowzter")
        .with_window_icon(disc_icon())
        .with_min_inner_size(LogicalSize::new(760.0, 520.0))
        .with_theme(Some(Theme::Dark))
        .with_background_color((7, 7, 8, 255))
        .with_visible(false); // shown once the page has painted, so there's no white flash
    // our own title bar (minimise / maximise / close in the app's top bar, like Spotify's); macOS keeps
    // its traffic lights
    #[cfg(not(target_os = "macos"))]
    let mut wb = wb.with_decorations(false);
    #[cfg(windows)]
    let mut wb = {
        use tao::platform::windows::WindowBuilderExtWindows;
        wb.with_undecorated_shadow(true)
    };
    match &saved {
        Some(s) if s.width >= 400 && s.height >= 300 => {
            wb = wb
                .with_inner_size(PhysicalSize::new(s.width, s.height))
                .with_maximized(s.maximized);
            if let (Some(x), Some(y)) = (s.x, s.y) {
                wb = wb.with_position(PhysicalPosition::new(x, y));
            }
        }
        _ => wb = wb.with_inner_size(LogicalSize::new(1440.0, 900.0)),
    }
    let window = wb.build(&event_loop).expect("window");
    square_corners(&window);
    let main_id = window.id();

    let mut context = WebContext::new(Some(data_dir.join("webview")));
    let ipc_proxy = proxy.clone();
    let quit_proxy = proxy.clone();
    let load_proxy = proxy.clone();
    let builder = WebViewBuilder::new_with_web_context(&mut context)
        .with_url(&url)
        .with_background_color((7, 7, 8, 255))
        .with_devtools(cfg!(debug_assertions))
        .with_initialization_script(if cfg!(target_os = "macos") { "window.__cdshelfDesktop = true" } else { "window.__cdshelfDesktop = true; window.__cdshelfFrameless = true" })
        .with_ipc_handler(move |req| {
            let _ = ipc_proxy.send_event(UserEvent::Ipc(main_id, req.body().clone()));
        })
        .with_on_page_load_handler(move |ev, _| {
            if matches!(ev, wry::PageLoadEvent::Finished) {
                let _ = load_proxy.send_event(UserEvent::Loaded);
            }
        })
        // links to other sites (credits, MusicBrainz…) open in the normal browser
        .with_navigation_handler(keep_inside(url.clone()))
        .with_new_window_req_handler(|to, _| {
            let _ = open::that_detached(&to);
            wry::NewWindowResponse::Deny
        });

    #[cfg(windows)]
    let builder = {
        use wry::WebViewBuilderExtWindows;
        builder
            // keep wry's defaults, then ask Chromium for every GPU fast path it has
            .with_additional_browser_args(BROWSER_ARGS)
            .with_browser_accelerator_keys(false)
    };

    #[cfg(any(windows, target_os = "macos"))]
    let webview = builder.build(&window).expect("web view");
    #[cfg(not(any(windows, target_os = "macos")))]
    let webview = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        builder
            .build_gtk(window.default_vbox().expect("gtk box"))
            .expect("web view")
    };

    let tell_page = |webview: &wry::WebView, on: bool| {
        let _ = webview.evaluate_script(&format!(
            "window.__cdshelfFullscreen && window.__cdshelfFullscreen({on})"
        ));
    };
    let _ = webview.evaluate_script("window.__cdshelfDesktop = true");

    let home = url.clone();
    let show_proxy = proxy.clone();
    let mut shown = false;
    #[allow(unused_mut, unused_variables)]
    let mut fs_was_max = false;
    let mut children: HashMap<WindowId, Child> = HashMap::new();
    event_loop.run(move |event, target, control_flow| {
        *control_flow = ControlFlow::Wait;
        let _ = &context; // the web context must outlive the web view
        match event {
            Event::UserEvent(UserEvent::Loaded) => {
                let _ = webview.evaluate_script("window.__cdshelfDesktop = true");
                // the page says "ready" once the library is drawn; if it never does, show it anyway
                let p = show_proxy.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(2500));
                    let _ = p.send_event(UserEvent::Show);
                });
            }
            Event::UserEvent(UserEvent::Show) => {
                if !shown {
                    shown = true;
                    window.set_visible(true);
                    window.set_focus();
                }
            }
            // (v36) Ctrl + / Ctrl − / Ctrl 0: the whole interface bigger or smaller, in that window
            Event::UserEvent(UserEvent::Ipc(from, msg)) if msg.starts_with("zoom:") => {
                let Ok(f) = msg["zoom:".len()..].parse::<f64>() else { return };
                let f = f.clamp(0.5, 2.5);
                if from == main_id {
                    let _ = webview.zoom(f);
                } else if let Some(c) = children.get(&from) {
                    let _ = c.webview.zoom(f);
                }
            }
            // a separate window asked for something: its own caption bar (move, size, minimise,
            // maximise, close) — it has no system frame
            Event::UserEvent(UserEvent::Ipc(from, msg)) if from != main_id => {
                if msg == "window:close" {
                    if let Some(c) = children.remove(&from) {
                        save_child_state(&c.key, &c.window);
                    }
                    return;
                }
                let Some(c) = children.get(&from) else { return };
                match msg.as_str() {
                    "win:drag" => {
                        let _ = c.window.drag_window();
                    }
                    "win:min" => c.window.set_minimized(true),
                    "win:max" => {
                        let max = !c.window.is_maximized();
                        c.window.set_maximized(max);
                        let _ = c.webview.evaluate_script(&format!("window.__cdshelfMax && window.__cdshelfMax({max})"));
                    }
                    m if m.starts_with("win:resize:") => {
                        if let Some(d) = resize_dir(&m["win:resize:".len()..]) {
                            if !c.window.is_maximized() {
                                let _ = c.window.drag_resize_window(d);
                            }
                        }
                    }
                    _ => {}
                }
            }
            // keep a separate window's caption buttons right when it's maximised some other way
            // (Win+Up, dragging it to the top of the screen)
            Event::WindowEvent { window_id, event: WindowEvent::Resized(_), .. } if children.contains_key(&window_id) => {
                let c = &children[&window_id];
                let _ = c.webview.evaluate_script(&format!("window.__cdshelfMax && window.__cdshelfMax({})", c.window.is_maximized()));
            }
            // the page wants a separate window: bring the existing one forward, or open it
            Event::UserEvent(UserEvent::Ipc(_, msg)) if msg.starts_with("window:open:") => {
                let Ok(req) = serde_json::from_str::<OpenReq>(&msg["window:open:".len()..]) else { return };
                if let Some(c) = children.values().find(|c| c.key == req.key) {
                    let _ = c.webview.load_url(&req.url);
                    c.window.set_minimized(false);
                    c.window.set_focus();
                    return;
                }
                match open_child(target, &mut context, &child_proxy, &home, &req) {
                    Ok(c) => {
                        children.insert(c.window.id(), c);
                    }
                    // couldn't open it: the page shows the tool inside the main window instead
                    Err(e) => {
                        log_problem(&format!("separate window '{}': {e}", req.key));
                        let key = serde_json::to_string(&req.key).unwrap_or_default();
                        let _ = webview.evaluate_script(&format!("window.__cdshelfPopFailed && window.__cdshelfPopFailed({key})"));
                    }
                }
            }
            Event::WindowEvent { window_id, event: WindowEvent::CloseRequested, .. } if window_id != main_id => {
                if let Some(c) = children.remove(&window_id) {
                    save_child_state(&c.key, &c.window);
                }
            }
            // the main window's own caption buttons and edges
            Event::UserEvent(UserEvent::Ipc(from, msg)) if from == main_id && msg.starts_with("win:") => match msg.as_str() {
                "win:drag" => {
                    let _ = window.drag_window();
                }
                "win:min" => window.set_minimized(true),
                "win:max" => {
                    let max = !window.is_maximized();
                    window.set_maximized(max);
                    let _ = webview.evaluate_script(&format!("window.__cdshelfMax && window.__cdshelfMax({max})"));
                }
                "win:close" => {
                    for c in children.values() {
                        save_child_state(&c.key, &c.window);
                    }
                    if cdshelf::server::pending_writes() > 0 {
                        let _ = webview.evaluate_script("window.__cdshelfConfirmExit ? window.__cdshelfConfirmExit() : window.ipc.postMessage('exit:force')");
                        return;
                    }
                    save_window(&window);
                    cdshelf::server::shutdown_services();
                    *control_flow = ControlFlow::Exit;
                }
                m if m.starts_with("win:resize:") => {
                    if let Some(d) = resize_dir(&m["win:resize:".len()..]) {
                        if !window.is_maximized() && window.fullscreen().is_none() {
                            let _ = window.drag_resize_window(d);
                        }
                    }
                }
                _ => {}
            },
            Event::WindowEvent { window_id, event: WindowEvent::Resized(_), .. } if window_id == main_id => {
                let _ = webview.evaluate_script(&format!("window.__cdshelfMax && window.__cdshelfMax({})", window.is_maximized()));
            }
            Event::UserEvent(UserEvent::Ipc(_, msg)) => match msg.as_str() {
                "ready" => {
                    if !shown {
                        shown = true;
                        window.set_visible(true);
                        window.set_focus();
                    }
                }
                // light or dark: the title bars follow the app
                "theme:dark" | "theme:light" => {
                    let t = Some(if msg == "theme:dark" { Theme::Dark } else { Theme::Light });
                    window.set_theme(t);
                    for c in children.values() {
                        c.window.set_theme(t);
                    }
                }
                "fullscreen:toggle" | "fullscreen:on" | "fullscreen:off" => {
                    let on = match msg.as_str() {
                        "fullscreen:on" => true,
                        "fullscreen:off" => false,
                        _ => window.fullscreen().is_none(),
                    };
                    // Windows keeps a maximized frameless window inside the work area (above the
                    // taskbar), even in fullscreen — leaving a strip at the bottom. So: un-maximize
                    // first, and drop the frame shadow (its 1 px edge shows as a coloured line) while
                    // fullscreen; both come back after.
                    #[cfg(windows)]
                    {
                        use tao::platform::windows::WindowExtWindows;
                        if on {
                            fs_was_max = window.is_maximized();
                            window.set_undecorated_shadow(false);
                            if fs_was_max {
                                window.set_maximized(false);
                            }
                        }
                    }
                    window.set_fullscreen(on.then(|| Fullscreen::Borderless(window.current_monitor())));
                    #[cfg(windows)]
                    {
                        use tao::platform::windows::WindowExtWindows;
                        if !on {
                            window.set_undecorated_shadow(true);
                            if fs_was_max {
                                window.set_maximized(true);
                            }
                        }
                    }
                    tell_page(&webview, on);
                }
                // the page asked to quit even though tags are still being written: hide now, finish
                // the file being written in the background, then really exit
                "exit:force" => {
                    save_window(&window);
                    window.set_visible(false);
                    for c in children.values() {
                        save_child_state(&c.key, &c.window);
                        c.window.set_visible(false);
                    }
                    cdshelf::server::stop_after_current();
                    let p = quit_proxy.clone();
                    std::thread::spawn(move || {
                        let t0 = std::time::Instant::now();
                        while cdshelf::server::pending_writes() > 0 && t0.elapsed().as_secs() < 120 {
                            std::thread::sleep(std::time::Duration::from_millis(100));
                        }
                        std::thread::sleep(std::time::Duration::from_millis(400)); // let the library cache be saved
                        let _ = p.send_event(UserEvent::Quit);
                    });
                }
                _ => {}
            },
            Event::UserEvent(UserEvent::Quit) => {
                cdshelf::server::shutdown_services();
                *control_flow = ControlFlow::Exit;
            }
            Event::LoopDestroyed => cdshelf::server::shutdown_services(),
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => {
                // closing the main window closes the separate ones too (remembering where they were)
                for c in children.values() {
                    save_child_state(&c.key, &c.window);
                }
                // tags still being written? let the page ask first
                if cdshelf::server::pending_writes() > 0 {
                    let _ = webview.evaluate_script("window.__cdshelfConfirmExit ? window.__cdshelfConfirmExit() : window.ipc.postMessage('exit:force')");
                    return;
                }
                save_window(&window);
                cdshelf::server::shutdown_services();
                *control_flow = ControlFlow::Exit;
            }
            _ => {}
        }
    });
}

fn save_window(window: &tao::window::Window) {
    if window.fullscreen().is_none() {
        let size = window.inner_size();
        let pos = window.outer_position().ok();
        let maximized = window.is_maximized();
        let prev = load_state().unwrap_or_default();
        save_state(&if maximized {
            WindowState {
                maximized: true,
                ..prev
            } // keep the restored size for next time
        } else {
            WindowState {
                width: size.width,
                height: size.height,
                x: pos.map(|p| p.x),
                y: pos.map(|p| p.y),
                maximized: false,
            }
        });
    }
}
