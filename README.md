<h1 align="center">Meowzter</h1>

<p align="center"><b>Your music. Your friends. The same moment.</b><br>
A music player for the library on your own computer, with synced lyrics, friends and listening parties.</p>

<p align="center">
  <a href="https://github.com/itsTwoKay/meowzter/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/itsTwoKay/meowzter?style=flat-square&label=download&color=ff7a59"></a>
  <a href="https://github.com/itsTwoKay/meowzter/actions/workflows/build.yml"><img alt="Build" src="https://img.shields.io/github/actions/workflow/status/itsTwoKay/meowzter/build.yml?branch=main&style=flat-square"></a>
  <img alt="Windows, macOS, Linux" src="https://img.shields.io/badge/platforms-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-555?style=flat-square">
</p>

<p align="center"><img src="docs/screenshots/grid.webp" alt="Meowzter showing a library of album covers" width="900"></p>

## Download

| | |
|---|---|
| **Windows 10 / 11** | [Setup program](https://github.com/itsTwoKay/meowzter/releases/latest/download/meowzter-setup-windows-x64.exe) · [portable zip](https://github.com/itsTwoKay/meowzter/releases/latest/download/cdshelf-windows-x64.zip) |
| **macOS** (Apple silicon) | [zip](https://github.com/itsTwoKay/meowzter/releases/latest/download/cdshelf-macos-arm64.zip) |
| **Linux** (x86-64) | [zip](https://github.com/itsTwoKay/meowzter/releases/latest/download/cdshelf-linux-x64.zip) |

Every version is on the [releases page](https://github.com/itsTwoKay/meowzter/releases). Meowzter updates itself from there.

**No install:** open [meowzter.duckdns.org](https://meowzter.duckdns.org) and press *Listen* to use Meowzter in a browser or on your phone, no account needed: choose a folder or some songs and they play right there. Signed in, it plays the library on your computer whenever Meowzter is running there.

On Windows, setup asks whether to install just for you (no admin rights needed) or for everyone, then offers shortcuts and starting with Windows. The setup program isn't code-signed yet, so Windows may say it's from an unknown publisher: choose *More info → Run anyway*.

## What it does

- **Your library, beautifully.** Albums as covers or a crate to flip through. Opening a record fills the screen with its colours. Your music stays on your computer and nothing is uploaded.
- **Lyrics that keep time.** Synced lyrics fill in word by word, full screen, translated line by line if you like, and can be saved into your files.
- **Friends by username.** See what friends are playing, look through each other's libraries, and play from them.
- **Listening parties.** Share one link and everyone hears the same song at the same moment.
- **Playlists together.** Shared playlists that friends edit at the same time, and see each other's changes as they happen.
- **In your browser and on your phone.** The website is the whole app: on its own with music from the device you're on, or, signed in, playing from your computer, straight from it to you. Put it on your home screen, and keep albums on the phone for when there's no signal.
- **A home server.** Run it with no window on an old laptop or a Raspberry Pi and your library plays from the website with your computer off. One line to install; it starts with the machine and updates itself.
- **Every device in step.** Like Spotify: see what's playing on your other computers, phones and browsers, and move the music between them.
- **Fills the gaps.** Finds missing songs and covers, and fixes wrong tags with an Mp3tag-style editor and an album auto-tagger.
- **Made to be yours.** Tabs, smart lists, an equalizer, a phone remote, Last.fm scrobbling, light and dark, and keyboard shortcuts.

<table>
  <tr>
    <td><img src="docs/screenshots/album.webp" alt="An album open in Meowzter"></td>
    <td><img src="docs/screenshots/lyrics.webp" alt="Synced lyrics in Meowzter"></td>
  </tr>
</table>

Everything else is in **[the guide](docs/GUIDE.md)**, and what changed in each version is in **[the changelog](docs/CHANGELOG.md)**.

## Listening with friends

Friends find each other through a **Meowzter Hub**, a small server that keeps accounts, friend lists and who's online. Songs always go straight from one computer to another (the browser version connects to your computer the same way, with WebRTC); the Hub introduces them and never holds anyone's music. Meowzter's own Hub is built in; it keeps itself up to date from the releases here.

Sign in from the Meowzter menu → *Friends* → *Account*. To run your own Hub on a $4–6/month server, use *Run your own Hub…* in the same place, which sets it up for you. You can also do it by hand: see [`hub/README.md`](hub/README.md).

## Building it yourself

You need [Rust](https://rustup.rs). On Windows, also accept the Visual Studio C++ build tools it offers. Windows 10 and 11 already have WebView2.

```sh
git clone https://github.com/itsTwoKay/meowzter.git
cd meowzter
cargo run --release --features desktop --bin cdshelf-desktop   # the desktop app
cargo run --release --bin cdshelf -- "D:\Music"                # or in your browser, at http://127.0.0.1:7777
```

On Windows you can double-click `scripts\run-windows.bat` instead. Linux needs `libwebkit2gtk-4.1-dev libgtk-3-dev libxdo-dev` for the desktop window.

`tests/run_all.sh` runs the whole test suite: unit tests, the API and browser tests (Playwright), and the Hub tests. Every push is built and tested on Windows, macOS and Linux, and pushing a tag such as `v35` publishes a release.

The program's files still use the old internal name `cdshelf` (the binaries, the `CDShelf` data folder, settings keys), so existing libraries and settings carry over.

## Project layout

```
src/            the app: a Rust (axum) server that reads your library, plus the desktop window (src/bin/desktop.rs)
web/            the interface: HTML, CSS and plain JavaScript, no build step
hub/            Meowzter Hub: accounts, friends and the website (its own README)
packaging/      the Windows setup program (Inno Setup)
scripts/        double-click builds for Windows, and run.sh for macOS and Linux
tests/          API, browser and Hub tests
docs/           the guide, the changelog, screenshots
```

## Thanks

Meowzter stands on [LRCLIB](https://lrclib.net) for lyrics, [MusicBrainz](https://musicbrainz.org) for tags, Deezer for similar artists, Google Translate for lyric translations, [three.js](https://threejs.org) for the 3D jewel cases, [yt-dlp](https://github.com/yt-dlp/yt-dlp), [ffmpeg](https://ffmpeg.org) and [slskd](https://github.com/slskd/slskd), and the Inter typeface.

Found a problem or have an idea? [Open an issue](https://github.com/itsTwoKay/meowzter/issues).
