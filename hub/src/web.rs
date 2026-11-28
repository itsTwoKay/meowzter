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
const JS: &str = include_str!("../web/site.js");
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
        .route("/site.css", get(|| async { ([(header::CONTENT_TYPE, "text/css; charset=utf-8"), (header::CACHE_CONTROL, "no-cache")], CSS) }))
        .route("/site.js", get(|| async { ([(header::CONTENT_TYPE, "text/javascript; charset=utf-8"), (header::CACHE_CONTROL, "no-cache")], JS) }))
        .route("/img/grid.webp", get(|| async { webp(SHOT_GRID) }))
        .route("/img/album.webp", get(|| async { webp(SHOT_ALBUM) }))
        .route("/img/lyrics.webp", get(|| async { webp(SHOT_LYRICS) }))
        .route("/inter.woff2", get(|| async { ([(header::CONTENT_TYPE, "font/woff2"), (header::CACHE_CONTROL, "max-age=31536000")], FONT) }))
}
