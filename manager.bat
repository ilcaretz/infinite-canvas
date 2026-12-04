@echo off
cd /d "%~dp0"
node manager\server.mjs
if errorlevel 1 pause
