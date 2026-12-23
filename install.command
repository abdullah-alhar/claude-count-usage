#!/bin/bash

# =============================================================
#  Claude Count Usage — Mac Desktop Installer
#  Created by Abdullah Alhar
#
#  HOW TO USE:
#    Double-click this file in Finder.
#    Downloads the extension from GitHub automatically
#    and directly patches official Claude Desktop.
# =============================================================

set -e

GITHUB_ZIP="https://github.com/abdullah-alhar/claude-count-usage/releases/download/v0.0.0/ccu-installer.zip"
EXPECTED_SHA256="UNPINNED"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; BOLD='\033[1m'; NC='\033[0m'
log()  { echo -e "${GREEN}✅  $1${NC}"; }
warn() { echo -e "${YELLOW}⚠️   $1${NC}"; }
info() { echo -e "${BLUE}ℹ️   $1${NC}"; }
pause() {
  if [ -t 0 ] && [ -t 1 ]; then
    echo "Press Enter to close this window."
    read -r || true
  fi
}
fail() { echo -e "${RED}❌  $1${NC}"; pause; exit 1; }

# scripts/build-package.js pins the release version and hash. The repository copy has neither,
# so it uses the files in its own folder.
LOCAL_SOURCE=""
if [ "$EXPECTED_SHA256" = "UNPINNED" ]; then
  LOCAL_SOURCE="$(cd "$(dirname "$0")" && pwd)"
  if [ ! -f "$LOCAL_SOURCE/scripts/build-package.js" ]; then
    fail "This script needs the rest of the project folder. Download the installer from https://github.com/abdullah-alhar/claude-count-usage/releases/latest"
  fi
fi

if [ -t 1 ] && [ -n "${TERM:-}" ]; then clear || true; fi
echo ""
echo -e "${BOLD}================================================${NC}"
echo -e "${BOLD}   Claude Count Usage — Desktop Installer      ${NC}"
echo -e "${BOLD}   by Abdullah Alhar                           ${NC}"
echo -e "${BOLD}================================================${NC}"
echo ""

# ── 1. Check Node.js ──────────────────────────────────────────

info "Checking Node.js..."
if ! command -v node >/dev/null 2>&1; then
  # Check standard Mac paths
  if [ -x "/usr/local/bin/node" ]; then
    export PATH="/usr/local/bin:$PATH"
  elif [ -x "/opt/homebrew/bin/node" ]; then
    export PATH="/opt/homebrew/bin:$PATH"
  elif [ -d "$HOME/.nvm/versions/node" ]; then
    NVM_NODE="$(ls -d "$HOME/.nvm/versions/node"/*/bin 2>/dev/null | tail -n 1)"
    if [ -n "$NVM_NODE" ] && [ -x "$NVM_NODE/node" ]; then
      export PATH="$NVM_NODE:$PATH"
    fi
  fi
fi

if ! command -v node >/dev/null 2>&1; then
  fail "Node.js is not installed.\nPlease install Node.js from https://nodejs.org and run this installer again."
fi
log "Node.js $(node -v) found"

# ── 2. Download Extension Files ────────────────────────────────

if [ -n "$LOCAL_SOURCE" ]; then info "Using the files in $LOCAL_SOURCE"; else info "Fetching extension files from GitHub..."; fi
TMP_DOWNLOAD="$(mktemp -d "${TMPDIR:-/tmp}/ccu-dl.XXXXXX")" || fail "Could not create a temporary download folder."
trap 'rm -rf -- "$TMP_DOWNLOAD"' EXIT
ZIP_PATH="$TMP_DOWNLOAD/repo.zip"

if [ -n "$LOCAL_SOURCE" ]; then
  node "$LOCAL_SOURCE/scripts/build-package.js" >/dev/null || fail "Could not package the files in $LOCAL_SOURCE."
  cp "$LOCAL_SOURCE/dist/ccu-installer.zip" "$ZIP_PATH"
