import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { PassThrough } from "node:stream";
import { AXDiffTracker } from "../src/diff.mjs";
import { parseCDPKeyChord, CDP_MODIFIER_BITS, hasCDPModifier } from "../src/keys.mjs";
import { extractTopLevelBindings, CUAReplRuntime } from "../src/cua-repl.mjs";
import { createFrameParser, MCPStdioServer, JSONRPC_ERRORS } from "../src/protocol.mjs";
import {
  planCodexCursorMotion,
  simulateCodexSpring,
  buildPasteExpr,
  buildLocatorPipelineExpr,
  buildDomSnapshotExpr,
} from "../src/browser-ax.mjs";
import {
  checkBrowserUrlSafety,
  checkUploadPathSafety,
  assertSafeUploadPath,
} from "../src/safety-policy.mjs";

test("AXDiffTracker: initial tree, unchanged, compact diff, >75% fallback, disableDiffing, and screenshot reset", () => {
  const tracker = new AXDiffTracker();
  const baseTree = [
    'Window #101 "Test" app="com.test"',
    '  [1] Button "Save"',
    '  [2] TextField "Name" value="Alice"',
    '  [3] CheckBox "Agree" value="0"',
    '  [4] StaticText "Status: Idle"',
    '  [5] Button "Cancel"',
  ].join("\n");

  // 1. First call returns full tree
  const r1 = tracker.format("win:101", baseTree);
  assert.equal(r1.isDiff, false);
  assert.equal(r1.text, baseTree);

  // 2. Identical tree returns compact unchanged notice
  const r2 = tracker.format("win:101", baseTree);
  assert.equal(r2.isDiff, true);
  assert.equal(r2.unchanged, true);
  assert.match(r2.text, /No accessibility tree changes/);

  // 3. Small change emits compact unified-style diff
  const updatedTree = baseTree
    .replace('value="Alice"', 'value="Bob"')
    .replace('"Status: Idle"', '"Status: Saved"');
  const r3 = tracker.format("win:101", updatedTree);
  assert.equal(r3.isDiff, true);
  assert.equal(r3.unchanged, false);
  assert.match(r3.text, /-   \[2\] TextField "Name" value="Alice"/);
  assert.match(r3.text, /\+   \[2\] TextField "Name" value="Bob"/);

  // 4. disableDiffing forces full tree output
  const r4 = tracker.format("win:101", updatedTree, { disableDiffing: true });
  assert.equal(r4.isDiff, false);
  assert.equal(r4.text, updatedTree);

  // 5. markScreenshotOnly forces next getAXState to return full tree (Codex spec)
  tracker.markScreenshotOnly("win:101");
  const r5 = tracker.format("win:101", updatedTree);
  assert.equal(r5.isDiff, false);
  assert.equal(r5.text, updatedTree);

  // 6. >75% line changes on substantial tree (>8 lines) falls back to full tree instead of noisy diff
  const completelyDifferent = [
    'Window #101 "New Screen"',
    '  [1] Link "Home"',
    '  [2] Link "Settings"',
    '  [3] Link "Logout"',
    '  [4] Heading "Dashboard"',
    '  [5] Button "Refresh"',
    '  [6] TextField "Search"',
    '  [7] CheckBox "Dark Mode"',
    '  [8] Button "Export"',
    '  [9] StaticText "Footer"',
  ].join("\n");
  const r6 = tracker.format("win:101", completelyDifferent);
  assert.equal(r6.isDiff, false);
  assert.equal(r6.text, completelyDifferent);
});

test("parseCDPKeyChord: single keys, X11/xdotool keysyms, macOS chords, numpad, function keys, and error cases", () => {
  const ret = parseCDPKeyChord("Return");
  assert.equal(ret.key, "Enter");
  assert.equal(ret.code, "Enter");
  assert.equal(ret.windowsVirtualKeyCode, 13);
  assert.equal(ret.modifiers, 0);

  const copyChord = parseCDPKeyChord("super+c");
  assert.equal(copyChord.key, "c");
  assert.equal(copyChord.code, "KeyC");
  assert.equal(copyChord.modifiers, 4); // Meta = 4
  assert.deepEqual(copyChord.commands, ["copy"]);

  const x11Chord = parseCDPKeyChord("Control_L+Shift_L+period");
  assert.equal(x11Chord.key, ">");
  assert.equal(x11Chord.code, "Period");
  assert.equal(x11Chord.modifiers, 2 | 8); // Ctrl (2) | Shift (8)

  const kp = parseCDPKeyChord("KP_5");
  assert.equal(kp.code, "Numpad5");
  assert.equal(kp.location, 3);

  const f12 = parseCDPKeyChord("F12");
  assert.equal(f12.key, "F12");
  assert.equal(f12.windowsVirtualKeyCode, 123);

  const shiftedChar = parseCDPKeyChord("@");
  assert.equal(shiftedChar.key, "@");
  assert.equal(shiftedChar.code, "Digit2");
  assert.equal(shiftedChar.modifiers, 8);

  assert.throws(() => parseCDPKeyChord(""), TypeError);
  assert.throws(() => parseCDPKeyChord(null), TypeError);
  assert.throws(() => parseCDPKeyChord("super+NonExistentKeySym"), Error);
});

