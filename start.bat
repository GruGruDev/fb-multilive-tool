@echo off
title FB Multi-Live Control Center
cd /d "%~dp0"
echo Dang khoi dong FB Multi-Live Control Center...
start "" http://localhost:3456
node server.js
pause
