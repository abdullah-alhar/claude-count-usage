@echo off
setlocal enabledelayedexpansion
title Claude Count Usage Uninstaller

:: =============================================================
::  Claude Count Usage - Windows Desktop UNINSTALLER
::  Created by Abdullah Alhar
::
::  Removes the tracker and puts a verified official Claude Desktop in
::  place of the patched app. Chats, settings and login data are kept.
::
::  Uses desktop-injector.js's locateClaude() - the SAME lookup the
::  installer already relies on - so it finds Claude wherever it
::  actually lives (portable copy, Programs, AppData, MSIX, etc.)
::  instead of guessing a single fixed path.
::
:: =============================================================

set "SCRIPT_DIR=%~dp0"
if "%SCRIPT_DIR:~-1%"=="\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"
set "GITHUB_ZIP=https://github.com/abdullah-alhar/claude-count-usage/releases/download/v0.0.0/ccu-installer.zip"
set "EXPECTED_SHA256=UNPINNED"

:: The repository copy is a template; scripts/build-package.js pins the release version and hash.
if "%EXPECTED_SHA256%"=="UNPINNED" (
    echo [ERROR] This is the source copy of the script.
    echo         Download it from https://github.com/abdullah-alhar/claude-count-usage/releases/latest
    pause
    exit /b 1
)
set "IS_TEMP_SOURCE=0"
set "EXT_DIR=%SCRIPT_DIR%"

cls
echo.
echo ================================================
echo    Claude Count Usage - Uninstaller
echo    by Abdullah Alhar
echo ================================================
echo.

:: ── Find Node ────────────────────────────────────────────────
where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js is required to locate Claude Desktop.
    echo         Install it from https://nodejs.org and run this again.
    pause
    exit /b 1
)

:: ── Get desktop-injector.js (always fetch the latest from GitHub) ──
echo [Info] Fetching latest uninstaller files from GitHub...
set "TMP_DIR=%TEMP%\ccu-uninstall-%RANDOM%"
set "IS_TEMP_SOURCE=1"
mkdir "!TMP_DIR!" >nul 2>&1
set "ZIP_PATH=!TMP_DIR!\repo.zip"

powershell -NoProfile -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; (New-Object System.Net.WebClient).DownloadFile($env:GITHUB_ZIP, $env:ZIP_PATH)"
if errorlevel 1 (
    echo [ERROR] Failed to download uninstaller files from GitHub.
    pause
    exit /b 1
)
powershell -NoProfile -Command "$ErrorActionPreference='Stop'; if ((Get-FileHash -LiteralPath $env:ZIP_PATH -Algorithm SHA256).Hash -ne $env:EXPECTED_SHA256) { exit 1 }"
if errorlevel 1 (
    del /f /q "%ZIP_PATH%"
    echo [ERROR] Installer SHA-256 verification failed. Download discarded.
    exit /b 1
)
powershell -NoProfile -Command "Expand-Archive -LiteralPath $env:ZIP_PATH -DestinationPath $env:TMP_DIR -ErrorAction Stop"
if errorlevel 1 exit /b 1
set "EXT_DIR=!TMP_DIR!\payload"
if not exist "!EXT_DIR!\desktop-injector.js" (
    echo [ERROR] Downloaded archive did not contain desktop-injector.js.
    pause
    exit /b 1
)

node "%EXT_DIR%\desktop-injector.js" delete
set "RESULT=%ERRORLEVEL%"
rmdir /s /q "%TMP_DIR%"
pause
exit /b %RESULT%
