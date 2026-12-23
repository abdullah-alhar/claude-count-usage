#!/bin/bash

# =============================================================
#  Claude Count Usage — Mac Desktop UNINSTALLER
#  Created by Abdullah Alhar
#
#  Removes the tracker and puts a verified official Claude Desktop in
#  place of the patched app. Chats, settings and login data are kept.
#
#  Uses desktop-injector.js's locateClaude() — the SAME lookup the
#  installer already relies on — so it finds Claude wherever it
#  actually lives instead of guessing a fixed path.
#
# =============================================================

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
GITHUB_ZIP="https://github.com/abdullah-alhar/claude-count-usage/releases/download/v0.0.0/ccu-installer.zip"
EXPECTED_SHA256="UNPINNED"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; BOLD='\033[1m'; NC='\033[0m'
log()  { echo -e "${GREEN}✅  $1${NC}"; }
warn() { echo -e "${YELLOW}⚠️   $1${NC}"; }
info() { echo -e "${BLUE}ℹ️   $1${NC}"; }
fail() { echo -e "${RED}❌  $1${NC}"; echo ""; echo "Press Enter to close."; read; exit 1; }

# scripts/build-package.js pins the release version and hash. The repository copy has neither,
# so it uses the files in its own folder.
LOCAL_SOURCE=""
if [ "$EXPECTED_SHA256" = "UNPINNED" ]; then
  LOCAL_SOURCE="$(cd "$(dirname "$0")" && pwd)"
  if [ ! -f "$LOCAL_SOURCE/scripts/build-package.js" ]; then
    fail "This script needs the rest of the project folder. Download the installer from https://github.com/abdullah-alhar/claude-count-usage/releases/latest"
  fi
fi

IS_TEMP_SOURCE=0
TMP_DOWNLOAD=""
cleanup_temp() {
  if [ "$IS_TEMP_SOURCE" -eq 1 ] && [ -n "$TMP_DOWNLOAD" ] && [ -d "$TMP_DOWNLOAD" ]; then
    rm -rf "$TMP_DOWNLOAD"
  fi
}

clear
echo ""
echo -e "${BOLD}================================================${NC}"
echo -e "${BOLD}  Claude Count Usage — Uninstaller             ${NC}"
echo -e "${BOLD}  by Abdullah Alhar                            ${NC}"
echo -e "${BOLD}================================================${NC}"
echo ""

# ── Find Node ──────────────────────────────────────────────
if ! command -v node >/dev/null 2>&1; then
  if [ -x "/usr/local/bin/node" ]; then export PATH="/usr/local/bin:$PATH";
  elif [ -x "/opt/homebrew/bin/node" ]; then export PATH="/opt/homebrew/bin:$PATH";
  fi
fi
if ! command -v node >/dev/null 2>&1; then
  fail "Node.js is required to locate Claude Desktop.\nInstall it from https://nodejs.org and run this again."
fi

# ── Get desktop-injector.js ────────────────────────────────
if [ -n "$LOCAL_SOURCE" ]; then info "Using the files in $LOCAL_SOURCE"; else info "Fetching latest uninstaller files from GitHub..."; fi
TMP_DOWNLOAD="$(mktemp -d /tmp/ccu-uninstall-XXXXXX)"
IS_TEMP_SOURCE=1
ZIP_PATH="$TMP_DOWNLOAD/repo.zip"
if [ -n "$LOCAL_SOURCE" ]; then
  node "$LOCAL_SOURCE/scripts/build-package.js" >/dev/null || fail "Could not package the files in $LOCAL_SOURCE."
  cp "$LOCAL_SOURCE/dist/ccu-installer.zip" "$ZIP_PATH"
else
  curl --proto "=https" --proto-redir "=https" -fsSL "$GITHUB_ZIP" -o "$ZIP_PATH" || fail "Failed to download uninstaller files from GitHub."
  actual_hash=$(shasum -a 256 < "$ZIP_PATH") || fail "Could not compute installer SHA-256."
  if [ "${actual_hash%% *}" != "$EXPECTED_SHA256" ]; then
    rm -f -- "$ZIP_PATH"
    fail "Installer SHA-256 mismatch. Download discarded."
  fi
fi
unzip -q "$ZIP_PATH" -d "$TMP_DOWNLOAD" || fail "Failed to unpack archive."
EXT_DIR="$TMP_DOWNLOAD/payload"
[ -f "$EXT_DIR/desktop-injector.js" ] || fail "Archive did not contain desktop-injector.js."

node "$EXT_DIR/desktop-injector.js" delete
