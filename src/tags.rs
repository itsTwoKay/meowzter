//! Reading and writing tags + cover art via lofty.

use crate::library::{fnv, Track};
use anyhow::{anyhow, Result};
use lofty::config::WriteOptions;
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::prelude::*;
use lofty::tag::{Tag, TagType};
use serde::{Deserialize, Serialize};
use std::path::Path;

fn s(v: Option<std::borrow::Cow<'_, str>>) -> String {
    v.map(|c| c.trim().to_string()).unwrap_or_default()
}

pub fn read_track(path: &Path) -> Track {
    let p = path.to_string_lossy().to_string();
    let stem = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let ext = path.extension().map(|s| s.to_string_lossy().to_uppercase()).unwrap_or_default();
    let mut t = Track { id: fnv(&p), path: p, title: stem, format: ext, ..Default::default() };
    let Ok(tf) = lofty::read_from_path(path) else { return t };
    let pr = tf.properties();
    t.duration = pr.duration().as_secs_f64();
    t.bitrate = pr.audio_bitrate();
    t.sample_rate = pr.sample_rate();
    t.bit_depth = pr.bit_depth();
    t.channels = pr.channels();
    let tag = tf.primary_tag().or_else(|| tf.first_tag());
    if let Some(tag) = tag {
        let title = s(tag.title());
        if !title.is_empty() {
            t.title = title;
        }
        t.artist = s(tag.artist());
        t.album = s(tag.album());
        t.genre = s(tag.genre());
        t.album_artist = tag.get_string(ItemKey::AlbumArtist).unwrap_or("").trim().to_string();
        t.composer = tag.get_string(ItemKey::Composer).unwrap_or("").trim().to_string();
        t.year = tag.date().map(|d| d.year as u32).or_else(|| {
            tag.get_string(ItemKey::Year).and_then(|y| y.get(..4)).and_then(|y| y.parse().ok())
        });
        t.track = tag.track();
        t.track_total = tag.track_total();
        t.disc = tag.disk();
        t.disc_total = tag.disk_total();
        t.art = !tag.pictures().is_empty();
        t.lyrics = tag.get_string(ItemKey::Lyrics).or_else(|| tag.get_string(ItemKey::UnsyncLyrics)).is_some();
    }
    t
}

#[derive(Serialize, Default)]
pub struct TrackDetail {
    pub comment: String,
    pub lyrics: String,
    pub composer: String,
    pub tag_type: String,
}

pub fn read_detail(path: &Path) -> Result<TrackDetail> {
    let tf = lofty::read_from_path(path)?;
    let mut d = TrackDetail::default();
    if let Some(tag) = tf.primary_tag().or_else(|| tf.first_tag()) {
        d.comment = s(tag.comment());
        d.lyrics = tag
            .get_string(ItemKey::Lyrics)
            .or_else(|| tag.get_string(ItemKey::UnsyncLyrics))
            .unwrap_or("")
            .to_string();
        d.composer = tag.get_string(ItemKey::Composer).unwrap_or("").to_string();
        d.tag_type = format!("{:?}", tag.tag_type());
    }
    Ok(d)
}

/// Front cover bytes + mime from the file's tags.
pub fn embedded_cover(path: &Path) -> Option<(Vec<u8>, String)> {
    let tf = lofty::read_from_path(path).ok()?;
    let tag = tf.primary_tag().or_else(|| tf.first_tag())?;
    let pics = tag.pictures();
    let pic = pics.iter().find(|p| p.pic_type() == PictureType::CoverFront).or_else(|| pics.first())?;
    let mime = pic.mime_type().map(|m| m.as_str().to_string()).unwrap_or_else(|| sniff_mime(pic.data()).into());
    Some((pic.data().to_vec(), mime))
}

pub fn sniff_mime(b: &[u8]) -> &'static str {
    if b.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if b.len() > 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        "image/webp"
    } else if b.starts_with(b"GIF8") {
        "image/gif"
    } else {
        "image/jpeg"
    }
}

