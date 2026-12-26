English | [简体中文](QUICKSTART.md) · [Back to README](../README.md)

# OpenFilmCut v0.4.0 · 4-Step Illustrated Quick Start

Welcome to **OpenFilmCut (`@OpenFilmCut`)**! Built around a **centered single-column 3-step workbench**, OpenFilmCut connects **Gemini on the web** directly to **OpenFilm Desktop (0.5.7 / 0.5.8)** **in place with zero file copying** (`<0.3s` instant project open). Link the connector once, let Gemini inspect your shots and musical beats, and push validated timeline edits straight to OpenFilm Desktop live.

> 💡 **Built-in Visual Guides in the Workbench**: Every step card in the local workbench also embeds its matching illustrated walkthrough at the bottom (collapsed by default—click anytime to view full-size screenshots while you edit).

---

## Before You Start & Launch

- **Prerequisite**: Install and open **OpenFilm Desktop `0.5.8` (or `0.5.7`)** at least once—OpenFilmCut automatically reuses its bundled Node.js and FFmpeg runtimes with zero extra dependencies.
- **Option A · Release ZIP (Recommended for Creators)**: **Extract** `openfilm-ai-workbench-0.4.0.zip` completely to a local folder (do not run from inside a ZIP preview window), then double-click the launcher:
  - **Windows**: Double-click **`OpenFilmCut.cmd`**
  - **macOS**: Double-click **`OpenFilmCut.command`**
- **Option B · From Source (Developers / AI Agents)**:
  ```bash
  git clone https://github.com/27hp/openfilm-mcp-gemini.git
  cd openfilm-mcp-gemini
  npm run onboard
  ```
  *(Environment self-check only without launching UI: `npm run onboard -- --check-only`. Neither onboarding nor AI assistants will ever ask for passwords or tokens in chat.)*
  > **Windows PowerShell Execution Policy Note**: If PowerShell blocks `npm.ps1` with `PSSecurityException`, run **`npm.cmd run onboard`**, **`node scripts/onboard.mjs`**, or simply double-click **`OpenFilmCut.cmd`**.

