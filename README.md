# Antigravity Codex Computer Control (`computer-use` MCP + Browser Extension + Plugin)

A **100% self-contained, zero-npm-dependency** macOS Desktop + Browser Computer-Use MCP server, **"Antigravity in Chrome"** MV3 Extension, and **First-Class Antigravity Plugin** built for **Google Antigravity** on MacBooks (Apple Silicon `M1`/`M2`/`M3`/`M4` & Intel).

It gives every Antigravity chat full control over **macOS apps, multi-window layouts, and live browser tabs (Brave, Chrome, Edge, Arc, Vivaldi, Opera, Safari)**—with **1:1 OpenAI Codex Computer Use (`@oai/cua`, `@oai/sky`, `cua_repl`) parity**, Chrome **Tab Groups**, **Two-Tier file uploads**, **downloads**, **DevTools console/network/cookie inspection**, and a sleek **`0.72x` pill-free fluid virtual cursor** that never hijacks your physical mouse pointer.

---

## Requirements

- **macOS 13.0+** (macOS 14.0 Sonoma+ recommended for `ScreenCaptureKit` background window pixel capture)
- **Google Antigravity** installed on your MacBook
- **Node.js `>= 22.0.0`** (uses built-in `WebSocket`, `fetch`, `node:net`, `node:vm`, and `node:test` — **zero `npm install` packages required!**)
  - Check with `node -v`. If missing or older than v22, run: `brew install node` (or `nvm install 22`).
- *(Optional)* **Xcode Command Line Tools** (`xcode-select --install`) if you want to recompile `native/MacCUAHelper.swift` from source. A prebuilt **Universal (`arm64` + `x86_64`)** binary is already included at `bin/mac-cua-helper`.

---

## Installation (Pick Option A or Option B)

### Option A — Zero-Terminal Setup (Ask Antigravity to Install It!)

Open **Antigravity** on your MacBook and paste this directly into a chat:

> Clone `https://github.com/Cassius-stack/antigravity-codex-computer-control.git` into `~/antigravity-codex-computer-control`, run `chmod +x install.sh && ./install.sh`, verify all 17 MCP tools pass, and tell me which macOS permissions and unpacked browser extension step to complete.

*(For AI Agents reading this repository: simply run `bash ./install.sh --no-prompt-permissions` inside the repository root. It automatically locates Node >= 22, builds or de-quarantines `bin/mac-cua-helper`, installs NativeMessagingHosts for Brave/Chrome/Edge/Arc/Vivaldi/Opera, symlinks the `antigravity-computer-use` plugin bundle at `~/.gemini/config/plugins/antigravity-computer-use` to `plugin/` unless `--copy` is passed, merges `"computer-use"` into `~/.gemini/config/mcp_config.json`, and verifies all 17 tools over stdio.)*

---

### Option B — 1-Command Terminal Install

1. Clone this repository anywhere permanent on your MacBook:
   ```bash
   git clone https://github.com/Cassius-stack/antigravity-codex-computer-control.git ~/antigravity-codex-computer-control
   cd ~/antigravity-codex-computer-control
   ```
2. Run the turnkey installer:
   ```bash
   chmod +x install.sh uninstall.sh
   ./install.sh
   ```

`./install.sh` automatically:
1. Removes any macOS Gatekeeper quarantine flags (if downloaded as a `.zip` or via AirDrop).
2. Locates your `node` (`>= 22`) binary across `PATH`, Homebrew (`/opt/homebrew/bin`), `nvm`, `fnm`, `volta`, `asdf`, and `mise`.
3. Rebuilds `bin/mac-cua-helper` natively if `swiftc` is installed (or uses the bundled Universal `arm64` + `x86_64` binary).
4. Generates the local `bin/antigravity-native-host` shim and installs `com.antigravity.browser_bridge.json` into `NativeMessagingHosts` for **Brave, Google Chrome, Chrome Canary, Chromium, Microsoft Edge, Arc, Vivaldi, and Opera**.
5. Links the **Antigravity Computer Control** plugin (`rules/AGENTS.md` + `computer-use` & `browser-control` skills) into `~/.gemini/config/plugins/antigravity-computer-use` via symlink to `plugin/` (pass `--copy` for a standalone copy).
6. Registers `"computer-use"` inside `~/.gemini/config/mcp_config.json` (preserving any other MCP servers you already have) and verifies all **17 tools** over stdio. (Interactive `agy` CLI permission grants live in `~/.gemini/antigravity-cli/settings.json`, falling back to `request-review`.)

