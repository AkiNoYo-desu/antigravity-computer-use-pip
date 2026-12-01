# Antigravity Computer Use + PiP (`antigravity-computer-use-pip`)

> **macOS Desktop Automation · Host-Attached Picture-in-Picture (`preview`) · Native Antigravity Settings → App Toggles · Live Browser & Side Panel Control**

**Antigravity Computer Use + PiP** is a 100% self-contained, zero-npm-dependency **Antigravity Plugin + MCP Server + Chrome/Brave Side Panel Extension** for macOS (`Apple Silicon` & `Intel`).

Forked from [`Cassius-stack/antigravity-codex-computer-control`](https://github.com/Cassius-stack/antigravity-codex-computer-control), it adds **Host-Attached Picture-in-Picture (`preview`)** with full `WKWebView` GPU capture, **native Antigravity Settings → App live toggles**, and **18 MCP tools** for unified macOS desktop & browser control.

---

## ✨ What's New in `v3.1.0`

### 1. Host-Attached Picture-in-Picture Window Preview (`preview`)
Monitor any macOS app window (including `WKWebView` / Electron apps like **Clash Verge**, **Xcode**, **Terminal**, or **Browser** windows) inside a sleek floating PiP panel attached directly to your Antigravity window:
- **Zero Black Borders & Full `WKWebView` Capture**: Uses `SCContentFilter(display:including:)` with `ignoreShadowsDisplay`, `ignoreShadowsSingleWindow`, `shouldBeOpaque`, and per-frame GPU `clipLayer` cropping via `SCStreamFrameInfo.boundingRect` & `CVPixelBuffer` `surfaceSize`.
- **Follows Antigravity Seamlessly**: Automatically tracks Antigravity's position, minimize/restore state, and **macOS Full Screen Spaces** via `CADisplayLink` bound to `NSScreen` and `NSWindowDelegate`.
- **Smart Z-Order Occlusion Masking**: Stays crisp when Antigravity is active, and dynamically masks overlapped regions with click-through (`CAShapeLayer`) when another app window sits in front of Antigravity.
- **Locked-Aspect-Ratio Corner Resizing**: Drag any corner to resize the PiP window smoothly without jitter.

### 2. Native Antigravity Settings → App Live Toggles
Control **Computer Use** and **Picture-in-Picture Preview (畫中畫預覽)** directly inside **Antigravity → Settings → App** (`設定 → 應用`):
- Automatically injects native-styled toggle rows (`#ag-cua-app-settings-group`) into Antigravity's **Settings → App** screen via CDP (`antigravity-settings-bridge.mjs` on `127.0.0.1:19847`).
- Persisted in `~/.gemini/config/computer-use-settings.json` and watched live by the MCP server (`fs.watchFile`): turning either switch **OFF** immediately blocks protected tool calls and closes any active PiP preview (`preview_stop`).

### 3. Complete 18-Tool macOS + Browser Computer Use Suite
- **macOS Desktop**: `get_state`, `list_apps`, `launch_app`, `list_windows`, `manage_windows`, `get_window_state`, `window_action`, `preview`, `permissions`
- **Live Browsers (Extension-First + Safari)**: `browser_list`, `browser_open_tab`, `browser_tab_state`, `browser_tab_action`, `browser_manage`
- **Fluid Virtual Cursor, Batch & Persistent REPL**: `cursor_control`, `batch_execute`, `js` (`cua_repl`), `js_reset`

---

## 📋 Requirements

- **macOS 14.0+ (Sonoma or newer)** recommended for `ScreenCaptureKit` display-level `WKWebView` & PiP capture (minimum macOS 13.0)
- **Google Antigravity** installed on your Mac
- **Node.js `>= 22.0.0`** (zero `npm install` dependencies required)
- *(Optional)* **Xcode Command Line Tools** (`xcode-select --install`) to recompile `native/MacCUAHelper.swift` & `native/PiPPanel.swift` from source (a prebuilt Universal `arm64` + `x86_64` binary is already bundled at `bin/mac-cua-helper`)

---

## 🚀 Installation

### Option A — 1-Command Terminal Install

```bash
git clone https://github.com/AkiNoYo-desu/antigravity-computer-use-pip.git ~/antigravity-computer-use-pip
cd ~/antigravity-computer-use-pip
chmod +x install.sh uninstall.sh
./install.sh
```

`./install.sh` automatically:
1. Clears macOS Gatekeeper quarantine attributes if needed.
2. Finds Node.js `>= 22` (`PATH`, Homebrew, `nvm`, `fnm`, `volta`, `asdf`, `mise`).
3. Builds the universal `bin/mac-cua-helper` binary if `swiftc` is available (or uses the prebuilt universal binary).
4. Installs `com.antigravity.browser_bridge.json` into `NativeMessagingHosts` for Brave, Chrome, Chrome Canary, Chromium, Edge, Arc, Vivaldi, and Opera.
5. Symlinks the **Antigravity Mac Pilot** plugin bundle (`plugin/` → `~/.gemini/config/plugins/antigravity-computer-use`).
6. Registers `"computer-use"` in `~/.gemini/config/mcp_config.json` and verifies all tools over stdio.

### Option B — Ask Antigravity to Install It

Paste this into an Antigravity chat:

> Clone `https://github.com/AkiNoYo-desu/antigravity-computer-use-pip.git` into `~/antigravity-computer-use-pip`, run `chmod +x install.sh && ./install.sh --no-prompt-permissions`, and verify the MCP tools pass.

---

## 🌐 Optional: "Antigravity in Chrome / Brave" Side Panel Extension

1. Open `brave://extensions` (or `chrome://extensions` / `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `~/antigravity-computer-use-pip/extension`.
4. Press **`Cmd + Shift + .`** or click the Antigravity icon to open the docked Side Panel.

---

## 🔐 One-Time macOS Permissions

Because Antigravity launches `computer-use` as a child process:
1. **System Settings → Privacy & Security → Accessibility** → Enable **Antigravity**.
2. **System Settings → Privacy & Security → Screen & System Audio Recording** → Enable **Antigravity**.
3. Quit (`Cmd + Q`) and reopen **Antigravity** once.

> **Note:** To use the live **Settings → App** toggle injection, Antigravity should be launched with remote debugging enabled (`--remote-debugging-port`, which writes `DevToolsActivePort`). When `server.mjs` starts, it automatically ensures `scripts/antigravity-settings-bridge.mjs` is running in the background.

---

## 🧪 Try It Out

- **Picture-in-Picture Preview:**
  > *"Find the Clash Verge window with `list_windows`, open its Picture-in-Picture preview with `preview`, and report the `preview` status."*
- **Desktop Automation + Virtual Cursor:**
  > *"Open Calculator and compute `19 × 23` using `computer-use`."*
- **Settings → App Toggles:**
  > Open **Antigravity → Settings → App** (`設定 → 應用`), toggle **Picture-in-Picture Preview** or **Computer Use**, and observe immediate live enforcement.

---

## 📁 Repository Structure

```text
antigravity-computer-use-pip/
├── install.sh                               # Turnkey macOS installer
├── uninstall.sh                             # Clean uninstaller
├── package.json                             # Zero-dependency ESM package (Node >= 22)
├── bin/
│   ├── mac-cua-helper                       # Universal (arm64 + x86_64) native macOS + PiP binary
│   └── antigravity-native-host.mjs          # Native Messaging <-> Unix socket bridge
├── native/
│   ├── MacCUAHelper.swift                   # AppKit / AXUIElement / CGEvent / ScreenCaptureKit engine
│   └── PiPPanel.swift                       # Host-attached PiP controller, occlusion mask & SCStream crop
├── plugin/                                  # Antigravity Plugin bundle
│   ├── plugin.json                          # Plugin manifest ("Antigravity Mac Pilot")
│   ├── assets/logo.png                      # Plugin icon
│   ├── rules/AGENTS.md                      # Always-on routing & safety rules
│   └── skills/                              # computer-use & browser-control skills
├── scripts/
│   ├── build-native.mjs                     # Universal Swift compiler + ad-hoc codesigner
│   ├── setup-antigravity.mjs                # MCP, NativeMessagingHosts & plugin installer
│   └── antigravity-settings-bridge.mjs      # Settings -> App live toggle CDP injector + HTTP API
├── src/
│   ├── server.mjs                           # MCP stdio server & 18-tool router
│   ├── settings-store.mjs                   # Persistent ~/.gemini/config/computer-use-settings.json
│   ├── mac-bridge.mjs                       # Persistent JSON-lines bridge to mac-cua-helper
│   ├── extension-bridge.mjs                 # Extension Unix socket client
│   ├── cdp-client.mjs                       # Extension-First + CDP + Safari controller
│   ├── browser-ax.mjs                       # DOM/AX indexer + virtual cursor
│   ├── cua-repl.mjs                         # Persistent cua_repl VM
│   ├── safety-policy.mjs                    # Sensitive URL & CAPTCHA handoff guardrails
│   ├── diff.mjs                             # Compact AX diff tracker
│   ├── keys.mjs                             # Key chord parser
│   └── protocol.mjs                         # JSON-RPC 2.0 MCP stdio transport
├── extension/                               # Unpacked MV3 Chrome/Brave Side Panel extension
└── test/                                    # Unit & macOS integration test suite
```

---

## 🛠️ Commands

```bash
npm run check         # Verify MCP server & macOS permissions without modifying config
npm run build:native  # Recompile universal binary (arm64 + x86_64) from Swift sources
npm test              # Run unit + macOS integration tests
./uninstall.sh        # Remove MCP entry, NativeMessagingHosts, and plugin symlink
```

---

## 🙏 Credits & License

- Upstream base: [`Cassius-stack/antigravity-codex-computer-control`](https://github.com/Cassius-stack/antigravity-codex-computer-control)
- Licensed under the **MIT License** ([LICENSE](./LICENSE)).
