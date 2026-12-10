@echo off
setlocal
rem Double-click launcher for the Polygon documentation CSV editor.
rem Starts the local server; the browser opens automatically.
cd /d "%~dp0"
title Polygon CSV Editor server

if not exist "csv-server.py" (
    echo csv-server.py was not found next to this file.
    echo Keep this .bat inside the documentation folder.
    pause
    exit /b 1
)

where python >nul 2>nul
if %errorlevel%==0 (
    python csv-server.py
    goto :eof
)

where py >nul 2>nul
if %errorlevel%==0 (
    py -3 csv-server.py
    goto :eof
)

echo Python 3 was not found on this computer.
echo Install it from https://www.python.org/downloads/
echo ^(tick "Add python.exe to PATH" during install^),
echo then double-click this file again.
pause