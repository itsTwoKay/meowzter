//! (v36) Meowzter in the browser: the app's own page, served from here at /app/, playing from the
//! signed-in person's computer. Its requests for /api/… are caught by a service worker (/app/sw.js) and
//! passed straight to that computer over WebRTC (see src/weblink.rs on the app's side); only the
//! introduction (/api/acct/offer) and, where a direct line can't be made, small requests
//! (/api/acct/tunnel) come through here. The same files as the app, so it's the same app.

use axum::{
    extract::Path,
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use std::sync::Arc;

const INDEX: &str = include_str!("../../web/index.html");
const CSS: &str = include_str!("../../web/app.css");
const SW: &str = include_str!("../web/sw.js");
// (v37) put on a phone's home screen: an app of its own, full screen, with its icon
const MANIFEST: &str = r##"{"name":"Meowzter","short_name":"Meowzter","description":"Your music, from your computer, anywhere.","start_url":"/app/","scope":"/app/","display":"standalone","orientation":"any","background_color":"#0b0b0d","theme_color":"#0b0b0d","icons":[{"src":"/app/icon-192.png","sizes":"192x192","type":"image/png","purpose":"any"},{"src":"/app/icon-512.png","sizes":"512x512","type":"image/png","purpose":"any"},{"src":"/app/icon-192-maskable.png","sizes":"192x192","type":"image/png","purpose":"maskable"},{"src":"/app/icon-512-maskable.png","sizes":"512x512","type":"image/png","purpose":"maskable"}]}"##;
const ICONS: &[(&str, &[u8])] = &[
    ("icon-192.png", include_bytes!("../web/icon-192.png")),
    ("icon-512.png", include_bytes!("../web/icon-512.png")),
    ("icon-192-maskable.png", include_bytes!("../web/icon-192-maskable.png")),
    ("icon-512-maskable.png", include_bytes!("../web/icon-512-maskable.png")),
    ("apple-touch-icon.png", include_bytes!("../web/apple-touch-icon.png")),
];
async fn icon_file(Path(name): Path<String>) -> Response {
    match ICONS.iter().find(|(n, _)| *n == name) {
        Some((_, b)) => ([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "public, max-age=604800")], *b).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}
const JS: &str = concat!(
    include_str!("../../web/js/00-web.js"),
    include_str!("../../web/js/00b-local.js"),
    include_str!("../../web/js/01-core.js"),
    include_str!("../../web/js/02-stage.js"),
    include_str!("../../web/js/03-lyrics.js"),
    include_str!("../../web/js/04-player.js"),
    include_str!("../../web/js/04a-library-tools.js"),
    include_str!("../../web/js/05-queue.js"),
    include_str!("../../web/js/06-menus.js"),
    include_str!("../../web/js/07-tags.js"),
    include_str!("../../web/js/08-soulseek.js"),
    include_str!("../../web/js/09-imports.js"),
    include_str!("../../web/js/10-search.js"),
    include_str!("../../web/js/11-downloads.js"),
    include_str!("../../web/js/12-streaming.js"),
    include_str!("../../web/js/13-friends.js"),
    include_str!("../../web/js/14-social.js"),
    include_str!("../../web/js/15-pages.js"),
    include_str!("../../web/js/16-settings.js"),
    include_str!("../../web/js/17-keyboard.js"),
    include_str!("../../web/js/18-windows.js"),
    include_str!("../../web/js/19-boot.js")
);
const FILES: &[(&str, &str, &str)] = &[
    ("case3d.js", include_str!("../../web/case3d.js"), "text/javascript; charset=utf-8"),
    ("thumbworker.js", include_str!("../../web/thumbworker.js"), "text/javascript; charset=utf-8"),
    ("vendor/three.module.min.js", include_str!("../../web/vendor/three.module.min.js"), "text/javascript; charset=utf-8"),
    ("vendor/three.core.min.js", include_str!("../../web/vendor/three.core.min.js"), "text/javascript; charset=utf-8"),
    ("vendor/RoomEnvironment.js", include_str!("../../web/vendor/RoomEnvironment.js"), "text/javascript; charset=utf-8"),
    ("vendor/RoundedBoxGeometry.js", include_str!("../../web/vendor/RoundedBoxGeometry.js"), "text/javascript; charset=utf-8"),
];
const FONTS: &[(&str, &[u8])] = &[
    ("fonts/inter-latin.woff2", include_bytes!("../../web/fonts/inter-latin.woff2")),
    ("fonts/inter-latin-ext.woff2", include_bytes!("../../web/fonts/inter-latin-ext.woff2")),
    ("fonts/inter-cyrillic.woff2", include_bytes!("../../web/fonts/inter-cyrillic.woff2")),
    ("fonts/inter-cyrillic-ext.woff2", include_bytes!("../../web/fonts/inter-cyrillic-ext.woff2")),
    ("fonts/inter-greek.woff2", include_bytes!("../../web/fonts/inter-greek.woff2")),
    ("fonts/inter-greek-ext.woff2", include_bytes!("../../web/fonts/inter-greek-ext.woff2")),
    ("fonts/inter-vietnamese.woff2", include_bytes!("../../web/fonts/inter-vietnamese.woff2")),
];

/// The app's page, told it's the browser version (and how to find its way back to the website).
fn index(h: HeaderMap) -> Response {
    static PAGE: std::sync::OnceLock<&'static str> = std::sync::OnceLock::new();
    let page = PAGE.get_or_init(|| Box::leak(INDEX.replacen("<head>", "<head>\n<script>window.__meowzterWeb = true</script>\n<meta name=\"theme-color\" content=\"#0b0b0d\">\n<link rel=\"manifest\" href=\"/app/manifest.webmanifest\">\n<link rel=\"apple-touch-icon\" href=\"/app/apple-touch-icon.png\">\n<meta name=\"apple-mobile-web-app-capable\" content=\"yes\">\n<meta name=\"mobile-web-app-capable\" content=\"yes\">\n<meta name=\"apple-mobile-web-app-status-bar-style\" content=\"black-translucent\">\n<meta name=\"apple-mobile-web-app-title\" content=\"Meowzter\">", 1).into_boxed_str()));
    super::assets::send(&h, page.as_bytes(), "text/html; charset=utf-8", "no-cache")
}
fn text(h: &HeaderMap, body: &'static str, mime: &'static str) -> Response {
    super::assets::send(h, body.as_bytes(), mime, "no-cache")
}
async fn web_file(Path(name): Path<String>, h: HeaderMap) -> Response {
    if let Some((_, b)) = FONTS.iter().find(|(n, _)| *n == name) {
        return ([(header::CONTENT_TYPE, "font/woff2"), (header::CACHE_CONTROL, "public, max-age=31536000, immutable")], *b).into_response();
    }
    match FILES.iter().find(|(n, _, _)| *n == name) {
        Some((_, b, m)) => text(&h, b, m),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

pub fn routes() -> Router<Arc<super::Hub>> {
    Router::new()
        .route("/app", get(|| async { axum::response::Redirect::permanent("/app/") }))
        .route("/app/", get(|h: HeaderMap| async move { index(h) }))
        // the service worker, allowed to look after everything under /app/
        .route("/app/sw.js", get(|| async { ([(header::CONTENT_TYPE, "text/javascript; charset=utf-8"), (header::CACHE_CONTROL, "no-cache"), (header::HeaderName::from_static("service-worker-allowed"), "/app/")], SW).into_response() }))
        .route("/app/manifest.webmanifest", get(|| async { ([(header::CONTENT_TYPE, "application/manifest+json"), (header::CACHE_CONTROL, "no-cache")], MANIFEST).into_response() }))
        .route("/app/{icon}", get(icon_file))
        .route("/app.css", get(|h: HeaderMap| async move { text(&h, CSS, "text/css; charset=utf-8") }))
        .route("/app.js", get(|h: HeaderMap| async move { text(&h, JS, "text/javascript; charset=utf-8") }))
        .route("/web/{*name}", get(web_file))
}
