#!/usr/bin/env bash
set -uo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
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

if [[ ! -d runtime/oidc/node_modules ]] && command -v npm >/dev/null 2>&1; then
  npm ci --prefix runtime/oidc --ignore-scripts --no-audit --no-fund || exit $?
fi

"$NODE_BIN" "$ROOT/src/city-cut.mjs" "$@"
STATUS=$?
if [[ "$STATUS" -ne 0 && -t 0 ]]; then
  echo ""
  read -r -p "[OpenFilmCut] Exited with code $STATUS. Check the output above and press Enter to close..." _ || true
fi
exit "$STATUS"