test("extractTopLevelBindings: let/const/var, destructuring, functions/classes, ignoring nested blocks and strings", () => {
  const sample = `
    // let ignoredInComment = 1;
    const str = "const alsoIgnored = 2; \`\${let innerTpl = 3}\`";
    let alpha = 10, beta = { nested: true };
    const { user: { id: userId, tags: [firstTag, ...restTags] = [] }, plainProp = 42 } = payload;
    var [head, , tail] = list;
    function helperFn(a, b) {
      let localInsideFn = 99;
      return a + b + localInsideFn;
    }
    async function* streamItems() {}
    class WindowController {
      method() { const insideClass = 1; }
    }
    for (let loopIdx = 0; loopIdx < 3; loopIdx++) {
      const insideLoop = loopIdx;
    }
    if (alpha > 0) {
      let insideIf = true;
    }
  `;
  const names = extractTopLevelBindings(sample).sort();
  assert.deepEqual(
    names,
    [
      "WindowController",
      "alpha",
      "beta",
      "firstTag",
      "head",
      "helperFn",
      "plainProp",
      "restTags",
      "str",
      "streamItems",
      "tail",
      "userId",
    ].sort(),
  );
});

test("createFrameParser: handles multi-byte UTF-8 split at every single byte in both NDJSON and Content-Length modes", () => {
  const payload = {
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: { text: "Xin chào 🚀 Café — 日本語テスト" },
  };
  const json = JSON.stringify(payload);

  // 1. NDJSON 1-byte-at-a-time streaming
  const ndReceived = [];
  const p1 = createFrameParser({
    onMessage: (m, framing) => ndReceived.push({ m, framing }),
  });
  const ndBytes = Buffer.from(`${json}\n`, "utf8");
  for (let i = 0; i < ndBytes.length; i++) {
    p1.push(ndBytes.subarray(i, i + 1));
  }
  assert.equal(ndReceived.length, 1);
  assert.equal(ndReceived[0].framing, "ndjson");
  assert.deepEqual(ndReceived[0].m, payload);

  // 2. Content-Length 1-byte-at-a-time streaming with multi-byte UTF-8 body
  const clReceived = [];
  const p2 = createFrameParser({
    onMessage: (m, framing) => clReceived.push({ m, framing }),
  });
  const bodyBuf = Buffer.from(json, "utf8");
  const clFrame = Buffer.concat([
    Buffer.from(`Content-Length: ${bodyBuf.length}\r\n\r\n`, "ascii"),
    bodyBuf,
  ]);
  for (let i = 0; i < clFrame.length; i++) {
    p2.push(clFrame.subarray(i, i + 1));
  }
  assert.equal(clReceived.length, 1);
  assert.equal(clReceived[0].framing, "content-length");
  assert.deepEqual(clReceived[0].m, payload);
});

test("MCPStdioServer: protocol negotiation, error handling, unknown tools, and tool error wrapping", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const responses = [];

  const outParser = createFrameParser({
    onMessage: (m) => responses.push(m),
  });
  output.on("data", (chunk) => outParser.push(chunk));

  const srv = new MCPStdioServer({
    name: "computer-use",
    version: "1.0.0",
    instructions: "Test instructions",
    input,
    output,
    tools: [
      {
        name: "echo_tool",
        description: "Echoes text",
        inputSchema: { type: "object", properties: { msg: { type: "string" } } },
        handler: async (args) => {
          if (args.throwErr) throw new Error("Simulated failure");
          return `Echo: ${args.msg}`;
        },
      },
    ],
  });
  srv.start();

  const send = (obj) => input.write(`${JSON.stringify(obj)}\n`);

  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } });
  send({ jsonrpc: "2.0", method: "notifications/initialized" }); // Notification -> no response
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "echo_tool", arguments: { msg: "hi" } } });
  send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "echo_tool", arguments: { throwErr: true } } });
  send({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "missing_tool", arguments: {} } });
  send({ jsonrpc: "2.0", id: 6, method: "nonexistent/method" });
  input.write("{bad json\n");

  await new Promise((r) => setTimeout(r, 80));

  const byId = (id) => responses.find((r) => r.id === id);

  assert.equal(responses.length, 7);
  assert.equal(byId(1).result.protocolVersion, "2025-03-26");
  assert.equal(byId(1).result.serverInfo.name, "computer-use");
  assert.equal(byId(2).result.tools.length, 1);
  assert.equal(byId(3).result.content[0].text, "Echo: hi");
  assert.equal(byId(4).result.isError, true);
  assert.match(byId(4).result.content[0].text, /Simulated failure/);
  assert.equal(byId(5).error.code, JSONRPC_ERRORS.INVALID_PARAMS);
  assert.equal(byId(6).error.code, JSONRPC_ERRORS.METHOD_NOT_FOUND);
  assert.equal(byId(null).error.code, JSONRPC_ERRORS.PARSE_ERROR);

  input.end();
});

