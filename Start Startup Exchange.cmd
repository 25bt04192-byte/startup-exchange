@echo off
cd /d "%~dp0"
start "Startup Exchange Server" cmd /k "cd /d ""%~dp0"" && set PORT=3001 && node server.js"
timeout /t 2 /nobreak >nul
start "" "http://localhost:3001".env

