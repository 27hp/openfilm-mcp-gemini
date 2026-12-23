#!/usr/bin/env bash
# One-click local environment bootstrapper for OpenFilm AI Workbench (macOS Apple Silicon & Intel).
# Installs gitignored runtime dependencies inside tests/.tmp and configures macOS Keychain ngrok token.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "[x] 此脚本仅用于 macOS；Windows 请双击运行「首次配置运行环境.cmd」。" >&2
  exit 1
fi

echo "=========================================================="
echo "  OpenFilm AI 剪辑工作台 v0.3.2 · macOS 首次环境检测与配置"
echo "=========================================================="
echo ""

# 1. Locate OpenFilm.app (0.5.7 / 0.5.8) and Node runtime
OPENFILM_APP=""
if [[ -n "${OPENFILM_DIR:-}" && -d "$OPENFILM_DIR" ]]; then
  CANDIDATE_APP="$(cd "$OPENFILM_DIR/../../../../.." 2>/dev/null && pwd || true)"
  if [[ "$CANDIDATE_APP" == *.app && -d "$CANDIDATE_APP" ]]; then
    OPENFILM_APP="$CANDIDATE_APP"
  fi
fi
if [[ -z "$OPENFILM_APP" ]]; then
  for APP_CAND in "/Applications/OpenFilm.app" "$HOME/Applications/OpenFilm.app"; do
    if [[ -d "$APP_CAND" ]]; then
      OPENFILM_APP="$APP_CAND"
      break
    fi
  done
fi

NODE_BIN=""
if [[ -n "$OPENFILM_APP" ]]; then
  echo "[1/4] 已检测到 OpenFilm 桌面版: $OPENFILM_APP"
  for NB in \
    "$OPENFILM_APP/Contents/Resources/runtime/node/bin/node" \
    "$OPENFILM_APP/Contents/Resources/runtime/node/node"; do
    if [[ -x "$NB" ]]; then
      NODE_BIN="$NB"
      break
    fi
  done
else
  echo "[!] 未在 /Applications/OpenFilm.app 检测到 OpenFilm 桌面版。"
  echo "    请先安装 OpenFilm 0.5.7 或 0.5.8 (macOS 版) 后再运行剪辑工作台。"
fi

if [[ -z "$NODE_BIN" ]] && command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
fi

# Ensure Homebrew paths (/opt/homebrew/bin on Apple Silicon, /usr/local/bin on Intel) are on PATH when double-clicked from Finder
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if [[ -z "$NODE_BIN" ]] && command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
fi

# 2. Install oidc-provider@9.16.2 into tests/.tmp/oidc-runtime
OIDC_DIR="$ROOT/tests/.tmp/oidc-runtime"
OIDC_ENTRY="$OIDC_DIR/node_modules/oidc-provider/lib/index.js"
if [[ -f "$ROOT/runtime/oidc/node_modules/oidc-provider/lib/index.js" || -f "$OIDC_ENTRY" ]]; then
  echo "[2/4] OAuth 运行时依赖 (oidc-provider@9.16.2) 已就绪。"
else
  if ! command -v npm >/dev/null 2>&1; then
    echo "[x] 未找到 npm。请先安装 Node.js (https://nodejs.org 或 brew install node) 以完成首次 oidc-provider@9.16.2 依赖安装。" >&2
    exit 1
  fi
  echo "[2/4] 正在安装本机 OAuth 依赖 oidc-provider@9.16.2 ..."
  mkdir -p "$OIDC_DIR"
  npm install --prefix "$OIDC_DIR" --no-save --no-audit --no-fund oidc-provider@9.16.2
  if [[ ! -f "$OIDC_ENTRY" ]]; then
    echo "[x] oidc-provider@9.16.2 安装失败，请检查网络连接后重试。" >&2
    exit 1
  fi
  echo "      oidc-provider@9.16.2 安装完成。"
fi

# 3. Verify or download official signed macOS ngrok (arm64 / amd64)
NGROK_DIR="$ROOT/tests/.tmp/ngrok-runtime"
NGROK_BIN="$NGROK_DIR/ngrok"

verify_ngrok_codesign() {
  local bin="$1"
  [[ -f "$bin" ]] || return 1
  /usr/bin/codesign --verify --strict "$bin" >/dev/null 2>&1 || return 1
  local info
  info="$(/usr/bin/codesign -dv --verbose=2 "$bin" 2>&1 || true)"
  echo "$info" | grep -Eqi 'Authority=Developer ID Application:[[:space:]]*ngrok,?[[:space:]]*Inc\.?'
}

