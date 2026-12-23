#!/usr/bin/env bash
# Store the user's ngrok Authtoken in macOS Login Keychain via private stdin pipe (`security -i`).
# Never passes the secret on argv, environment variables, or plaintext files.
set -euo pipefail

SERVICE="com.openfilm.ai-workbench.ngrok"
ACCOUNT="authtoken"
SETTINGS_DIR="$HOME/Library/Application Support/OpenFilmAIWorkbench"
MARKER_FILE="$SETTINGS_DIR/ngrok.keychain"

unset TOKEN
if [[ -x /usr/bin/osascript ]]; then
  TOKEN="$(/usr/bin/osascript -e '
    try
      return text returned of (display dialog "请接管并粘贴 ngrok Authtoken，凭据将保存到本机钥匙串。" default answer "" with title "OpenFilm AI 工作台 · 配置 ngrok" with hidden answer buttons {"取消", "加密保存"} default button "加密保存" cancel button "取消")
    on error number -128
      return ""
    end try
  ' 2>/dev/null)" || exit 1
elif [[ "${1:-}" != "--dialog-only" && -t 0 ]]; then
  printf "请输入你的 ngrok Authtoken（输入时不回显，回车确认，留空取消）: "
  IFS= read -r -s TOKEN || true
  printf "\n"
else
  exit 1
fi

TOKEN="${TOKEN#"${TOKEN%%[![:space:]]*}"}"
TOKEN="${TOKEN%"${TOKEN##*[![:space:]]}"}"

if [[ -z "$TOKEN" ]]; then
  echo "[!] 已取消配置 ngrok Authtoken。"
  exit 2
fi

if [[ ! "$TOKEN" =~ ^[A-Za-z0-9_-]{24,200}$ ]]; then
  echo "[x] Authtoken 格式无效（应为 24~200 位字母、数字、下划线或短横线），请核对后重试。" >&2
  exit 1
fi

mkdir -p -m 700 "$SETTINGS_DIR"
umask 077
MARKER_TEMP="$(mktemp "$SETTINGS_DIR/.ngrok.keychain.XXXXXX")"
trap 'rm -f "$MARKER_TEMP"' EXIT
printf 'keychain-v1\n' > "$MARKER_TEMP"

KEYCHAIN_ERROR="$(
  printf 'add-generic-password -U -a "%s" -s "%s" -w "%s"\n' "$ACCOUNT" "$SERVICE" "$TOKEN" \
    | /usr/bin/security -i 2>&1 >/dev/null
)" || exit 1
unset TOKEN
[[ -z "$KEYCHAIN_ERROR" ]] || exit 1
mv -f "$MARKER_TEMP" "$MARKER_FILE"
echo "      ngrok Authtoken 已加密保存至当前 macOS 登录钥匙串。"
