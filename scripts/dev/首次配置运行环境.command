#!/usr/bin/env bash
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

bash "$ROOT/scripts/setup-env.sh" "$@"
STATUS=$?
echo ""
if [[ -t 0 ]]; then
  read -r -p "按回车键关闭此窗口..." _ || true
fi
exit "$STATUS"