/// Everything the tag editor shows for one file.
#[derive(Serialize, Default)]
pub struct FullTags {
    pub id: String,
    pub path: String,
    pub file: String,
    pub format: String,
    pub tag_type: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: String,
    pub year: String,
    pub track: String,
    pub track_total: String,
    pub disc: String,
    pub disc_total: String,
    pub genre: String,
    pub composer: String,
    pub conductor: String,
    pub publisher: String,
    pub grouping: String,
    pub bpm: String,
    pub comment: String,
    pub lyrics: String,
    pub compilation: bool,
    /// width, height, mime, bytes of the embedded front cover
    pub art: Option<(u32, u32, String, usize)>,
    pub duration: f64,
    pub bitrate: Option<u32>,
    pub sample_rate: Option<u32>,
}

pub fn image_size(data: &[u8]) -> Option<(u32, u32)> {
    image::ImageReader::new(std::io::Cursor::new(data)).with_guessed_format().ok()?.into_dimensions().ok()
}

pub fn read_full(path: &Path) -> FullTags {
    let p = path.to_string_lossy().to_string();
    let mut f = FullTags {
        id: fnv(&p),
        file: path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(),
        format: path.extension().map(|s| s.to_string_lossy().to_uppercase()).unwrap_or_default(),
        path: p,
        ..Default::default()
    };
    let Ok(tf) = lofty::read_from_path(path) else { return f };
    let pr = tf.properties();
    f.duration = pr.duration().as_secs_f64();
    f.bitrate = pr.audio_bitrate();
    f.sample_rate = pr.sample_rate();
    let Some(tag) = tf.primary_tag().or_else(|| tf.first_tag()) else { return f };
    let get = |k: ItemKey| tag.get_string(k).unwrap_or("").trim().to_string();
    f.tag_type = format!("{:?}", tag.tag_type());
    f.title = s(tag.title());
    f.artist = s(tag.artist());
    f.album = s(tag.album());
    f.genre = s(tag.genre());
    f.comment = s(tag.comment());
    f.album_artist = get(ItemKey::AlbumArtist);
    f.composer = get(ItemKey::Composer);
    f.conductor = get(ItemKey::Conductor);
    f.publisher = { let p = get(ItemKey::Publisher); if p.is_empty() { get(ItemKey::Label) } else { p } };
    f.grouping = get(ItemKey::ContentGroup);
    f.bpm = { let b = get(ItemKey::IntegerBpm); if b.is_empty() { get(ItemKey::Bpm) } else { b } };
    f.compilation = matches!(get(ItemKey::FlagCompilation).as_str(), "1" | "true" | "True");
    f.year = tag.date().map(|d| d.year.to_string()).unwrap_or_else(|| get(ItemKey::Year).chars().take(4).collect());
    f.track = tag.track().map(|x| x.to_string()).unwrap_or_default();
    f.track_total = tag.track_total().map(|x| x.to_string()).unwrap_or_default();
    f.disc = tag.disk().map(|x| x.to_string()).unwrap_or_default();
    f.disc_total = tag.disk_total().map(|x| x.to_string()).unwrap_or_default();
    f.lyrics = tag.get_string(ItemKey::Lyrics).or_else(|| tag.get_string(ItemKey::UnsyncLyrics)).unwrap_or("").to_string();
    let pics = tag.pictures();
    if let Some(pic) = pics.iter().find(|p| p.pic_type() == PictureType::CoverFront).or_else(|| pics.first()) {
        let (w, h) = image_size(pic.data()).unwrap_or((0, 0));
        let mime = pic.mime_type().map(|m| m.as_str().to_string()).unwrap_or_else(|| sniff_mime(pic.data()).into());
        f.art = Some((w, h, mime, pic.data().len()));
    }
    f
}

/// `None` = leave the field alone, `Some("")` = clear it, `Some(v)` = set it.
#[derive(Deserialize, Default, Debug, Clone)]
pub struct TagEdit {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub genre: Option<String>,
    pub composer: Option<String>,
    pub comment: Option<String>,
    pub lyrics: Option<String>,
    pub year: Option<String>,
    pub track: Option<String>,
    pub track_total: Option<String>,
    pub disc: Option<String>,
    pub disc_total: Option<String>,
    pub conductor: Option<String>,
    pub publisher: Option<String>,
    pub grouping: Option<String>,
    pub bpm: Option<String>,
    pub compilation: Option<bool>,
    /// remove all embedded artwork
    #[serde(default)]
    pub remove_art: bool,
}

