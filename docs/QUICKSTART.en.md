English | [简体中文](QUICKSTART.md)

# OpenFilmCut v0.4.0 · 3-Minute Quick Start

Connect **Gemini on the web (`@OpenFilmCut`)** directly to **OpenFilm Desktop (0.5.7 / 0.5.8)** for zero-copy in-place AI editing, visual previewing, and instant Desktop timeline push.

## 1. Prerequisites (2 items)

1. **OpenFilm Desktop `0.5.8` (or `0.5.7`)** installed and launched at least once (OpenFilmCut reuses its bundled Node.js and FFmpeg runtimes).
2. **A free [ngrok](https://dashboard.ngrok.com/signup) account** (for a stable HTTPS endpoint to Gemini).
   - Open **[Your Authtoken](https://dashboard.ngrok.com/get-started/your-authtoken)** when ready.
   - *Already have `ngrok.yml` locally?* OpenFilmCut detects it and offers **1-click import**.

*(Using Claude Code, Cursor, or Codex locally? Skip ngrok completely and mount stdio MCP directly: `node scripts/ofc.mjs mcp --project <your-project-dir>`.)*

## 2. Launch OpenFilmCut

- **Release ZIP (recommended)**: Extract completely (do not run from inside the ZIP preview), then double-click:
  - **Windows**: `OpenFilmCut.cmd`
  - **macOS**: `OpenFilmCut.command`
- **From source**:
  ```bash
  git clone https://github.com/27hp/openfilm-mcp-gemini.git
  cd openfilm-mcp-gemini
  npm run onboard
  ```

## 3. One-Time Setup for `@OpenFilmCut` (Valid for 30 Days)

1. **Select your OpenFilm project**
   - Click a local project card or paste its folder / `film.html` path. It opens **in place in under 0.3s** with zero file copying.
2. **Set up ngrok (first time only)**
   - Click **Download & verify official ngrok** if prompted.
   - Click **Import in 1 click** (if detected) or **Open secure entry dialog** to save your Authtoken encrypted in Windows DPAPI / macOS Keychain. Leave the custom domain field blank.
3. **Connect & warm up the free ngrok domain once**
   - Keep **Remember Gemini authorization (30 days)** checked and click **Connect now**.
   - Click the **public gateway root URL** link in the same browser signed into Gemini, click **Visit Site** once if ngrok shows its interstitial page, and close that tab.
4. **Link in Gemini (only needed once)**
   - Ensure Developer Mode is enabled at `https://gemini.google.com/devmode`.
   - Copy the **MCP Server URL** (`https://.../project/mcp`).
   - Open **Gemini Connectors** (`https://gemini.google.com/customize/connectors`) → `+ Custom`, paste the URL, and click **Next** (OAuth 2.1 DCR registers automatically).
   - On the wait page, click **Confirm project access in the local workbench**, click the confirmation button locally, and save the connector as **`OpenFilmCut`**.

## 4. Daily Editing Workflow

1. **Direct chat editing**: In Gemini, mention `@OpenFilmCut` and describe the edit you want. When Gemini asks to allow `submit_plan`, click **Always allow**. Validated edits write directly in place and refresh **OpenFilm Desktop** live.
   - **Visuals & beats**: Gemini can call `get_visual_preview` on demand via MCP, or you can click **Export keyframes & open folder** to drop HD timestamped PNGs + `.mp3` audio straight into chat.
2. **Seamless project switching**: Click **← Switch project** and pick another OpenFilm project—your 30-day authorization reconnects automatically. Just keep using `@OpenFilmCut` in Gemini!
3. **Undo & safety**: Every edit is protected by `rev` locking, atomic writes, and **OpenFilm Desktop's automatic Version History + `Ctrl+Z` / `Cmd+Z` undo**.

## 5. Quick Troubleshooting

- **Gemini shows `Account linking is required`?** Open your `https://<your-domain>.ngrok-free.dev/` root URL in the same browser signed into Gemini, click **Visit Site** once, then retry Connect.
- **`ERR_NGROK_108` / `ERR_NGROK_334`?** Free ngrok allows 1 online tunnel at a time. Close any standalone `ngrok` process and click **Reconnect**.
- **Does my media upload to the cloud?** Never automatically. MCP only shares sanitized relative paths and timeline structure; raw files stay local unless you explicitly attach exports or call `get_visual_preview`.