test("planCodexCursorMotion: Codex CursorMotionPath scoot (<=196px) vs curved Bezier (>196px), viewport bounds clamping, and awkward-angle arc selection", () => {
  // 1. Short move <= 196px selects Scoot mode with Codex (0.19, 0.90) spring
  const shortPlan = planCodexCursorMotion({ x: 200, y: 200 }, { x: 320, y: 270 }, { width: 1280, height: 800 });
  assert.equal(shortPlan.mode, "scoot");
  assert.ok(shortPlan.distance <= 196);
  assert.equal(shortPlan.springParams.response, 0.19);
  assert.equal(shortPlan.springParams.dampingFraction, 0.9);
  assert.ok(Math.abs(shortPlan.rotationTarget) <= 70);

  // Boundary at exact 196px stays in scoot mode; 197px switches to Bezier mode
  const exactBoundary = planCodexCursorMotion({ x: 100, y: 100 }, { x: 296, y: 100 }, { width: 1280, height: 800 });
  assert.equal(exactBoundary.mode, "scoot");
  const overBoundary = planCodexCursorMotion({ x: 100, y: 100 }, { x: 297, y: 100 }, { width: 1280, height: 800 });
  assert.equal(overBoundary.mode, "bezier");

  // 2. Long diagonal move (>196px) generates a genuinely curved Bezier trajectory (not a straight line)
  const start = { x: 90, y: 130 };
  const end = { x: 790, y: 540 };
  const bounds = { width: 1280, height: 800 };
  const longPlan = planCodexCursorMotion(start, end, bounds);
  assert.equal(longPlan.mode, "bezier");
  assert.ok(longPlan.path.segments.length === 1 || longPlan.path.segments.length === 2);
  assert.equal(longPlan.springParams.dampingFraction, 0.9);
  assert.ok(longPlan.springParams.response >= 0.12 && longPlan.springParams.response <= 2.2);

  // Check endpoints match exact start and end coordinates
  const firstSample = longPlan.samples[0];
  const lastSample = longPlan.samples[longPlan.samples.length - 1];
  assert.ok(Math.abs(firstSample.x - start.x) < 1e-6);
  assert.ok(Math.abs(firstSample.y - start.y) < 1e-6);
  assert.ok(Math.abs(lastSample.x - end.x) < 1e-6);
  assert.ok(Math.abs(lastSample.y - end.y) < 1e-6);

  // Verify non-zero arc deviation from straight chord and 20px viewport margin compliance
  const chordDx = end.x - start.x;
  const chordDy = end.y - start.y;
  const chordLen = Math.hypot(chordDx, chordDy);
  let maxPerpDeviation = 0;
  for (const s of longPlan.samples) {
    const perp = Math.abs((s.x - start.x) * chordDy - (s.y - start.y) * chordDx) / chordLen;
    if (perp > maxPerpDeviation) maxPerpDeviation = perp;
    assert.ok(s.x >= 20 && s.x <= bounds.width - 20, `Sample x=${s.x} violated 20px viewport margin`);
    assert.ok(s.y >= 20 && s.y <= bounds.height - 20, `Sample y=${s.y} violated 20px viewport margin`);
  }
  assert.ok(maxPerpDeviation > 12, `Expected curved Bezier arc deviation > 12px from straight chord, got ${maxPerpDeviation}`);

  // 3. Reverse-click-angle approach (top-right -> bottom-left against -44deg resting pointer) stays smooth and in-bounds
  const reversePlan = planCodexCursorMotion({ x: 960, y: 110 }, { x: 180, y: 660 }, bounds);
  assert.equal(reversePlan.mode, "bezier");
  for (const s of reversePlan.samples) {
    assert.ok(s.x >= 20 && s.x <= bounds.width - 20);
    assert.ok(s.y >= 20 && s.y <= bounds.height - 20);
    assert.ok(Number.isFinite(s.tangentDegrees));
  }

  // 4. Negative-origin secondary monitor bounds (e.g. macOS Retina left display x=-1440..0) & cross-display union bounds
  const negBounds = { x: -1440, y: 0, width: 1440, height: 900 };
  const negPlan = planCodexCursorMotion({ x: -1250, y: 180 }, { x: -340, y: 620 }, negBounds);
  assert.equal(negPlan.mode, "bezier");
  assert.ok(
    negPlan.path.startControl.x < -1250,
    `Negative-origin startControl.x (${negPlan.path.startControl.x}) must extend along -44deg click tangent instead of clamping to 0`,
  );
  for (const s of negPlan.samples) {
    assert.ok(
      s.x >= negBounds.x + 20 && s.x <= negBounds.x + negBounds.width - 20,
      `Negative-origin sample x=${s.x} violated [-1420, -20] margin`,
    );
    assert.ok(s.y >= 20 && s.y <= negBounds.height - 20);
  }

  // Cross-monitor glide from Display 1 (x=-500) to Display 0 (x=420) inside unioned bounds
  const crossBounds = { x: -1440, y: 0, width: 3360, height: 1080 };
  const crossPlan = planCodexCursorMotion({ x: -500, y: 260 }, { x: 420, y: 520 }, crossBounds);
  assert.equal(crossPlan.mode, "bezier");
  assert.ok(crossPlan.path.startControl.x < -500, "Cross-monitor startControl must not collapse onto start");
  for (const s of crossPlan.samples) {
    assert.ok(s.x >= crossBounds.x + 20 && s.x <= crossBounds.x + crossBounds.width - 20);
    assert.ok(s.y >= 20 && s.y <= crossBounds.height - 20);
  }
});