impl TagEdit {
    pub fn is_empty(&self) -> bool {
        [&self.title, &self.artist, &self.album, &self.album_artist, &self.genre, &self.composer, &self.comment, &self.lyrics, &self.year,
         &self.track, &self.track_total, &self.disc, &self.disc_total, &self.conductor, &self.publisher, &self.grouping, &self.bpm]
            .iter()
            .all(|f| f.is_none())
            && self.compilation.is_none()
            && !self.remove_art
    }
}

fn num(v: &str) -> Option<u32> {
    v.trim().split('/').next().and_then(|x| x.trim().parse().ok())
}

pub fn write_tags(path: &Path, e: &TagEdit, cover: Option<&(Vec<u8>, String)>) -> Result<()> {
    let mut tf = lofty::read_from_path(path).map_err(|err| anyhow!("{}: {err}", path.display()))?;
    let tt = tf.primary_tag_type();
    if tf.tag(tt).is_none() {
        tf.insert_tag(Tag::new(tt));
    }
    let tag = tf.tag_mut(tt).ok_or_else(|| anyhow!("no writable tag"))?;

    macro_rules! acc {
        ($field:expr, $set:ident, $rm:ident) => {
            if let Some(v) = &$field {
                let v = v.trim();
                if v.is_empty() { tag.$rm(); } else { tag.$set(v.to_string()); }
            }
        };
    }
    macro_rules! key {
        ($field:expr, $key:expr) => {
            if let Some(v) = &$field {
                let v = v.trim();
                tag.remove_key($key);
                if !v.is_empty() { tag.insert_text($key, v.to_string()); }
            }
        };
    }
    macro_rules! n {
        ($field:expr, $set:ident, $rm:ident) => {
            if let Some(v) = &$field {
                match num(v) { Some(x) => tag.$set(x), None => tag.$rm() }
            }
        };
    }
    acc!(e.title, set_title, remove_title);
    acc!(e.artist, set_artist, remove_artist);
    acc!(e.album, set_album, remove_album);
    acc!(e.genre, set_genre, remove_genre);
    acc!(e.comment, set_comment, remove_comment);
    key!(e.album_artist, ItemKey::AlbumArtist);
    key!(e.composer, ItemKey::Composer);
    key!(e.conductor, ItemKey::Conductor);
    key!(e.grouping, ItemKey::ContentGroup);
    if e.publisher.is_some() {
        tag.remove_key(ItemKey::Label);
        key!(e.publisher, ItemKey::Publisher);
    }
    if let Some(b) = &e.bpm {
        tag.remove_key(ItemKey::Bpm);
        let k = if matches!(tt, TagType::Id3v2 | TagType::Mp4Ilst) { ItemKey::IntegerBpm } else { ItemKey::Bpm };
        let b: String = b.trim().split('.').next().unwrap_or("").to_string();
        tag.remove_key(k.clone());
        if !b.is_empty() {
            tag.insert_text(k, b);
        }
    }
    if let Some(c) = e.compilation {
        tag.remove_key(ItemKey::FlagCompilation);
        if c {
            tag.insert_text(ItemKey::FlagCompilation, "1".into());
        }
    }
    if e.remove_art && cover.is_none() {
        tag.remove_picture_type(PictureType::CoverFront);
        tag.remove_picture_type(PictureType::Other);
    }
    if let Some(y) = &e.year {
        tag.remove_key(ItemKey::Year);
        tag.remove_date();
        let y = y.trim();
        if !y.is_empty() {
            tag.insert_text(ItemKey::RecordingDate, y.to_string());
        }
    }
    if e.lyrics.is_some() {
        let k = if tt == TagType::Id3v2 { ItemKey::UnsyncLyrics } else { ItemKey::Lyrics };
        key!(e.lyrics, k);
    }
    n!(e.track, set_track, remove_track);
    n!(e.track_total, set_track_total, remove_track_total);
    n!(e.disc, set_disk, remove_disk);
    n!(e.disc_total, set_disk_total, remove_disk_total);

    if let Some((data, mime)) = cover {
        // Many rippers store the front cover as type "Other" — replace those too.
        tag.remove_picture_type(PictureType::CoverFront);
        tag.remove_picture_type(PictureType::Other);
        let pic = Picture::unchecked(data.clone())
            .pic_type(PictureType::CoverFront)
            .mime_type(MimeType::from_str(mime))
            .build();
        tag.push_picture(pic);
    }
    tf.save_to_path(path, WriteOptions::default()).map_err(|err| anyhow!("{}: {err}", path.display()))?;
    Ok(())
}
