# AI Hub

Local web UI, Windows Control Panel, CLI launchers, and optional remote controller for an AI coding workspace powered by Goose + 9Router.

## Repository Layout

- `ai-hub-web/`: Web Pro UI (`public/index.html`), Node.js HTTP/SSE backend (`server.js`), MCP bridges, restart recovery, and `test_*.cjs` regression suite.
- `ai-remote/`: Optional Remote Windows control panel on port `20139` (see `ai-remote/README.md`).
- `start-web.bat`: Private local configuration and foreground web launcher (excluded from Git).
- `launch-web.ps1` / `launch-web.vbs`: Silent background web launcher (reads `start-web.bat --export-env`, waits for HTTP readiness, and opens the browser).
- `AiHubControl.cs` / `build-control.ps1`: Compiles the Windows tray/control panel executable (`ai-hub.exe`, excluded from Git).
- `create-web-shortcut.ps1`: Generates `ai-hub-cube.ico` and creates the `AI Hub.lnk` shortcut.
- `run-ai.bat` / `run-ai.ps1`: Interactive CLI menus for Goose, Claude Code, Aider, and the Web UI; both load configuration from `start-web.bat`.
- `start-chrome-dev.bat`: Launches the dedicated AI Hub Chrome Dev instance on port `9223` with an isolated profile.

### Feature Documentation

- `ai-hub-web/BROWSER-MCP.md`: Chrome DevTools MCP setup and browser modes (`chrome_devtools` on port `9223`, `chrome_devtools_personal`, `chrome_devtools_sso`).
- `ai-hub-web/RESTART-RECOVERY.md`: Safe self-restart (`node ai-hub-web/restart.cjs`) and checkpoint-based session continuation.
- `ai-hub-web/AUXILIARY-MODEL.md`: Auxiliary model delegation notes.
- `ai-remote/README.md`: Remote control daemon setup and wake schedule.

## Core Capabilities

- **Multi-session Web Pro UI** (default port `39999`): parallel Goose sessions with persistent SSE state, server-side prompt queue (run-now / inline edit / pause-resume), pinned sessions, and workspace ordering.
- **Embedded Live Terminal**: PTY terminal drawer inside the web UI for builds, tests, and long-running commands, plus Windows Terminal tab management (`ai-hub-web/workspace-terminal.cjs`).
- **Workspace Tools**: file tree, syntax-highlighted previews (code, Markdown, DOCX/PDF, images, diffs), Git inspection, unified attachment picker (PC files, mobile upload, clipboard paste, Zalo My Documents), and per-workspace environment variables.
- **Model Catalog**: supports OpenAI Codex (`cx/*`), Anthropic Claude (`cc/*`), Antigravity/Gemini (`ag/*`), and Kiro (`kr/*`) models via 9Router, defaulting to `cx/gpt-6.1-sol`.

## Local Setup

Requires Windows, Node.js (v22+ with built-in `node:sqlite`), and `goose.exe`.

1. Create `start-web.bat` in the repository root using the template below (do not overwrite an existing private launcher).
2. Set `NINE_ROUTER_IP`, `NINE_ROUTER_PORT`, `NINE_ROUTER_KEY`, and `GOOSE_PATH` (if not in `%USERPROFILE%\.local\bin\goose.exe`).
3. Start AI Hub using one of:
   - `start-web.bat` (foreground console)
   - `launch-web.vbs` or `powershell -File launch-web.ps1` (background)
   - `powershell -File build-control.ps1` to build `ai-hub.exe`, and optionally `powershell -File create-web-shortcut.ps1` for a shortcut
   - `run-ai.bat` or `run-ai.ps1` for the interactive CLI menu

All launchers resolve paths relative to their own directory, so the repository can be cloned to any drive or folder.

## Private Launcher Template

Create this file beside `README.md` as `start-web.bat`. Keep real credentials only in that ignored local file.

```bat
@echo off
chcp 65001 >nul
if /i "%~1"=="--export-env" goto CONFIG
setlocal
call :CONFIG
if not defined NINE_ROUTER_KEY (
    echo Configure NINE_ROUTER_KEY in your private start-web.bat first.
    exit /b 1
)
set "SERVER_JS=%~dp0ai-hub-web\server.js"
if not exist "%SERVER_JS%" (
    echo Cannot find ai-hub-web\server.js next to this launcher.
    exit /b 1
)
start "" "http://localhost:%PORT%"
node "%SERVER_JS%"
pause
exit /b

:CONFIG
set "PORT=39999"
set "NINE_ROUTER_IP=127.0.0.1"
set "NINE_ROUTER_PORT=20128"
set "NINE_ROUTER_KEY="
set "GOOSE_PATH=%USERPROFILE%\.local\bin\goose.exe"
rem Bind to localhost by default. Use 0.0.0.0 only on a trusted, firewalled network.
set "AI_HUB_HOST=127.0.0.1"
set "AI_HUB_DEFAULT_WORKSPACE="
rem Optional semicolon-separated directories searched by the folder matcher.
set "AI_HUB_SEARCH_ROOTS="
set "AI_HUB_SCRATCH_ROOT=%~dp0ai-hub-data\scratch"
set "OPENAI_HOST=http://%NINE_ROUTER_IP%:%NINE_ROUTER_PORT%"
set "OPENAI_BASE_URL=%OPENAI_HOST%/v1"
set "OPENAI_API_BASE=%OPENAI_BASE_URL%"
set "OPENAI_API_KEY=%NINE_ROUTER_KEY%"
exit /b
```