test("Codex 240Hz VelocityVerletSimulation: unit-range [0,1] springs converge smoothly without 5% premature snap jump", () => {
  // Visibility fade-in (0 -> 1, response=0.42, damping=0.86)
  const fadeIn = simulateCodexSpring({ from: 0, to: 1, response: 0.42, dampingFraction: 0.86, dt: 1 / 120, steps: 140 });
  assert.equal(fadeIn.final.value, 1);
  // Once past 0.90, no single 120Hz frame may jump by >= 0.02 (guards against 0.05 snap threshold regression)
  for (const frame of fadeIn.trace) {
    if (frame.prev >= 0.90) {
      assert.ok(
        frame.delta < 0.015,
        `Premature snap jump detected at step ${frame.step}: ${frame.prev} -> ${frame.value} (delta=${frame.delta})`,
      );
    }
  }

  // Visibility fade-out (1 -> 0, target === 0 edge case)
  const fadeOut = simulateCodexSpring({ from: 1, to: 0, response: 0.42, dampingFraction: 0.86, dt: 1 / 120, steps: 140 });
  assert.equal(fadeOut.final.value, 0);
  for (const frame of fadeOut.trace) {
    if (frame.prev <= 0.10) {
      assert.ok(
        frame.delta < 0.015,
        `Premature fade-out snap jump at step ${frame.step}: ${frame.prev} -> ${frame.value} (delta=${frame.delta})`,
      );
    }
  }

  // Press scale release (0.70 -> 1.0, response=0.20, damping=0.85)
  const pressRelease = simulateCodexSpring({ from: 0.7, to: 1.0, response: 0.2, dampingFraction: 0.85, dt: 1 / 120, steps: 100 });
  assert.equal(pressRelease.final.value, 1);
  for (const frame of pressRelease.trace) {
    if (frame.prev >= 0.94) {
      assert.ok(frame.delta < 0.015, `Premature press-scale snap jump: ${frame.prev} -> ${frame.value}`);
    }
  }
});

