//! End-to-end encryption between friends.
//!
//! Every copy of CD Shelf has an X25519 key pair; the public half travels in invite codes (and, for
//! friends made before this existed, in the first check-in after both have updated). Two friends'
//! keys give them a shared key nobody else can work out, even someone who saw every byte between
//! them. With it, each request carries a sealed stamp (method, path and time, so it can't be
//! replayed later or pointed somewhere else) instead of a password, and every body — JSON, pictures,
//! whole songs — goes as ChaCha20-Poly1305 frames: `[length u32][ciphertext]`, each with its own nonce.
//! A friend passing a request on (see `/peer/relay`) can't read or change it.

use base64::Engine;
use chacha20poly1305::aead::{Aead, KeyInit};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use sha2::{Digest, Sha256};
use x25519_dalek::{PublicKey, StaticSecret};

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::URL_SAFE_NO_PAD;
pub const FRAME: usize = 64 * 1024;
const STAMP: u64 = u64::MAX;

pub fn new_secret() -> String {
    let mut b = [0u8; 32];
    let _ = getrandom::getrandom(&mut b);
    B64.encode(b)
}
fn sk(s: &str) -> Option<StaticSecret> {
    let b: [u8; 32] = B64.decode(s).ok()?.try_into().ok()?;
    Some(StaticSecret::from(b))
}
pub fn public_of(secret: &str) -> String {
    sk(secret).map(|k| B64.encode(PublicKey::from(&k).as_bytes())).unwrap_or_default()
}
/// The key two friends share: SHA-256 of their Diffie-Hellman result (and a label).
pub fn shared(secret: &str, their_public: &str) -> Option<[u8; 32]> {
    let k = sk(secret)?;
    let p: [u8; 32] = B64.decode(their_public).ok()?.try_into().ok()?;
    let dh = k.diffie_hellman(&PublicKey::from(p));
    if !dh.was_contributory() {
        return None;
    }
    let mut h = Sha256::new();
    h.update(dh.as_bytes());
    h.update(b"cdshelf-seal-1");
    Some(h.finalize().into())
}
pub fn random_base() -> [u8; 12] {
    let mut b = [0u8; 12];
    let _ = getrandom::getrandom(&mut b);
    b
}
fn nonce(base: &[u8; 12], n: u64) -> [u8; 12] {
    let mut x = *base;
    for (i, b) in n.to_be_bytes().iter().enumerate() {
        x[4 + i] ^= b;
    }
    x
}
fn cipher(key: &[u8; 32]) -> ChaCha20Poly1305 {
    ChaCha20Poly1305::new(Key::from_slice(key))
}

/// The stamp for one request: "METHOD path time", sealed.
pub fn stamp(key: &[u8; 32], method: &str, path: &str, t: u64) -> String {
    let base = random_base();
    let ct = cipher(key).encrypt(Nonce::from_slice(&nonce(&base, STAMP)), format!("{method} {path} {t}").as_bytes()).unwrap_or_default();
    let mut out = base.to_vec();
    out.extend(ct);
    B64.encode(out)
}
/// Checks a stamp: right key, same method and path, made within ten minutes. Gives back the nonce
/// base the request body was sealed with.
pub fn check(key: &[u8; 32], s: &str, method: &str, path: &str, now: u64) -> Option<[u8; 12]> {
    let raw = B64.decode(s).ok()?;
    if raw.len() < 13 {
        return None;
    }
    let base: [u8; 12] = raw[..12].try_into().ok()?;
    let pt = cipher(key).decrypt(Nonce::from_slice(&nonce(&base, STAMP)), &raw[12..]).ok()?;
    let pt = String::from_utf8(pt).ok()?;
    let (head, t) = pt.rsplit_once(' ')?;
    let t: u64 = t.parse().ok()?;
    (head == format!("{method} {path}") && t + 600 >= now && t <= now + 600).then_some(base)
}
pub fn base_of(s: &str) -> Option<[u8; 12]> {
    B64.decode(s).ok()?.get(..12)?.try_into().ok()
}
pub fn encode_base(b: &[u8; 12]) -> String {
    B64.encode(b)
}

