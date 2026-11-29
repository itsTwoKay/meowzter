@echo off
title Meowzter
cd /d "%~dp0.."
where cargo >nul 2>nul
if errorlevel 1 (
  echo Rust isn't installed yet. Get it from https://rustup.rs and run this again.
  start https://rustup.rs
  pause
  exit /b 1
)
if not exist "dist\Meowzter.exe" (
  echo Building the Meowzter desktop app. The first build takes several minutes...
  cargo build --release --features desktop --bin cdshelf-desktop
  if errorlevel 1 ( pause & exit /b 1 )
  if not exist dist mkdir dist
  copy /y "target\release\cdshelf-desktop.exe" "dist\Meowzter.exe" >nul
  rem a Start menu shortcut, so it can be pinned like any other app
  powershell -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Programs')+'\Meowzter.lnk');$s.TargetPath='%~dp0dist\Meowzter.exe';$s.WorkingDirectory='%~dp0dist';$s.Save()"
  echo Built: dist\Meowzter.exe  ^(also in your Start menu^)
)
start "" "dist\Meowzter.exe" %*