test("CDP_MODIFIER_BITS & hasCDPModifier: case-insensitive modifier matching across Alt/Control/Meta/Shift and aliases", () => {
  assert.equal(CDP_MODIFIER_BITS.alt, 1);
  assert.equal(CDP_MODIFIER_BITS.Alt, 1);
  assert.equal(CDP_MODIFIER_BITS.ctrl, 2);
  assert.equal(CDP_MODIFIER_BITS.Ctrl, 2);
  assert.equal(CDP_MODIFIER_BITS.Control, 2);
  assert.equal(CDP_MODIFIER_BITS.meta, 4);
  assert.equal(CDP_MODIFIER_BITS.Meta, 4);
  assert.equal(CDP_MODIFIER_BITS.shift, 8);
  assert.equal(CDP_MODIFIER_BITS.Shift, 8);

  // Alt (1) + Shift (8) = 9
  for (const hit of ["Alt", "alt", "ALT", "option", "opt"]) {
    assert.equal(hasCDPModifier(9, hit), true, `Expected bitmask 9 to match '${hit}'`);
  }
  for (const hit of ["Shift", "shift", "SHIFT"]) {
    assert.equal(hasCDPModifier(9, hit), true, `Expected bitmask 9 to match '${hit}'`);
  }
  for (const miss of ["Control", "Ctrl", "ctrl", "Meta", "meta", "cmd", ""]) {
    assert.equal(hasCDPModifier(9, miss), false, `Expected bitmask 9 NOT to match '${miss}'`);
  }

  // Control (2) + Meta (4) = 6
  for (const hit of ["Control", "control", "Ctrl", "ctrl", "Meta", "meta", "cmd", "command"]) {
    assert.equal(hasCDPModifier(6, hit), true, `Expected bitmask 6 to match '${hit}'`);
  }
  assert.equal(hasCDPModifier(6, "Alt"), false);
  assert.equal(hasCDPModifier(6, "Shift"), false);
});

test("AXDiffTracker: value/label edits on shifted [N] lines are never masked by index-shift normalization", () => {
  const tracker = new AXDiffTracker();
  const base = [
    'Window #10 "Form"',
    '  [1] TextField "Email" value=""',
    '  [2] Button "Submit"',
    '  [3] StaticText "Status: Idle"',
    '  [4] StaticText "Step 1"',
    '  [5] StaticText "Step 2"',
    '  [6] StaticText "Step 3"',
    '  [7] StaticText "Step 4"',
    '  [8] StaticText "Step 5"',
    '  [9] StaticText "Step 6"',
  ].join("\n");
  tracker.format("win:shift-edit", base);

  const next = [
    'Window #10 "Form"',
    '  [1] StaticText "Notice"',
    '  [2] TextField "Email" value="alice@example.test"',
    '  [3] Button "Submit"',
    '  [4] StaticText "Status: Idle"',
    '  [5] StaticText "Step 1"',
    '  [6] StaticText "Step 2"',
    '  [7] StaticText "Step 3"',
    '  [8] StaticText "Step 4"',
    '  [9] StaticText "Step 5"',
    '  [10] StaticText "Step 6"',
  ].join("\n");
  const diff = tracker.format("win:shift-edit", next);
  assert.equal(diff.isDiff, true);
  assert.match(diff.text, /\+   \[1\] StaticText "Notice"/);
  assert.match(diff.text, /-   \[1\] TextField "Email" value=""/);
  assert.match(diff.text, /\+   \[2\] TextField "Email" value="alice@example\.test"/);
  assert.doesNotMatch(diff.text, /Step 3/);
});

test("Safety policy: blocks obfuscated URLs, view-source:file, cloud metadata, and browser settings while allowing localhost; blocks sensitive upload paths & symlinks", (t) => {
  for (const blockedUrl of [
    "javascript:alert(1)",
    "java\n\tscript:alert(1)",
    "view-source:file:///etc/passwd",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::ffff:169.254.169.254]/latest/meta-data/",
    "chrome://settings",
    "chrome://settings/passwords",
    "brave://extensions/",
  ]) {
    const res = checkBrowserUrlSafety(blockedUrl);
    assert.equal(res.safe, false, `Expected URL '${blockedUrl}' to be blocked`);
  }

  for (const safeUrl of [
    "http://localhost:3000/dashboard",
    "http://127.0.0.1:8080/health",
    "https://example.com/docs",
  ]) {
    const res = checkBrowserUrlSafety(safeUrl);
    assert.equal(res.safe, true, `Expected URL '${safeUrl}' to be allowed: ${res.reason || ""}`);
  }

  for (const blockedPath of [
    "~/.ssh/id_rsa",
    "/etc/passwd",
    "/private/etc/hosts",
    "~/Library/Application Support/Google/Chrome/Default/Login Data",
  ]) {
    const res = checkUploadPathSafety(blockedPath);
    assert.equal(res.safe, false, `Expected upload path '${blockedPath}' to be blocked`);
    assert.throws(() => assertSafeUploadPath(blockedPath), /Blocked unsafe upload path/);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ag-upload-safety-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const safeFile = path.join(tmpDir, "report.txt");
  fs.writeFileSync(safeFile, "ok\n", "utf8");
  const symlinkToSecret = path.join(tmpDir, "innocent.txt");
  fs.symlinkSync("/etc/passwd", symlinkToSecret);

  assert.equal(checkUploadPathSafety(safeFile).safe, true);
  assert.equal(assertSafeUploadPath(safeFile), fs.realpathSync(safeFile));
  assert.equal(checkUploadPathSafety(symlinkToSecret).safe, false);
});

