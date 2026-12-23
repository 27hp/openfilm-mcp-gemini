#!/usr/bin/env bash
# Store the user's ngrok Authtoken in macOS Login Keychain via private stdin pipe (`security -i`).
# Never passes the secret on argv, environment variables, or plaintext files.
set -euo pipefail

SERVICE="com.openfilm.ai-workbench.ngrok"
ACCOUNT="authtoken"
SETTINGS_DIR="$HOME/Library/Application Support/OpenFilmAIWorkbench"
MARKER_FILE="$SETTINGS_DIR/ngrok.keychain"

TOKEN=""
if command -v osascript >/dev/null 2>&1; then
  TOKEN="$(osascript -e '
    try
      text returned of (display dialog "请输入你的 ngrok Authtoken（仅加密保存在当前 macOS 登录钥匙串，绝不写入项目目录）：" default answer "" with title "OpenFilm AI 工作台 · 配置 ngrok" with hidden answer buttons {"取消", "加密保存"} default button "加密保存")
    on error number -128
      return ""
    end try
  ' 2>/dev/null || true)"
fi

if [[ -z "${TOKEN// }" && -t 0 ]]; then
  printf "请输入你的 ngrok Authtoken（输入时不回显，回车确认，留空取消）: "
  IFS= read -r -s TOKEN || true
  printf "\n"
fi

TOKEN="${TOKEN#"${TOKEN%%[![:space:]]*}"}"
TOKEN="${TOKEN%"${TOKEN##*[![:space:]]}"}"

if [[ -z "$TOKEN" ]]; then
  echo "[!] 已取消配置 ngrok Authtoken。"
  exit 0
fi

if [[ ! "$TOKEN" =~ ^[A-Za-z0-9_-]{24,200}$ ]]; then
  echo "[x] Authtoken 格式无效（应为 24~200 位字母、数字、下划线或短横线），请核对后重试。" >&2
  exit 1
fi

printf 'add-generic-password -U -a "%s" -s "%s" -w "%s"\n' "$ACCOUNT" "$SERVICE" "$TOKEN" \
  | /usr/bin/security -i >/dev/null
unset TOKEN

mkdir -p -m 700 "$SETTINGS_DIR"
umask 077
printf 'keychain-v1\n' > "$MARKER_FILE"
echo "      ngrok Authtoken 已加密保存至当前 macOS 登录钥匙串。"
