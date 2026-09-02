#!/usr/bin/env bash
# install.sh — install or refresh the claude-session-viewer LaunchAgent.
#
# Generates ~/Library/LaunchAgents/com.y1guo.claude-session-viewer.plist with
# absolute, machine-specific paths resolved at install time (node/tsx live under
# nvm and change on Node upgrades, so the plist is never committed). It installs
# deps, builds the UI, creates the log dir, lints the plist, then (re)loads the
# agent via launchctl.
#
# Re-run this after every `git pull` — it rebuilds the UI and restarts the agent.
#
# Usage:
#   ./install.sh            install/refresh deps + UI + plist and (re)load
#   ./install.sh --dry-run  generate + lint + print the plist; change nothing
#   ./install.sh -h|--help  show this help

set -u

LABEL="com.y1guo.claude-session-viewer"

usage() {
  echo "usage: $0 [--dry-run]"
  echo "  (no args)  install/refresh and load the LaunchAgent"
  echo "  --dry-run  generate + lint + print the plist; install nothing"
}

DRY_RUN=0
case "${1:-}" in
  "")        ;;
  --dry-run) DRY_RUN=1 ;;
  -h|--help) usage; exit 0 ;;
  *)         echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
esac

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
SERVER_TS="$REPO_DIR/src/server/main.ts"
TSX_BIN="$REPO_DIR/node_modules/.bin/tsx"

# Resolve the toolchain in the user's interactive shell, where nvm's node is on
# PATH. launchd's environment does NOT have this, so bake the paths into the plist.
NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ]; then
  echo "ERROR: 'node' not found on PATH — activate nvm / install Node first." >&2
  exit 1
fi
NODE_DIR="$(dirname "$NODE_BIN")"

LOG_DIR="$HOME/Library/Logs/claude-session-viewer"
STDOUT_LOG="$LOG_DIR/launchd.out.log"
STDERR_LOG="$LOG_DIR/launchd.err.log"
LAUNCH_AGENTS_DIR="$HOME/Library/LaunchAgents"
PLIST_DEST="$LAUNCH_AGENTS_DIR/$LABEL.plist"

# PATH baked into the plist. Homebrew is included so an optional enricher command
# (see config.example.json) is findable; without it the enricher silently no-ops.
PLIST_PATH_VALUE="$NODE_DIR:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"

# 1. Dependencies + UI build. npm ci honors the committed lockfile.
if [ "$DRY_RUN" -eq 0 ]; then
  echo "Installing dependencies (npm ci) in $REPO_DIR …"
  ( cd "$REPO_DIR" && npm ci ) || { echo "ERROR: npm ci failed" >&2; exit 1; }
  echo "Building the UI …"
  ( cd "$REPO_DIR" && npm run build ) || { echo "ERROR: npm run build failed" >&2; exit 1; }
fi
if [ "$DRY_RUN" -eq 0 ] && [ ! -e "$TSX_BIN" ]; then
  echo "ERROR: $TSX_BIN missing after install" >&2; exit 1
fi
if [ "$DRY_RUN" -eq 0 ] && [ ! -e "$REPO_DIR/dist/web/index.html" ]; then
  echo "ERROR: $REPO_DIR/dist/web/index.html missing after build" >&2; exit 1
fi

# 2. Log directory.
mkdir -p "$LOG_DIR" || { echo "ERROR: cannot create $LOG_DIR" >&2; exit 1; }

# 3. Generate the plist into a temp file.
PLIST_TMP="$(mktemp -t "$LABEL.XXXXXX")"
cat > "$PLIST_TMP" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>$LABEL</string>
    <key>ProgramArguments</key>
    <array>
        <string>$NODE_BIN</string>
        <string>$TSX_BIN</string>
        <string>$SERVER_TS</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>ThrottleInterval</key>
    <integer>30</integer>
    <key>WorkingDirectory</key>
    <string>$REPO_DIR</string>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>$PLIST_PATH_VALUE</string>
        <key>HOME</key>
        <string>$HOME</string>
    </dict>
    <key>StandardOutPath</key>
    <string>$STDOUT_LOG</string>
    <key>StandardErrorPath</key>
    <string>$STDERR_LOG</string>
</dict>
</plist>
PLIST

# 4. Validate the generated plist.
if ! plutil -lint "$PLIST_TMP" >/dev/null; then
  echo "ERROR: generated plist failed plutil -lint:" >&2
  cat "$PLIST_TMP" >&2
  rm -f "$PLIST_TMP"
  exit 1
fi

if [ "$DRY_RUN" -eq 1 ]; then
  echo "--- generated plist (dry run — not installed) ---"
  cat "$PLIST_TMP"
  rm -f "$PLIST_TMP"
  exit 0
fi

# 5. Install and (re)load.
mkdir -p "$LAUNCH_AGENTS_DIR"
mv "$PLIST_TMP" "$PLIST_DEST"
echo "Installed $PLIST_DEST"

DOMAIN="gui/$(id -u)"
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
if launchctl bootstrap "$DOMAIN" "$PLIST_DEST"; then
  launchctl enable "$DOMAIN/$LABEL" 2>/dev/null || true
  echo "Loaded $LABEL into $DOMAIN"
else
  echo "ERROR: 'launchctl bootstrap $DOMAIN $PLIST_DEST' failed" >&2
  exit 1
fi

PORT="$(node -e 'try{const c=require(process.env.HOME+"/.config/claude-session-viewer/config.json");process.stdout.write(String(c.port||7788))}catch{process.stdout.write("7788")}' 2>/dev/null || echo 7788)"

echo
echo "Viewer installed: http://127.0.0.1:$PORT"
echo "Logs: $STDOUT_LOG"
echo "The first index of a large history takes ~35s; the page is served immediately after."
echo
echo "launchd does not rotate the backstop logs. To cap them (sudo):"
echo "  sudo cp \"$SCRIPT_DIR/$LABEL.newsyslog.conf\" /etc/newsyslog.d/$LABEL.conf"