test("buildPasteExpr format='md': converts Markdown to sanitized HTML + plain fallback via ClipboardEvent and escapes XSS", () => {
  const execCommands = [];
  const dispatchedEvents = [];
  class FakeDataTransfer {
    constructor() {
      this.data = {};
    }
    setData(type, val) {
      this.data[type] = val;
    }
    getData(type) {
      return this.data[type] || "";
    }
  }
  class FakeClipboardEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.clipboardData = init.clipboardData;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
    }
  }
  const editorEl = {
    nodeType: 1,
    tagName: "DIV",
    isConnected: true,
    isContentEditable: true,
    focus() {},
    getBoundingClientRect: () => ({ left: 20, top: 30, width: 300, height: 120 }),
    dispatchEvent(ev) {
      dispatchedEvents.push(ev);
      return true;
    },
    closest: () => null,
  };
  const doc = {
    activeElement: editorEl,
    body: editorEl,
    defaultView: null,
    execCommand(cmd, _ui, val) {
      execCommands.push({ cmd, val });
      return true;
    },
    querySelectorAll: () => [],
  };
  const win = { frameElement: null };
  doc.defaultView = win;
  editorEl.ownerDocument = doc;

  const md = [
    "# Summary",
    "",
    "- **Bold** item & `inline()`",
    "- [Docs](https://example.test/docs)",
    "- [Bad](javascript:alert(1))",
    "",
    "<script>alert('xss')</script>",
  ].join("\n");

  const res = vm.runInContext(
    buildPasteExpr(null, md, "md"),
    vm.createContext({
      document: doc,
      window: win,
      DataTransfer: FakeDataTransfer,
      ClipboardEvent: FakeClipboardEvent,
      Event: class {
        constructor(type, opts) {
          this.type = type;
          Object.assign(this, opts);
        }
      },
      CSS: { escape: (s) => String(s) },
    }),
  );

  assert.equal(res.ok, true);
  assert.equal(dispatchedEvents.length, 1);
  const dtHtml = dispatchedEvents[0].clipboardData.getData("text/html");
  const dtPlain = dispatchedEvents[0].clipboardData.getData("text/plain");
  assert.match(dtHtml, /<h1>Summary<\/h1>/);
  assert.match(dtHtml, /<ul><li><strong>Bold<\/strong> item &amp; <code>inline\(\)<\/code><\/li>/);
  assert.match(dtHtml, /<a href="https:\/\/example\.test\/docs">Docs<\/a>/);
  assert.doesNotMatch(dtHtml, /javascript:/i);
  assert.doesNotMatch(dtHtml, /<script>/i);
  assert.match(dtHtml, /&lt;script&gt;alert/);
  assert.match(dtPlain, /Bold item & inline\(\)/);
  assert.equal(execCommands[0]?.cmd, "insertHTML");
  assert.equal(execCommands[0]?.val, dtHtml);
});

