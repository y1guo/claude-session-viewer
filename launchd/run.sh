#!/usr/bin/env bash
# run.sh — the LaunchAgent's entry point. Resolves `node` at every start instead
# of baking an absolute path into the plist, so an nvm upgrade that deletes the old
# Node version does not leave launchd pointing at a missing binary.
#
# launchd does not read shell rc files, so nvm is loaded here directly; sourcing
# nvm.sh activates its `default` alias. Without nvm, `node` comes from PATH
# (Homebrew, the official installer, ...), as set in the plist.

# No `set -u`: nvm.sh reads unset variables and would abort under it.
for nvm_sh in "${NVM_DIR:-$HOME/.nvm}/nvm.sh" /opt/homebrew/opt/nvm/nvm.sh /usr/local/opt/nvm/nvm.sh; do
  if [ -s "$nvm_sh" ]; then
    # shellcheck disable=SC1090
    . "$nvm_sh"
    break
  fi
done

if ! command -v node >/dev/null 2>&1; then
  echo "run.sh: 'node' not found (no nvm default and none on PATH=$PATH)" >&2
  exit 1
fi
# install.sh asks which node the agent will use, so it builds native modules with it.
if [ "${1:-}" = "--print-node" ]; then
  command -v node
  exit 0
fi

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
echo "run.sh: starting with $(command -v node) ($(node -v))"
exec node "$REPO_DIR/node_modules/.bin/tsx" "$REPO_DIR/src/server/main.ts"
