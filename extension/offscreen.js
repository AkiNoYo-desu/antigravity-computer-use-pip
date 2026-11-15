// Antigravity in Chrome — Offscreen MV3 Service Worker Keepalive (Web Lock + Blob URL pulse + 20s port heartbeat)
let port = null;
let heartbeatTimer = null;
let activeBlobUrl = null;

function acquireKeepaliveWebLock() {
  try {
    if (typeof navigator !== "undefined" && navigator.locks && typeof navigator.locks.request === "function") {
      navigator.locks.request("ag-offscreen-keepalive", () => new Promise(() => {})).catch(() => {});
    }
  } catch {}
}

function pulseBlobKeepalive() {
  try {
    if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function" && typeof Blob === "function") {
      if (activeBlobUrl) {
        try {
          URL.revokeObjectURL(activeBlobUrl);
        } catch {}
        activeBlobUrl = null;
      }
      const blob = new Blob([String(Date.now())], { type: "text/plain" });
      activeBlobUrl = URL.createObjectURL(blob);
    }
  } catch {}
}

function connectKeepalive() {
  try {
    port = chrome.runtime.connect({ name: "ag-offscreen-keepalive" });
    port.onDisconnect.addListener(() => {
      port = null;
      setTimeout(connectKeepalive, 1500);
    });
    pulseBlobKeepalive();
    port.postMessage({ type: "heartbeat", ts: Date.now() });
  } catch {
    port = null;
    setTimeout(connectKeepalive, 2500);
  }
}

acquireKeepaliveWebLock();
connectKeepalive();

heartbeatTimer = setInterval(() => {
  pulseBlobKeepalive();
  if (!port) {
    connectKeepalive();
    return;
  }
  try {
    port.postMessage({ type: "heartbeat", ts: Date.now() });
  } catch {
    port = null;
    connectKeepalive();
  }
}, 20_000);
