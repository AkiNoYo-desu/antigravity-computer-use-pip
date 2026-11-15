#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
const SERVER_ENTRY = path.join(PROJECT_ROOT, "src", "server.mjs");
const PLUGIN_SRC_DIR = path.join(PROJECT_ROOT, "plugin");
const EXTENSION_DIR = path.join(PROJECT_ROOT, "extension");
const NATIVE_HOST_SCRIPT = path.join(PROJECT_ROOT, "bin", "antigravity-native-host.mjs");
const NATIVE_HOST_SHIM = path.join(PROJECT_ROOT, "bin", "antigravity-native-host");

const NATIVE_HOST_NAME = "com.antigravity.browser_bridge";
const EXTENSION_ID = "cnipmpbdggdeocaigfifflifphanoiic";
const EXPECTED_MIN_TOOLS = 17;

const HOME_DIR = process.env.AG_SETUP_HOME_DIR
  ? path.resolve(process.env.AG_SETUP_HOME_DIR)
  : os.homedir();
const DEFAULT_CONFIG_PATH = path.join(HOME_DIR, ".gemini", "config", "mcp_config.json");
const DEFAULT_PLUGIN_DEST_DIR = path.join(
  HOME_DIR,
  ".gemini",
  "config",
  "plugins",
  "antigravity-computer-use",
);

const args = new Set(process.argv.slice(2));
const isUninstall = args.has("--uninstall");
const isDryRun = args.has("--dry-run");
const isCheckOnly = args.has("--check");
const useCopyPlugin = args.has("--copy");
const promptPermissions = !args.has("--no-prompt-permissions") && !isDryRun && !isCheckOnly;

const configFlagIdx = process.argv.indexOf("--config");
const configPath =
  configFlagIdx !== -1 && process.argv[configFlagIdx + 1]
    ? path.resolve(process.argv[configFlagIdx + 1])
    : DEFAULT_CONFIG_PATH;

const pluginFlagIdx = process.argv.indexOf("--plugin-dir");
const pluginDestDir =
  pluginFlagIdx !== -1 && process.argv[pluginFlagIdx + 1]
    ? path.resolve(process.argv[pluginFlagIdx + 1])
    : DEFAULT_PLUGIN_DEST_DIR;

/**
 * Return NativeMessagingHosts target directories for all major macOS Chromium browsers.
 */
function getNativeMessagingHostTargets(homeDir = HOME_DIR) {
  const appSupport = path.join(homeDir, "Library", "Application Support");
  return [
    { browser: "Brave", dir: path.join(appSupport, "BraveSoftware", "Brave-Browser", "NativeMessagingHosts") },
    { browser: "Google Chrome", dir: path.join(appSupport, "Google", "Chrome", "NativeMessagingHosts") },
    { browser: "Chrome Canary", dir: path.join(appSupport, "Google", "Chrome Canary", "NativeMessagingHosts") },
    { browser: "Chromium", dir: path.join(appSupport, "Chromium", "NativeMessagingHosts") },
    { browser: "Microsoft Edge", dir: path.join(appSupport, "Microsoft Edge", "NativeMessagingHosts") },
    { browser: "Arc", dir: path.join(appSupport, "Arc", "User Data", "NativeMessagingHosts") },
    { browser: "Vivaldi", dir: path.join(appSupport, "Vivaldi", "NativeMessagingHosts") },
    { browser: "Opera", dir: path.join(appSupport, "com.operasoftware.Opera", "NativeMessagingHosts") },
  ];
}

function checkPlatformAndNode() {
  if (process.platform !== "darwin") {
    throw new Error(`This MCP server requires macOS (detected platform: ${process.platform}).`);
  }
  const major = Number(process.versions.node.split(".")[0]);
  if (!Number.isFinite(major) || major < 22) {
    throw new Error(
      `Node.js >= 22.0.0 is required (current: v${process.versions.node} at ${process.execPath}). Install Node 22+ via Homebrew ('brew install node') or nvm ('nvm install 22').`,
    );
  }
  if (typeof globalThis.WebSocket !== "function" || typeof globalThis.fetch !== "function") {
    throw new Error(`Node.js runtime at ${process.execPath} is missing global WebSocket or fetch.`);
  }
}