test("buildLocatorPipelineExpr & buildDomSnapshotExpr: resolves nested ShadowRoot -> same-origin iframe -> ShadowRoot for getByRole, getByText, getByLabel, selectOption, and setChecked", () => {
  const makeNode = ({
    tag,
    nodeType = 1,
    id = "",
    attrs = {},
    text = "",
    value = "",
    checked = false,
    ownerDocument = null,
    options = [],
    multiple = false,
  }) => {
    const attrMap = new Map(Object.entries(attrs));
    if (id) attrMap.set("id", id);
    const node = {
      nodeType,
      tagName: String(tag || "").toUpperCase(),
      id,
      value,
      checked,
      multiple,
      options,
      isConnected: true,
      shadowRoot: null,
      contentDocument: null,
      parentElement: null,
      ownerDocument,
      children: [],
      childNodes: text ? [{ nodeType: 3, textContent: text }] : [],
      get textContent() {
        return this.childNodes.map((c) => c.textContent || "").join("") || "";
      },
      get innerText() {
        return this.textContent;
      },
      getAttribute(k) {
        return attrMap.has(k) ? attrMap.get(k) : null;
      },
      hasAttribute(k) {
        return attrMap.has(k);
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (sel === "[data-ag-cua-ignore]" && cur.hasAttribute?.("data-ag-cua-ignore")) return cur;
          if (sel === "label" && cur.tagName === "LABEL") return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      matches(sel) {
        if (sel.startsWith("#")) return this.id === sel.slice(1);
        if (sel.startsWith("[data-testid]")) return this.hasAttribute("data-testid");
        if (sel.startsWith("[placeholder]")) return this.hasAttribute("placeholder");
        return this.tagName === sel.toUpperCase();
      },
      appendChild(ch) {
        ch.parentElement = this;
        if (!ch.ownerDocument && this.ownerDocument) ch.ownerDocument = this.ownerDocument;
        this.childNodes.push(ch);
        if (ch.nodeType === 1) this.children.push(ch);
        return ch;
      },
      attachShadow() {
        const sr = {
          nodeType: 11,
          children: [],
          childNodes: [],
          ownerDocument: this.ownerDocument,
          appendChild(ch) {
            ch.parentElement = null;
            this.childNodes.push(ch);
            if (ch.nodeType === 1) this.children.push(ch);
            return ch;
          },
          querySelectorAll(sel) {
            return queryRoot(this, sel);
          },
          querySelector(sel) {
            return queryRoot(this, sel)[0] || null;
          },
        };
        this.shadowRoot = sr;
        return sr;
      },
      scrollIntoView() {},
      getBoundingClientRect: () => ({ left: 40, top: 60, width: 120, height: 32, right: 160, bottom: 92 }),
      dispatchEvent() {
        return true;
      },
      querySelector(sel) {
        return queryRoot(this, sel)[0] || null;
      },
      querySelectorAll(sel) {
        return queryRoot(this, sel);
      },
    };
    return node;
  };

  function matchesSelectorList(el, sel) {
    const parts = String(sel).split(",").map((s) => s.trim());
    return parts.some((p) => {
      if (p === "*") return true;
      if (p === "[data-testid]") return el.hasAttribute?.("data-testid");
      if (p === "[placeholder]") return el.hasAttribute?.("placeholder");
      if (p === "[role]") return el.hasAttribute?.("role");
      if (p === "[contenteditable]") return Boolean(el.isContentEditable);
      if (/^label\[for="(.+)"\]$/.test(p)) {
        const m = /^label\[for="(.+)"\]$/.exec(p);
        return el.tagName === "LABEL" && el.getAttribute?.("for") === m[1];
      }
      if (p.startsWith("#")) return el.id === p.slice(1);
      return el.tagName === p.toUpperCase();
    });
  }

  function queryRoot(root, sel) {
    const out = [];
    const walk = (container) => {
      for (const c of container.children || []) {
        if (matchesSelectorList(c, sel)) out.push(c);
        walk(c);
      }
    };
    walk(root);
    return out;
  }

  const makeDoc = (frameEl = null) => {
    const idMap = new Map();
    const doc = {
      nodeType: 9,
      children: [],
      body: null,
      defaultView: {
        frameElement: frameEl,
        getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
      },
      getElementById: (id) => idMap.get(id) || null,
      querySelectorAll: (sel) => queryRoot(doc.body, sel),
      querySelector: (sel) => queryRoot(doc.body, sel)[0] || null,
      _register(el) {
        if (el.id) idMap.set(el.id, el);
      },
    };
    doc.body = makeNode({ tag: "BODY", ownerDocument: doc });
    doc.children.push(doc.body);
    return doc;
  };

  const topDoc = makeDoc(null);
  const outerWidget = makeNode({ tag: "DIV", attrs: { "data-testid": "outer-widget" }, ownerDocument: topDoc });
  topDoc.body.appendChild(outerWidget);
  const outerShadow = outerWidget.attachShadow();
  const nestedFrame = makeNode({ tag: "IFRAME", id: "inner-frame", ownerDocument: topDoc });
  outerShadow.appendChild(nestedFrame);

  const innerDoc = makeDoc(nestedFrame);
  nestedFrame.contentDocument = innerDoc;
  const innerCard = makeNode({ tag: "DIV", ownerDocument: innerDoc });
  innerDoc.body.appendChild(innerCard);
  const innerShadow = innerCard.attachShadow();

  const planLabel = makeNode({ tag: "LABEL", attrs: { for: "plan-select" }, text: "Subscription Plan", ownerDocument: innerDoc });
  const optBasic = { value: "basic", text: "Basic", index: 0, selected: true };
  const optPro = { value: "pro", text: "Pro Tier", index: 1, selected: false };
  const planSelect = makeNode({
    tag: "SELECT",
    id: "plan-select",
    attrs: { "data-testid": "plan-picker" },
    options: [optBasic, optPro],
    ownerDocument: innerDoc,
  });
  innerDoc._register(planSelect);
  const agreeBox = makeNode({
    tag: "INPUT",
    attrs: { type: "checkbox", "aria-label": "Accept SLA" },
    ownerDocument: innerDoc,
  });
  const saveBtn = makeNode({ tag: "BUTTON", text: "Save Tier", ownerDocument: innerDoc });
  innerShadow.appendChild(planLabel);
  innerShadow.appendChild(planSelect);
  innerShadow.appendChild(agreeBox);
  innerShadow.appendChild(saveBtn);

  const runPipe = (steps, opSpec) =>
    JSON.parse(
      JSON.stringify(
        vm.runInContext(
          buildLocatorPipelineExpr(steps, opSpec),
          vm.createContext({
            document: topDoc,
            window: topDoc.defaultView,
            CSS: { escape: (s) => String(s) },
            Event: class {
              constructor(type, opts) {
                this.type = type;
                Object.assign(this, opts);
              }
            },
          }),
        ),
      ),
    );

  // Nested ShadowRoot -> iframe -> ShadowRoot lookup via role, text, and label
  assert.equal(runPipe([{ kind: "role", role: "button", name: "Save Tier" }], { op: "count" }).count, 1);
  assert.equal(runPipe([{ kind: "text", text: "Save Tier", exact: true }], { op: "isVisible" }).visible, true);
  const selRes = runPipe(
    [{ kind: "label", text: "Subscription Plan" }],
    { op: "selectOption", values: ["pro"] },
  );
  assert.equal(selRes.ok, true);
  assert.deepEqual(selRes.selectedValues, ["pro"]);
  assert.equal(optBasic.selected, false);
  assert.equal(optPro.selected, true);
  assert.equal(planSelect.value, "pro");

  const chkRes = runPipe(
    [{ kind: "role", role: "checkbox", name: "Accept SLA" }],
    { op: "setChecked", checked: true },
  );
  assert.equal(chkRes.ok, true);
  assert.equal(chkRes.needsClick, true);

  const snap = vm.runInContext(
    buildDomSnapshotExpr({ maxDepth: 10, maxNodes: 100 }),
    vm.createContext({ document: topDoc }),
  );
  assert.equal(snap.ok, true);
  assert.match(JSON.stringify(snap.tree), /Save Tier/);
});

test("CUAReplRuntime: emits [cua_repl API quickstart] once on first surface call, exposes nodeRepl.cwd(), and aborts timed-out scripts cleanly", async () => {
  let getTabCalls = 0;
  const mockBrowserManager = {
    async getTab(id) {
      getTabCalls += 1;
      return {
        id: String(id),
        browserId: "iab",
        async getAXState() {
          return { stateText: `AX state for ${id}` };
        },
      };
    },
  };
  const repl = new CUAReplRuntime({
    macBridge: {},
    browserManager: mockBrowserManager,
    diffTracker: new AXDiffTracker(),
  });

  // 1. nodeRepl.cwd() works as a function returning process.cwd()
  const cwdOut = await repl.execute("return nodeRepl.cwd();");
  assert.equal(cwdOut[0].text, process.cwd());

  // 2. First surface call queues [cua_repl API quickstart] once; second call does not repeat it
  const firstSurface = await repl.execute(`await cua.getTab("mock-tab-1", { emit: false }); return "first-ok";`);
  assert.ok(
    firstSurface.some((c) => c.type === "text" && c.text.includes("[cua_repl API quickstart]")),
    "First surface call must emit [cua_repl API quickstart]",
  );
  const secondSurface = await repl.execute(`await cua.getTab("mock-tab-1", { emit: false }); return "second-ok";`);
  assert.equal(
    secondSurface.some((c) => c.type === "text" && c.text.includes("[cua_repl API quickstart]")),
    false,
    "Second surface call must not repeat [cua_repl API quickstart]",
  );

  // 3. Timeout aborts execution and blocks subsequent zombie surface actions in the expired async context
  const callsBeforeTimeout = getTabCalls;
  let zombieError = null;
  repl.context.__captureZombieErr = (err) => {
    zombieError = err;
  };
  await assert.rejects(
    () =>
      repl.execute(
        `
        await new Promise((r) => setTimeout(r, 45));
        try {
          await cua.getTab("mock-tab-1", { emit: false });
        } catch (err) {
          __captureZombieErr(err?.message || String(err));
        }
        `,
        15,
      ),
    /timed out after 15ms/i,
  );
  await new Promise((r) => setTimeout(r, 60));
  assert.match(String(zombieError || ""), /timed out after 15ms/i);
  assert.equal(getTabCalls, callsBeforeTimeout, "Timed-out turn must not execute post-timeout getTab()");

  // 4. Subsequent execution recovers cleanly
  const afterRecovery = await repl.execute('return "recovered";');
  assert.equal(afterRecovery[0].text, "recovered");
});
