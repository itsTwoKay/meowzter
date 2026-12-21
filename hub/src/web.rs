//! The website: one small page (it draws whichever view the address asks for), its style and
//! script, and the app's font — all inside the binary, so the Hub is a single file to deploy.

use axum::{
    http::header,
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use std::sync::Arc;

const PAGE: &str = include_str!("../web/index.html");
const CSS: &str = include_str!("../web/site.css");
/// (v39) the home server's installer for Linux and macOS, with this Hub's address and its repository
const INSTALL: &str = include_str!("../web/install.sh");
const JS: &str = include_str!("../web/site.js");
const SP_BACK: &str = r#"<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Spotify — Meowzter</title>
<style>html{background:#0d0c0e;color:#f4f3f6;font:15px system-ui,sans-serif}body{max-width:460px;margin:20vh auto;padding:0 20px}p{color:#b5b3bc}</style>
<h1 style="font-weight:600;font-size:22px">Back to Meowzter…</h1><p id="m">Handing your Spotify sign-in to the Meowzter on this computer.</p>
<script>const q=new URLSearchParams(location.search),port=(q.get('state')||'').split('.').pop();
if(!/^[0-9]{2,5}$/.test(port))document.getElementById('m').textContent='This sign-in didn’t start in Meowzter. Start it from Settings → Spotify.';
else location.replace('http://127.0.0.1:'+port+'/api/spotify/callback?'+q.toString());</script>"#;
const FONT: &[u8] = include_bytes!("../../web/fonts/inter-latin.woff2");
// (v35) pictures of the app for the home page (the same ones the README shows)
const SHOT_GRID: &[u8] = include_bytes!("../../docs/screenshots/grid.webp");
const SHOT_ALBUM: &[u8] = include_bytes!("../../docs/screenshots/album.webp");
const SHOT_LYRICS: &[u8] = include_bytes!("../../docs/screenshots/lyrics.webp");
fn webp(b: &'static [u8]) -> Response {
    ([(header::CONTENT_TYPE, "image/webp"), (header::CACHE_CONTROL, "max-age=86400")], b).into_response()
}

fn page() -> Response {
    ([(header::CONTENT_TYPE, "text/html; charset=utf-8"), (header::CACHE_CONTROL, "no-cache")], PAGE).into_response()
}
fn asset(h: &axum::http::HeaderMap, body: &'static str, mime: &'static str) -> Response {
    super::assets::send(h, body.as_bytes(), mime, "no-cache")
}

pub fn routes() -> Router<Arc<super::Hub>> {
    Router::new()
        .route("/", get(|| async { page() }))
        .route("/signup", get(|| async { page() }))
        .route("/login", get(|| async { page() }))
        .route("/account", get(|| async { page() }))
        .route("/verify", get(|| async { page() }))
        .route("/forgot", get(|| async { page() }))
        .route("/reset", get(|| async { page() }))
        .route("/open", get(|| async { page() }))
        .route("/p/{id}", get(|| async { page() }))
        .route("/site.css", get(|h: axum::http::HeaderMap| async move { asset(&h, CSS, "text/css; charset=utf-8") }))
        .route("/site.js", get(|h: axum::http::HeaderMap| async move { asset(&h, JS, "text/javascript; charset=utf-8") }))
        .route("/install.sh", get(|axum::extract::State(hub): axum::extract::State<Arc<super::Hub>>, h: axum::http::HeaderMap| async move {
            static FILLED: std::sync::OnceLock<&'static str> = std::sync::OnceLock::new();
            let body = FILLED.get_or_init(|| {
                let repo = if hub.cfg.repo.is_empty() { "itsTwoKay/meowzter" } else { hub.cfg.repo.as_str() };
                Box::leak(INSTALL.replace("__REPO__", repo).replace("__HUB__", hub.cfg.public_url.trim_end_matches('/')).into_boxed_str())
            });
            asset(&h, body, "text/x-shellscript; charset=utf-8")
        }))
        .route("/img/grid.webp", get(|| async { webp(SHOT_GRID) }))
        .route("/img/album.webp", get(|| async { webp(SHOT_ALBUM) }))
        .route("/img/lyrics.webp", get(|| async { webp(SHOT_LYRICS) }))
        // (v36) back from Spotify's "Agree": on to the Meowzter on this computer (its port is in `state`)
        .route("/sp/callback", get(|| async { ([(header::CONTENT_TYPE, "text/html; charset=utf-8"), (header::CACHE_CONTROL, "no-store")], SP_BACK) }))
        .route("/inter.woff2", get(|| async { ([(header::CONTENT_TYPE, "font/woff2"), (header::CACHE_CONTROL, "max-age=31536000")], FONT) }))
}