---

## 15-Second "Antigravity in Chrome / Brave" Side Panel & Bridge Setup

No `--remote-debugging-port` flags or browser restarts required! To enable the docked **Antigravity Side Panel Chat Bar** (matching **Claude in Chrome** & **Codex / ChatGPT in Chrome**) plus live zero-flag background CDP + **Tab Groups** control in Brave, Chrome, Edge, Arc, Vivaldi, or Opera:

1. Open `brave://extensions` (or `chrome://extensions` / `edge://extensions`) in your browser.
2. Toggle **Developer mode** ON (top-right corner).
3. Click **Load unpacked** (or **Reload `↻`** if upgrading) and select the **`extension/`** folder inside this repository (`~/antigravity-codex-computer-control/extension`).
4. Click the **Antigravity** toolbar icon (or press **`Cmd + Shift + .`**) to open the **docked Side Panel Chat Bar** right beside any webpage!

### How the Two-Way Bridge Works (Claude in Chrome & Codex Parity)

- **Docked Webpage Chat Bar (`sidepanel.html` — Authentic New Google Gemini Look + Codex in Chrome Parity)**:
  - **Chat Mode (Reader — Zero Debugger Banner)**: Automatically shares bounded active-page context, headings, and live highlighted selection (with 1-click context preview and per-site `Allow` / `Ask every time` / `Block` governance), plus `@Chrome` / multi-tab `@` mentions, local file/image drag-and-drop & clipboard paste (with binary file protection), and 1-click screenshots without attaching `chrome.debugger`.
  - **Interactive Webpage Element Picker (`Pick element`)**: Hover and click any element on the live webpage (including open Shadow DOM, Trusted-Types-safe, zero debugger banner) to attach its CSS selector, ARIA role/label, bounding box, computed styles, and sanitized HTML snippet directly into your prompt.
  - **Agent Mode (Browser Control) & Live Activity Stream**: Lets Antigravity click, type, fill forms, upload/download files, and organize color-coded Tab Groups inside your logged-in browser with an expandable chronological Activity Stream. Active Side Panel tabs are passed as `ext-tab-<id>` directly to the 17 MCP tools (no schema-file inspection required).
  - **Workflow Demonstration Recorder, Slash Shortcuts (`/`) & Scheduled Tasks (`⏰`)**: Record up to 120 webpage actions (with automatic password redaction) into reusable `/shortcuts`, run built-in or `agy` skills, and schedule recurring browser workflows via `chrome.alarms`.
  - **Permission Modes (`Auto` / `Ask` / `Full`), Reasoning Effort (`Low` / `Medium` / `High`), Workspace `cwd` & Live Model Picker**: Choose your model family and thinking effort from the top-left Gemini selector, configure workspace directory & custom instructions, and approve sensitive actions inline.
- **Exact One-Way Session Sync + Two-Way Browser Control**:
  - **Start in Chrome → View in Desktop App**: Conversations started inside the **Antigravity in Chrome Side Panel** run via `agy acp --app-data-dir antigravity`, so they **automatically appear inside your Antigravity Desktop App** where you can view or continue them anytime (click **`↗`** in the Side Panel header to jump straight to `Antigravity.app`).
  - **Start in Desktop App → Control Browser Tabs**: Conversations started inside the **Antigravity Desktop App** control your live Brave/Chrome tabs seamlessly via the Native Messaging Unix socket bridge, and are intentionally **not** opened inside the Chrome Side Panel's chat list.
- **Non-Destructive Take Control & Cleanup**: Click **`[Antigravity · Take Over]`** in any active tab or **"Take control"** in the Side Panel to detach `chrome.debugger` non-destructively without closing your tabs; click **"Close agent tabs"** to close scratch tabs.