if verify_ngrok_codesign "$NGROK_BIN"; then
  chmod 755 "$NGROK_BIN"
  xattr -d com.apple.quarantine "$NGROK_BIN" 2>/dev/null || true
  echo "[3/4] 已校验官方 Apple Developer ID 签名版 ngrok。"
else
  mkdir -p "$NGROK_DIR"
  INSTALLED_NGROK=0
  # Reuse an existing official Homebrew/system ngrok binary if present and validly signed by ngrok, Inc.
  if command -v ngrok >/dev/null 2>&1; then
    SYS_NGROK="$(command -v ngrok)"
    if [[ -f "$SYS_NGROK" ]] && verify_ngrok_codesign "$SYS_NGROK"; then
      cp -f "$SYS_NGROK" "$NGROK_BIN"
      chmod 755 "$NGROK_BIN"
      xattr -d com.apple.quarantine "$NGROK_BIN" 2>/dev/null || true
      INSTALLED_NGROK=1
      echo "[3/4] 已复用本机官方签名版 ngrok ($SYS_NGROK)。"
    fi
  fi

  if [[ "$INSTALLED_NGROK" -eq 0 ]]; then
    MACHINE_ARCH="$(uname -m)"
    if [[ "$MACHINE_ARCH" == "arm64" ]]; then
      NGROK_ARCH="arm64"
    else
      NGROK_ARCH="amd64"
    fi
    echo "[3/4] 正在下载官方 macOS ($NGROK_ARCH) ngrok 稳定版并核对 Apple 数字签名 ..."
    TMP_ZIP="$NGROK_DIR/ngrok-download-$$.zip"
    TMP_EXT="$NGROK_DIR/ngrok-extract-$$"
    cleanup_tmp() {
      rm -f "$TMP_ZIP"
      rm -rf "$TMP_EXT"
    }
    trap cleanup_tmp EXIT
    if curl -fsSL "https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-darwin-${NGROK_ARCH}.zip" -o "$TMP_ZIP"; then
      mkdir -p "$TMP_EXT"
      unzip -q -o "$TMP_ZIP" -d "$TMP_EXT"
      if [[ -f "$TMP_EXT/ngrok" ]] && verify_ngrok_codesign "$TMP_EXT/ngrok"; then
        mv -f "$TMP_EXT/ngrok" "$NGROK_BIN"
        chmod 755 "$NGROK_BIN"
        xattr -d com.apple.quarantine "$NGROK_BIN" 2>/dev/null || true
        INSTALLED_NGROK=1
      fi
    fi
    cleanup_tmp
    trap - EXIT
    if [[ "$INSTALLED_NGROK" -eq 1 ]]; then
      VER="$("$NGROK_BIN" version 2>/dev/null | tr '\n' ' ' || echo 'ngrok v3')"
      echo "      $VER 下载并通过官方 Apple 数字签名校验。"
    else
      echo "[!] 自动下载未能通过官方签名校验。"
      echo "    请从 https://ngrok.com/download 下载官方 macOS ($NGROK_ARCH) ngrok v3，"
      echo "    解压后将含有效 ngrok, Inc. 签名的 ngrok 放入: $NGROK_BIN"
    fi
  fi
fi

# 4. Configure user-scoped macOS Keychain ngrok Authtoken if missing
SETTINGS_DIR="$HOME/Library/Application Support/OpenFilmAIWorkbench"
MARKER_FILE="$SETTINGS_DIR/ngrok.keychain"
if [[ "${1:-}" != "--reconfigure" && -f "$MARKER_FILE" ]] && /usr/bin/security find-generic-password -a "authtoken" -s "com.openfilm.ai-workbench.ngrok" >/dev/null 2>&1; then
  echo "[4/4] 已检测到当前 macOS 登录钥匙串加密保存的 ngrok Authtoken。"
else
  echo "[4/4] 即将弹出本机 ngrok Authtoken 钥匙串加密配置框..."
  bash "$SCRIPT_DIR/configure-ngrok-mac.sh" || {
    credential_exit=$?
    echo "[!] 尚未完成 ngrok Authtoken 配置。请在工作台重新打开本机安全输入框。" >&2
    exit "$credential_exit"
  }
fi

if [[ -n "$NODE_BIN" ]]; then
  echo ""
  echo "正在运行工作台自检 (doctor) ..."
  "$NODE_BIN" "$ROOT/src/launcher.mjs" doctor || true
fi

echo ""
echo "=========================================================="
echo "  配置完成！日常在 Mac 上请直接双击：用 Gemini 剪辑工程.command"
echo "=========================================================="
