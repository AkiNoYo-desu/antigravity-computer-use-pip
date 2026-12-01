---
name: computer-use
description: Codex-parity macOS desktop, multi-window, and live browser automation via the computer-use MCP server (js/cua_repl, batch_execute, window_action, manage_windows, get_window_state, permissions). Use when automating native macOS apps/windows, arranging multi-window layouts, or running unified desktop + browser tasks instead of the isolated browser subagent or chrome-devtools.
---

# Computer-Use MCP Desktop & Unified Automation

Automate macOS applications, multi-window layouts, and live browsers through the `computer-use` MCP server without disrupting the user unless focus or coordinate HID dispatch requires it.

## Disambiguation & Subagent Rules

- **Prefer `computer-use` over `browser` subagent / `chrome-devtools`**:
  - Use `computer-use` for native macOS apps/windows, Safari, live user Chrome/Brave/Edge tabs (`ext-tab-<id>`), virtual cursor overlays, or combined desktop + browser tasks.
  - Antigravity's built-in `browser` subagent launches an isolated headless profile (no user logins or Chrome Extension Tab Groups), and `chrome-devtools` targets a raw `--remote-debugging-port` browser.
- **Subagent MCP inheritance**: Subagents do **not** inherit `computer-use` tools automatically. Call tools in the main session, or set `EnableMCPTools: true` in `define_subagent`.

## Discovery Modes & Setup

- **Antigravity Desktop / `agy` CLI (lazy MCP)**:
  - Prefer **`js`** (`cua_repl`) or **`batch_execute`** to pack multi-step desktop + browser flows into fewer `call_mcp_tool` approval prompts.
  - If inspecting `<appDataDir>/mcp/computer-use/`, read **`instructions.md`** or ONLY the **one** `<tool>.json` needed.
  - `agy` CLI stores interactive permission grants in `~/.gemini/antigravity-cli/settings.json` (with `request-review` fallback).
  - The repo installer symlinks `~/.gemini/config/plugins/antigravity-computer-use` to the local `plugin/` directory by default (unless `--copy` is passed).
- **Antigravity Chrome Side Panel**:
  - All 17 tools are directly bound—no `<tool>.json` inspection required. Pass active Side Panel tab IDs as `ext-tab-<id>` directly to browser tools.

## macOS Desktop Workflow

1. **Permissions & Awake Guard (`permissions`)**:
   - Verify Accessibility and Screen Recording permissions (note `displaySleepPrevented` status). Active desktop turns hold an IOKit `PreventUserIdleDisplaySleep` assertion (~120s idle auto-release).
2. **Discover & Arrange (`get_state`, `launch_app`, `list_windows`, `manage_windows`)**:
   - `get_state` inspects permissions, displays, running apps, windows with bounds/IDs, browsers/tabs, and cursors in one call.
   - `launch_app` launches apps in the background by default (`activate: false`).
   - `manage_windows` supports layout presets (`tile_left_right`, `tile_grid`, `quadrants`, `cascade`, `maximize`, `center`, `left_half`, `right_half`, `top_half`, `bottom_half`) and batched `operations` (`set_bounds`, `move`, `resize`, `minimize`, `unminimize`, `raise`, `activate`, `close`, `hide_app`, `unhide_app`, `quit_app`).
3. **Inspect Window UI (`get_window_state`)**:
   - Returns an indexed Accessibility (AX) tree (`[1]`, `[2]`, ...) with 1:1 window-relative `@(x,y WxH)` coordinates and smart diffs (`disable_diff: true` for full tree, `include_screenshot: true` for isolated JPEG, `screenshot_only: true` to capture image + reset diff baseline).
   - Wireframe fallback captures for off-Space or minimized windows automatically composite the virtual cursor (`include_cursor: true`); normal screenshots omit the cursor unless `include_cursor: true`.
