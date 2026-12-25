#!/usr/bin/env bash
# run.sh — the LaunchAgent's entry point. Resolves `node` at every start instead
# of baking an absolute path into the plist, so an nvm upgrade that deletes the old
# Node version does not leave launchd pointing at a missing binary.
#
# launchd does not read shell rc files, so nvm is loaded here directly, and the version
# in .nvmrc is used whatever nvm's `default` alias is. Without nvm, `node` comes from
# PATH (Homebrew, the official installer, ...), as set in the plist. An older Node is
# refused: the SQLite module can crash on it without a message.

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_WANTED="$(cat "$REPO_DIR/.nvmrc")"

# No `set -u`: nvm.sh reads unset variables and would abort under it.
for nvm_sh in "${NVM_DIR:-$HOME/.nvm}/nvm.sh" /opt/homebrew/opt/nvm/nvm.sh /usr/local/opt/nvm/nvm.sh; do
  if [ -s "$nvm_sh" ]; then
    # shellcheck disable=SC1090
    . "$nvm_sh"
    nvm use --silent "$NODE_WANTED" >/dev/null
    break
  fi
done

if ! command -v node >/dev/null 2>&1; then
  echo "run.sh: 'node' not found (none from nvm and none on PATH=$PATH)" >&2
  exit 1
fi
if [ "$(node -p 'process.versions.node.split(".")[0]')" -lt "${NODE_WANTED%%.*}" ]; then
  echo "run.sh: needs Node $NODE_WANTED or later, but found $(command -v node) ($(node -v)). With nvm, run: nvm install $NODE_WANTED" >&2
  exit 1
fi
# install.sh asks which node the agent will use, so it builds native modules with it.
if [ "${1:-}" = "--print-node" ]; then
  command -v node
  exit 0
fi

echo "run.sh: starting with $(command -v node) ($(node -v))"
exec node "$REPO_DIR/node_modules/.bin/tsx" "$REPO_DIR/src/server/main.ts"
