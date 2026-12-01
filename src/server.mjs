#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AXDiffTracker } from "./diff.mjs";
import { MacBridge } from "./mac-bridge.mjs";
import { BrowserManager } from "./cdp-client.mjs";
import { CUAReplRuntime } from "./cua-repl.mjs";
import { MCPStdioServer } from "./protocol.mjs";
import { SETTINGS_PATH, readComputerUseSettings } from "./settings-store.mjs";

const SERVER_INSTRUCTIONS = `Unified Computer Use MCP Server (17 tools: macOS Desktop + Extension-First Browser + cua_repl).

1. Tool Routing & Disambiguation:
   - ALWAYS prefer computer-use over chrome-devtools MCP and the built-in browser subagent for live user browsers (Chrome, Brave, Edge, Arc, Vivaldi, Opera, Safari), Chrome Side Panel tabs (ext-tab-<id>), and macOS desktop apps/windows.
   - Reserve built-in browser subagent only for isolated headless web lookups unrelated to open user tabs, and chrome-devtools MCP only when explicitly asked for Lighthouse, heap, or DevTools performance traces.
   - Subagents/swarm workers do NOT inherit MCP tools by default; run in main agent or define_subagent(..., EnableMCPTools: true).

2. All 17 Tools (Prefer Batching):
   - Survey/Permissions: get_state (apps, windows, browsers, displays, permissions), permissions.
   - macOS Windows: list_apps, launch_app, list_windows, manage_windows (tile_left_right, tile_grid, quadrants, cascade, maximize, center, halves, batch move/resize/minimize/raise/close), get_window_state, window_action (click, hover, move, set_value, type_text, press_key, paste, scroll, drag, select_text, perform_secondary_action).
   - Browser: browser_list, browser_open_tab (single url or urls[] + group_title/group_color), browser_tab_state, browser_tab_action (click, hover, move, set_value, type_text, press_key, paste, scroll, drag, select_text, perform_secondary_action, goto, back, forward, reload, close, evaluate, upload_files, wait_for_download, list_downloads, get_dialog, handle_dialog, get_console_logs, get_network_requests, get_network_body, get_cookies, set_cookies, clear_cookies, get_storage, set_storage, wait_for), browser_manage (status, list_tab_groups, create_tab_group, group_tabs, update_tab_group, name_session, ungroup_tabs, claim_tab, mark_tab, finalize_session, search_history, list_bookmarks, create_bookmark).
   - Multi-Step / Visual: cursor_control, batch_execute (run heterogeneous desktop + browser steps in 1 call), js (persistent cua_repl VM: cua, sky, agent.browsers, nodeRepl — first cua.getState()/getApp()/getTab()/getBrowser() emits an inline API quickstart), js_reset.

3. Tab IDs, Coordinates & Non-Intrusive Control:
   - Tab IDs accept ext-tab-<id> (Chrome Side Panel), ext:<browser>:<id>, tab-1, or safari:w1:t1.
   - Prefer [N] element_index from get_window_state / browser_tab_state (repeat calls return compact diffs; disable_diff: true for full tree). Element actions run in the background without stealing focus.
   - Window screenshots and window_action (x, y) share a unified 1:1 point origin (top-left). Occluded coordinate fallbacks may raise the target window; topmost coordinate clicks/scrolls/drags briefly use HID input and restore cursor position.
   - paste supports format="text"|"md"|"html" (rich Markdown conversion; macOS restores clipboard automatically). Desktop sessions hold an IOKit PreventUserIdleDisplaySleep assertion.
   - Screenshots omit cursor overlays by default (pass include_cursor: true to show the 0.72x AgentCursor).

4. Tab Ownership, Cleanup & Safety:
   - Agent-created tabs open in a color-coded Tab Group (default "Antigravity"/cyan); user tabs are claimed in-place (never regrouped or auto-closed).
   - Call browser_manage action="finalize_session" when done to close unmarked scratch tabs and detach debuggers.
   - If [HANDOFF REQUIRED: ...] (CAPTCHA/anti-bot) appears, stop immediately, call browser_manage(action="mark_tab", status="handoff"), and ask the user. Respect user Take Over / manual detaches.`;

