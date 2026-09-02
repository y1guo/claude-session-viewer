#!/usr/bin/env bash
# uninstall.sh — unload and remove the claude-session-viewer LaunchAgent.
#
# Stops the running server (launchctl bootout) and deletes the installed plist.
# Logs under ~/Library/Logs/claude-session-viewer/ and the index database under
# ~/.local/state/claude-session-viewer/ are left in place.
#
# Usage: ./uninstall.sh

set -u

LABEL="com.y1guo.claude-session-viewer"
PLIST_DEST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

if launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null; then
  echo "Unloaded $LABEL"
else
  echo "$LABEL was not loaded (nothing to unload)"
fi

if [ -e "$PLIST_DEST" ]; then
  rm -f "$PLIST_DEST"
  echo "Removed $PLIST_DEST"
else
  echo "No plist at $PLIST_DEST"
fi

echo "Done. Logs remain under ~/Library/Logs/claude-session-viewer/."
echo "The index database remains at ~/.local/state/claude-session-viewer/index.db."
