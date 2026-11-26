@echo off
rem Rebuild the desktop app after changing the code (or pulling a new version).
cd /d "%~dp0"
if exist "dist\CD Shelf.exe" del "dist\CD Shelf.exe"
call run-windows.bat %*