4. **Act on Windows (`window_action`)**:
   - Actions: `click`, `hover`, `move`, `set_value`, `type_text`, `press_key`, `paste`, `scroll`, `drag`, `select_text`, `perform_secondary_action`.
   - **Honest Background vs Physical Cursor Behavior**:
     - AX element-index actions (`element_index`) and PID-targeted events (`CGEventPostToPid`) operate in the background without moving the user's physical cursor.
     - **Occluded windows** raise (`kAXRaiseAction`) on coordinate/fallback dispatch, and **coordinate HID clicks, `scroll`, `drag`, or `activate_window: true`** briefly dispatch via `.cghidEventTap` and restore the cursor position via `CGWarpMouseCursorPosition`.
     - `scroll` is guarded by `!isScreenLocked()`.
   - **Rich Paste**: `action: "paste"` with `format: "md"` converts Markdown (`#` headings, bold, italic, code, links, lists, blockquotes) into HTML + RTF + plain text on `NSPasteboard` and restores the user's previous clipboard afterward.
5. **Visual Cursor (`cursor_control`)**:
   - `get_state`, `move`, `hover`, `highlight`, `hide`, `clear_all`, `configure` across native 60fps AppKit overlays and browser ShadowRoot CSS overlays.
6. **Picture-in-Picture Preview (`preview`)**:
   - `action: "start"` with a `window_id` (or omit it to reuse the last window touched by `get_window_state` / `window_action`) shows a Codex-style mini-window mirroring that window live (window-scoped SCStream → AVSampleBufferDisplayLayer). By default it attaches to Antigravity's main window as a child-style overlay (`mode: "child"`, moves/minimizes/layers with the host window); pass `host_window_id` to attach to a specific host window or `host_window_id: 0` for standalone floating mode.
   - Reverse-engineered Codex parameters: 8pt corner radius, proportional fit capped at 400pt, hover-reveal 22pt close button, drag to move, bottom-right corner to resize, `fps` default 30.
   - The preview stays visible when the source window is minimized or covered (`userClosed` only flips when the user clicks the close button); `action: "stop"` hides it, `action: "status"` reports `capture.frames` and the layer state.
   - Use it when the user wants to watch the agent work — call `preview` right after resolving the target window and before the first `window_action`.

## Persistent JavaScript REPL (`js` / `js_reset`) & `batch_execute`

- **`js` (`cua_repl`)**: Top-level bindings persist across calls. Calling `cua.getState()`, `cua.getApp()`, `cua.getTab()`, or `cua.getBrowser()` for the first time emits **`[cua_repl API quickstart]`** inline.
- Exposes:
  - `cua`: `getState`, `getApp`, `launchApp`, `getWindowState`, `manageWindows`, `createBrowserTab`, `getBrowserTab`, `getTab`, `listBrowsers`, `listTabs`, `getBrowser`, `browserManage`, `cursor`, `turnEnded()`.
  - `sky`: Sky macOS window/desktop APIs.
  - `agent.browsers`: browser collection helpers.
  - `nodeRepl`: `emitImage`, `emitMarkdown`, `write`, `cwd()`, `withSuspendedTimeout(fn)`.
- **`batch_execute`**: Run multiple `window_action`, `get_window_state`, `manage_windows`, `launch_app`, `browser_*`, and `cursor_control` steps in parallel (default `parallel: true`) or sequentially (`parallel: false`, `stop_on_error: true`).
- **`js_reset`**: Clears persistent VM bindings and cached AX diff baselines.

## Safety & Handoff

- **CAPTCHA / Anti-Bot**: Automated click/type/fill/key calls are blocked on active CAPTCHA challenges (`[HANDOFF REQUIRED: Anti-bot/CAPTCHA challenge detected ...]`) so the user can take control.
- **File & Network Guards**: Sensitive paths (`~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config/gcloud`, `~/.gemini/config`, `/etc`, `/private/etc`, browser `Login Data`/`Cookies`/`Safe Storage`) and dangerous URLs (`javascript:`, `view-source:file:`, `blob:file:`, `chrome://extensions|settings`, `brave://extensions|settings`, `169.254.169.254`, `fd00:ec2::254`, `metadata.google.internal`) are blocked (`localhost`/`127.0.0.1` remain allowed).
