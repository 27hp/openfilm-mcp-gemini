#!/usr/bin/env bash
# Store the user's ngrok Authtoken in macOS Login Keychain via private stdin pipe (`security -i`).
# Never passes the secret on argv, environment variables, or plaintext files.
set -euo pipefail

SERVICE="com.openfilm.ai-workbench.ngrok"
ACCOUNT="authtoken"
SETTINGS_DIR="$HOME/Library/Application Support/OpenFilmAIWorkbench"
MARKER_FILE="$SETTINGS_DIR/ngrok.keychain"

case "${OPENFILM_LOCALE:-en}" in
  zh|zh-*|zh_*)
    title='OpenFilm · ngrok 凭据'
    prompt='请接管并粘贴 ngrok Authtoken，凭据将保存到本机钥匙串。'
    cancel='取消'
    save='加密保存'
    terminal_prompt='请输入你的 ngrok Authtoken（输入时不回显，回车确认，留空取消）: '
    cancelled='[!] 已取消配置 ngrok Authtoken。'
    invalid='[x] Authtoken 格式无效（应为 24~200 位字母、数字、下划线或短横线），请核对后重试。'
    saved='ngrok Authtoken 已加密保存至当前 macOS 登录钥匙串。'
    ;;
  *)
    title='OpenFilm · ngrok credentials'
    prompt='Paste the ngrok Authtoken to save it in your local Keychain.'
    cancel='Cancel'
    save='Save securely'
    terminal_prompt='Enter your ngrok Authtoken (input is hidden; press Enter to confirm or leave blank to cancel): '
    cancelled='[!] ngrok setup cancelled.'
    invalid='[x] The Authtoken format is invalid. Enter 24–200 letters, digits, underscores, or hyphens.'
    saved='The ngrok Authtoken was saved in the macOS login Keychain.'
    ;;
esac

unset TOKEN
if [[ -x /usr/bin/osascript ]]; then
  TOKEN="$(/usr/bin/osascript -e '
    on run argv
      set {dialogTitle, dialogPrompt, cancelLabel, saveLabel} to argv
      try
        return text returned of (display dialog dialogPrompt default answer "" with title dialogTitle with hidden answer buttons {cancelLabel, saveLabel} default button saveLabel cancel button cancelLabel)
      on error number -128
        return ""
      end try
    end run
  ' "$title" "$prompt" "$cancel" "$save" 2>/dev/null)" || exit 1
elif [[ "${1:-}" != "--dialog-only" && -t 0 ]]; then
  printf '%s' "$terminal_prompt"
  IFS= read -r -s TOKEN || true
  printf "\n"
else
  exit 1
fi

TOKEN="${TOKEN#"${TOKEN%%[![:space:]]*}"}"
TOKEN="${TOKEN%"${TOKEN##*[![:space:]]}"}"

if [[ -z "$TOKEN" ]]; then
  printf '%s\n' "$cancelled"
  exit 2
fi

if [[ ! "$TOKEN" =~ ^[A-Za-z0-9_-]{24,200}$ ]]; then
  printf '%s\n' "$invalid" >&2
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
printf '%s\n' "$saved"