/// Seals a stream of chunks, one frame each (long chunks are cut up).
pub struct Sealer {
    c: ChaCha20Poly1305,
    base: [u8; 12],
    n: u64,
}
impl Sealer {
    pub fn new(key: &[u8; 32], base: [u8; 12]) -> Sealer {
        Sealer { c: cipher(key), base, n: 0 }
    }
    pub fn frames(&mut self, data: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(data.len() + data.len() / FRAME * 20 + 20);
        for part in data.chunks(FRAME) {
            let ct = self.c.encrypt(Nonce::from_slice(&nonce(&self.base, self.n)), part).unwrap_or_default();
            self.n += 1;
            out.extend((ct.len() as u32).to_be_bytes());
            out.extend(ct);
        }
        out
    }
}
pub fn seal_all(key: &[u8; 32], base: [u8; 12], data: &[u8]) -> Vec<u8> {
    Sealer::new(key, base).frames(data)
}
/// Opens frames as they arrive; anything tampered with stops it.
pub struct Opener {
    c: ChaCha20Poly1305,
    base: [u8; 12],
    n: u64,
    buf: Vec<u8>,
}
impl Opener {
    pub fn new(key: &[u8; 32], base: [u8; 12]) -> Opener {
        Opener { c: cipher(key), base, n: 0, buf: vec![] }
    }
    /// Feed bytes; get back whatever whole frames they completed.
    pub fn push(&mut self, data: &[u8]) -> Result<Vec<u8>, ()> {
        self.buf.extend_from_slice(data);
        let mut out = vec![];
        loop {
            if self.buf.len() < 4 {
                break;
            }
            let len = u32::from_be_bytes(self.buf[..4].try_into().unwrap()) as usize;
            if len > FRAME + 64 {
                return Err(());
            }
            if self.buf.len() < 4 + len {
                break;
            }
            let pt = self.c.decrypt(Nonce::from_slice(&nonce(&self.base, self.n)), &self.buf[4..4 + len]).map_err(|_| ())?;
            self.n += 1;
            out.extend(pt);
            self.buf.drain(..4 + len);
        }
        Ok(out)
    }
    pub fn done(&self) -> bool {
        self.buf.is_empty()
    }
}
pub fn open_all(key: &[u8; 32], base: [u8; 12], data: &[u8]) -> Option<Vec<u8>> {
    let mut o = Opener::new(key, base);
    let out = o.push(data).ok()?;
    o.done().then_some(out)
}
/// A reader that opens sealed frames from another reader (for songs streamed from a friend).
pub struct OpenReader<R: std::io::Read> {
    inner: R,
    o: Opener,
    ready: Vec<u8>,
    pos: usize,
}
impl<R: std::io::Read> OpenReader<R> {
    pub fn new(inner: R, key: &[u8; 32], base: [u8; 12]) -> Self {
        OpenReader { inner, o: Opener::new(key, base), ready: vec![], pos: 0 }
    }
}
impl<R: std::io::Read> std::io::Read for OpenReader<R> {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        let mut buf = vec![0u8; 32 * 1024];
        while self.pos >= self.ready.len() {
            let n = self.inner.read(&mut buf)?;
            if n == 0 {
                return if self.o.done() { Ok(0) } else { Err(std::io::Error::other("cut off")) };
            }
            self.ready = self.o.push(&buf[..n]).map_err(|_| std::io::Error::other("tampered with"))?;
            self.pos = 0;
        }
        let k = out.len().min(self.ready.len() - self.pos);
        out[..k].copy_from_slice(&self.ready[self.pos..self.pos + k]);
        self.pos += k;
        Ok(k)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn round_trip() {
        let (a, b) = (new_secret(), new_secret());
        let k1 = shared(&a, &public_of(&b)).unwrap();
        let k2 = shared(&b, &public_of(&a)).unwrap();
        assert_eq!(k1, k2);
        let s = stamp(&k1, "GET", "/peer/library", 1000);
        assert!(check(&k2, &s, "GET", "/peer/library", 1100).is_some());
        assert!(check(&k2, &s, "GET", "/peer/stream/x", 1100).is_none());
        assert!(check(&k2, &s, "GET", "/peer/library", 5000).is_none());
        let data: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        let base = random_base();
        let sealed = seal_all(&k1, base, &data);
        assert_eq!(open_all(&k2, base, &sealed).unwrap(), data);
        // in odd-sized pieces, as from a network
        let mut o = Opener::new(&k2, base);
        let mut got = vec![];
        for p in sealed.chunks(7777) {
            got.extend(o.push(p).unwrap());
        }
        assert_eq!(got, data);
        let mut bad = sealed.clone();
        bad[100] ^= 1;
        assert!(open_all(&k2, base, &bad).is_none());
        let mut r = OpenReader::new(&sealed[..], &k2, base);
        let mut back = vec![];
        std::io::Read::read_to_end(&mut r, &mut back).unwrap();
        assert_eq!(back, data);
    }
}