---

## Mandatory One-Time macOS Permissions (Takes 30 Seconds)

Because Antigravity spawns `computer-use` as a child process, macOS checks permissions against **Antigravity** itself:

1. Open **System Settings → Privacy & Security → Accessibility**
   - Toggle **Antigravity** (or **Antigravity IDE**) **ON**.
   - *(If it isn't listed yet, click `+` and select `/Applications/Antigravity.app`.)*
2. Open **System Settings → Privacy & Security → Screen & System Audio Recording**
   - Toggle **Antigravity** **ON**.
3. **Quit (`Cmd + Q`) and reopen Antigravity once** so macOS activates both permissions and loads the `computer-use` MCP server + `antigravity-computer-use` plugin globally across all your chats!

> **Tip:** Browser screenshots via CDP require **zero** Screen Recording permission, and off-Space or minimized macOS windows fall back to a 1:1 vector Accessibility wireframe preview (wireframe fallbacks composite the virtual cursor automatically).

---

## Try It Out in Antigravity!

Once you reopen Antigravity, open **any** chat and try one of these prompts:

- **Daintier Fluid Cursor + App Control:**
  > *"Open Calculator and compute `19 × 23` using `computer-use` so I can watch the virtual cursor glide."*
- **Tab Groups + Live Browser Research:**
  > *"Open Hacker News and GitHub Trending in a purple 'Morning Brief' Tab Group using `browser_open_tab`, summarize the top stories, and run `finalize_session` when done."*
- **One-Click Multi-Window Layout:**
  > *"Use `manage_windows` to tile Calculator and Notes side by side (`tile_left_right`)."*
- **DevTools Console & Network Inspection:**
  > *"Inspect my active localhost tab with `browser_tab_action` (`get_console_logs` and `get_network_requests`) and diagnose any failing API requests."*

### Antigravity Routing & Subagent Tips

- **Why `computer-use` instead of `browser` subagent / `chrome-devtools`**: `computer-use` controls native macOS apps, Safari, live user-open Chrome/Brave/Edge tabs (`ext-tab-<id>`), and Tab Groups; the built-in `browser` subagent launches an isolated headless profile, and `chrome-devtools` targets a standalone `--remote-debugging-port` browser.
- **Desktop / `agy` CLI lazy MCP**: Prefer `js` (`cua_repl`) or `batch_execute` to combine steps into fewer `call_mcp_tool` prompts. When reading `<appDataDir>/mcp/computer-use/`, check `instructions.md` or only the single `<tool>.json` needed.
- **Subagents**: Subagents do not inherit `computer-use` automatically—run desktop/browser tools in the main turn or define the subagent with `EnableMCPTools: true`.

---

## Manual `~/.gemini/config/mcp_config.json` Reference

If you ever want to inspect or configure `~/.gemini/config/mcp_config.json` by hand, `./install.sh` writes an entry structured like this:

```json
{
  "mcpServers": {
    "computer-use": {
      "args": [
        "/path/to/antigravity-codex-computer-control/src/server.mjs"
      ],
      "command": "/opt/homebrew/bin/node",
      "env": {
        "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
      },
      "disabled": false
    }
  }
}
```

---

## Key Capabilities & Architecture

### 1. Background-First macOS Control & Display Guard (`native/MacCUAHelper.swift`)
- Inspects any open or background macOS app's Accessibility (`AXUIElement`) hierarchy and assigns stable numeric element indices (`[1]`, `[2]`, ...).
- Executes `AXPress`, `AXConfirm`, `AXSetAttributeValue`, `AXSelectedTextRange`, secondary actions (`ShowMenu`, `Increment`, `Decrement`, `Expand`, `Collapse`), and PID-targeted `CGEventPostToPid` typing/shortcuts in the background without stealing your cursor. On occluded windows or coordinate HID clicks/scrolls/drags (`activate_window: true` or coordinate fallback), occluded windows raise via `kAXRaiseAction` and `.cghidEventTap` events briefly warp & restore the physical cursor via `CGWarpMouseCursorPosition` (`scroll` is guarded by `!isScreenLocked()`).
- **Display-Awake Assertion**: Active desktop turns hold an IOKit `PreventUserIdleDisplaySleep` assertion (~120s idle auto-release, reported as `displaySleepPrevented` in `permissions`).
- **Rich Paste & Clipboard Preservation**: `paste` (`"text"`, `"md"`, `"html"`) snapshots all `NSPasteboard` items before pasting and restores your clipboard afterward behind an async mutex. `format: "md"` converts Markdown (`#` headings, bold, italic, code, links, lists, blockquotes) into HTML + RTF + plain text on macOS and `text/html` + `text/plain` synthetic `ClipboardEvent` in browser `contenteditable` editors.
- **Unified 1:1 Window-Relative Point Coordinates**: `get_window_state` element `@(x,y WxH)` bounds, 1:1 point-scaled `ScreenCaptureKit` screenshots, and `window_action(x, y)` share the exact same coordinate space.

### 2. Daintier `0.72x` Pill-Free Fluid Virtual Cursor (`MacCUAHelper.swift` & `src/browser-ax.mjs`)
- **Sleek `0.72x` Silhouette & `FogCursorStyle` Aura**: Rounded cubic-Bezier `AgentCursor` (~16.5pt tall, tip anchored at exact `(0, 0)`) at `-44°` (`#000000` → `#0D0D11` body, ~`2.0pt` `#FFFFFF` border, `13.5pt` sky-blue radial mist, daintier concentric click ripples, comet drag trails, and zero mouse-pill clutter).
- **Dual-Regime Motion Planner**:
  - **Short hops (`≤ 196pt` — `Scoot`)**: Direct 2D spring `(response: 0.30s, damping: 0.85)` with directional velocity stretch and inertia tilt.
  - **Long flights (`> 196pt` — `Bezier`)**: Evaluates 20 cubic-Bezier arc candidates against screen/viewport margins, selects the lowest-curvature natural arc, rotates dynamically along the curve tangent, and settles back to `-44°` on arrival.

### 3. Extension-First Browser Parity (`extension/`, `bin/antigravity-native-host.mjs`, `src/cdp-client.mjs`, `src/cua-repl.mjs`)
- **Multiplexed Native Messaging Bridge**: `bin/antigravity-native-host.mjs` bridges Chrome's 4-byte uint32 LE stdio framing (`max 32 MiB`) to `/tmp/antigravity-browser-bridge/bridge-<pid>.sock` (`0700` dir, `0600` socket), letting multiple concurrent Antigravity MCP processes share live browser access cleanly.
- **Tab Groups & Ownership**: `createTab` groups agent tabs automatically; `claimTab` claims personal tabs in-place without moving them; `markTab` (`deliverable` | `handoff` | `scratch`) & `finalizeSession` close scratch tabs and detach debuggers when finished.
- **Deep Shadow DOM, Nested Iframes, Playwright-Parity Locators & `cua_repl`**:
  - Recursive same-origin iframe + open `shadowRoot` DOM/AX traversal; `cua_repl` (`js`) emits **`[cua_repl API quickstart]`** on the first `cua.getState()`/`getApp()`/`getTab()`/`getBrowser()` call and exposes Playwright-parity locators (`getByRole`, `getByText`, `getByLabel`, `getByPlaceholder`, `getByTestId`, `first`, `last`, `nth`, `filter({ hasText })`, `selectOption`, `check`, `uncheck`, `domSnapshot`), plus `nodeRepl.cwd()`, `nodeRepl.withSuspendedTimeout(fn)`, and `cua.turnEnded()`.
- **Two-Tier `upload_files`, Downloads, Non-Blocking Dialogs, Iframes & Ring Buffers**:
  - Direct `<input type="file">`, button-triggered `Page.fileChooserOpened` interception, AND automatic chunked base64 `DataTransfer` + `File` fallback for custom dropzones or restricted file URLs (`checkUploadPathSafety` blocks `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config/gcloud`, `~/.gemini/config`, `/etc`, `/private/etc`, and browser `Login Data`/`Cookies`/`Safe Storage`).
  - `wait_for_download` / `list_downloads` (`chrome.downloads` + CDP `Browser.setDownloadBehavior`), non-blocking `alert`/`confirm`/`prompt`/`beforeunload` handling, same-origin iframe coordinate offset accumulation + cross-origin OOPIF `tab.frameLocator(selector)`, 500-entry console & network ring buffers, cookies, and Web Storage.
- **Safety Policy & Active CAPTCHA Handoff (`src/safety-policy.mjs`)**: Blocks unsafe URLs (`javascript:`, `view-source:file:`, `blob:file:`, `chrome://extensions|settings`, `brave://extensions|settings`, `169.254.169.254`, `fd00:ec2::254`, `metadata.google.internal`; `localhost`/`127.0.0.1` remain allowed) and actively blocks click/type/fill/press_key calls on `Turnstile`, `reCAPTCHA`, and `hCaptcha` challenges (`[HANDOFF REQUIRED: ...]`).

---

## All 17 MCP Tools

| Tool | Description |
| --- | --- |
| `get_state` | Unified snapshot of permissions, displays, apps, open macOS windows, browser tabs, and active virtual cursors |
| `list_apps` | List running or installed macOS applications |
| `launch_app` | Launch one (`app`) or multiple (`apps`) macOS apps in background or foreground |
| `list_windows` | List open macOS windows with IDs, bounds, titles, and minimized/on-screen status |
| `manage_windows` | Multi-window tiling/layout presets & batch move/resize/minimize/raise/activate/close |
| `get_window_state` | Indexed AX tree (`[1]`, `[2]`, ...) + smart diffing + optional 1:1 window screenshot (`include_cursor` supported; wireframe fallbacks composite cursor) |
| `window_action` | Action on a macOS window (`click`, `hover`, `move`, `set_value`, `type_text`, `press_key`, `paste` incl. rich `md`, `scroll`, `drag`, `select_text`, `perform_secondary_action`) |
| `browser_list` | List controllable/running browsers (Extension-First, raw CDP, `iab`, Safari/AppleEvents) and open tabs |
| `browser_open_tab` | Open one (`url`) or multiple (`urls`) tabs concurrently (with `group_title` / `group_color` Tab Groups) and return indexed AX state |
| `browser_tab_state` | Indexed DOM/AX tree (traversing same-origin iframes & open `shadowRoot`) + smart diffing + optional live CDP JPEG screenshot |
| `browser_tab_action` | Browser tab action (`click`, `hover`, `move`, `set_value`, `type_text`, `press_key`, `paste` incl. `md`, `scroll`, `drag`, `select_text`, `perform_secondary_action`, `goto`, `back`, `forward`, `reload`, `close`, `evaluate`, `upload_files`, `wait_for_download`, `list_downloads`, `get_dialog`, `handle_dialog`, `get_console_logs`, `get_network_requests`, `get_network_body`, `get_cookies`, `set_cookies`, `clear_cookies`, `get_storage`, `set_storage`, `wait_for`) on `'ext-tab-<id>'`, `'tab-1'`, or `'safari:w1:t1'` |
| `browser_manage` | Session & browser management (`status`, `list_tab_groups`, `create_tab_group`, `group_tabs`, `update_tab_group`, `name_session`, `ungroup_tabs`, `claim_tab`, `mark_tab`, `finalize_session`, `search_history`, `list_bookmarks`, `create_bookmark`) |
| `cursor_control` | Move, hover, highlight, inspect, hide, clear, or configure macOS & browser virtual cursors (`get_state`, `move`, `hover`, `highlight`, `hide`, `clear_all`, `configure`) |
| `batch_execute` | Run heterogeneous macOS window, layout, cursor, and browser operations concurrently in a single call |
| `js` | Persistent Codex-parity `cua_repl` JavaScript VM (`cua`, `sky`, `agent.browsers`, `nodeRepl`, inline quickstart & Playwright-parity locators) |
| `js_reset` | Reset the persistent `js` VM context and diff baselines |
| `permissions` | Check or request macOS Accessibility & Screen Recording permissions (plus `displaySleepPrevented` status) |

---

## Repository Structure

```text
computer-use-mcp/
├── install.sh                       # One-command macOS installer (MCP + NativeHost + Plugin)
├── uninstall.sh                     # Cleanly removes MCP entry, NativeMessagingHosts, and Plugin
├── package.json                     # Zero-dependency ESM package definition (Node >= 22)
├── bin/
│   ├── mac-cua-helper               # Prebuilt Universal (arm64 + x86_64) native macOS helper
│   └── antigravity-native-host.mjs  # Dual Native Messaging <-> Unix socket mux + agy ACP Side Panel host
├── extension/                       # Unpacked "Antigravity in Chrome" MV3 Side Panel + Bridge extension
│   ├── manifest.json                # MV3 manifest (sidePanel + deterministic ID cnipmpbdggdeocaigfifflifphanoiic)
│   ├── background.js                # Side Panel ACP controller, Scheduled Tasks, Tab Groups & lazy CDP router
│   ├── sidepanel.html / .css / .js  # Docked Side Panel chat bar (Chat/Agent modes, @ tabs, / shortcuts, ⏰ tasks)
│   ├── offscreen.html / offscreen.js# 20s service-worker keepalive heartbeat
│   ├── popup.html / popup.css / .js # Status fallback view
│   └── icons/                       # 16 / 32 / 48 / 128px extension icons
├── plugin/                          # First-class Antigravity Plugin bundle (antigravity-computer-use)
│   ├── plugin.json                  # Antigravity plugin manifest
│   ├── assets/logo.png              # Plugin icon
│   ├── rules/AGENTS.md              # Always-on routing & browser safety rules
│   └── skills/                      # computer-use & browser-control playbooks
├── native/
│   └── MacCUAHelper.swift           # Native Swift AppKit/AXUIElement/CGEvent/ScreenCaptureKit/Cursor engine
├── scripts/
│   ├── build-native.mjs             # Universal (arm64 + x86_64) Swift builder + ad-hoc codesigner
│   └── setup-antigravity.mjs        # Atomic mcp_config, NativeMessagingHosts & plugin installer
├── src/
│   ├── server.mjs                   # MCP stdio server entrypoint & 17-tool router
│   ├── protocol.mjs                 # Zero-dependency JSON-RPC 2.0 MCP stdio transport
│   ├── mac-bridge.mjs               # Persistent JSON-lines bridge to bin/mac-cua-helper
│   ├── extension-bridge.mjs         # Unix socket client & ExtensionCDPConnection adapter
│   ├── cdp-client.mjs               # Extension-First + Multiplexed CDP + Safari/AppleEvents controller
│   ├── browser-ax.mjs               # DOM/Iframe AX indexer + 0.72x ShadowRoot cursor & Take Over UI
│   ├── safety-policy.mjs            # Sensitive URL blocker & Turnstile/reCAPTCHA/hCaptcha detector
│   ├── cua-repl.mjs                 # Persistent node:vm runtime (cua, sky, agent, nodeRepl)
│   ├── diff.mjs                     # Smart line-diff tracker for compact state updates
│   └── keys.mjs                     # macOS CGKeyCode & CDP key chord parser
└── test/
    ├── unit.test.mjs                # Fast unit & physics tests
    ├── native-mac.test.mjs          # Live AppKit multi-window AX & layout integration tests
    ├── cursor-and-mcp.test.mjs      # End-to-end MCP stdio, 0.72x pill-free cursor & precision tests
    ├── extension-and-codex-parity.test.mjs # Native host, Tab Groups, uploads/downloads/dialogs/OOPIF tests
    └── fixtures/                    # Background Cocoa test fixture app (source + universal bundle)
```

---

## Commands (Build, Check, Test, Uninstall)

```bash
# Verify MCP server & check macOS permissions without modifying config
npm run check

# Rebuild native Swift universal binary from source
npm run build:native

# Run full unit + live macOS + browser parity integration test suite
npm test

# Remove 'computer-use', NativeMessagingHosts, and plugin bundle
./uninstall.sh
```
