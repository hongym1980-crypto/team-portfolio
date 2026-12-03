@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist logs mkdir logs
echo Updating prices...
python update_prices.py
echo.
pause