function buildEnvPath(nodeBinPath) {
  const nodeDir = path.dirname(nodeBinPath);
  const stdDirs = [
    path.join(HOME_DIR, ".local", "bin"),
    path.join(HOME_DIR, ".antigravity", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ];
  const seen = new Set();
  const ordered = [];
  for (const d of [nodeDir, ...stdDirs]) {
    if (d && !seen.has(d)) {
      seen.add(d);
      ordered.push(d);
    }
  }
  return ordered.join(":");
}

function readMcpConfig(filePath) {
  if (!fs.existsSync(filePath)) {
    return { mcpServers: {} };
  }
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) {
    return { mcpServers: {} };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Existing ${filePath} is not valid JSON: ${err.message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Existing ${filePath} root must be a JSON object.`);
  }
  if (!parsed.mcpServers || typeof parsed.mcpServers !== "object" || Array.isArray(parsed.mcpServers)) {
    parsed.mcpServers = {};
  }
  return parsed;
}

function writeJsonAtomic(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(obj, null, 2) + "\n", "utf8");
  fs.renameSync(tmpPath, filePath);
}

function buildDynamicNodeShim(fallbackNodePath, nativeHostScript) {
  return `#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.local/bin:$HOME/.antigravity/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

FALLBACK_NODE="${fallbackNodePath}"
NATIVE_HOST_SCRIPT="${nativeHostScript}"

is_node22() {
  local bin="$1"
  [[ -x "$bin" ]] || return 1
  local major
  major="$("$bin" -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
  [[ "$major" -ge 22 ]]
}

find_node22() {
  local candidates=()

  if command -v node >/dev/null 2>&1; then
    candidates+=("$(command -v node)")
  fi
  candidates+=(
    "/opt/homebrew/bin/node"
    "/usr/local/bin/node"
    "$HOME/.volta/bin/node"
    "$HOME/.asdf/shims/node"
    "$HOME/.local/share/mise/shims/node"
  )

  if [[ -d "$HOME/.nvm/versions/node" ]]; then
    while IFS= read -r p; do
      [[ -n "$p" ]] && candidates+=("$p")
    done < <(ls -1d "$HOME/.nvm/versions/node"/v*/bin/node 2>/dev/null | sed 's#.*/v##' | sort -t. -k1,1nr -k2,2nr -k3,3nr | sed "s#^#$HOME/.nvm/versions/node/v#" || true)
  fi

  if [[ -d "$HOME/Library/Application Support/fnm/node-versions" ]]; then
    while IFS= read -r p; do
      [[ -n "$p" ]] && candidates+=("$p")
    done < <(ls -1d "$HOME/Library/Application Support/fnm/node-versions"/v*/installation/bin/node 2>/dev/null | sed 's#.*/v##' | sort -t. -k1,1nr -k2,2nr -k3,3nr | sed "s#^#$HOME/Library/Application Support/fnm/node-versions/v#" || true)
  fi

  candidates+=("$FALLBACK_NODE")

  for bin in "\${candidates[@]}"; do
    if is_node22 "$bin"; then
      echo "$bin"
      return 0
    fi
  done
  return 1
}

NODE_BIN="$(find_node22 || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "antigravity-native-host: Node.js >= 22 not found (checked PATH, Homebrew, nvm, fnm, volta, asdf, mise, and $FALLBACK_NODE)" >&2
  exit 127
fi

exec "$NODE_BIN" "$NATIVE_HOST_SCRIPT" "$@"
`;
}

function installNativeMessagingBridge(nodePath, { dryRun = false } = {}) {
  const shimContent = buildDynamicNodeShim(nodePath, NATIVE_HOST_SCRIPT);
  const hostManifest = {
    name: NATIVE_HOST_NAME,
    description: "Antigravity Browser Extension Native Messaging Bridge",
    path: NATIVE_HOST_SHIM,
    type: "stdio",
    allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
  };

  const targets = getNativeMessagingHostTargets();
  if (dryRun) {
    console.log(`[Dry Run] Would generate native host shim at ${NATIVE_HOST_SHIM}`);
    console.log(
      `[Dry Run] Would write ${NATIVE_HOST_NAME}.json for: ${targets.map((t) => t.browser).join(", ")}`,
    );
    return targets;
  }

  fs.mkdirSync(path.dirname(NATIVE_HOST_SHIM), { recursive: true });
  fs.writeFileSync(NATIVE_HOST_SHIM, shimContent, { mode: 0o755 });
  fs.chmodSync(NATIVE_HOST_SHIM, 0o755);
  try {
    fs.chmodSync(NATIVE_HOST_SCRIPT, 0o755);
  } catch {}

  for (const t of targets) {
    const manifestPath = path.join(t.dir, `${NATIVE_HOST_NAME}.json`);
    writeJsonAtomic(manifestPath, hostManifest);
  }
  return targets;
}

function uninstallNativeMessagingBridge({ dryRun = false } = {}) {
  const targets = getNativeMessagingHostTargets();
  let removed = 0;
  for (const t of targets) {
    const manifestPath = path.join(t.dir, `${NATIVE_HOST_NAME}.json`);
    if (fs.existsSync(manifestPath)) {
      if (!dryRun) {
        fs.rmSync(manifestPath, { force: true });
      }
      removed++;
    }
  }
  if (fs.existsSync(NATIVE_HOST_SHIM)) {
    if (!dryRun) {
      fs.rmSync(NATIVE_HOST_SHIM, { force: true });
    }
  }
  return removed;
}

function removePathSafe(targetPath) {
  let stat = null;
  try {
    stat = fs.lstatSync(targetPath);
  } catch {
    return false;
  }
  if (stat.isSymbolicLink()) {
    fs.unlinkSync(targetPath);
  } else {
    fs.rmSync(targetPath, { recursive: true, force: true });
  }
  return true;
}

function syncAntigravityPluginBundle(destDir, { dryRun = false, copy = false } = {}) {
  if (!fs.existsSync(PLUGIN_SRC_DIR)) {
    throw new Error(`Plugin bundle directory missing at ${PLUGIN_SRC_DIR}`);
  }
  if (dryRun) {
    console.log(
      `[Dry Run] Would ${copy ? "copy" : "symlink"} Antigravity plugin bundle (${PLUGIN_SRC_DIR}) -> ${destDir}`,
    );
    return copy ? "copy" : "symlink";
  }
  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  removePathSafe(destDir);
  if (!copy) {
    try {
      fs.symlinkSync(PLUGIN_SRC_DIR, destDir, "dir");
      return "symlink";
    } catch (err) {
      console.warn(
        `⚠️  Could not create plugin symlink (${err?.code || err?.message}); falling back to copy.`,
      );
    }
  }
  const stagingDir = `${destDir}.tmp.${process.pid}`;
  fs.rmSync(stagingDir, { recursive: true, force: true });
  fs.cpSync(PLUGIN_SRC_DIR, stagingDir, {
    recursive: true,
    filter: (src) => !path.basename(src).startsWith(".DS_Store"),
  });
  fs.renameSync(stagingDir, destDir);
  return "copy";
}

async function verifyServerAndPermissions({ requestPrompt = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER_ENTRY], {
      cwd: PROJECT_ROOT,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        PATH: buildEnvPath(process.execPath),
      },
    });

    let stderrBuf = "";
    child.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString("utf8");
    });

    const pending = new Map();
    let nextId = 1;
    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });

    const cleanup = () => {
      try {
        rl.close();
      } catch {}
      try {
        child.kill("SIGTERM");
      } catch {}
    };

    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out verifying MCP server over stdio. Stderr: ${stderrBuf}`));
    }, 20000);

    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (msg.id != null && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
        else res(msg.result);
      }
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      cleanup();
      reject(err);
    });

    const rpc = (method, params = {}) =>
      new Promise((res, rej) => {
        const id = nextId++;
        pending.set(id, { res, rej });
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });

    (async () => {
      try {
        const initRes = await rpc("initialize", {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "antigravity-setup-verifier", version: "3.0.0" },
        });
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

        const toolsRes = await rpc("tools/list", {});
        const toolNames = (toolsRes?.tools ?? []).map((t) => t.name);

        const permRes = await rpc("tools/call", {
          name: "permissions",
          arguments: requestPrompt
            ? { request: true, prompt_accessibility: true, prompt_screen_capture: false }
            : { request: false },
        });
        let permData = {};
        const txt = permRes?.content?.[0]?.text;
        if (txt) {
          try {
            permData = JSON.parse(txt);
          } catch {}
        }

        clearTimeout(timer);
        cleanup();
        resolve({
          serverInfo: initRes?.serverInfo,
          toolCount: toolNames.length,
          toolNames,
          permissions: permData,
        });
      } catch (err) {
        clearTimeout(timer);
        cleanup();
        reject(err);
      }
    })();
  });
}

