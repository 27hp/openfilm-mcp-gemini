English | [简体中文](README.zh-CN.md)

# OpenFilmCut · OpenFilm AI Workbench v0.4.0

**Direct AI Video & Motion-Graphics Editing for OpenFilm Desktop (0.5.7 / 0.5.8) via Web Gemini (`@OpenFilmCut`) and Local Stdio MCP (Claude Code / Cursor / Codex).**

> 👉 **New here? Start with the Illustrated Guide:** Jump straight into the **[4-Step Illustrated Quick Start Guide (docs/QUICKSTART.en.md)](docs/QUICKSTART.en.md)** (中文版：**[4 步图文实战上手指南 (docs/QUICKSTART.md)](docs/QUICKSTART.md)**).

OpenFilmCut connects **Gemini on the web** (no API key required) or **local MCP agents** directly to your **OpenFilm Desktop** project in place—combining on-demand visual inspection, HD keyframe/audio export, timeline editing, CC0 sound/music libraries, and custom HTML/Canvas/SVG motion graphics with instant Desktop refresh.

---

## What's New in v0.4.0

- **In-Place Direct Editing (Zero-Copy `<0.3s` Instant Open)**: No more copying gigabytes of media into temporary session folders. OpenFilmCut binds directly to your real OpenFilm project with optimistic `rev` locking, atomic writes, and **OpenFilm Desktop's automatic Version History + `Ctrl+Z` / `Cmd+Z` undo** protection.
- **Centered Single-Column 3-Step Workbench + Embedded Illustrated Guides**:
  - Clean, focused single-column workflow (**Connect → Approve → Edit & Review**) with collapsible **step-by-step illustrated tutorials embedded directly at the bottom of every step card** (click to enlarge anytime) plus a bottom **Advanced & Diagnostics** drawer.
  - **Dual Pre-Cut / Post-Cut Visual Modes (`Pre-Cut · Media` & `Post-Cut · Review`)**: Switch effortlessly between exporting raw footage keyframes/waveforms/MP3s before cutting and rendering 6 / 12 / 24-frame composite timeline contact sheets after each edit.
- **Visual & Audio Channels (Calibrated for Web Gemini vs. Local MCP)**:
  - **Web Gemini Primary Visual Channel (Export → Drag into Chat)**: Because **Web Gemini strips MCP `image` blocks**, its primary way to see your media and review cuts is exporting timestamped 1–36 frame PNG contact sheets, beat waveforms, and `.mp3` audio (`Pre-Cut · Media`) or 6/12/24-frame rendered timeline contact sheets (`Post-Cut · Review`) in the workbench, then selecting all (`Ctrl+A` / `Cmd+A`) and dragging them into the Gemini chat box.
  - **Local MCP Native Vision (`get_visual_preview`)**: Local MCP clients (**Claude Code / Cursor / Codex**) retain MCP `image` blocks and can call `get_visual_preview` directly without manual uploads.
- **Lean, Fast MCP Protocol**: `get_project_summary` now inlines current `tracks` (cutting round-trips), and `submit_plan` returns the updated `rev`, `trackCount`, `clipCount`, and `duration` directly for rapid multi-round iteration.
- **Zero-Config Web Gemini OAuth 2.1 Auto-Registration (30-Day Auto-Reconnect)**: Paste the MCP URL and click **Next** with **Client ID left blank**—Dynamic Client Registration handles callbacks automatically, and switching projects reconnects `@OpenFilmCut` without re-linking.
- **Adaptive Dark/Light Companion UI + Bilingual i18n**: Refined dark & light themes (`prefers-color-scheme`), instant `EN / 中文` switcher with live error re-translation, slide-over Help Drawer with bilingual architecture diagram, and pure-ASCII cross-codepage launchers (`OpenFilmCut.cmd` / `OpenFilmCut.command`).

---

## Quick Start (Windows 10/11 & macOS)

### Prerequisites

