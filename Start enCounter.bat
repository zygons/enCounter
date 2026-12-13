@echo off
REM Copyright (C) 2026 Zygons
REM SPDX-License-Identifier: MIT
REM This file is part of enCounter. See LICENSE for the full license terms.

setlocal EnableDelayedExpansion
cd /d "%~dp0"

set "ENCOUNTER_PORT=5500"
set "APP_URL=http://127.0.0.1:5500/programs/app/index.html"

set "VERSION=Development"
for /f "tokens=2" %%V in ('findstr /B /C:"Version:" "docs\VERSION.txt" 2^>nul') do set "VERSION=%%V"
title enCounter !VERSION!

if not exist "programs\launcher.py" (
    echo.
    echo ERROR: programs\launcher.py could not be found.
    echo Make sure this BAT file is in the main enCounter folder.
    echo.
    pause
    exit /b 1
)

if not exist "programs\startup_guard.ps1" (
    echo.
    echo ERROR: programs\startup_guard.ps1 could not be found.
    echo Restore the startup guard from the current enCounter source.
    echo.
    pause
    exit /b 1
)

REM ============================================================
REM Check the application, server protocol and installation identity.
REM Never stop another running process automatically.
REM ============================================================

powershell -NoProfile -ExecutionPolicy Bypass -File "programs\startup_guard.ps1" -Port 5500
set "PREFLIGHT=!ERRORLEVEL!"

if "!PREFLIGHT!"=="10" (
    start "" "%APP_URL%"
    exit /b 0
)

if not "!PREFLIGHT!"=="0" (
    echo.
    echo ============================================================
    echo enCounter could not claim port 5500.
    echo ============================================================
    echo.
    echo Finish any saves and close the running application safely.
    echo No existing process was stopped automatically.
    echo.
    pause
    exit /b 1
)

REM ============================================================
REM Launch the current source launcher.
REM ============================================================

set "LAUNCHED=0"

where pyw >nul 2>nul
if not errorlevel 1 (
    start "" pyw "programs\launcher.py"
    set "LAUNCHED=1"
    goto :verify
)

where pythonw >nul 2>nul
if not errorlevel 1 (
    start "" pythonw "programs\launcher.py"
    set "LAUNCHED=1"
    goto :verify
)

where py >nul 2>nul
if not errorlevel 1 (
    for /f "usebackq delims=" %%P in (`py -c "import sys; print(sys.executable)"`) do set "PYEXE=%%P"
    if defined PYEXE (
        for %%I in ("!PYEXE!") do set "PYDIR=%%~dpI"
        if exist "!PYDIR!pythonw.exe" (
            start "" "!PYDIR!pythonw.exe" "programs\launcher.py"
            set "LAUNCHED=1"
            goto :verify
        )
    )
)

echo.
echo enCounter could not locate a windowless Python executable.
echo Python is required for this development build.
echo The packaged enCounter EXE includes the Python runtime automatically.
echo.
pause
exit /b 1

:verify
powershell -NoProfile -ExecutionPolicy Bypass -File "programs\startup_guard.ps1" -Port 5500 -Verify
set "VERIFY=!ERRORLEVEL!"

if "!VERIFY!"=="0" exit /b 0

echo.
echo ============================================================
echo The expected enCounter server did not become ready.
echo ============================================================
echo.
echo Check data\enCounter-startup-error.log if it was created.
echo Finish saves and close any incompatible running server before retrying.
echo.
pause
exit /b 1