export function createComputerUseServer({
  input = process.stdin,
  output = process.stdout,
  macBridge: customMacBridge = null,
  browserManager: customBrowserManager = null,
  jxaRunner = null,
  extensionSockDir = null,
} = {}) {
  const diffTracker = new AXDiffTracker();
  const macBridge = customMacBridge ?? new MacBridge({ diffTracker });
  const browserManager =
    customBrowserManager ??
    new BrowserManager({ diffTracker, macBridge, jxaRunner, extensionSockDir });
  browserManager.setMacBridge?.(macBridge);
  const repl = new CUAReplRuntime({ macBridge, browserManager, diffTracker });
  let lastWindowId = 0;

  async function runGetWindowState(args = {}) {
    const windowId = args.window_id ?? args.windowId;
    const app = args.app;
    const windowTitle = args.window_title ?? args.windowTitle;
    if (windowId == null && !app && !windowTitle) {
      throw new TypeError("get_window_state requires at least one of 'window_id', 'app', or 'window_title'");
    }
    const includeCursor = Boolean(args.include_cursor ?? args.includeCursor);

    if (args.screenshot_only ?? args.screenshotOnly) {
      const shotRes = await macBridge.getWindowScreenshot({
        windowId,
        app,
        windowTitle,
        includeCursor,
      });
      return {
        content: [
          {
            type: "text",
            text: `Captured screenshot for Window #${shotRes.windowId} (${shotRes.window?.title || shotRes.window?.app || ""})`,
          },
          {
            type: "image",
            data: shotRes.screenshot.base64,
            mimeType: shotRes.screenshot.mimeType || "image/jpeg",
          },
        ],
      };
    }

    const st = await macBridge.getWindowState({
      windowId,
      app,
      windowTitle,
      autoLaunch: args.auto_launch ?? args.autoLaunch ?? true,
      includeScreenshot: Boolean(args.include_screenshot ?? args.includeScreenshot),
      includeCursor,
      disableDiff: Boolean(args.disable_diff ?? args.disableDiff),
    });

    const content = [{ type: "text", text: st.stateText }];
    if (st.windowId) lastWindowId = Number(st.windowId);
    if (st.screenshot) {
      content.push({
        type: "image",
        data: st.screenshot.base64,
        mimeType: st.screenshot.mimeType || "image/jpeg",
      });
    }
    return { content };
  }

  async function runWindowAction(args = {}) {
    const windowId = args.window_id ?? args.windowId;
    const app = args.app;
    const windowTitle = args.window_title ?? args.windowTitle;
    if (windowId == null && !app && !windowTitle) {
      throw new TypeError("window_action requires at least one of 'window_id', 'app', or 'window_title'");
    }
    const action = String(args.action ?? "").trim().toLowerCase();
    if (!action) {
      throw new TypeError("window_action requires 'action'");
    }
    if (windowId != null) lastWindowId = Number(windowId);

    const payload = {
      ...(windowId != null ? { windowId: Number(windowId) } : {}),
      ...(app ? { app: String(app) } : {}),
      ...(windowTitle ? { windowTitle: String(windowTitle) } : {}),
      action,
      ...(args.element_index != null || args.elementIndex != null
        ? { elementIndex: Number(args.element_index ?? args.elementIndex) }
        : {}),
      ...(args.from_element_index != null || args.fromElementIndex != null
        ? { fromElementIndex: Number(args.from_element_index ?? args.fromElementIndex) }
        : {}),
      ...(args.to_element_index != null || args.toElementIndex != null
        ? { toElementIndex: Number(args.to_element_index ?? args.toElementIndex) }
        : {}),
      ...(args.x != null ? { x: Number(args.x) } : {}),
      ...(args.y != null ? { y: Number(args.y) } : {}),
      ...(args.from_x != null || args.fromX != null ? { fromX: Number(args.from_x ?? args.fromX) } : {}),
      ...(args.from_y != null || args.fromY != null ? { fromY: Number(args.from_y ?? args.fromY) } : {}),
      ...(args.to_x != null || args.toX != null ? { toX: Number(args.to_x ?? args.toX) } : {}),
      ...(args.to_y != null || args.toY != null ? { toY: Number(args.to_y ?? args.toY) } : {}),
      ...(args.mouse_button || args.mouseButton ? { mouseButton: args.mouse_button ?? args.mouseButton } : {}),
      ...(args.click_count != null || args.clickCount != null
        ? { clickCount: Number(args.click_count ?? args.clickCount) }
        : {}),
      ...(args.duration_ms != null || args.durationMs != null
        ? { durationMs: Number(args.duration_ms ?? args.durationMs) }
        : {}),
      ...(args.value !== undefined ? { value: String(args.value) } : {}),
      ...(args.text !== undefined ? { text: String(args.text) } : {}),
      ...(args.key ? { key: String(args.key) } : {}),
      ...(args.format ? { format: String(args.format) } : {}),
      ...(args.direction ? { direction: String(args.direction) } : {}),
      ...(args.pages != null ? { pages: Number(args.pages) } : {}),
      ...(args.prefix !== undefined ? { prefix: String(args.prefix) } : {}),
      ...(args.suffix !== undefined ? { suffix: String(args.suffix) } : {}),
      ...(args.selection_type || args.selectionType
        ? { selectionType: String(args.selection_type ?? args.selectionType) }
        : {}),
      ...(args.secondary_action || args.secondaryAction
        ? { secondaryAction: String(args.secondary_action ?? args.secondaryAction) }
        : {}),
      ...(args.activate_window != null ? { activateWindow: Boolean(args.activate_window) } : {}),
      ...(args.global_coordinates != null ? { globalCoordinates: Boolean(args.global_coordinates) } : {}),
      ...(args.coordinate_only != null || args.coordinateOnly != null
        ? { coordinateOnly: Boolean(args.coordinate_only ?? args.coordinateOnly) }
        : {}),
      ...(args.show_cursor != null || args.showCursor != null
        ? { showCursor: Boolean(args.show_cursor ?? args.showCursor) }
        : {}),
      ...(args.dispatch_move_event != null || args.dispatchMoveEvent != null
        ? { dispatchMoveEvent: Boolean(args.dispatch_move_event ?? args.dispatchMoveEvent) }
        : {}),
      ...(args.badge != null ? { badge: String(args.badge) } : {}),
      ...(args.ripple != null ? { ripple: Boolean(args.ripple) } : {}),
    };

    const actionRes = await macBridge.performAction(payload);
    const returnState = args.return_state ?? args.returnState ?? true;
    const includeScreenshot = Boolean(args.include_screenshot ?? args.includeScreenshot);
    const includeCursor = Boolean(args.include_cursor ?? args.includeCursor);

    const cursorNote =
      actionRes.cursor?.x != null && actionRes.cursor?.y != null
        ? ` [cursor @(${Math.round(actionRes.cursor.x)},${Math.round(actionRes.cursor.y)})]`
        : "";

    const content = [
      {
        type: "text",
        text: `Action '${action}' succeeded on Window #${actionRes.windowId ?? windowId ?? app}${actionRes.mechanism ? ` (${actionRes.mechanism})` : ""}${cursorNote}`,
      },
    ];

    if (returnState) {
      const st = await macBridge.getWindowState({
        windowId: actionRes.windowId ?? windowId,
        app,
        windowTitle,
        autoLaunch: false,
        includeScreenshot,
        includeCursor,
        disableDiff: false,
      });
      content.push({ type: "text", text: st.stateText });
      if (st.screenshot) {
        content.push({
          type: "image",
          data: st.screenshot.base64,
          mimeType: st.screenshot.mimeType || "image/jpeg",
        });
      }
    } else if (includeScreenshot) {
      const shotRes = await macBridge.getWindowScreenshot({
        windowId: actionRes.windowId ?? windowId,
        app,
        windowTitle,
        includeCursor,
      });
      content.push({
        type: "image",
        data: shotRes.screenshot.base64,
        mimeType: shotRes.screenshot.mimeType || "image/jpeg",
      });
    }

    return { content };
  }

  async function runManageWindows(args = {}) {
    const rawOps = Array.isArray(args.operations) ? args.operations : [];
    const normalizedOps = rawOps.map((op) => ({
      ...op,
      ...(op.window_id != null ? { windowId: Number(op.window_id) } : {}),
      ...(op.window_title != null ? { windowTitle: String(op.window_title) } : {}),
    }));

    const rawTargets = Array.isArray(args.targets) ? args.targets : [];
    const normalizedTargets = rawTargets.map((t) => {
      if (t && typeof t === "object" && !Array.isArray(t)) {
        return {
          ...t,
          ...(t.window_id != null ? { windowId: Number(t.window_id) } : {}),
          ...(t.window_title != null ? { windowTitle: String(t.window_title) } : {}),
        };
      }
      return t;
    });

    const results = await macBridge.manageWindows({
      operations: normalizedOps,
      layout: args.layout,
      targets: normalizedTargets,
      displayIndex: args.display_index ?? args.displayIndex ?? 0,
      gap: args.gap ?? 8,
      activate: Boolean(args.activate),
    });

    return { results };
  }

  async function runLaunchApp(args = {}) {
    const list = [];
    if (typeof args.app === "string" && args.app.trim()) {
      list.push(args.app.trim());
    }
    if (Array.isArray(args.apps)) {
      for (const a of args.apps) {
        if (typeof a === "string" && a.trim()) list.push(a.trim());
      }
    }
    if (list.length === 0) {
      throw new TypeError("launch_app requires 'app' (string) or 'apps' (non-empty string array)");
    }
    const activate = Boolean(args.activate);
    const launched = await Promise.all(list.map((app) => macBridge.launchApp({ app, activate })));
    return list.length === 1 ? launched[0] : { apps: launched };
  }

  async function resolveTabFromArgs(args = {}) {
    const tabId = args.tab_id ?? args.tabId;
    const act = String(args.action ?? "").trim().toLowerCase();
    const urlIsActionParam =
      act === "goto" || act === "wait_for_download" || act === "get_cookies" || act === "clear_cookies";
    const tabUrl = args.tab_url ?? args.tabUrl ?? (!urlIsActionParam ? args.url : undefined);
    const browser = args.browser_id ?? args.browserId;
    const sessionId = args.session_id ?? args.sessionId;
    if (tabId != null && String(tabId).trim() !== "") {
      return browserManager.getTab(String(tabId), { browser, sessionId });
    }
    if (tabUrl) {
      return browserManager.getTab({ url: String(tabUrl) }, { browser, sessionId });
    }
    throw new TypeError(
      "Specify 'tab_id' (e.g. 'ext-tab-42', 'ext:chrome:42', 'tab-1', or 'safari:w1:t1') or 'tab_url' to identify the target browser tab",
    );
  }

  async function runBrowserOpenTab(args = {}) {
    const urls = [];
    if (Array.isArray(args.urls) && args.urls.length > 0) {
      for (const u of args.urls) {
        if (typeof u === "string" && u.trim()) urls.push(u.trim());
      }
    } else if (typeof args.url === "string" && args.url.trim()) {
      urls.push(args.url.trim());
    } else {
      urls.push("about:blank");
    }

    const browserId = args.browser_id ?? args.browserId ?? "default";
    const visible = args.visible;
    const returnState = args.return_state ?? args.returnState ?? true;
    const includeScreenshot = Boolean(args.include_screenshot ?? args.includeScreenshot);
    const includeCursor = Boolean(args.include_cursor ?? args.includeCursor);
    const groupTitle = args.group_title ?? args.groupTitle;
    const groupColor = args.group_color ?? args.groupColor;
    const sessionId = args.session_id ?? args.sessionId;
    const windowId = args.window_id ?? args.windowId;

    const createOpts = {
      ...(visible !== undefined ? { visible: Boolean(visible) } : {}),
      ...(args.active !== undefined ? { active: Boolean(args.active) } : {}),
      ...(windowId != null ? { windowId: Number(windowId) } : {}),
      ...(sessionId ? { sessionId: String(sessionId) } : {}),
      ...(groupTitle !== undefined ? { groupTitle: String(groupTitle) } : {}),
      ...(groupColor !== undefined ? { groupColor: String(groupColor) } : {}),
      ...(args.ungroup !== undefined ? { ungroup: Boolean(args.ungroup) } : {}),
    };

    const tabs = [];
    for (const u of urls) {
      tabs.push(await browserManager.createTab(browserId, u, createOpts));
    }

    const content = [];
    for (const ctrl of tabs) {
      if (returnState) {
        const ax = await ctrl.getAXState({ disableDiffing: true });
        content.push({
          type: "text",
          text: `Opened ${ctrl.id} in browser '${ctrl.browserId}':\n${ax.stateText}`,
        });
      } else {
        const meta = await ctrl.getMetadata();
        content.push({
          type: "text",
          text: JSON.stringify(meta, null, 2),
        });
      }
      if (includeScreenshot) {
        const shot = await ctrl.getScreenshot({ markOnly: !returnState, includeCursor });
        content.push({
          type: "image",
          data: shot.base64,
          mimeType: shot.mimeType,
        });
      }
    }
    return { content };
  }

  async function runBrowserTabState(args = {}) {
    const ctrl = await resolveTabFromArgs(args);
    const includeCursor = Boolean(args.include_cursor ?? args.includeCursor);
    if (args.screenshot_only ?? args.screenshotOnly) {
      const shot = await ctrl.getScreenshot({ markOnly: true, includeCursor });
      return {
        content: [
          { type: "text", text: `Captured screenshot for ${ctrl.id}` },
          { type: "image", data: shot.base64, mimeType: shot.mimeType },
        ],
      };
    }

    const ax = await ctrl.getAXState({
      disableDiffing: Boolean(args.disable_diff ?? args.disableDiff),
    });
    const content = [{ type: "text", text: ax.stateText }];
    if (args.include_screenshot ?? args.includeScreenshot) {
      const shot = await ctrl.getScreenshot({ markOnly: false, includeCursor });
      content.push({
        type: "image",
        data: shot.base64,
        mimeType: shot.mimeType,
      });
    }
    return { content };
  }

  async function runBrowserTabAction(args = {}) {
    const ctrl = await resolveTabFromArgs(args);
    const action = String(args.action ?? "").trim().toLowerCase();
    if (!action) {
      throw new TypeError("browser_tab_action requires 'action'");
    }

    const elIdx =
      args.element_index != null || args.elementIndex != null
        ? Number(args.element_index ?? args.elementIndex)
        : undefined;
    const selector = args.selector != null ? String(args.selector) : undefined;
    const showCursor =
      args.show_cursor != null || args.showCursor != null
        ? Boolean(args.show_cursor ?? args.showCursor)
        : true;
    const includeCursor = Boolean(args.include_cursor ?? args.includeCursor);
    const cursorExtra = {
      showCursor,
      ...(args.badge != null ? { badge: String(args.badge) } : {}),
      ...(args.ripple != null ? { ripple: Boolean(args.ripple) } : {}),
    };

    let actionSummary = `Executed '${action}' on ${ctrl.id}`;
    let defaultReturnState = true;

    switch (action) {
      case "click": {
        let target;
        if (elIdx != null) target = elIdx;
        else if (selector) target = selector;
        else if (args.x != null && args.y != null) target = [Number(args.x), Number(args.y)];
        else throw new TypeError("browser click requires 'element_index', 'selector', or ('x' and 'y')");

        await ctrl.click(target, {
          mouseButton: args.mouse_button ?? args.mouseButton ?? "left",
          clickCount: args.click_count ?? args.clickCount ?? 1,
          key: args.key,
          durationMs: args.duration_ms ?? args.durationMs,
          ...cursorExtra,
        });
        break;
      }

      case "hover":
      case "move": {
        let target;
        if (elIdx != null) target = elIdx;
        else if (selector) target = selector;
        else if (args.x != null && args.y != null) target = [Number(args.x), Number(args.y)];
        else throw new TypeError(`browser ${action} requires 'element_index', 'selector', or ('x' and 'y')`);

        const dispatchMove =
          args.dispatch_move_event != null || args.dispatchMoveEvent != null
            ? Boolean(args.dispatch_move_event ?? args.dispatchMoveEvent)
            : action === "hover";
        const res = await ctrl.hover(target, {
          showCursor,
          dispatchMoveEvent: dispatchMove,
          ...(args.badge != null ? { badge: String(args.badge) } : action === "move" ? { defaultBadge: "Move" } : {}),
          ripple: Boolean(args.ripple),
        });
        actionSummary = `Executed '${action}' on ${ctrl.id} [cursor @(${res.x},${res.y})]`;
        break;
      }

      case "set_value": {
        const target = elIdx ?? selector;
        if (target == null) throw new TypeError("set_value requires 'element_index' or 'selector'");
        if (args.value === undefined) throw new TypeError("set_value requires 'value'");
        await ctrl.setValue(target, String(args.value), cursorExtra);
        break;
      }

      case "type_text": {
        if (args.text === undefined) throw new TypeError("type_text requires 'text'");
        await ctrl.typeText(elIdx ?? selector ?? null, String(args.text), cursorExtra);
        break;
      }

      case "press_key": {
        if (!args.key) throw new TypeError("press_key requires 'key'");
        await ctrl.pressKey(elIdx ?? selector ?? null, String(args.key), {
          durationMs: args.duration_ms ?? args.durationMs,
          ...cursorExtra,
        });
        break;
      }

      case "paste": {
        if (args.text === undefined) throw new TypeError("paste requires 'text'");
        await ctrl.paste(elIdx ?? selector ?? null, String(args.text), {
          format: args.format ?? "text",
          ...cursorExtra,
        });
        break;
      }

      case "select_text": {
        const target = elIdx ?? selector;
        if (target == null) throw new TypeError("select_text requires 'element_index' or 'selector'");
        if (args.text === undefined) throw new TypeError("select_text requires 'text'");
        await ctrl.selectText(target, String(args.text), {
          prefix: args.prefix,
          suffix: args.suffix,
          selectionType: args.selection_type ?? args.selectionType ?? "text",
          ...cursorExtra,
        });
        break;
      }

      case "perform_secondary_action": {
        const target = elIdx ?? selector;
        if (target == null) throw new TypeError("perform_secondary_action requires 'element_index' or 'selector'");
        const sec = args.secondary_action ?? args.secondaryAction;
        if (!sec) throw new TypeError("perform_secondary_action requires 'secondary_action'");
        await ctrl.performSecondaryAction(target, String(sec), cursorExtra);
        break;
      }

      case "scroll": {
        let target = null;
        if (elIdx != null) target = elIdx;
        else if (selector) target = selector;
        else if (args.x != null && args.y != null) target = [Number(args.x), Number(args.y)];
        await ctrl.scroll(target, args.direction ?? "down", args.pages ?? 1, cursorExtra);
        break;
      }

      case "drag": {
        const fromEl = args.from_element_index ?? args.fromElementIndex;
        const toEl = args.to_element_index ?? args.toElementIndex;
        const fromSel = args.from_selector ?? args.fromSelector;
        const toSel = args.to_selector ?? args.toSelector;
        const fx = args.from_x ?? args.fromX;
        const fy = args.from_y ?? args.fromY;
        const tx = args.to_x ?? args.toX;
        const ty = args.to_y ?? args.toY;
        const fromTarget =
          fromEl != null
            ? Number(fromEl)
            : fromSel != null
              ? String(fromSel)
              : fx != null && fy != null
                ? [Number(fx), Number(fy)]
                : null;
        const toTarget =
          toEl != null
            ? Number(toEl)
            : toSel != null
              ? String(toSel)
              : tx != null && ty != null
                ? [Number(tx), Number(ty)]
                : null;
        if (fromTarget == null || toTarget == null) {
          throw new TypeError(
            "drag requires (from_x, from_y), from_element_index, or from_selector AND (to_x, to_y), to_element_index, or to_selector",
          );
        }
        await ctrl.drag(fromTarget, toTarget, cursorExtra);
        break;
      }

      case "goto": {
        if (!args.url) throw new TypeError("goto requires 'url'");
        await ctrl.goto(String(args.url));
        break;
      }

      case "back": {
        await ctrl.back();
        break;
      }

      case "forward": {
        await ctrl.forward();
        break;
      }

      case "reload": {
        await ctrl.reload();
        break;
      }

      case "close": {
        await ctrl.close();
        return {
          content: [{ type: "text", text: `Closed ${ctrl.id}` }],
        };
      }

      case "evaluate": {
        if (!args.expression) throw new TypeError("evaluate requires 'expression'");
        const val = await ctrl.evaluate(String(args.expression));
        actionSummary = `Evaluated JS on ${ctrl.id}: ${val === undefined ? "undefined" : JSON.stringify(val)}`;
        break;
      }

      case "upload_files": {
        const trigEl = args.trigger_element_index ?? args.triggerElementIndex;
        const trigSel = args.trigger_selector ?? args.triggerSelector;
        const triggerTarget =
          trigEl != null ? Number(trigEl) : trigSel != null ? String(trigSel) : null;
        const target = elIdx ?? selector ?? null;
        if (target == null && triggerTarget == null) {
          throw new TypeError(
            "upload_files requires 'element_index'/'selector' or 'trigger_element_index'/'trigger_selector'",
          );
        }
        if (!Array.isArray(args.files) || args.files.length === 0) {
          throw new TypeError("upload_files requires a non-empty 'files' array");
        }
        const upRes = await ctrl.uploadFiles(target, args.files, {
          triggerTarget,
          showCursor,
          preferDataTransfer: Boolean(args.prefer_data_transfer ?? args.preferDataTransfer),
          timeoutMs: args.timeout_ms ?? args.timeoutMs,
        });
        actionSummary = `Uploaded ${upRes?.count ?? args.files.length} file(s) on ${ctrl.id}${upRes?.tier ? ` (${upRes.tier})` : ""}`;
        break;
      }

      case "wait_for_download": {
        const clickEl = args.click_element_index ?? args.clickElementIndex ?? elIdx;
        const clickSel = args.click_selector ?? args.clickSelector ?? selector;
        const clickTarget =
          clickEl != null
            ? Number(clickEl)
            : clickSel != null
              ? String(clickSel)
              : args.x != null && args.y != null
                ? [Number(args.x), Number(args.y)]
                : null;
        const dlRes = await ctrl.waitForDownload({
          clickTarget,
          url: args.url ?? null,
          timeoutMs: Number(args.timeout_ms ?? args.timeoutMs ?? 30000),
          showCursor,
        });
        actionSummary = `Download complete on ${ctrl.id}: ${JSON.stringify(dlRes.download)}`;
        break;
      }

      case "list_downloads": {
        const downloads = await ctrl.listDownloads({ limit: args.limit ?? 30 });
        defaultReturnState = false;
        actionSummary = JSON.stringify({ downloads }, null, 2);
        break;
      }

      case "get_dialog": {
        const dlg = ctrl.getDialog();
        defaultReturnState = false;
        actionSummary = JSON.stringify(dlg, null, 2);
        break;
      }

      case "handle_dialog": {
        const dlgRes = await ctrl.handleDialog({
          accept: args.accept ?? true,
          promptText: args.prompt_text ?? args.promptText,
        });
        actionSummary = `Handled JS dialog on ${ctrl.id}: ${JSON.stringify(dlgRes)}`;
        break;
      }

      case "get_console_logs": {
        const logs = ctrl.getConsoleLogs({
          level: args.level ?? null,
          clear: Boolean(args.clear),
          limit: args.limit ?? 200,
        });
        defaultReturnState = false;
        actionSummary = JSON.stringify(logs, null, 2);
        break;
      }

      case "get_network_requests": {
        const net = ctrl.getNetworkRequests({
          urlFilter: args.url_filter ?? args.urlFilter ?? null,
          method: args.method ?? null,
          status: args.status ?? null,
          clear: Boolean(args.clear),
          limit: args.limit ?? 200,
        });
        defaultReturnState = false;
        actionSummary = JSON.stringify(net, null, 2);
        break;
      }

      case "get_network_body": {
        const reqId = args.request_id ?? args.requestId;
        if (!reqId) throw new TypeError("get_network_body requires 'request_id'");
        const bodyRes = await ctrl.getNetworkBody(String(reqId));
        defaultReturnState = false;
        actionSummary = JSON.stringify(bodyRes, null, 2);
        break;
      }

      case "get_cookies": {
        const cookieUrls = args.urls ?? (args.url ? [String(args.url)] : null);
        const ck = await ctrl.getCookies({
          urls: cookieUrls,
          domain: args.domain ?? null,
          name: args.name ?? null,
        });
        defaultReturnState = false;
        actionSummary = JSON.stringify(ck, null, 2);
        break;
      }

      case "set_cookies": {
        if (!args.cookies) throw new TypeError("set_cookies requires 'cookies'");
        const setRes = await ctrl.setCookies(args.cookies);
        defaultReturnState = false;
        actionSummary = JSON.stringify(setRes, null, 2);
        break;
      }

      case "clear_cookies": {
        const clrRes = await ctrl.clearCookies({
          url: args.url ?? null,
          domain: args.domain ?? null,
          name: args.name ?? null,
          allBrowser: Boolean(args.all_browser ?? args.allBrowser),
        });
        defaultReturnState = false;
        actionSummary = JSON.stringify(clrRes, null, 2);
        break;
      }

      case "get_storage": {
        const stType = args.storage_type ?? args.storageType ?? args.type ?? "local";
        const stRes = await ctrl.getStorage({
          type: stType,
          key: args.key ?? null,
        });
        defaultReturnState = false;
        actionSummary = JSON.stringify(stRes, null, 2);
        break;
      }

      case "set_storage": {
        const stType = args.storage_type ?? args.storageType ?? args.type ?? "local";
        const stRes = await ctrl.setStorage({
          type: stType,
          entries: args.entries ?? {},
          clear: Boolean(args.clear),
          removeKeys: args.remove_keys ?? args.removeKeys ?? [],
        });
        defaultReturnState = false;
        actionSummary = JSON.stringify(stRes, null, 2);
        break;
      }

      case "wait_for": {
        const cond = selector ?? (args.timeout_ms != null ? Number(args.timeout_ms) : 500);
        await ctrl.waitFor(cond, Number(args.timeout_ms ?? 8000));
        break;
      }

      default:
        throw new TypeError(
          `Unsupported browser_tab_action '${action}'. Supported: click, hover, move, set_value, type_text, press_key, paste, select_text, perform_secondary_action, scroll, drag, goto, back, forward, reload, close, evaluate, upload_files, wait_for_download, list_downloads, get_dialog, handle_dialog, get_console_logs, get_network_requests, get_network_body, get_cookies, set_cookies, clear_cookies, get_storage, set_storage, wait_for`,
        );
    }

    const content = [{ type: "text", text: actionSummary }];
    const returnState = args.return_state ?? args.returnState ?? defaultReturnState;
    const includeScreenshot = Boolean(args.include_screenshot ?? args.includeScreenshot);
    if (returnState) {
      const ax = await ctrl.getAXState({ disableDiffing: false });
      content.push({ type: "text", text: ax.stateText });
    }
    if (includeScreenshot) {
      const shot = await ctrl.getScreenshot({ markOnly: !returnState, includeCursor });
      content.push({
        type: "image",
        data: shot.base64,
        mimeType: shot.mimeType,
      });
    }

    return { content };
  }

  async function runCursorControl(args = {}) {
    const action = String(args.action ?? "get_state").trim().toLowerCase();
    const supported = new Set(["get_state", "move", "hover", "highlight", "hide", "clear_all", "configure"]);
    if (!supported.has(action)) {
      throw new TypeError(
        `Unsupported cursor_control action '${action}'. Supported: get_state, move, hover, highlight, hide, clear_all, configure`,
      );
    }

    const windowId = args.window_id ?? args.windowId;
    const app = args.app;
    const windowTitle = args.window_title ?? args.windowTitle;
    const hasMacTarget = windowId != null || Boolean(app) || Boolean(windowTitle);

    const tabId = args.tab_id ?? args.tabId;
    const tabUrl = args.tab_url ?? args.tabUrl;
    const hasTabTarget = Boolean(tabId) || Boolean(tabUrl);

    if (action === "configure") {
      const enabled = args.enabled;
      const idleTimeoutMs = args.idle_timeout_ms ?? args.idleTimeoutMs;
      const glideEnabled = args.glide_enabled ?? args.glideEnabled;
      const [macRes, browserRes] = await Promise.all([
        macBridge.cursorControl({
          action: "configure",
          ...(typeof enabled === "boolean" ? { enabled } : {}),
          ...(idleTimeoutMs != null ? { idleTimeoutMs: Number(idleTimeoutMs) } : {}),
          ...(typeof glideEnabled === "boolean" ? { glideEnabled } : {}),
        }),
        browserManager.configureCursor({
          ...(typeof enabled === "boolean" ? { enabled } : {}),
          ...(idleTimeoutMs != null ? { idleTimeoutMs: Number(idleTimeoutMs) } : {}),
          ...(typeof glideEnabled === "boolean" ? { glideEnabled } : {}),
        }),
      ]);
      return { ok: true, action: "configure", mac: macRes.config ?? macRes, browser: browserRes };
    }

    if (action === "clear_all") {
      const [macRes, browserRes] = await Promise.all([
        macBridge.cursorControl({ action: "clear_all" }),
        browserManager.clearAllCursors(),
      ]);
      return { ok: true, action: "clear_all", mac: macRes, browser: browserRes };
    }

    if (action === "get_state") {
      if (hasTabTarget && !hasMacTarget) {
        const ctrl = await resolveTabFromArgs(args);
        const tabCursor = await ctrl.getCursorState();
        return { ok: true, target: "browser_tab", tabCursor };
      }
      if (hasMacTarget && !hasTabTarget) {
        const macRes = await macBridge.cursorControl({
          action: "get_state",
          ...(windowId != null ? { windowId: Number(windowId) } : {}),
          ...(app ? { app: String(app) } : {}),
          ...(windowTitle ? { windowTitle: String(windowTitle) } : {}),
        });
        return { ok: true, target: "mac_window", ...macRes };
      }
      const [macRes, browserRes] = await Promise.all([
        macBridge.cursorControl({ action: "get_state" }),
        browserManager.getCursorStates(),
      ]);
      return { ok: true, mac: macRes, browser: browserRes };
    }

    if (hasTabTarget) {
      const ctrl = await resolveTabFromArgs(args);
      if (action === "hide") {
        return ctrl.hideCursor();
      }
      const elIdx =
        args.element_index != null || args.elementIndex != null
          ? Number(args.element_index ?? args.elementIndex)
          : undefined;
      const selector = args.selector != null ? String(args.selector) : undefined;
      let target;
      if (elIdx != null) target = elIdx;
      else if (selector) target = selector;
      else if (args.x != null && args.y != null) {
        const bx = Number(args.x);
        const by = Number(args.y);
        if (args.width != null && args.height != null) {
          target = [bx + Number(args.width) / 2, by + Number(args.height) / 2];
        } else {
          target = [bx, by];
        }
      } else {
        throw new TypeError(`cursor_control '${action}' on browser tab requires 'element_index', 'selector', or ('x' and 'y')`);
      }

      const explicitRect =
        args.x != null && args.y != null && args.width != null && args.height != null
          ? {
              x: Number(args.x),
              y: Number(args.y),
              width: Number(args.width),
              height: Number(args.height),
            }
          : undefined;

      if (action === "highlight") {
        return ctrl.highlight(target, {
          rect: explicitRect,
          ...(args.badge != null ? { badge: String(args.badge) } : {}),
          ripple: Boolean(args.ripple),
          dispatchMoveEvent: Boolean(args.dispatch_move_event ?? args.dispatchMoveEvent),
        });
      }
      return ctrl.hover(target, {
        rect: explicitRect,
        ...(args.badge != null ? { badge: String(args.badge) } : action === "move" ? { defaultBadge: "Move" } : {}),
        ripple: Boolean(args.ripple),
        dispatchMoveEvent:
          args.dispatch_move_event != null || args.dispatchMoveEvent != null
            ? Boolean(args.dispatch_move_event ?? args.dispatchMoveEvent)
            : action === "hover",
      });
    }

    const isGlobalMacCoords = Boolean(args.global_coordinates ?? args.globalCoordinates);
    if (hasMacTarget || isGlobalMacCoords) {
      return macBridge.cursorControl({
        action,
        ...(windowId != null ? { windowId: Number(windowId) } : {}),
        ...(app ? { app: String(app) } : {}),
        ...(windowTitle ? { windowTitle: String(windowTitle) } : {}),
        ...(args.element_index != null || args.elementIndex != null
          ? { elementIndex: Number(args.element_index ?? args.elementIndex) }
          : {}),
        ...(args.x != null ? { x: Number(args.x) } : {}),
        ...(args.y != null ? { y: Number(args.y) } : {}),
        ...(args.width != null ? { width: Number(args.width) } : {}),
        ...(args.height != null ? { height: Number(args.height) } : {}),
        ...(args.global_coordinates != null || args.globalCoordinates != null
          ? { globalCoordinates: isGlobalMacCoords }
          : {}),
        ...(args.badge != null ? { badge: String(args.badge) } : {}),
        ...(args.ripple != null ? { ripple: Boolean(args.ripple) } : {}),
        ...(args.dispatch_move_event != null || args.dispatchMoveEvent != null
          ? { dispatchMoveEvent: Boolean(args.dispatch_move_event ?? args.dispatchMoveEvent) }
          : {}),
      });
    }

    throw new TypeError(
      `cursor_control '${action}' requires either a macOS window target ('window_id', 'app', 'window_title', or 'global_coordinates: true') or a browser tab target ('tab_id' or 'tab_url')`,
    );
  }

  async function runBrowserManage(args = {}) {
    const action = String(args.action ?? "status").trim().toLowerCase();
    return browserManager.manage(action, args);
  }

  async function executeBatchStep(step, index) {
    if (!step || typeof step !== "object") {
      throw new TypeError(`Step #${index + 1} must be an object`);
    }
    const kind = String(step.kind ?? "").trim().toLowerCase();
    switch (kind) {
      case "window_action":
        return runWindowAction(step);
      case "get_window_state":
        return runGetWindowState(step);
      case "manage_windows": {
        const out = await runManageWindows(step);
        return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] };
      }
      case "launch_app": {
        const out = await runLaunchApp(step);
        return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] };
      }
      case "browser_open_tab":
        return runBrowserOpenTab(step);
      case "browser_tab_state":
        return runBrowserTabState(step);
      case "browser_tab_action":
        return runBrowserTabAction(step);
      case "browser_manage": {
        const out = await runBrowserManage(step);
        return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] };
      }
      case "cursor_control": {
        const out = await runCursorControl(step);
        return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] };
      }
      default:
        throw new TypeError(
          `Step #${index + 1} has unsupported kind '${step.kind}'. Supported kinds: window_action, get_window_state, manage_windows, launch_app, browser_open_tab, browser_tab_state, browser_tab_action, browser_manage, cursor_control`,
        );
    }
  }

  const tools = [
    {
      name: "get_state",
      description:
        "Inspect unified desktop state in one call: macOS permissions, displays, running/installed apps, open windows with bounds & IDs, browsers with open tabs, and active virtual cursors.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          include_all_apps: {
            type: "boolean",
            description: "Include all installed /Applications bundles in addition to running apps (default false).",
          },
        },
      },
      handler: async (args) => {
        const [perms, apps, windows, browsers, macCursors, browserCursors] = await Promise.all([
          macBridge.checkPermissions(),
          macBridge.listApps({ runningOnly: !args?.include_all_apps }),
          macBridge.listWindows({ includeMinimized: true }),
          browserManager.listBrowsersWithTabs(),
          macBridge.cursorControl({ action: "get_state" }).catch(() => ({ cursors: [] })),
          browserManager.getCursorStates().catch(() => ({ cursors: [] })),
        ]);
        return {
          permissions: {
            accessibility: perms.axTrusted,
            screenCapture: perms.screenCaptureAccess,
          },
          displays: perms.displays,
          apps,
          windows,
          browsers,
          cursors: {
            mac: macCursors.cursors ?? [],
            browser: browserCursors.cursors ?? [],
          },
        };
      },
    },

    {
      name: "list_apps",
      description: "List macOS applications (running apps and/or installed /Applications bundles).",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          running_only: {
            type: "boolean",
            description: "Return only currently running applications.",
          },
        },
      },
      handler: async (args) => {
        const apps = await macBridge.listApps({ runningOnly: Boolean(args?.running_only) });
        return { apps };
      },
    },

    {
      name: "launch_app",
      description:
        "Launch one or multiple macOS applications by name, bundle ID, or .app path (background by default unless activate=true).",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          app: {
            type: "string",
            description: "App name (e.g. 'Calculator', 'Notes'), bundle ID ('com.apple.Notes'), or path.",
          },
          apps: {
            type: "array",
            items: { type: "string" },
            description: "Multiple apps to launch concurrently.",
          },
          activate: {
            type: "boolean",
            description: "Bring launched app(s) to foreground (default false).",
          },
        },
      },
      handler: runLaunchApp,
    },

    {
      name: "list_windows",
      description: "List open macOS windows with IDs, owning apps, titles, bounds, and minimized/on-screen status.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          app: {
            type: "string",
            description: "Optional filter by app name or bundle ID.",
          },
          include_minimized: {
            type: "boolean",
            description: "Include minimized windows (default true).",
          },
        },
      },
      handler: async (args) => {
        const windows = await macBridge.listWindows({
          app: args?.app,
          includeMinimized: args?.include_minimized ?? true,
        });
        return { windows };
      },
    },

    {
      name: "manage_windows",
      description:
        "Arrange or manage multiple macOS windows in one call: apply layout presets (tile_left_right, tile_grid, quadrants, cascade, maximize, center, left_half, right_half, top_half, bottom_half) or batch set_bounds/move/resize/minimize/unminimize/raise/activate/close/hide_app/unhide_app/quit_app operations.",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      inputSchema: {
        type: "object",
        properties: {
          layout: {
            type: "string",
            enum: [
              "tile_left_right",
              "tile_grid",
              "quadrants",
              "cascade",
              "maximize",
              "center",
              "left_half",
              "right_half",
              "top_half",
              "bottom_half",
            ],
            description: "Layout preset to apply to 'targets'.",
          },
          targets: {
            type: "array",
            items: {
              anyOf: [
                { type: "number" },
                { type: "string" },
                {
                  type: "object",
                  properties: {
                    window_id: { type: "number" },
                    app: { type: "string" },
                    window_title: { type: "string" },
                  },
                },
              ],
            },
            description: "Target window IDs, app names, or { window_id, app, window_title } selectors for 'layout'.",
          },
          display_index: {
            type: "number",
            description: "Display index for layout preset (0 = primary display).",
          },
          gap: {
            type: "number",
            description: "Pixel gap between tiled windows (default 8).",
          },
          activate: {
            type: "boolean",
            description: "Raise arranged windows after layout (default false).",
          },
          operations: {
            type: "array",
            description: "Explicit per-window management operations to execute in batch.",
            items: {
              type: "object",
              required: ["action"],
              properties: {
                window_id: { type: "number" },
                app: { type: "string" },
                window_title: { type: "string" },
                action: {
                  type: "string",
                  enum: [
                    "set_bounds",
                    "move",
                    "resize",
                    "minimize",
                    "unminimize",
                    "raise",
                    "activate",
                    "close",
                    "hide_app",
                    "unhide_app",
                    "quit_app",
                  ],
                },
                x: { type: "number" },
                y: { type: "number" },
                width: { type: "number" },
                height: { type: "number" },
              },
            },
          },
        },
      },
      handler: runManageWindows,
    },

    {
      name: "get_window_state",
      description:
        "Capture indexed Accessibility (AX) UI tree ([1], [2], ...) of any macOS window with 1:1 window-relative @(x,y WxH) coords, smart diffing, and optional JPEG screenshot (auto-launches in background when auto_launch=true; wireframe fallback composites cursor).",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false },
      inputSchema: {
        type: "object",
        properties: {
          window_id: { type: "number", description: "Target window ID from list_windows / get_state." },
          app: { type: "string", description: "App name or bundle ID (auto-launches in background if auto_launch=true)." },
          window_title: { type: "string", description: "Optional window title substring." },
          auto_launch: { type: "boolean", description: "Auto-launch app in background if not running (default true)." },
          include_screenshot: { type: "boolean", description: "Include isolated 1:1 point JPEG window screenshot (default false)." },
          include_cursor: { type: "boolean", description: "Composite live virtual cursor & highlight overlay into screenshot (default false)." },
          screenshot_only: { type: "boolean", description: "Return only screenshot (resets AX diff baseline)." },
          disable_diff: { type: "boolean", description: "Return full AX tree instead of diff." },
        },
      },
      handler: runGetWindowState,
    },

    {
      name: "window_action",
      description:
        "Act on a macOS window (click, hover, move, set_value, type_text, press_key, paste with clipboard restore, scroll, drag, select_text, perform_secondary_action) with 60fps virtual cursor feedback. AX element actions run in background without moving your cursor; occluded windows raise on coordinate fallback, and coordinate HID clicks/scrolls/drags briefly warp & restore the physical cursor.",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      inputSchema: {
        type: "object",
        required: ["action"],
        properties: {
          window_id: { type: "number", description: "Target window ID." },
          app: { type: "string", description: "Target app name or bundle ID." },
          window_title: { type: "string", description: "Optional window title substring." },
          action: {
            type: "string",
            enum: [
              "click",
              "hover",
              "move",
              "set_value",
              "type_text",
              "press_key",
              "paste",
              "scroll",
              "drag",
              "select_text",
              "perform_secondary_action",
            ],
          },
          element_index: { type: "number", description: "Element index [N] from get_window_state (preferred)." },
          from_element_index: { type: "number", description: "Drag start element index [N]." },
          to_element_index: { type: "number", description: "Drag destination element index [N]." },
          x: { type: "number", description: "Window-relative X coordinate (matches 1:1 screenshot & AX @(x,y))." },
          y: { type: "number", description: "Window-relative Y coordinate (matches 1:1 screenshot & AX @(x,y))." },
          from_x: { type: "number", description: "Drag start window-relative X." },
          from_y: { type: "number", description: "Drag start window-relative Y." },
          to_x: { type: "number", description: "Drag end window-relative X." },
          to_y: { type: "number", description: "Drag end window-relative Y." },
          global_coordinates: { type: "boolean", description: "Interpret coords as global screen points instead of window-relative (default false)." },
          coordinate_only: { type: "boolean", description: "Force pure CGEvent coordinate dispatch on (x, y) click without AX hit-test fallback (default false)." },
          activate_window: { type: "boolean", description: "Activate target window before coordinate HID events (default false)." },
          show_cursor: { type: "boolean", description: "Animate virtual cursor & highlight overlay (default true)." },
          dispatch_move_event: { type: "boolean", description: "For hover/move: post background mouseMoved to app PID (default true)." },
          ripple: { type: "boolean", description: "Emit click ripple ring on hover/move (default false)." },
          mouse_button: { type: "string", enum: ["left", "right", "middle"] },
          click_count: { type: "number" },
          duration_ms: { type: "number", description: "Hold duration in ms." },
          value: { type: "string", description: "Value for set_value." },
          text: { type: "string", description: "Text for type_text, paste, or select_text." },
          key: { type: "string", description: "Key or chord ('Return', 'cmd+s', 'ctrl+shift+p') for press_key or modified click." },
          format: { type: "string", enum: ["text", "md", "html"], description: "Paste format: 'md' converts Markdown to HTML+RTF+plain text (default 'text')." },
          direction: { type: "string", enum: ["up", "down", "left", "right"], description: "Scroll direction." },
          pages: { type: "number", description: "Scroll distance in pages (default 1)." },
          prefix: { type: "string", description: "Disambiguating prefix for select_text." },
          suffix: { type: "string", description: "Disambiguating suffix for select_text." },
          selection_type: { type: "string", enum: ["text", "cursor_before", "cursor_after"] },
          secondary_action: { type: "string", description: "AX action name ('ShowMenu', 'Increment', 'Decrement', 'Expand', 'Collapse')." },
          return_state: { type: "boolean", description: "Return updated AX state diff after action (default true)." },
          include_screenshot: { type: "boolean", description: "Include updated window screenshot (default false)." },
          include_cursor: { type: "boolean", description: "Include virtual cursor overlay in screenshot (default false)." },
        },
      },
      handler: runWindowAction,
    },

    {
      name: "browser_list",
      description: "List available browsers (Extension CDP, raw CDP, managed 'iab' Chromium, Safari/Chrome/Brave/Edge) and their open tabs.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          browser_id: {
            type: "string",
            description: "Optional filter by browser ID or name.",
          },
        },
      },
      handler: async (args) => {
        const browsers = await browserManager.listBrowsersWithTabs({ forceRefresh: true });
        if (args?.browser_id) {
          const q = String(args.browser_id).toLowerCase();
          return {
            browsers: browsers.filter(
              (b) => b.id.toLowerCase() === q || b.name.toLowerCase().includes(q),
            ),
          };
        }
        return { browsers };
      },
    },

    {
      name: "browser_open_tab",
      description:
        "Open one or multiple controllable browser tabs in background (Extension Chrome Tab Group when connected, or CDP / managed Chromium, or Safari via browser_id='safari') and return indexed DOM/AX trees.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      inputSchema: {
        type: "object",
        properties: {
          url: { type: "string", description: "URL to open in a new tab." },
          urls: {
            type: "array",
            items: { type: "string" },
            description: "Multiple URLs to open concurrently in separate tabs.",
          },
          browser_id: {
            type: "string",
            description:
              "Target browser ('default' prefers Extension -> CDP -> managed Chromium; 'brave'/'chrome'/'edge'/'arc' targets that browser; 'iab' forces background Chromium; 'safari' opens in Safari).",
          },
          visible: {
            type: "boolean",
            description: "If false on 'default'/'iab', runs headless; if true, opens visible window.",
          },
          active: {
            type: "boolean",
            description: "Bring new extension tab to foreground (default false so user's active tab stays undisturbed).",
          },
          window_id: {
            type: "number",
            description: "Optional Chrome windowId for the new tab.",
          },
          session_id: {
            type: "string",
            description: "Logical session ID for grouping agent tabs (default 'default').",
          },
          group_title: {
            type: "string",
            description: "Tab Group title for new extension tabs (default 'Antigravity').",
          },
          group_color: {
            type: "string",
            enum: ["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"],
            description: "Tab Group color (default 'cyan').",
          },
          ungroup: {
            type: "boolean",
            description: "Do not place new extension tab into a Tab Group.",
          },
          return_state: { type: "boolean", description: "Return initial indexed AX state for each opened tab (default true)." },
          include_screenshot: { type: "boolean", description: "Include initial live CDP JPEG screenshot(s) (default false)." },
          include_cursor: { type: "boolean", description: "Composite in-tab virtual cursor overlay in screenshot (default false)." },
        },
      },
      handler: runBrowserOpenTab,
    },

    {
      name: "browser_tab_state",
      description:
        "Inspect a browser tab's indexed DOM/AX tree ([1], [2], ... traversing same-origin iframes and open shadowRoot trees) and/or capture a live background JPEG screenshot via CDP (works even when minimized or occluded, zero Screen Recording permission needed).",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          tab_id: { type: "string", description: "Tab ID (e.g. 'ext-tab-42', 'ext:chrome:42', 'tab-1', 'safari:w1:t1')." },
          tab_url: { type: "string", description: "Match an open controllable tab by URL." },
          browser_id: { type: "string", description: "Optional browser filter when matching by tab_url." },
          include_screenshot: { type: "boolean", description: "Include live CDP JPEG screenshot (default false)." },
          include_cursor: { type: "boolean", description: "Include in-tab virtual cursor & highlight overlay in screenshot (default false)." },
          screenshot_only: { type: "boolean", description: "Return only screenshot (resets AX diff baseline)." },
          disable_diff: { type: "boolean", description: "Return full DOM/AX tree instead of diff." },
        },
      },
      handler: runBrowserTabState,
    },

    {
      name: "browser_tab_action",
      description:
        "Operate any browser tab in background via Extension CDP, raw CDP, or AppleEvents without stealing focus (with live in-tab virtual cursor & element highlight): click, hover, move, set_value, type_text, press_key, paste (text/md/html without OS clipboard), select_text, perform_secondary_action, scroll, drag, goto, back, forward, reload, close, evaluate, upload_files, wait_for_download, list_downloads, get_dialog, handle_dialog, get_console_logs, get_network_requests, get_network_body, get_cookies, set_cookies, clear_cookies, get_storage, set_storage, wait_for.",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      inputSchema: {
        type: "object",
        required: ["action"],
        properties: {
          tab_id: { type: "string", description: "Tab ID (e.g. 'ext-tab-42', 'ext:chrome:42', 'tab-1', 'safari:w1:t1')." },
          tab_url: { type: "string", description: "Match an open tab by URL instead of tab_id." },
          browser_id: { type: "string", description: "Optional browser filter when matching by tab_url." },
          action: {
            type: "string",
            enum: [
              "click",
              "hover",
              "move",
              "set_value",
              "type_text",
              "press_key",
              "paste",
              "select_text",
              "perform_secondary_action",
              "scroll",
              "drag",
              "goto",
              "back",
              "forward",
              "reload",
              "close",
              "evaluate",
              "upload_files",
              "wait_for_download",
              "list_downloads",
              "get_dialog",
              "handle_dialog",
              "get_console_logs",
              "get_network_requests",
              "get_network_body",
              "get_cookies",
              "set_cookies",
              "clear_cookies",
              "get_storage",
              "set_storage",
              "wait_for",
            ],
          },
          element_index: { type: "number", description: "Element index [N] from browser_tab_state." },
          from_element_index: { type: "number", description: "Drag start element index [N]." },
          to_element_index: { type: "number", description: "Drag end element index [N]." },
          trigger_element_index: { type: "number", description: "For upload_files: file-chooser button element index [N]." },
          click_element_index: { type: "number", description: "For wait_for_download: element index [N] to click." },
          selector: { type: "string", description: "CSS selector, 'text=...', or 'role=...' target." },
          from_selector: { type: "string", description: "Drag start selector." },
          to_selector: { type: "string", description: "Drag end selector." },
          trigger_selector: { type: "string", description: "For upload_files: file-chooser button CSS/text selector." },
          click_selector: { type: "string", description: "For wait_for_download: CSS/text selector to click." },
          x: { type: "number", description: "Viewport X coordinate." },
          y: { type: "number", description: "Viewport Y coordinate." },
          from_x: { type: "number" },
          from_y: { type: "number" },
          to_x: { type: "number" },
          to_y: { type: "number" },
          show_cursor: { type: "boolean", description: "Animate in-tab virtual cursor & highlight (default true)." },
          dispatch_move_event: { type: "boolean", description: "For hover/move: dispatch mouseMoved (default true for hover, false for move)." },
          ripple: { type: "boolean", description: "Emit click ripple on hover/move (default false)." },
          mouse_button: { type: "string", enum: ["left", "right", "middle"] },
          click_count: { type: "number" },
          duration_ms: { type: "number" },
          value: { type: "string", description: "Value for set_value." },
          text: { type: "string", description: "Text for type_text, paste, or select_text." },
          key: { type: "string", description: "Key/chord ('Return', 'super+k', 'Tab') for press_key or modified click, OR storage key for get_storage." },
          format: { type: "string", enum: ["text", "md", "html"], description: "Paste format: 'md' converts Markdown to HTML+plain DataTransfer (default 'text')." },
          direction: { type: "string", enum: ["up", "down", "left", "right"] },
          pages: { type: "number" },
          prefix: { type: "string" },
          suffix: { type: "string" },
          selection_type: { type: "string", enum: ["text", "cursor_before", "cursor_after"] },
          secondary_action: { type: "string", description: "Secondary action ('ShowMenu', 'Expand', 'Collapse', 'Increment', 'Decrement')." },
          url: { type: "string", description: "URL for goto, wait_for_download, get_cookies, or clear_cookies." },
          urls: { type: "array", items: { type: "string" }, description: "URLs filter for get_cookies." },
          expression: { type: "string", description: "JS expression for action='evaluate'." },
          files: { type: "array", items: { type: "string" }, description: "Local file paths for upload_files." },
          prefer_data_transfer: { type: "boolean", description: "For upload_files: force in-page DataTransfer File fallback." },
          accept: { type: "boolean", description: "For handle_dialog: accept/OK (true) or dismiss (false), default true." },
          prompt_text: { type: "string", description: "For handle_dialog: text for window.prompt()." },
          level: { type: "string", description: "For get_console_logs: level filter ('log', 'warn', 'error', 'info', 'debug')." },
          url_filter: { type: "string", description: "For get_network_requests: case-insensitive URL substring." },
          method: { type: "string", description: "For get_network_requests: HTTP method filter ('GET', 'POST')." },
          status: { type: "number", description: "For get_network_requests: HTTP status code filter." },
          request_id: { type: "string", description: "For get_network_body: requestId from get_network_requests." },
          domain: { type: "string", description: "Cookie domain filter for get_cookies / clear_cookies." },
          name: { type: "string", description: "Cookie name filter for get_cookies / clear_cookies." },
          cookies: {
            type: "array",
            description: "Cookies ({ name, value, url?, domain?, path?, secure?, httpOnly?, sameSite?, expires? }) for set_cookies.",
            items: { type: "object", additionalProperties: true },
          },
          all_browser: { type: "boolean", description: "For clear_cookies on non-extension CDP: clear all cookies." },
          storage_type: { type: "string", enum: ["local", "session"], description: "For get_storage / set_storage: 'local' or 'session' (default 'local')." },
          entries: { type: "object", additionalProperties: true, description: "Key-value map to write for set_storage." },
          remove_keys: { type: "array", items: { type: "string" }, description: "Keys to remove for set_storage." },
          clear: { type: "boolean", description: "Clear buffer/storage for get_console_logs, get_network_requests, or set_storage." },
          limit: { type: "number", description: "Max entries for list_downloads, get_console_logs, or get_network_requests." },
          timeout_ms: { type: "number", description: "Timeout in ms for wait_for, upload_files, or wait_for_download." },
          return_state: { type: "boolean", description: "Return updated AX state diff after action (default true for mutations, false for queries)." },
          include_screenshot: { type: "boolean", description: "Include updated live screenshot (default false)." },
          include_cursor: { type: "boolean", description: "Include virtual cursor overlay in screenshot (default false)." },
        },
      },
      handler: runBrowserTabAction,
    },

    {
      name: "browser_manage",
      description:
        "Manage browser sessions, Chrome Tab Groups, tab ownership, history, and bookmarks via Antigravity Extension: status, list_tab_groups, create_tab_group, group_tabs, update_tab_group, name_session, ungroup_tabs, claim_tab (in-place without moving user's tab), mark_tab ('deliverable' | 'handoff' | 'scratch'), finalize_session (closes scratch tabs + detaches debuggers), search_history, list_bookmarks, create_bookmark.",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [
              "status",
              "list_tab_groups",
              "create_tab_group",
              "group_tabs",
              "update_tab_group",
              "name_session",
              "ungroup_tabs",
              "claim_tab",
              "mark_tab",
              "finalize_session",
              "search_history",
              "list_bookmarks",
              "create_bookmark",
            ],
            description: "Management operation (default 'status').",
          },
          browser_id: { type: "string", description: "Target extension browser ID or brand (e.g. 'brave', 'chrome', 'ext-brave')." },
          session_id: { type: "string", description: "Agent session ID (default 'default')." },
          tab_id: { type: "string", description: "Single tab ID ('ext-tab-42', 'tab-1', or Chrome tabId) for claim_tab / mark_tab / group_tabs." },
          tab_ids: {
            type: "array",
            items: { anyOf: [{ type: "string" }, { type: "number" }] },
            description: "Tab IDs (['ext-tab-42', 'tab-1'] or Chrome tabIds) for create_tab_group / group_tabs / ungroup_tabs.",
          },
          group_id: { type: "number", description: "Chrome Tab Group ID for group_tabs or update_tab_group." },
          window_id: { type: "number", description: "Optional Chrome windowId filter/target." },
          title: { type: "string", description: "Title for Tab Group or bookmark." },
          name: { type: "string", description: "Session / Tab Group name for name_session or group_tabs." },
          color: {
            type: "string",
            enum: ["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"],
            description: "Tab Group color.",
          },
          collapsed: { type: "boolean", description: "Collapse or expand the Tab Group." },
          status: {
            type: "string",
            enum: ["deliverable", "handoff", "scratch"],
            description: "Tab lifecycle status for action='mark_tab'.",
          },
          activate: { type: "boolean", description: "For mark_tab status='handoff': focus tab for user (default true)." },
          close_scratch_tabs: { type: "boolean", description: "For finalize_session: close unmarked agent-created scratch tabs (default true)." },
          detach_all: { type: "boolean", description: "For finalize_session: detach debugger from all attached tabs across sessions." },
          query: { type: "string", description: "Search query for search_history or list_bookmarks." },
          url: { type: "string", description: "Bookmark URL for create_bookmark." },
          parent_id: { type: "string", description: "Optional parent bookmark folder ID for create_bookmark." },
          max_results: { type: "number", description: "Max results for search_history (default 25)." },
          count: { type: "number", description: "Max recent bookmarks when query omitted (default 25)." },
        },
      },
      handler: runBrowserManage,
    },

    {
      name: "cursor_control",
      description:
        "Inspect, move, hover, highlight, hide, clear, or configure visual cursor & bounding-box overlays on macOS windows (60fps AppKit) and browser tabs (ShadowRoot CSS).",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["get_state", "move", "hover", "highlight", "hide", "clear_all", "configure"],
            description: "Cursor operation (default 'get_state').",
          },
          window_id: { type: "number", description: "Target macOS window ID." },
          app: { type: "string", description: "Target macOS app name or bundle ID." },
          window_title: { type: "string", description: "Target macOS window title substring." },
          tab_id: { type: "string", description: "Target browser tab ID (e.g. 'ext-tab-42', 'tab-1')." },
          tab_url: { type: "string", description: "Target browser tab URL match." },
          element_index: { type: "number", description: "Element index [N] to glide to or highlight." },
          selector: { type: "string", description: "CSS or 'text=...' selector for a browser tab." },
          x: { type: "number", description: "Window-relative (or viewport) X coordinate." },
          y: { type: "number", description: "Window-relative (or viewport) Y coordinate." },
          width: { type: "number", description: "Optional highlight width when specifying (x, y)." },
          height: { type: "number", description: "Optional highlight height when specifying (x, y)." },
          global_coordinates: { type: "boolean", description: "Interpret macOS (x, y) as global screen coordinates." },
          ripple: { type: "boolean", description: "Emit expanding ripple ring at target." },
          dispatch_move_event: { type: "boolean", description: "Post background mouseMoved event to target." },
          enabled: { type: "boolean", description: "For configure: enable/disable virtual cursor overlays." },
          idle_timeout_ms: { type: "number", description: "For configure: idle auto-fade timeout ms (400-30000, default 8000)." },
          glide_enabled: { type: "boolean", description: "For configure: enable smooth glide animations." },
        },
      },
      handler: runCursorControl,
    },

    {
      name: "batch_execute",
      description:
        "Execute multiple operations across macOS windows, layouts, app launches, virtual cursors, and browser tabs in ONE call (parallel by default).",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      inputSchema: {
        type: "object",
        required: ["steps"],
        properties: {
          parallel: {
            type: "boolean",
            description: "Run all steps concurrently via Promise.allSettled (default true); false for sequential.",
          },
          stop_on_error: {
            type: "boolean",
            description: "When parallel=false, stop on first step failure (default false).",
          },
          steps: {
            type: "array",
            description:
              "Steps to execute. Each item sets 'kind' plus that tool's arguments.",
            items: {
              type: "object",
              required: ["kind"],
              properties: {
                kind: {
                  type: "string",
                  enum: [
                    "window_action",
                    "get_window_state",
                    "manage_windows",
                    "launch_app",
                    "browser_open_tab",
                    "browser_tab_state",
                    "browser_tab_action",
                    "browser_manage",
                    "cursor_control",
                  ],
                },
              },
              additionalProperties: true,
            },
          },
        },
      },
      handler: async (args) => {
        const steps = args?.steps;
        if (!Array.isArray(steps) || steps.length === 0) {
          throw new TypeError("batch_execute requires a non-empty 'steps' array");
        }
        const parallel = args?.parallel ?? true;
        const stopOnError = Boolean(args?.stop_on_error);
        const combinedContent = [];
        let errorCount = 0;

        if (parallel) {
          const settled = await Promise.allSettled(steps.map((step, i) => executeBatchStep(step, i)));
          settled.forEach((res, i) => {
            if (res.status === "fulfilled") {
              combinedContent.push({ type: "text", text: `--- [Step ${i + 1}: ${steps[i]?.kind} OK] ---` });
              for (const item of res.value.content ?? []) {
                combinedContent.push(item);
              }
            } else {
              errorCount++;
              combinedContent.push({
                type: "text",
                text: `--- [Step ${i + 1}: ${steps[i]?.kind} ERROR] ---\n${res.reason?.message || String(res.reason)}`,
              });
            }
          });
        } else {
          for (let i = 0; i < steps.length; i++) {
            try {
              const val = await executeBatchStep(steps[i], i);
              combinedContent.push({ type: "text", text: `--- [Step ${i + 1}: ${steps[i]?.kind} OK] ---` });
              for (const item of val.content ?? []) {
                combinedContent.push(item);
              }
            } catch (err) {
              errorCount++;
              combinedContent.push({
                type: "text",
                text: `--- [Step ${i + 1}: ${steps[i]?.kind} ERROR] ---\n${err?.message || String(err)}`,
              });
              if (stopOnError) break;
            }
          }
        }

        return {
          isError: errorCount === steps.length,
          content: combinedContent,
        };
      },
    },

    {
      name: "preview",
      description:
        "Codex-parity picture-in-picture preview: show a live mini-window mirroring a macOS app window (reverse-engineered from Codex Computer Use — 8pt corners, 400pt max edge, hover close button, drag/resize). By default attaches as a child-style overlay to Antigravity's main window (moves, minimizes, and layers with the host window); pass host_window_id=0 for standalone floating mode. action=start needs window_id (or reuses the last window touched by get_window_state/window_action); action=stop hides it; action=status reports capture stats.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["start", "stop", "status"], description: "Default: start." },
          window_id: { type: "number", description: "Target window ID from list_windows/get_state. Omit to reuse the last touched window." },
          host_window_id: { type: "number", description: "Host window ID to attach to as a child overlay (default: auto-detect Antigravity's main window; pass 0 for standalone floating mode)." },
          fps: { type: "number", description: "Capture frame rate 1-60 (default 30)." },
          max_display_size: { type: "number", description: "Max edge in points (default 400, Codex parity)." },
        },
      },
      handler: async (args = {}) => {
        const action = String(args.action ?? "start").trim().toLowerCase();
        if (action === "status") return macBridge.request("preview_status", {});
        if (action === "stop") return macBridge.request("preview_stop", {});
        const windowId = Number(args.window_id ?? lastWindowId);
        if (!Number.isFinite(windowId) || windowId <= 0) {
          throw new TypeError("preview start requires window_id (or call get_window_state first)");
        }
        return macBridge.request(
          "preview_start",
          {
            window_id: windowId,
            ...(args.host_window_id != null ? { host_window_id: Number(args.host_window_id) } : {}),
            ...(args.fps != null ? { fps: Number(args.fps) } : {}),
            ...(args.max_display_size != null ? { max_display_size: Number(args.max_display_size) } : {}),
          },
          20000,
        );
      },
    },

    {
      name: "js",
      description:
        "Persistent Codex-parity JS REPL (cua_repl). Top-level bindings persist; first cua.getState()/getApp()/getTab()/getBrowser() emits inline API quickstart. Exposes cua (Playwright-parity locator(), turnEnded(), windows, tabs), sky, agent.browsers, and nodeRepl (emitImage, emitMarkdown, write, cwd, withSuspendedTimeout).",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      inputSchema: {
        type: "object",
        required: ["code"],
        properties: {
          code: {
            type: "string",
            description: "Top-level async JS statements for persistent cua_repl.",
          },
          timeout_ms: {
            type: "number",
            description: "Execution timeout ms (default 45000).",
          },
        },
      },
      handler: async (args) => {
        const blocks = await repl.execute(args?.code, args?.timeout_ms ?? 45000);
        return { content: blocks };
      },
    },

    {
      name: "js_reset",
      description: "Reset persistent cua_repl context (`js`) and cached AX diff baselines.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {},
      },
      handler: async () => {
        repl.reset();
        return "Reset cua_repl JavaScript VM context and diff baselines.";
      },
    },

    {
      name: "permissions",
      description: "Check or request macOS Accessibility & Screen Recording TCC permissions (and displaySleepPrevented status).",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          request: {
            type: "boolean",
            description: "Trigger macOS permission prompts for missing permissions.",
          },
          prompt_accessibility: {
            type: "boolean",
            description: "Prompt Accessibility when request=true (default true).",
          },
          prompt_screen_capture: {
            type: "boolean",
            description: "Prompt Screen Recording when request=true (default false).",
          },
        },
      },
      handler: async (args) => {
        if (args?.request) {
          return macBridge.requestPermissions({
            promptAX: args.prompt_accessibility ?? true,
            promptScreenCapture: args.prompt_screen_capture ?? false,
          });
        }
        return macBridge.checkPermissions();
      },
    },
  ];

  const guardedTools = tools.map((tool) => ({
    ...tool,
    handler: async (args = {}) => {
      const settings = readComputerUseSettings();
      const isStopPreview = tool.name === "preview" && String(args?.action ?? "").trim().toLowerCase() === "stop";
      if (!settings.computerUseEnabled && tool.name !== "permissions" && !isStopPreview) {
        throw new Error("Computer Use is disabled in Antigravity Settings. Enable it in Settings -> Computer Use & 畫中畫.");
      }
      if (tool.name === "preview" && String(args?.action ?? "start").trim().toLowerCase() === "start" && !settings.pipEnabled) {
        throw new Error("畫中畫 (PiP) is disabled in Antigravity Settings. Enable it in Settings -> Computer Use & 畫中畫.");
      }
      return tool.handler(args);
    },
  }));

  let lastKnownPipEnabled = readComputerUseSettings().pipEnabled;
  let lastKnownCuaEnabled = readComputerUseSettings().computerUseEnabled;
  const settingsWatcher = () => {
    const s = readComputerUseSettings();
    if ((lastKnownPipEnabled && !s.pipEnabled) || (lastKnownCuaEnabled && !s.computerUseEnabled)) {
      if (macBridge.proc && !macBridge.proc.killed && macBridge.proc.exitCode === null) {
        macBridge.request("preview_stop", {}).catch(() => {});
      }
    }
    lastKnownPipEnabled = s.pipEnabled;
    lastKnownCuaEnabled = s.computerUseEnabled;
  };
  try {
    fs.watchFile(SETTINGS_PATH, { interval: 500 }, settingsWatcher);
  } catch {}

  const mcp = new MCPStdioServer({
    name: "computer-use",
    version: "3.0.0",
    instructions: SERVER_INSTRUCTIONS,
    tools: guardedTools,
    input,
    output,
    onClose: async () => {
      try {
        fs.unwatchFile(SETTINGS_PATH, settingsWatcher);
      } catch {}
      macBridge.close();
      browserManager.closeAll();
    },
  });

  return { mcp, macBridge, browserManager, repl, diffTracker };
}

// Run stdio server when invoked directly as an executable/script
const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    const realEntry = fs.realpathSync(process.argv[1]);
    const realSelf = fs.realpathSync(new URL(import.meta.url));
    return realEntry === realSelf;
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  }
})();

if (isMain) {
  // Ensure the Antigravity Settings -> App toggle bridge is running in the background
  fetch("http://127.0.0.1:19847/settings", { signal: AbortSignal.timeout(300) }).catch(() => {
    try {
      const bridgePath = path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        "..",
        "scripts",
        "antigravity-settings-bridge.mjs",
      );
      if (fs.existsSync(bridgePath)) {
        const child = spawn(process.execPath, [bridgePath], {
          detached: true,
          stdio: "ignore",
        });
        child.unref();
      }
    } catch {}
  });

  const { mcp } = createComputerUseServer();
  const cleanExit = () => {
    void mcp.shutdown().finally(() => process.exit(0));
  };
  process.on("SIGINT", cleanExit);
  process.on("SIGTERM", cleanExit);
  mcp.start();
}
