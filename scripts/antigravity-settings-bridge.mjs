#!/usr/bin/env node
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readComputerUseSettings, writeComputerUseSettings } from "../src/settings-store.mjs";

const BRIDGE_PORT = 19847;
const DEVTOOLS_PORT_FILE = path.join(
  os.homedir(),
  "Library",
  "Application Support",
  "Antigravity",
  "DevToolsActivePort",
);
const PID_FILE = path.join(os.homedir(), ".gemini", "config", "computer-use-settings-bridge.pid");

const INJECT_SCRIPT = `(() => {
  if (window.__agCuaSettingsV2Installed) return "already-installed";
  window.__agCuaSettingsV2Installed = true;

  // Clean up v1 card if present
  const oldCard = document.getElementById("ag-cua-settings-card");
  if (oldCard) oldCard.remove();

  const API_URL = "http://127.0.0.1:${BRIDGE_PORT}/settings";
  const GROUP_ID = "ag-cua-app-settings-group";
  const STYLE_ID = "ag-cua-settings-style-v2";

  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = \`
      #\${GROUP_ID} {
        display: flex;
        flex-direction: column;
        gap: 2px;
        margin-top: 8px;
      }
      #\${GROUP_ID} .ag-cua-native-switch {
        position: relative;
        display: inline-flex;
        align-items: center;
        width: 36px;
        height: 20px;
        border-radius: 9999px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        cursor: pointer;
        flex-shrink: 0;
        background: rgba(255, 255, 255, 0.16);
        transition: background-color 0.18s ease, border-color 0.18s ease;
        padding: 0;
      }
      #\${GROUP_ID} .ag-cua-native-switch[aria-checked="true"] {
        background: #d97757;
        border-color: #d97757;
      }
      #\${GROUP_ID} .ag-cua-native-switch::after {
        content: "";
        position: absolute;
        top: 2px;
        left: 2px;
        width: 14px;
        height: 14px;
        border-radius: 50%;
        background: #ffffff;
        transition: transform 0.18s ease;
        box-shadow: 0 1px 2px rgba(0,0,0,0.3);
      }
      #\${GROUP_ID} .ag-cua-native-switch[aria-checked="true"]::after {
        transform: translateX(16px);
      }
    \`;
    document.head.appendChild(style);
  }

  let state = { computerUseEnabled: true, pipEnabled: true };

  async function fetchState() {
    try {
      const res = await fetch(API_URL);
      if (res.ok) state = await res.json();
    } catch {}
    syncButtons();
  }

  async function updateState(patch) {
    state = { ...state, ...patch };
    syncButtons();
    try {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok) state = await res.json();
    } catch {}
    syncButtons();
  }

  function syncButtons() {
    const cuaBtn = document.getElementById("ag-cua-toggle-cua");
    const pipBtn = document.getElementById("ag-cua-toggle-pip");
    if (cuaBtn) cuaBtn.setAttribute("aria-checked", String(!!state.computerUseEnabled));
    if (pipBtn) pipBtn.setAttribute("aria-checked", String(!!state.pipEnabled));
  }

  function findAppSettingsContainer() {
    if (document.getElementById(GROUP_ID)?.isConnected) return null;
    if (!location.search.includes("settingsOpen=true")) return null;

    // 1. Prefer the "应用 / 應用 / App" section heading inside Settings
    const headings = Array.from(document.querySelectorAll("h1, h2, h3"));
    const appHeading = headings.find((h) => {
      if (!h.offsetParent) return false;
      const txt = (h.innerText || "").trim();
      return /^(应用|應用|App)$/i.test(txt) && !h.closest("aside, nav");
    });

    if (appHeading) {
      let section = appHeading.parentElement;
      for (let i = 0; i < 4 && section; i++) {
        if (section.querySelector('[data-testid*="setting-row"], [role="switch"]')) {
          return section;
        }
        if (section.nextElementSibling && section.nextElementSibling.querySelector('[data-testid*="setting-row"], [role="switch"]')) {
          return section.nextElementSibling;
        }
        section = section.parentElement;
      }
      return appHeading.parentElement;
    }

    // 2. Fallback if user switched directly to settingsScreen=App and telemetry row is visible
    if (location.search.includes("settingsScreen=App")) {
      const anyRow = document.querySelector('[data-testid*="setting-row"]');
      if (anyRow?.parentElement) return anyRow.parentElement;
    }
    return null;
  }

  function injectRows() {
    const container = findAppSettingsContainer();
    if (!container || document.getElementById(GROUP_ID)) return;

    const group = document.createElement("div");
    group.id = GROUP_ID;
    group.innerHTML = \`
      <div class="py-2 px-3 w-full bg-transparent flex justify-between gap-4 items-center">
        <div class="flex-1 flex flex-col gap-0.5">
          <div class="flex items-center gap-1.5"><span>Computer Use</span></div>
          <span class="text-sm text-muted-foreground whitespace-pre-wrap">啟用桌面與瀏覽器控制工具（即時生效，無需重啟）</span>
        </div>
        <div class="shrink-0">
          <button id="ag-cua-toggle-cua" type="button" role="switch" aria-checked="true" aria-label="Computer Use" class="ag-cua-native-switch"></button>
        </div>
      </div>
      <div class="py-2 px-3 w-full bg-transparent flex justify-between gap-4 items-center">
        <div class="flex-1 flex flex-col gap-0.5">
          <div class="flex items-center gap-1.5"><span>畫中畫預覽 (PiP)</span></div>
          <span class="text-sm text-muted-foreground whitespace-pre-wrap">啟用宿主視窗畫中畫預覽；關閉時立即隱藏目前浮窗</span>
        </div>
        <div class="shrink-0">
          <button id="ag-cua-toggle-pip" type="button" role="switch" aria-checked="true" aria-label="畫中畫預覽" class="ag-cua-native-switch"></button>
        </div>
      </div>
    \`;
    container.appendChild(group);
    document.getElementById("ag-cua-toggle-cua")?.addEventListener("click", () => {
      updateState({ computerUseEnabled: !state.computerUseEnabled });
    });
    document.getElementById("ag-cua-toggle-pip")?.addEventListener("click", () => {
      updateState({ pipEnabled: !state.pipEnabled });
    });
    fetchState();
  }

  const observer = new MutationObserver(() => injectRows());
  observer.observe(document.body, { childList: true, subtree: true });
  injectRows();
  return "installed-v2";
})()`;

