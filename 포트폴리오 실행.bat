@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Portfolio Dashboard Server
echo ============================================================
echo  Portfolio dashboard server
echo  The browser opens automatically. Keep this window open;
echo  close it (or press Ctrl+C) to stop the server.
echo ============================================================
python server.py
echo.
echo Server stopped.
pause