## Application Configuration

| Variable | Purpose | Default |
| --- | --- | --- |
| `PORT` | Web server port | `39999` |
| `NINE_ROUTER_IP` | 9Router host/IP | `127.0.0.1` |
| `NINE_ROUTER_PORT` | 9Router port | `20128` |
| `NINE_ROUTER_KEY` | Private router API key | Empty |
| `GOOSE_PATH` | Path to `goose.exe` | `%USERPROFILE%\.local\bin\goose.exe` |
| `AI_HUB_HOST` | Web bind address | `127.0.0.1` |
| `AI_HUB_DEFAULT_WORKSPACE` | Optional fallback workspace | Current directory |
| `AI_HUB_SEARCH_ROOTS` | Optional semicolon-separated folder search roots | Saved workspaces, home directory, and current directory |
| `AI_HUB_TAILSCALE_IP` | Display fallback when address discovery fails | `127.0.0.1` |
| `AI_HUB_SCRATCH_ROOT` | Root for disposable per-turn agent files | `<repo>\ai-hub-data\scratch` (or `%LOCALAPPDATA%\ai-hub\scratch` fallback) |
| `GOOSE_CONTEXT_LIMIT` | Context token limit passed to Goose | `400000` (`140000` for Kiro via `AI_HUB_KIRO_CONTEXT_LIMIT`) |
| `GOOSE_MAX_TOKENS` | Output token override passed to Goose | `65536` for Gemini (`AI_HUB_GEMINI_MAX_TOKENS`) |
| `AI_HUB_STALL_WARN_MS` / `AI_HUB_STALL_KILL_MS` | Stall watchdog warning / kill thresholds (ms) | `180000` / `600000` |

`start-web.bat --export-env` exports the configuration and OpenAI-compatible endpoint variables without starting the web server.

## Disposable Agent Files

Web agent runs receive `AI_HUB_SCRATCH_DIR` and `TEMP`/`TMP`/`TMPDIR` pointing to a unique directory under `AI_HUB_SCRATCH_ROOT/<workspace-key>/<session-key>/<turn-id>`. Workspace configuration can override `AI_HUB_SCRATCH_ROOT`; Windows `%VARIABLE%` references are expanded before use, and unresolved percent paths fall back to `%LOCALAPPDATA%\ai-hub\scratch`.

Only the owned turn directory is removed asynchronously after the agent process closes (including stop or spawn-error paths). Concurrent turns are isolated. Final deliverables must be saved outside scratch before completion. CLI menus import the root setting, while automatic per-turn cleanup applies to web runs.

## Private Data And Publishing

Never commit `start-web.bat`, `.env` files, API keys, database files, logs, or backups. Local workspace lists (`ai-hub-web/workspaces.json`), workspace environment configs (`ai-hub-web/workspace-configs.json`), `ai-remote/remote-config.json`, `ai-hub-data/`, and compiled binaries (`ai-hub.exe`) are ignored by `.gitignore`. Chat history is stored outside this repository in `%APPDATA%\Block\goose\data\sessions\sessions.db`.

Review `git status` and staged diffs before pushing. `.gitignore` does not remove secrets from existing commits or already-tracked files; if a credential was ever published, revoke and replace it.

## Network Safety

This application can execute agent tasks, browse local files, run terminal commands, and delete chat history. It does not implement authentication. Do not expose it directly to the public Internet. The template binds to `127.0.0.1` by default; opting into `AI_HUB_HOST=0.0.0.0` requires a trusted network (such as Tailscale or a firewalled LAN).

## Regression Tests

Run from `ai-hub-web` (Command Prompt):

```bat
cd /d ai-hub-web
node --check server.js
for %f in (test_*.cjs) do @node "%f"
```

Or in PowerShell:

```powershell
Set-Location ai-hub-web
node --check server.js
Get-ChildItem test_*.cjs | ForEach-Object { node $_.FullName; if ($LASTEXITCODE -ne 0) { throw "Failed: $($_.Name)" } }
```
