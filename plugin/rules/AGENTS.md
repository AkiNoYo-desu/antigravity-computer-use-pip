# Computer-Use MCP Routing & Operating Rules

Use the **`computer-use`** MCP server for macOS desktop automation, Safari control, user-open Chrome/Brave/Edge tabs (Extension CDP / Tab Groups / Chrome Side Panel), virtual cursor overlays, and combined desktop + browser tasks.

## Tool Disambiguation & Subagent Rules

- **`computer-use` vs built-in `browser` subagent / `chrome-devtools` MCP**:
  - Prefer **`computer-use`** whenever acting on the **user's live Chrome/Brave/Edge session**, **Side Panel `ext-tab-<id>` tabs**, **Safari**, **native macOS apps/windows**, **virtual cursor overlays**, or **multi-app workflows**.
  - Antigravity's built-in **`browser` subagent** opens an isolated headless browser profile without the user's logins or Extension Tab Groups; `chrome-devtools` targets raw `--remote-debugging-port` pages only. Do not route user-tab or desktop tasks to them.
- **Subagent MCP inheritance**: Standard subagents do **not** inherit MCP tools. Run `computer-use` tools in the main session, or spawn subagents with `EnableMCPTools: true` in `define_subagent`.

## Discovery Mode: Desktop / `agy` CLI vs Chrome Side Panel

- **Antigravity Desktop & `agy` CLI (lazy MCP via `call_mcp_tool`)**:
  - Prefer **`js`** (persistent `cua_repl`; the first `cua.getState()`, `cua.getApp()`, `cua.getTab()`, or `cua.getBrowser()` emits `[cua_repl API quickstart]` inline) or **`batch_execute`** to minimize sequential `call_mcp_tool` approvals.
  - When inspecting schemas under `<appDataDir>/mcp/computer-use/`, read **`instructions.md`** or ONLY the **one** `<tool>.json` you need—do not inspect all 17 JSON files.
- **Antigravity Chrome Side Panel**:
  - All 17 tools are already bound directly—call them without reading `<tool>.json`.
  - Pass Side Panel tab IDs formatted as **`ext-tab-<id>`** directly into `browser_tab_state`, `browser_tab_action`, `browser_manage`, and `cursor_control`.

## All 18 `computer-use` Tools

- **State & macOS Apps/Windows**: `get_state`, `list_apps`, `launch_app`, `list_windows`, `manage_windows`, `get_window_state`, `window_action`, `preview`, `permissions`
- **Browsers**: `browser_list`, `browser_open_tab`, `browser_tab_state`, `browser_tab_action`, `browser_manage`
- **Cursor, Batch & REPL**: `cursor_control`, `batch_execute`, `js`, `js_reset`

## Core Safety & Runtime Behavior

- **Focus & cursor**: `window_action` AX element actions run in the background without moving your physical cursor; occluded windows raise (`kAXRaiseAction`) on coordinate fallback, and coordinate HID clicks/scrolls/drags briefly warp & restore the physical cursor (`CGWarpMouseCursorPosition`). Browser `Extension CDP` / `iab` actions operate in the background (`format="md"` renders real Markdown rich paste).
- **Guardrails & handoff**: CAPTCHA/anti-bot pages actively block automated click/type/fill/key calls (`[HANDOFF REQUIRED: ...]`) so the user can take over cleanly (`Take control` / `[Antigravity · Take Over]`). Never read or upload sensitive directories/cookie stores; call `browser_manage` (`action: "finalize_session"`) before finishing browser sessions to close scratch tabs and detach debuggers.
- **Installed skills**: Read installed skill **`computer-use`** for macOS AX desktop, `cua_repl` (`js`), and multi-window workflows; read **`browser-control`** for Side Panel `ext-tab-<id>`, Playwright-parity locators, Tab Groups, downloads/uploads, and session cleanup.
