//! `cdshelf` — runs the server and opens CD Shelf in your web browser.
//! Run: `cdshelf [MUSIC_DIR...] [--port 7777] [--no-open]`

fn main() {
    let Some(opts) = cdshelf::server::parse_args(std::env::args().skip(1), 7777) else { return };
    tokio::runtime::Runtime::new().expect("tokio runtime").block_on(cdshelf::server::run(opts, None));
}
