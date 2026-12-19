//! (v39) The website's and the browser app's own files, sent as cheaply as they can be: each is gzipped
//! once (the first time it's asked for) and has a fingerprint (ETag), so a browser that already has it
//! gets "not changed" (a few bytes) instead of the file again. Everything else the app does happens in
//! the browser, so this is most of what the website ever sends.

use axum::{
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, io::Write, sync::OnceLock};

struct Packed {
    etag: String,
    gz: Option<&'static [u8]>,
}

fn packed(body: &[u8]) -> &'static Packed {
    static ALL: OnceLock<parking_lot::Mutex<HashMap<usize, &'static Packed>>> = OnceLock::new();
    let key = body.as_ptr() as usize ^ body.len().rotate_left(48);
    let mut m = ALL.get_or_init(Default::default).lock();
    if let Some(p) = m.get(&key) {
        return p;
    }
    let h = Sha256::digest(body);
    let etag = format!("\"{}\"", h.iter().take(10).map(|b| format!("{b:02x}")).collect::<String>());
    // worth it only for text that shrinks
    let gz = (body.len() > 1024)
        .then(|| {
            let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
            e.write_all(body).ok()?;
            e.finish().ok()
        })
        .flatten()
        .filter(|z| z.len() < body.len() * 9 / 10)
        .map(|z| &*Box::leak(z.into_boxed_slice()));
    let p: &'static Packed = Box::leak(Box::new(Packed { etag, gz }));
    m.insert(key, p);
    p
}

/// Send one of the built-in files. `cache`: the Cache-Control to send ("no-cache" makes the browser
/// check each time, which is now a few bytes).
pub fn send(headers: &HeaderMap, body: &'static [u8], mime: &'static str, cache: &'static str) -> Response {
    let p = packed(body);
    let base = [(header::CONTENT_TYPE, HeaderValue::from_static(mime)), (header::CACHE_CONTROL, HeaderValue::from_static(cache)), (header::ETAG, HeaderValue::from_str(&p.etag).unwrap()), (header::VARY, HeaderValue::from_static("accept-encoding"))];
    if headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()).is_some_and(|v| v.split(',').any(|t| t.trim().trim_start_matches("W/") == p.etag)) {
        return (StatusCode::NOT_MODIFIED, base).into_response();
    }
    let gzip_ok = headers.get(header::ACCEPT_ENCODING).and_then(|v| v.to_str().ok()).is_some_and(|v| v.contains("gzip"));
    match &p.gz {
        Some(z) if gzip_ok => (base, [(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"))], *z).into_response(),
        _ => (base, body).into_response(),
    }
}
