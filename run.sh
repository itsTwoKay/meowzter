#!/usr/bin/env sh
# Build and launch CD Shelf. `./run.sh` opens the desktop app; `./run.sh --browser` opens it in your browser.
# Pass music folders as arguments if you like.
cd "$(dirname "$0")" || exit 1
if ! command -v cargo >/dev/null 2>&1; then
  echo "Rust isn't installed yet. Get it from https://rustup.rs and run this again."
  exit 1
fi
if [ "$1" = "--browser" ]; then
  shift
  echo "Building CD Shelf (the first build takes a few minutes)..."
  exec cargo run --release --bin cdshelf -- "$@"
fi
echo "Building the CD Shelf desktop app (the first build takes several minutes)..."
exec cargo run --release --features desktop --bin cdshelf-desktop -- "$@"
