@echo off
rem Unattended price update for the Portfolio dashboard (used by Task Scheduler)
cd /d "%~dp0"
if not exist logs mkdir logs
echo ==== %date% %time% ==== >> "logs\auto_update.log"
python update_prices.py >> "logs\auto_update.log" 2>&1