*(Note: Using **Claude Code, Cursor, or Codex** locally? You don't need ngrok at all—mount the tunnel-free stdio MCP server directly via `node scripts/ofc.mjs mcp --project <your-project-dir>`.)*

---

## Step 1 · Local Environment & ngrok Tunnel (One-Time Setup)

Web Gemini requires a stable HTTPS endpoint to reach your local workbench. Setting up a free [ngrok](https://dashboard.ngrok.com/signup) tunnel takes under a minute on your first run:

1. **1-Click Environment Check & Tunnel Install**: Launch OpenFilmCut and click any local OpenFilm project card (`<0.3s` zero-copy open). If official ngrok isn't installed yet, click **Install tunnel** in Step 1 (automatically downloads and verifies official signatures & SHA-256). If you already have a local `ngrok.yml`, click **Import in 1 click**.
2. **Copy Only the Raw Authtoken (No CLI Prefix)**:
   - After signing in to the [ngrok Dashboard](https://dashboard.ngrok.com/), ngrok lands on the `Quickstart` page by default. In the left sidebar, click **`Getting Started → Your Authtoken`** (or go directly to [Your Authtoken](https://dashboard.ngrok.com/get-started/your-authtoken)):

   ![In ngrok's left menu, click Getting Started → Your Authtoken](../src/guide-assets/ngrok-menu.webp)

   - At the top of the `Your Authtoken` page, click **`Copy`** to copy **only the raw token string** (do **not** copy the `ngrok config add-authtoken` CLI command shown below it):

   ![Click Copy to copy only the raw Authtoken string](../src/guide-assets/ngrok-token.webp)

3. **Save Securely in OS Credential Storage**:
   - Back in the workbench, click **Configure ngrok Token**, paste the raw token into the native OS dialog, and click **Save securely** (encrypted via Windows DPAPI or macOS Keychain—never stored in project files; leave the custom domain blank to use your free static domain).

   ![Paste the raw Authtoken into the native OS credential dialog and save securely](../src/guide-assets/ngrok-dialog.webp)

---

## Step 2 · Link Web Gemini in 30 Seconds (Auto-Registration, Zero Manual Callback)

You only need to bind `@OpenFilmCut` once—your authorization is remembered locally for **up to 30 days** and reconnects automatically across projects:

1. **Start Connection & Warm Up Tunnel Once**:
   - Double-click **`OpenFilmCut.cmd`** (`OpenFilmCut.command` on macOS) → click a project card to open in place → click **Connect** to generate your **`MCP Server URL`** (`https://.../project/mcp`) and copy it.
   - *First-time free domain warmup*: Click the **"Activate tunnel here first"** link in the **same browser** signed into Gemini (click **`Visit Site`** once if ngrok displays an interstitial page, then close that tab once the gateway ready page appears).
2. **Open Gemini Custom Connectors**:
   - In Gemini, open **`Customize → Connectors`** (`https://gemini.google.com/customize/connectors`) and click **`+ Custom`** in the top-right corner.
   - *Don't see `+ Custom`?* Visit **`https://gemini.google.com/devmode`** first, toggle on **Developer Mode**, and refresh the Connectors page.

   ![Open Gemini Customize → Connectors and click + Custom](../src/guide-assets/gemini-entry.webp)

3. **Paste URL, Leave Client ID Blank & Click Next**:
   - Paste your **`MCP Server URL`**, **leave Client ID and Client Secret completely blank** (no need to expand `Additional settings`), and click **Next** for automatic OAuth 2.1 Dynamic Client Registration.
   - Check the security acknowledgement box in the modal and click **`Connect`**:

   ![Acknowledge the custom MCP server prompt and click Connect](../src/guide-assets/gemini-connect.webp)

4. **Confirm Authorization Locally & Save as `OpenFilmCut`**:
   - When the browser opens the authorization wait page, return to Step 2 in your local workbench and click **Confirm Authorization**, then click **`Agree and continue`** on the Google consent prompt:

   ![Confirm locally, then click Agree and continue on the Google consent dialog](../src/guide-assets/gemini-agree.webp)

   - Back in Gemini's `Save your custom app` dialog, verify all 5 MCP actions are synced (`get_project_summary`, `get_timeline`, `validate_plan`, `get_visual_preview`, `submit_plan`), keep the prefilled name **`OpenFilmCut`** (or enter `OpenFilmCut`), and click **`Connect`** to save!

   ![Verify all 5 synced MCP tools and save as OpenFilmCut](../src/guide-assets/gemini-save.webp)

---

## Step 3 · Pre-Cut Visual/Audio Inspection & Direct Desktop Push

> **Why export & drag into chat?** Web Gemini strips MCP `image` content blocks from tool responses (native `get_visual_preview` images work only in local MCP clients such as Claude Code, Cursor, or Codex). Therefore, **the primary visual & audio channel for Web Gemini is the workbench's "Pre-Cut · Media" tab**:

1. **Export Pre-Cut Keyframes & Audio**:
   - In Step 3 of the local workbench, stay on the **`Pre-Cut · Media`** tab and click **Export Keyframes & Audio** (expand `Options ▾` anytime to tune 1–36 frame density or waveform / `.mp3` extraction).
   - When the export folder opens automatically, press **`Ctrl+A`** (**`Cmd+A`** on Mac) to select all timestamped HD PNG contact sheets and `.mp3` files, and **drag them directly into the Web Gemini chat box**.
   - Click **Copy Note** in the workbench, paste the attachment note into Gemini chat, type **`@OpenFilmCut`** (select it from the popup menu to attach tools), and describe your desired cut, pacing, titles, CC0 SFX/music, or HTML/Canvas motion graphics.
2. **Click "Always allow" to Push Live to OpenFilm Desktop**:
   - After Gemini inspects your timeline and passes `validate_plan` preflight locally, Gemini pops up a **`submit plan` (`submit_plan`)** approval card in chat.
   - Click **`Always allow`** (*中文界面为「始终允许」*, recommended): the validated plan writes **atomically in place to your real project and refreshes OpenFilm Desktop live**! Subsequent edits in the same chat push straight through without extra prompts.

   ![Click Always allow when Gemini asks to run submit plan](../src/guide-assets/gemini-allow-submit.webp)

   ![Validated edits apply in place and sync immediately to OpenFilm Desktop](../src/guide-assets/gemini-applied-result.webp)

---

## Step 4 · Post-Cut Visual Review & Multi-Round Refinement

1. **Switch to "Post-Cut · Review" for Rendered Contact Sheets**:
   - After an edit pushes to OpenFilm Desktop, you can play it back immediately in Desktop—and you can also click **Review Cut** on the green banner or switch to the **`Post-Cut · Review`** tab in the workbench.
   - Pick **`6 frames`** (quick scan), **`12 frames`** (standard review), or **`24 frames`** (fine beat check) and click **Export Contact Sheet**. OpenFilm renders your actual composite timeline—complete with titles, transitions, custom HTML/Canvas motion graphics, timestamps, and mix waveform.
   - Drag the rendered contact sheet back into the **same Gemini chat** (along with **Copy Note**) so Gemini can visually verify subtitle placement, transition flow, and beat alignment across multiple rounds of refinement!
2. **Seamless Project Switching, Undo Safety & Inline Guides**:
   - **Zero-Relink Project Switching**: Click **`← Switch project`** in the top-left corner to open another OpenFilm project—your 30-day authorization reconnects automatically without touching Gemini settings.
   - **Dual Non-Destructive Safety**: Every edit enforces `rev` optimistic locking and atomic writes. Dislike an AI change? Click **Undo last AI edit** in the workbench header, or press **`Ctrl+Z` (`Cmd+Z` on Mac)** / open **Version History** directly in OpenFilm Desktop.
   - **Inline Collapsible Tutorials**: Every step card in the workbench embeds its corresponding illustrated guide at the bottom (collapsed by default)—click anytime to enlarge the screenshots in place.

---

## FAQ & Compatibility Troubleshooting

- **Windows PowerShell blocks `npm.ps1` (`PSSecurityException`)?**
  Run `npm.cmd run onboard`, `node scripts/onboard.mjs`, or simply double-click `OpenFilmCut.cmd`.
- **Existing connector returns `401` / expired token, or tools haven't synced?**
  Click **Troubleshoot** on the banner or expand **`Advanced & Diagnostics`** at the bottom: open Gemini Connectors to relink `OpenFilmCut` (or delete and re-add it with your current `MCP Server URL`), then click **Confirm Authorization** once locally to restore 30-day auto-reconnect. If tools show awaiting sync, open `https://gemini.google.com/devmode` → `Tool schemas` and click **`Sync schema`**.
- **Seeing HTTP `409` ("Submit the Gemini callback first") or HTTP `400` mismatch?**
  Leave `Client ID` blank in Gemini by default for automatic registration. If your environment hits 409 or requires manual compatibility setup, expand **`Advanced & Diagnostics → Compatibility options`** at the bottom of the workbench (auto-expanded on 409): in Gemini's connector dialog, expand `Additional settings`, set `Client ID` to the exact fixed value **`openfilm-project`** (leave `Client secret` blank) if filling manually, click `Copy redirect URI`, paste it into the workbench, click **Submit callback**, and refresh the authorization page.
- **Gemini shows `Account linking is required`?**
  Open your `https://<your-domain>.ngrok-free.dev/` root URL once in the **same browser** signed into Gemini, click **`Visit Site`** if shown, and retry in Gemini.
- **`ERR_NGROK_108` / `ERR_NGROK_334` or proxy error `ERR_NGROK_9009`?**
  Free ngrok allows 1 online tunnel at a time—close any standalone `ngrok` terminal process and click **Reconnect**. When using a system proxy/VPN, always start the tunnel via the workbench button (which automatically isolates proxy environment variables).
- **Are my raw videos or local file paths uploaded to the cloud?**
  **Never automatically.** MCP shares only sanitized relative paths (`assets/clip.mp4`), durations, and timeline JSON structure; local absolute paths and raw media stay strictly on your machine.