else
  curl --proto "=https" --proto-redir "=https" -fsSL "$GITHUB_ZIP" -o "$ZIP_PATH" || fail "Failed to download extension files from GitHub ($GITHUB_ZIP)."
  actual_hash=$(shasum -a 256 < "$ZIP_PATH") || fail "Could not compute installer SHA-256."
  if [ "${actual_hash%% *}" != "$EXPECTED_SHA256" ]; then
    rm -f -- "$ZIP_PATH"
    fail "Installer SHA-256 mismatch. Download discarded."
  fi
fi
unzip -q "$ZIP_PATH" -d "$TMP_DOWNLOAD" || fail "Failed to unpack extension archive."

EXT_DIR="$TMP_DOWNLOAD/payload"
if [ ! -f "$EXT_DIR/manifest_electron.json" ] || [ ! -f "$EXT_DIR/desktop-injector.js" ] || [ ! -f "$EXT_DIR/wrapper-runtime.js" ] || [ ! -f "$EXT_DIR/ccu-update.js" ]; then
  fail "Archive did not contain expected extension files."
fi
log "Extension files ready"

# ── 3. Build dataclasses and configure manifest ───────────────

info "Configuring extension files..."
if [ -f "$EXT_DIR/manifest_electron.json" ]; then
  cp "$EXT_DIR/manifest_electron.json" "$EXT_DIR/manifest.json"
fi

if [ -f "$EXT_DIR/scripts/build-dataclasses.js" ]; then
  node "$EXT_DIR/scripts/build-dataclasses.js" >/dev/null 2>&1 || true
fi
log "Extension ready"

# ── 4. Close Claude & Run Injector ───────────────────────────

info "Installing into Claude Desktop..."
# Tee the injector output to a log so a failure can be reported from it, while leaving the
# node error (including any crash-evidence path) on screen.
node "$EXT_DIR/desktop-injector.js" install "$EXT_DIR" 2>&1 | tee "$HOME/ccu-install.log"
INSTALL_STATUS=${PIPESTATUS[0]}

if [ "$INSTALL_STATUS" -ne 0 ]; then
  # No clear here: the node error (including any crash-evidence path) must stay on screen.
  echo ""
  if grep -qi "to your previous Claude.app" "$HOME/ccu-install.log" 2>/dev/null; then
    warn "Your previous Claude.app was restored"
  fi
  echo -e "${RED}${BOLD}Installation failed.${NC}"
  echo "  The error above was left on screen, including the crash-evidence path if one was written."
  echo "  Full log: $HOME/ccu-install.log"
  pause
  exit 1
fi

# ── 5. Restart Claude Desktop ─────────────────────────────────

info "Restarting Claude Desktop..."
pkill -x "Claude" 2>/dev/null || true
sleep 1

CLAUDE_APP="/Applications/Claude.app"
if [ ! -d "$CLAUDE_APP" ] && [ -d "$HOME/Applications/Claude.app" ]; then
  CLAUDE_APP="$HOME/Applications/Claude.app"
fi

if [ -d "$CLAUDE_APP" ]; then
  echo ""
  echo -e "${BOLD}One-time step:${NC} when Claude starts, macOS may ask to let Claude use"
  echo "  \"Claude Safe Storage\" in your keychain. Enter your Mac password and click"
  echo -e "  ${BOLD}Always Allow${NC}. Until it is answered Claude stays on a black screen, and the"
  echo "  prompt can open behind Claude's window. Future updates will not ask again."
  echo ""
  open -a "$CLAUDE_APP"
  log "Claude Desktop launched"
else
  warn "Claude installed. Please open Claude from Applications."
fi

# ── 6. Done ───────────────────────────────────────────────────

echo ""
echo -e "${BOLD}================================================${NC}"
echo -e "${GREEN}${BOLD}   Installation complete!                  ${NC}"
echo -e "${BOLD}================================================${NC}"
echo ""
echo "What to look for in Claude Desktop:"
echo "  • Left sidebar  → 'Usage' with Session (5h) + Weekly bars"
echo "  • In any chat   → Token / Cost / Cache stats below heading"
echo ""
echo "To uninstall: double-click  uninstall.command"
echo ""
pause
