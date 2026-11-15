---
name: browser-control
description: Control live Chrome, Brave, Edge, Arc, managed headless Chromium (iab), and Safari tabs in the background using the computer-use MCP server (browser_list, browser_open_tab, browser_tab_state, browser_tab_action, browser_manage, js). Use for Chrome Side Panel ext-tab-<id> tabs, Extension CDP Tab Groups, Playwright-parity locators, console/network/storage debugging, file uploads/downloads, and clean session finalization.
---

# Browser Control (`computer-use` MCP)

Automate user-open Chrome/Brave/Edge tabs via the Antigravity Browser Extension, raw CDP browsers, managed background Chromium (`iab`), and Safari without stealing user focus.

## Tool Selection & Subagent Rules

- **Prefer `computer-use` over `browser` subagent / `chrome-devtools`**:
  - Use `computer-use` for Side Panel **`ext-tab-<id>`** tabs, user-open Chrome/Brave/Edge sessions with logins/Tab Groups, Safari (`safari:w1:t1`), or coordinated desktop + browser workflows.
  - Antigravity's built-in `browser` subagent spins up an isolated headless profile; `chrome-devtools` targets a single raw `--remote-debugging-port` Chromium instance.
- **Subagents**: Subagents only receive `computer-use` MCP tools when created with `EnableMCPTools: true` in `define_subagent`.

## Tab Discovery & IDs (`Side Panel` vs `Desktop / agy CLI`)

- **Chrome Side Panel**: All 17 `computer-use` tools are directly available without reading `<tool>.json`. Pass the panel's **`ext-tab-<id>`** (e.g. `'ext-tab-42'`) directly to `browser_tab_state`, `browser_tab_action`, `browser_manage`, and `cursor_control`.
- **Desktop & `agy` CLI**:
  - `browser_list`: Discover connected extension browsers, CDP browsers, `iab`, and Safari tabs (`'ext-tab-<id>'`, `'ext:chrome:<id>'`, `'tab-1'`, `'safari:w1:t1'`).
  - `browser_open_tab`: Open one (`url`) or multiple (`urls`) tabs concurrently in the background (`active: false` default). Targets `'default'` (prefers Extension -> CDP -> `iab`), `'chrome'`/`'brave'`/`'edge'`/`'arc'`, `'iab'`, or `'safari'`. Extension tabs are organized cleanly via `session_id`, `group_title` (default `'Antigravity'`), and `group_color` (default `'cyan'`).
  - `browser_manage` (`action: "claim_tab"`, `tab_id`): Attach to an existing user tab **in-place** without moving it out of its window.

## Reading State & Deep DOM/Shadow/Iframe Inspection

- `browser_tab_state`: Returns indexed interactive DOM/AX elements (`[1]`, `[2]`, ...) with smart diffing (`disable_diff: true` for full snapshot; `include_screenshot: true` for live CDP JPEG requiring zero macOS Screen Recording permission).
- Traversal descends recursively through **same-origin iframes** and **open `shadowRoot`** trees.

## Page Actions, Rich Paste & Playwright-Parity Locators

- **`browser_tab_action`** (supports `element_index`, `selector` with CSS / `'text=...'` / `'role=...'`, or viewport `(x, y)`):
  - **Input & Navigation**: `click`, `hover`, `move`, `set_value`, `type_text`, `press_key`, `paste`, `select_text`, `perform_secondary_action`, `scroll`, `drag`, `goto`, `back`, `forward`, `reload`, `close`, `wait_for`, `evaluate`.
  - **Markdown Paste (`format: "md"`)**: Converts Markdown (`#` headings, bold, italic, code, links, lists, blockquotes) into `text/html` + `text/plain` synthetic `ClipboardEvent` inside `contenteditable` editors without altering the OS clipboard.
  - **Files, Dialogs & Inspection**: `upload_files` (Tier-1 CDP `DOM.setFileInputFiles` + Tier-2 in-page `DataTransfer` fallback via `prefer_data_transfer: true`), `wait_for_download`, `list_downloads`, `get_dialog`, `handle_dialog`, `get_console_logs`, `get_network_requests`, `get_network_body`, `get_cookies`, `set_cookies`, `clear_cookies`, `get_storage`, `set_storage`.
- **Playwright-Parity Locators in `js` (`cua_repl`)**:
  - Calling `cua.getState()`, `cua.getTab()`, or `cua.getBrowser()` for the first time inside `js` emits **`[cua_repl API quickstart]`** inline.
  - `tab`, `locator()`, and `frameLocator()` expose `getByRole`, `getByText`, `getByLabel`, `getByPlaceholder`, `getByTestId`, `first()`, `last()`, `nth()`, `filter({ hasText })`, `selectOption()`, `check()`, `uncheck()`, and `domSnapshot()`.
  - Also available inside `js`: `nodeRepl.cwd()`, `nodeRepl.withSuspendedTimeout(fn)`, and `cua.turnEnded()`.

## Safety Guards, Take Over & Session Cleanup

- **CAPTCHA / Anti-Bot Handoff**: Active CAPTCHA challenges block automated `click`/`type`/`fill`/`press_key` (`[HANDOFF REQUIRED: Anti-bot/CAPTCHA challenge detected ...]`).
- **Non-Destructive Take Control**: In the Side Panel, clicking **Take control** (or the in-page `[Antigravity · Take Over]` pill) detaches CDP without closing tabs; **Close agent tabs** closes only scratch tabs.
- **Upload & SSRF Protection**: `checkUploadPathSafety` blocks `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config/gcloud`, `~/.gemini/config`, `/etc`, `/private/etc`, and browser `Login Data`/`Cookies`/`Safe Storage`. URL/redirect guards block `javascript:`, `view-source:file:`, `blob:file:`, `chrome://extensions|settings`, `brave://extensions|settings`, `169.254.169.254`, `fd00:ec2::254`, and `metadata.google.internal` (`localhost`/`127.0.0.1` remain allowed).
- **Finalize Cleanly (`browser_manage`)**:
  - Mark kept tabs with `action: "mark_tab"` (`status: "deliverable"` or `"handoff"`).
  - Run `action: "finalize_session"` before concluding to close unmarked `"scratch"` tabs and detach `chrome.debugger` so Chrome's debugging banner disappears.
