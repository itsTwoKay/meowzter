//! `cdshelf` — runs the server and opens Meowzter in your web browser.
//! Run: `cdshelf [MUSIC_DIR...] [--port 7777] [--no-open]`

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    // (v39) --server, --install-service, --uninstall-service: see src/homeserver.rs
    if !cdshelf::server::homeserver::early(&args) {
        return;
    }
    let Some(opts) = cdshelf::server::parse_args(args.into_iter(), 7777) else { return };
    tokio::runtime::Runtime::new().expect("tokio runtime").block_on(cdshelf::server::run(opts, None));
}