async function main() {
  checkPlatformAndNode();

  const nodePath = fs.realpathSync(process.execPath);
  const envPath = buildEnvPath(nodePath);

  if (isUninstall) {
    if (fs.existsSync(configPath)) {
      const cfg = readMcpConfig(configPath);
      if (cfg.mcpServers["computer-use"]) {
        delete cfg.mcpServers["computer-use"];
        if (!isDryRun) {
          writeJsonAtomic(configPath, cfg);
        }
        console.log(`${isDryRun ? "[Dry Run] Would remove" : "Removed"} 'computer-use' from ${configPath}`);
      } else {
        console.log(`'computer-use' was not present in ${configPath}`);
      }
    } else {
      console.log(`MCP config not found (${configPath} does not exist).`);
    }

    const removedHosts = uninstallNativeMessagingBridge({ dryRun: isDryRun });
    console.log(
      `${isDryRun ? "[Dry Run] Would remove" : "Removed"} ${removedHosts} NativeMessagingHost manifest(s) (${NATIVE_HOST_NAME}).`,
    );

    let pluginExists = false;
    try {
      fs.lstatSync(pluginDestDir);
      pluginExists = true;
    } catch {}
    if (pluginExists) {
      if (!isDryRun) {
        removePathSafe(pluginDestDir);
      }
      console.log(`${isDryRun ? "[Dry Run] Would remove" : "Removed"} plugin bundle at ${pluginDestDir}`);
    }

    const cachedMcpDirs = [
      path.join(HOME_DIR, ".gemini", "antigravity", "mcp", "computer-use"),
      path.join(HOME_DIR, ".gemini", "antigravity-cli", "mcp", "computer-use"),
    ];
    for (const cacheDir of cachedMcpDirs) {
      let exists = false;
      try {
        fs.lstatSync(cacheDir);
        exists = true;
      } catch {}
      if (exists) {
        if (!isDryRun) {
          removePathSafe(cacheDir);
        }
        console.log(`${isDryRun ? "[Dry Run] Would remove" : "Removed"} cached MCP directory at ${cacheDir}`);
      }
    }
    return;
  }

  const entryBlock = {
    args: [SERVER_ENTRY],
    command: nodePath,
    env: {
      PATH: envPath,
    },
    disabled: false,
  };

  if (!isCheckOnly) {
    const hostTargets = installNativeMessagingBridge(nodePath, { dryRun: isDryRun });
    if (!isDryRun) {
      console.log(`✅ Installed Native Messaging host (${NATIVE_HOST_NAME}) for ${hostTargets.length} browsers:`);
      console.log(`   ${hostTargets.map((t) => t.browser).join(", ")}`);
    }

    const pluginMode = syncAntigravityPluginBundle(pluginDestDir, {
      dryRun: isDryRun,
      copy: useCopyPlugin,
    });
    if (!isDryRun) {
      console.log(`✅ Installed Antigravity plugin bundle (${pluginMode}):`);
      console.log(`   ${pluginDestDir}`);
    }

    const cfg = readMcpConfig(configPath);
    cfg.mcpServers["computer-use"] = entryBlock;

    if (isDryRun) {
      console.log("[Dry Run] Would register 'computer-use' in", configPath);
      console.log(JSON.stringify({ "computer-use": entryBlock }, null, 2));
    } else {
      writeJsonAtomic(configPath, cfg);
      console.log(`✅ Registered 'computer-use' in Antigravity MCP config:`);
      console.log(`   ${configPath}`);
    }
  }

  console.log("🔍 Verifying MCP stdio server & native macOS bridge...");
  const check = await verifyServerAndPermissions({ requestPrompt: promptPermissions });
  if (check.toolCount < EXPECTED_MIN_TOOLS) {
    throw new Error(
      `Expected at least ${EXPECTED_MIN_TOOLS} MCP tools, but server reported ${check.toolCount}: ${check.toolNames.join(", ")}`,
    );
  }
  console.log(
    `✅ MCP server verified (${check.toolCount} tools active, v${check.serverInfo?.version ?? "3.0.0"}, Node v${process.versions.node} [${process.arch}])`,
  );

  const axOk = Boolean(check.permissions?.axTrusted);
  const screenOk = Boolean(check.permissions?.screenCaptureAccess);

  console.log("");
  console.log("🔐 macOS Permissions Status (for Antigravity):");
  console.log(
    `   • Accessibility:    ${axOk ? "✅ Granted" : "⚠️  Needs toggle in System Settings → Privacy & Security → Accessibility"}`,
  );
  console.log(
    `   • Screen Recording: ${screenOk ? "✅ Granted" : "⚠️  Needs toggle in System Settings → Privacy & Security → Screen & System Audio Recording"}`,
  );

  console.log("");
  console.log("🌐 15-Second Browser Extension Setup (Brave / Chrome / Edge / Arc):");
  console.log("   1. Open brave://extensions or chrome://extensions and enable 'Developer mode' (top-right).");
  console.log(`   2. Click 'Load unpacked' (or Reload ↻) and select: ${EXTENSION_DIR}`);
  console.log(`   3. Click the Antigravity toolbar icon (or press Cmd+Shift+.) to open the docked Side Panel Chat Bar!`);

  console.log("");
  console.log("🚀 Final Step in Antigravity:");
  console.log("   1. In System Settings → Privacy & Security, ensure 'Antigravity' is enabled under BOTH:");
  console.log("      - Accessibility");
  console.log("      - Screen & System Audio Recording");
  console.log("   2. Restart Antigravity (or click Reload MCP Servers) so every chat loads 'computer-use'!");
}

main().catch((err) => {
  console.error(`❌ Setup failed: ${err.message}`);
  process.exit(1);
});