1. **OpenFilm Desktop `0.5.7` or `0.5.8`** installed (`C:\Program Files\OpenFilm` on Windows, `/Applications/OpenFilm.app` on macOS). OpenFilmCut automatically reuses OpenFilm's bundled Node.js and FFmpeg runtimes.
2. For **Web Gemini** (`@OpenFilmCut`):
   - A free **[ngrok](https://dashboard.ngrok.com/)** account & Authtoken (encrypted locally via Windows DPAPI or macOS Keychain). *Tip: Signing in to ngrok opens the `Quickstart` page by default — click **`Getting Started → Your Authtoken`** in the left sidebar and copy only the raw token (do **not** include the `ngrok config add-authtoken` prefix).*
   - **Gemini Developer Mode** enabled at `https://gemini.google.com/devmode` (unlocks `+ Custom` connectors).
3. For **Local Stdio MCP** (Claude Code, Cursor, Codex, etc.): **no ngrok or tunnel required!**

### Option A: Launch the Desktop Companion (Web Gemini)

- **From Release ZIP**: Unzip anywhere and double-click:
  - **Windows**: `OpenFilmCut.cmd`
  - **macOS**: `OpenFilmCut.command`
- **From Source**:
  ```bash
  npm run onboard
  ```
  *(Environment check only without launching: `npm run onboard -- --check-only`)*
  > **Windows PowerShell Note**: If PowerShell blocks `npm.ps1` with `PSSecurityException` (execution policy restriction), run `npm.cmd run onboard`, `node scripts/onboard.mjs`, or simply double-click `OpenFilmCut.cmd`.

Then follow the centered 3-step workbench in your browser (full screenshots in **[docs/QUICKSTART.en.md](docs/QUICKSTART.en.md)**):
1. **Pick a project**: Click a local OpenFilm project card or paste its folder / `film.html` path—opens in place in `<0.3s`.
2. **Connect once (leave Client ID blank)**: Install/verify ngrok in 1 click (if needed), save your raw Authtoken from `Getting Started → Your Authtoken` in the OS-native secure dialog, and click **Connect**. Copy the `MCP Server URL` into Gemini `Customize → Connectors → + Custom`, **leave Client ID blank and click Next**, confirm authorization locally, and save the auto-prefilled **`OpenFilmCut`** connector.
   - *Manual OAuth / Fallback Notes*: If you hit an **HTTP 409** callback page or an old `401` token, expand **Advanced & Diagnostics** at the bottom of the workbench (auto-expanded on 409). For manual setup in Gemini's `Additional settings`, set `Client ID` to **`openfilm-project`** (Secret blank), click `Copy redirect URI`, paste it under **Compatibility options**, and click **Submit callback**.
3. **Pre-cut media export & post-cut visual review**: Because Web Gemini strips MCP `image` blocks, use **`Pre-Cut · Media`** to export HD keyframes & audio first, press `Ctrl+A` / `Cmd+A` in the opened folder to drag them into Gemini chat, paste the copied note, and mention `@OpenFilmCut`. Click **Always allow** on `submit_plan` to push live to OpenFilm Desktop, then switch to **`Post-Cut · Review`** (6 / 12 / 24 frames) to drag rendered contact sheets back into Gemini for multi-round refinement. *(Every workbench step card also embeds a collapsible illustrated guide at the bottom.)*

### Option B: Local Tunnel-Free Stdio MCP (Claude Code / Cursor / Codex)

Mount OpenFilmCut directly as a local stdio MCP server without ngrok or OAuth:

```bash
node scripts/ofc.mjs mcp --project /path/to/your/openfilm-project
```

Available MCP tools:
- `get_project_summary` — Read project metadata, assets, inline `tracks`, `rev`, and editing capabilities.
- `get_timeline` — Refresh timeline tracks and `rev`.
- `get_visual_preview` — Render read-only visual preview (`mode: "timeline"` or `mode: "assets"`). *Note: Native MCP image blocks work directly in local MCP clients (Claude Code / Cursor / Codex); Web Gemini strips MCP `image` blocks, so use the workbench's keyframe & contact-sheet export for Web Gemini.*
- `validate_plan` — Preflight an `openfilm_plan:1` JSON string against OpenFilm's real compiler & current `rev`.
- `submit_plan` — Apply the validated plan in place, push to OpenFilm Desktop, and return the new `rev`.

---

## Creative Capabilities (`openfilm_plan: 1`)

- **Timeline Editing**: Cut, trim, split, reorder, speed ramps, volume envelopes, fade-in/out, `fit: "cover"`, stage aspect ratio switching (`16:9` / `9:16` / `1:1`).
- **Built-in Transitions & Titles**: Native OpenFilm transitions (`cut-*`, `dip-*`, `move-*`, `dissolve`) and animated title overlays (`op: "text"`).
- **Built-in CC0 Audio Library**: Bilingual search & auto-import from OpenFilm's bundled **5,792 CC0 SFX** and **1,239 CC0 music tracks** (`op: "sfx"` / `op: "library"`).
- **Custom Code Motion Graphics**: Offline HTML / CSS / SVG / Canvas 2D / WebGL scenes (`op: "page"`, `window.film` frame protocol).

---

## Security & Privacy Boundaries

- **Media stays on your machine**: MCP sends only sanitized relative paths (`assets/clip.mp4`), durations, and timeline structure—never local absolute paths or raw video/audio bytes (unless you explicitly attach files or request `get_visual_preview`).
- **OS-encrypted credentials**: ngrok Authtokens are stored exclusively in Windows DPAPI (`%LOCALAPPDATA%\OpenFilmAIWorkbench`) or macOS Login Keychain—never in the repository.
- **Strict CSP & local-key auth**: Local workbench pages enforce `Content-Security-Policy: default-src 'self'` with per-session random `x-local-key` headers and loopback-only binding.
- **In-place safety**: Every edit requires matching `rev`, passes full OpenFilm schema preflight, writes atomically, and integrates with OpenFilm Desktop's Version History and `Ctrl+Z` / `Cmd+Z` undo.

---

## Testing & Packaging

```bash
# Core protocol, i18n, picker, and OAuth regression checks
node --test --test-concurrency=1 tests/i18n.test.mjs tests/core.test.mjs tests/city-cut.test.mjs tests/workbench-oauth.test.mjs

# Standard unit suite
npm test

# Full Gemini MCP / OAuth / keyframe / auto-apply suite
npm run test:gemini

# Build distributable release ZIP (UTF-8 filenames + 0755 permissions for .command/.sh)
npm run package
```

## Directory Structure

| Path | Purpose |
|---|---|
| `OpenFilmCut.cmd` / `OpenFilmCut.command` | Cross-codepage pure-ASCII Windows & macOS launchers |
| `src/city-cut.mjs` / `src/project-assistant.mjs` | Local picker, in-place session controller, and companion web server |
| `src/in-place-session.mjs` / `src/auto-apply.mjs` | Zero-copy in-place binding, atomic writes, and Desktop live push |
| `src/i18n/` | Zero-dependency i18n runtime (`en`, `zh-CN`, plus locale slots for `ja`, `ko`, `es`) |
| `src/mcp-local.mjs` / `scripts/ofc.mjs` | HTTP OAuth 2.1 MCP bridge & local tunnel-free stdio MCP server |
| `src/keyframes.mjs` / `src/preview-sheet.mjs` | HD keyframe/waveform/MP3 exporter & rendered timeline contact sheet |
| `src/library-audio.mjs` | OpenFilm CC0 SFX & music library search/import bridge |
| `plugin/web-ai-bridge/` | `openfilm_plan:1` compiler & OpenFilm native ops adapter |
| `scripts/onboard.mjs` / `scripts/package.mjs` | Environment check/onboarding & zero-dependency UTF-8 ZIP packager |
| `docs/` | 4-step illustrated quick start guides (`QUICKSTART.en.md`, `QUICKSTART.md`), protocol docs, prompts |

## Contact

- **Repository (Star to Support)**: [https://github.com/27hp/openfilm-mcp-gemini](https://github.com/27hp/openfilm-mcp-gemini)
- **Bug Reports & Feature Requests**: [https://github.com/27hp/openfilm-mcp-gemini/issues](https://github.com/27hp/openfilm-mcp-gemini/issues)
- **Author**: [@27hp](https://github.com/27hp)

## License

MIT
