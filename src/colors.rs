//! (v30) An album's two colours — the one that covers most of its cover (for backgrounds) and its
//! most vivid one (for buttons and highlights) — worked out here, from the grid-sized cover, instead
//! of in the page (which had to fetch, decode and scale every cover on the thread that draws the
//! screen). Remembered in `colors.json`, keyed like the page keys them: `album id:cover version`.

use parking_lot::Mutex;
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

struct Cache {
    path: PathBuf,
    map: Map<String, Value>,
    dirty: bool,
}
static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();

fn cache(dir: &Path) -> &'static Mutex<Cache> {
    CACHE.get_or_init(|| {
        let path = dir.join("colors.json");
        let map = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice::<Map<String, Value>>(&b).ok()).unwrap_or_default();
        Mutex::new(Cache { path, map, dirty: false })
    })
}

pub fn get(dir: &Path, key: &str) -> Option<Value> {
    cache(dir).lock().map.get(key).cloned()
}
pub fn put(dir: &Path, key: &str, v: Value) {
    let mut c = cache(dir).lock();
    c.map.insert(key.to_string(), v);
    c.dirty = true;
}
/// Everything worked out so far.
pub fn all(dir: &Path) -> Map<String, Value> {
    cache(dir).lock().map.clone()
}
/// Written out (now and then, not after every album).
pub fn save(dir: &Path) {
    let mut c = cache(dir).lock();
    if !c.dirty {
        return;
    }
    c.dirty = false;
    if let Ok(b) = serde_json::to_vec(&c.map) {
        let tmp = c.path.with_extension("json.tmp");
        if std::fs::write(&tmp, b).is_ok() {
            let _ = std::fs::rename(&tmp, &c.path);
        }
    }
}

fn hsl(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let (r, g, b) = (r / 255.0, g / 255.0, b / 255.0);
    let mx = r.max(g).max(b);
    let mn = r.min(g).min(b);
    let l = (mx + mn) / 2.0;
    if mx == mn {
        return (0.0, 0.0, l);
    }
    let d = mx - mn;
    let s = if l > 0.5 { d / (2.0 - mx - mn) } else { d / (mx + mn) };
    let h = if mx == r {
        (g - b) / d + if g < b { 6.0 } else { 0.0 }
    } else if mx == g {
        (b - r) / d + 2.0
    } else {
        (r - g) / d + 4.0
    };
    (h * 60.0, s, l)
}

/// The same reading of a cover as the page's `sampleColor`: shrunk to 24×24, a saturation-weighted
/// average (the vivid colour) and the biggest coarse colour bin, the edge counting a little extra
/// (the colour the cover "is").
pub fn palette(img: &image::DynamicImage) -> Value {
    const N: u32 = 24;
    let small = img.resize_exact(N, N, image::imageops::FilterType::Triangle).to_rgb8();
    let (mut r, mut g, mut b, mut w) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
    let mut bins: std::collections::HashMap<u32, (f64, f64, f64, f64)> = std::collections::HashMap::new();
    for (px, py, p) in small.enumerate_pixels() {
        let (rr, gg, bb) = (p[0] as f64, p[1] as f64, p[2] as f64);
        let mx = rr.max(gg).max(bb);
        let mn = rr.min(gg).min(bb);
        let sat = if mx > 0.0 { (mx - mn) / mx } else { 0.0 };
        let wt = sat * sat * (mx / 255.0) + 0.02;
        r += rr * wt;
        g += gg * wt;
        b += bb * wt;
        w += wt;
        let edge = if px < 3 || py < 3 || px > N - 4 || py > N - 4 { 1.4 } else { 1.0 };
        let key = ((p[0] as u32 >> 5) << 6) | ((p[1] as u32 >> 5) << 3) | (p[2] as u32 >> 5);
        let e = bins.entry(key).or_insert((0.0, 0.0, 0.0, 0.0));
        e.0 += edge;
        e.1 += rr * edge;
        e.2 += gg * edge;
        e.3 += bb * edge;
    }
    r /= w;
    g /= w;
    b /= w;
    // ties go to the smaller key, so the answer doesn't depend on the map's order
    let top = bins.iter().max_by(|x, y| x.1 .0.partial_cmp(&y.1 .0).unwrap_or(std::cmp::Ordering::Equal).then(y.0.cmp(x.0))).map(|x| *x.1).unwrap_or((1.0, r, g, b));
    let (hue, sat, lum) = hsl(r, g, b);
    let (bh, bs, bl) = hsl(top.1 / top.0, top.2 / top.0, top.3 / top.0);
    let l = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0;
    json!({
        "v": 2, "c": format!("rgb({},{},{})", r as u32, g as u32, b as u32), "t": if l > 0.6 { "#1b1640" } else { "#ffffff" },
        "hue": hue, "sat": sat, "lum": lum, "bh": bh, "bs": bs, "bl": bl,
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn red_cover() {
        let img = image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(64, 64, image::Rgb([200, 20, 20])));
        let p = super::palette(&img);
        assert_eq!(p["c"], "rgb(200,20,20)");
        assert!(p["hue"].as_f64().unwrap() < 1.0);
        assert!(p["bs"].as_f64().unwrap() > 0.7);
    }
}
#[cfg(test)]
mod parity {
    #[test]
    fn file() {
        if let Ok(p) = std::env::var("PALETTE_FILE") {
            let img = image::open(p).unwrap();
            println!("PALETTE {}", super::palette(&img));
        }
    }
}

/// (v30) The soft field of a cover's colours behind an open album and the full-screen lyrics — the
/// same picture the page used to paint on a canvas (the cover blown up past the edges, blurred twice,
/// darkened, with a fine grain so the gradients don't band), made here once per cover and kept.
pub fn backdrop(img: &image::DynamicImage) -> image::RgbImage {
    use image::imageops::{blur, crop_imm, resize, FilterType};
    // worked at a quarter of the 640×400 it's shown from: blurred this much, nothing is lost
    const W: u32 = 160;
    const H: u32 = 100;
    let side = (W as f32 * 1.24).round() as u32; // the cover, a little wider than the field
    let cover = resize(&img.to_rgb8(), side, side, FilterType::Triangle);
    let a = blur(&cover, 9.5);
    let a = crop_imm(&a, (W as f32 * 0.12) as u32, (H as f32 * 0.3) as u32, W, H).to_image();
    let b = blur(&a, 3.5);
    let mut mix = image::RgbImage::new(W, H);
    for (x, y, p) in mix.enumerate_pixels_mut() {
        let (pa, pb) = (a.get_pixel(x, y), b.get_pixel(x, y));
        for c in 0..3 {
            p[c] = (pa[c] as f32 * 0.4 + pb[c] as f32 * 0.6).round() as u8;
        }
    }
    let mut out = resize(&mix, W * 4, H * 4, FilterType::CatmullRom);
    let mut seed: u32 = 0x9e37_79b9;
    for p in out.pixels_mut() {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        let grain = ((seed >> 8) as f32 / (1u32 << 24) as f32 - 0.5) * 0.055; // ± a few levels
        for c in 0..3 {
            let v = p[c] as f32 / 255.0 * 0.58; // the backdrop's dimming
            let v = if v < 0.5 { v * (1.0 + grain) } else { 1.0 - (1.0 - v) * (1.0 - grain) };
            p[c] = (v * 255.0).round().clamp(0.0, 255.0) as u8;
        }
    }
    out
}
