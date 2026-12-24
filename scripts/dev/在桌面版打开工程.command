#!/usr/bin/env bash
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

NODE_BIN=""
for NB in \
  "/Applications/OpenFilm.app/Contents/Resources/runtime/node/bin/node" \
  "/Applications/OpenFilm.app/Contents/Resources/runtime/node/node" \
  "$HOME/Applications/OpenFilm.app/Contents/Resources/runtime/node/bin/node" \
  "$HOME/Applications/OpenFilm.app/Contents/Resources/runtime/node/node"; do
  if [[ -x "$NB" ]]; then
    NODE_BIN="$NB"
    break
  fi
done
if [[ -z "$NODE_BIN" ]]; then
  NODE_BIN="node"
fi

"$NODE_BIN" "$ROOT/src/launcher.mjs" desktop "$@"
if [[ -t 0 ]]; then
  echo ""
  read -r -p "按回车键关闭此窗口..." _ || true
fi