function startHttpServer() {
  const server = http.createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url === "/settings" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(readComputerUseSettings()));
      return;
    }
    if (req.url === "/settings" && req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        try {
          const patch = JSON.parse(body || "{}");
          const next = writeComputerUseSettings(patch);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(next));
        } catch (err) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: err.message }));
        }
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      process.exit(0);
    }
  });
  server.listen(BRIDGE_PORT, "127.0.0.1");
  return server;
}

function readDevToolsPort() {
  try {
    const raw = fs.readFileSync(DEVTOOLS_PORT_FILE, "utf8").trim();
    const port = Number(raw.split(/\r?\n/)[0]);
    return Number.isFinite(port) && port > 0 ? port : 0;
  } catch {
    return 0;
  }
}

const injectedTargets = new Set();

async function evaluateInTarget(wsUrl, expression) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      reject(new Error("CDP timeout"));
    }, 4000);
    ws.addEventListener("open", () => {
      ws.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: { expression, returnByValue: true },
        }),
      );
    });
    ws.addEventListener("message", (evt) => {
      clearTimeout(timer);
      try {
        ws.close();
      } catch {}
      resolve(JSON.parse(String(evt.data)));
    });
    ws.addEventListener("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

let hadConnection = false;
let failedPolls = 0;

async function pollCDP() {
  const port = readDevToolsPort();
  if (!port) {
    if (hadConnection && ++failedPolls > 5) process.exit(0);
    return;
  }
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const targets = await res.json();
    hadConnection = true;
    failedPolls = 0;
    for (const t of targets) {
      if (t.type !== "page" || !t.webSocketDebuggerUrl) continue;
      if (!String(t.url || "").startsWith("https://127.0.0.1:")) continue;
      if (injectedTargets.has(t.id)) continue;
      try {
        await evaluateInTarget(t.webSocketDebuggerUrl, INJECT_SCRIPT);
        injectedTargets.add(t.id);
      } catch {}
    }
  } catch {
    if (hadConnection && ++failedPolls > 5) {
      process.exit(0);
    }
  }
}

try {
  fs.mkdirSync(path.dirname(PID_FILE), { recursive: true });
  fs.writeFileSync(PID_FILE, String(process.pid), "utf8");
} catch {}

startHttpServer();
void pollCDP();
setInterval(() => {
  void pollCDP();
}, 2000);
