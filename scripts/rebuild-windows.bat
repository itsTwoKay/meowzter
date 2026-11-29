@echo off
rem Rebuild the desktop app after changing the code (or pulling a new version).
cd /d "%~dp0.."
if exist "dist\Meowzter.exe" del "dist\Meowzter.exe"
call "%~dp0run-windows.bat" %*
