@echo off
title Meowzter (browser)
cd /d "%~dp0.."
where cargo >nul 2>nul
if errorlevel 1 (
  echo Rust isn't installed yet. Get it from https://rustup.rs and run this again.
  start https://rustup.rs
  pause
  exit /b 1
)
echo Building Meowzter (the first build takes a few minutes)...
cargo run --release --bin cdshelf -- %*
pause
