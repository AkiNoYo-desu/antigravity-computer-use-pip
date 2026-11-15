import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { AXDiffTracker } from "../src/diff.mjs";
import { MacBridge } from "../src/mac-bridge.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_APP = path.join(__dirname, "fixtures", "TestCocoaApp.app");

function findElementIndex(treeText, pattern) {
  for (const line of treeText.split("\n")) {
    if (pattern.test(line)) {
      const m = /^\s*\[(\d+)\]/.exec(line);
      if (m) return Number(m[1]);
    }
  }
  return null;
}

test("AXDiffTracker: normalizes [N] index shifts, preserves current [N] on added lines, handles duplicates, and caps added/removed symmetrically", () => {
  const tracker = new AXDiffTracker();
  const header = 'Window #101 "Demo" app="com.demo.App" pid=999 size=800x600 screen=@(0,0 800x600)';

  const baseLines = [header];
  for (let i = 1; i <= 25; i++) {
    baseLines.push(`  [${i}] AXButton "Action ${i}" @(20,${i * 20} 120x24) [click]`);
  }
  const first = tracker.format("win:101", baseLines.join("\n"));
  assert.equal(first.isDiff, false);

  // Insert 1 new banner at [1], shifting all 25 existing buttons to [2]..[26]
  const shiftedLines = [
    header,
    '  [1] AXStaticText "Inserted Banner" @(20,4 300x16)',
  ];
  for (let i = 1; i <= 25; i++) {
    shiftedLines.push(`  [${i + 1}] AXButton "Action ${i}" @(20,${i * 20} 120x24) [click]`);
  }
  const second = tracker.format("win:101", shiftedLines.join("\n"));
  assert.equal(second.isDiff, true);
  assert.equal(second.unchanged, false);
  assert.match(second.text, /\+\s+\[1\] AXStaticText "Inserted Banner"/);
  // Downstream shifted buttons must NOT churn as + or - lines
  assert.doesNotMatch(second.text, /Action 5/);
  assert.doesNotMatch(second.text, /^-\s+/m);

  // Duplicate lines: 3 identical rows -> 4 identical rows emits exactly 1 added line with its real [N] index
  const dupKey = "win:dup";
  const dupBase = [
    header,
    ...Array.from({ length: 12 }, (_, idx) => `  [${idx + 1}] AXStaticText "Anchor ${idx}"`),
    '  [13] AXRow "Repeated Item"',
    '  [14] AXRow "Repeated Item"',
    '  [15] AXRow "Repeated Item"',
  ].join("\n");
  tracker.format(dupKey, dupBase);

  const dupNext = [
    header,
    ...Array.from({ length: 12 }, (_, idx) => `  [${idx + 1}] AXStaticText "Anchor ${idx}"`),
    '  [13] AXRow "Repeated Item"',
    '  [14] AXRow "Repeated Item"',
    '  [15] AXRow "Repeated Item"',
    '  [16] AXRow "Repeated Item"',
  ].join("\n");
  const dupDiff = tracker.format(dupKey, dupNext);
  assert.equal(dupDiff.isDiff, true);
  const plusLines = dupDiff.text.split("\n").filter((l) => l.startsWith("+ "));
  assert.equal(plusLines.length, 1);
  assert.match(plusLines[0], /\[16\] AXRow "Repeated Item"/);

  // Symmetric truncation caps: >160 added lines and >120 removed lines while staying <= 0.75 churn ratio
  const capKey = "win:caps";
  const shared = Array.from({ length: 700 }, (_, i) => `  [${i + 1}] AXStaticText "Stable ${i}"`);
  const oldExtra = Array.from({ length: 130 }, (_, i) => `  [${701 + i}] AXButton "OldOnly ${i}"`);
  const newExtra = Array.from({ length: 170 }, (_, i) => `  [${701 + i}] AXButton "NewOnly ${i}"`);
  tracker.format(capKey, [header, ...shared, ...oldExtra].join("\n"));
  const capDiff = tracker.format(capKey, [header, ...shared, ...newExtra].join("\n"));
  assert.equal(capDiff.isDiff, true);
  assert.match(capDiff.text, /\+ \.\.\. \(\+10 more added\)/);
  assert.match(capDiff.text, /- \.\.\. \(\+10 more removed\)/);
});

test("Native macOS Bridge: multi-window enumeration, tiling layout, background AX click/setValue/selectText/paste (text + rich md) with clipboard restore, screenshots, and error paths", async (t) => {
  const diffTracker = new AXDiffTracker();
  const bridge = new MacBridge({ diffTracker });
  let launchedPid = null;

  t.after(async () => {
    try {
      await bridge.manageWindows({
        operations: [
          { app: "com.antigravity.TestCocoaAppV2", action: "quit_app" },
          { app: "com.antigravity.TestCocoaApp", action: "quit_app" },
        ],
      });
    } catch {}
    bridge.close();
  });

  // 1. Permissions (including IOKit displaySleepPrevented) & Displays
  const perms = await bridge.checkPermissions();
  assert.equal(typeof perms.axTrusted, "boolean");
  assert.equal(typeof perms.displaySleepPrevented, "boolean");
  assert.equal(perms.axTrusted, true, "Accessibility permission must be trusted for live AX tests");
  const displays = await bridge.getDisplays();
  assert.ok(displays.length >= 1, "At least one display must be reported");
  assert.ok(displays[0].visibleFrame.width > 200);

  const permsAfterActivity = await bridge.requestPermissions({
    promptAX: false,
    promptScreenCapture: false,
  });
  assert.equal(
    permsAfterActivity.displaySleepPrevented,
    true,
    "Active desktop RPCs must acquire PreventUserIdleDisplaySleep power assertion",
  );

  // 2. Launch 2-window background AppKit fixture via LaunchServices (activate: false never steals user focus)
  const launched = await bridge.launchApp({ app: FIXTURE_APP, activate: false });
  launchedPid = launched.pid;
  assert.ok(launchedPid > 0, "Expected valid PID from launchApp");
  await new Promise((r) => setTimeout(r, 400));

  // 3. Verify listApps & listWindows discover both fixture windows
  const runningApps = await bridge.listApps({ runningOnly: true });
  assert.ok(runningApps.length > 0);

  let allWins = await bridge.listWindows({ includeMinimized: true });
  let alphaWin = allWins.find((w) => w.title === "AGTestWindow Alpha");
  let betaWin = allWins.find((w) => w.title === "AGTestWindow Beta");
  if (alphaWin && !alphaWin.axBacked) {
    await new Promise((r) => setTimeout(r, 400));
    allWins = await bridge.listWindows({ includeMinimized: true });
    alphaWin = allWins.find((w) => w.title === "AGTestWindow Alpha");
    betaWin = allWins.find((w) => w.title === "AGTestWindow Beta");
  }
  assert.ok(alphaWin, `Expected AGTestWindow Alpha in listWindows (got: ${allWins.map((w) => w.title).join(", ")})`);
  assert.ok(betaWin, "Expected AGTestWindow Beta in listWindows");
  assert.notEqual(alphaWin.id, betaWin.id, "Each window must have a distinct window ID");

  if (!alphaWin.axBacked || !betaWin.axBacked) {
    const latestPerms = await bridge.checkPermissions();
    if (latestPerms.screenLocked) {
      t.skip("macOS screen is locked (screenLocked=true; kAXWindowsAttribute suppressed by WindowServer)");
      return;
    }
    if (!alphaWin.onScreen || !betaWin.onScreen) {
      t.skip(
        `Fixture windows are off-Space (screenLocked=false, alpha.onScreen=${alphaWin.onScreen}, beta.onScreen=${betaWin.onScreen})`,
      );
      return;
    }
    assert.fail(
      `Expected AX-backed fixture windows when screen is unlocked and onScreen=true (alpha.axBacked=${alphaWin.axBacked}, beta.axBacked=${betaWin.axBacked})`,
    );
  }

  // 4. Multi-window layout in one call: tile_left_right across Alpha & Beta
  const layoutRes = await bridge.manageWindows({
    layout: "tile_left_right",
    targets: [alphaWin.id, betaWin.id],
    gap: 12,
    activate: false,
  });
  assert.equal(layoutRes.length, 2);
  assert.equal(layoutRes[0].ok, true);
  assert.equal(layoutRes[1].ok, true);
  assert.ok(
    layoutRes[0].bounds.x < layoutRes[1].bounds.x,
    `Left tiled window x (${layoutRes[0].bounds.x}) should be < right tiled window x (${layoutRes[1].bounds.x})`,
  );

  // 5. Minimize & unminimize Beta window in background
  const minRes = await bridge.manageWindows({
    operations: [{ windowId: betaWin.id, action: "minimize" }],
  });
  assert.equal(minRes[0].ok, true);
  const unminRes = await bridge.manageWindows({
    operations: [{ windowId: betaWin.id, action: "unminimize" }],
  });
  assert.equal(unminRes[0].ok, true);

  // 6. Inspect AX tree of Alpha window & test diffing + screenshot reset
  const st1 = await bridge.getWindowState({ windowId: alphaWin.id });
  assert.equal(st1.isDiff, false);
  assert.match(st1.stateText, /Counter: 0/);
  assert.match(st1.stateText, /Increment Counter/);

  // Second call with no UI change -> unchanged diff
  const st2 = await bridge.getWindowState({ windowId: alphaWin.id });
  assert.equal(st2.isDiff, true);
  assert.equal(st2.unchanged, true);

  // Screenshot-only call returns valid JPEG bytes (0xFF 0xD8 0xFF) at 1:1 logical point dimensions and marks diff tracker
  const shotOnly = await bridge.getWindowScreenshot({ windowId: alphaWin.id, includeCursor: false });
  const jpegBuf = Buffer.from(shotOnly.screenshot.base64, "base64");
  assert.equal(jpegBuf[0], 0xff);
  assert.equal(jpegBuf[1], 0xd8);
  assert.equal(jpegBuf[2], 0xff);
  assert.equal(shotOnly.screenshot.width, Math.round(layoutRes[0].bounds.width));
  assert.equal(shotOnly.screenshot.height, Math.round(layoutRes[0].bounds.height));
  assert.equal(shotOnly.screenshot.cursorComposited, false);

  // includeCursor=true MUST composite the virtual cursor and differ from includeCursor=false even without prior cursor move
  const shotWithCursor = await bridge.getWindowScreenshot({ windowId: alphaWin.id, includeCursor: true });
  assert.equal(shotWithCursor.screenshot.cursorComposited, true);
  assert.equal(shotWithCursor.screenshot.width, shotOnly.screenshot.width);
  assert.equal(shotWithCursor.screenshot.height, shotOnly.screenshot.height);
  assert.notEqual(
    shotWithCursor.screenshot.base64,
    shotOnly.screenshot.base64,
    "includeCursor=true screenshot must render the virtual cursor overlay and differ from includeCursor=false",
  );

  // Next getWindowState after screenshot-only must return full tree (isDiff: false)
  const st3 = await bridge.getWindowState({ windowId: alphaWin.id });
  assert.equal(st3.isDiff, false);

  // 7. Background AX element click on both Alpha and Beta windows concurrently!
  const incBtnIdx = findElementIndex(st3.fullTree, /Increment Counter/);
  const turboChkIdx = findElementIndex(st3.fullTree, /Enable Turbo/);
  const alphaInputIdx = findElementIndex(st3.fullTree, /AlphaInput|Initial Alpha Text/);
  assert.ok(incBtnIdx != null, "Increment Counter button must be indexed");
  assert.ok(turboChkIdx != null, "Enable Turbo checkbox must be indexed");
  assert.ok(alphaInputIdx != null, "AlphaInput text field must be indexed");

  const betaState1 = await bridge.getWindowState({ windowId: betaWin.id });
  const betaBtnIdx = findElementIndex(betaState1.fullTree, /Trigger Beta/);
  const betaInputIdx = findElementIndex(betaState1.fullTree, /BetaInput|Hello World Beta/);
  assert.ok(betaBtnIdx != null, "Trigger Beta button must be indexed");
  assert.ok(betaInputIdx != null, "BetaInput text field must be indexed");

  // Click buttons + set values on BOTH windows simultaneously in background!
  await Promise.all([
    bridge.performAction({ windowId: alphaWin.id, action: "click", elementIndex: incBtnIdx }),
    bridge.performAction({ windowId: alphaWin.id, action: "click", elementIndex: turboChkIdx }),
    bridge.performAction({
      windowId: alphaWin.id,
      action: "set_value",
      elementIndex: alphaInputIdx,
      value: "Updated Alpha Value!",
    }),
    bridge.performAction({ windowId: betaWin.id, action: "click", elementIndex: betaBtnIdx }),
  ]);

  const alphaAfter = await bridge.getWindowState({ windowId: alphaWin.id, disableDiff: true });
  const betaAfter = await bridge.getWindowState({ windowId: betaWin.id, disableDiff: true });
  assert.match(alphaAfter.fullTree, /Counter: 1/);
  assert.match(alphaAfter.fullTree, /Updated Alpha Value!/);
  assert.match(betaAfter.fullTree, /Beta: Fired/);

  // 8. select_text + background paste (plain text AND rich format: "md") with complete NSPasteboard preservation
  let originalClipboard = "";
  try {
    originalClipboard = execFileSync("/usr/bin/pbpaste", { encoding: "utf8" });
  } catch {}

  const sentinel = `AG_CLIPBOARD_SENTINEL_${Date.now()}`;
  try {
    execFileSync("/usr/bin/pbcopy", { input: sentinel, encoding: "utf8" });

    // Select "World" inside "Hello World Beta" and paste "Antigravity" over it
    const freshBetaInputIdx = findElementIndex(betaAfter.fullTree, /Hello World Beta/);
    assert.ok(freshBetaInputIdx != null);

    await bridge.performAction({
      windowId: betaWin.id,
      action: "select_text",
      elementIndex: freshBetaInputIdx,
      text: "World",
      prefix: "Hello ",
      selectionType: "text",
    });

    await bridge.performAction({
      windowId: betaWin.id,
      action: "paste",
      elementIndex: freshBetaInputIdx,
      text: "Antigravity",
      format: "text",
    });

    const afterPasteClipboard = execFileSync("/usr/bin/pbpaste", { encoding: "utf8" });
    assert.equal(
      afterPasteClipboard,
      sentinel,
      "User clipboard must be 100% restored after background plain-text paste",
    );

    const betaAfterPaste = await bridge.getWindowState({ windowId: betaWin.id, disableDiff: true });
    assert.match(betaAfterPaste.fullTree, /Hello Antigravity Beta/);

    // Rich Markdown paste (format: "md"): writes .html + .rtf + .string and restores clipboard
    const richEditorIdx = findElementIndex(betaAfterPaste.fullTree, /RichMarkdownEditor|RichMarkdownSeed/);
    assert.ok(richEditorIdx != null, "RichMarkdownEditor must be indexed in Beta window");

    await bridge.performAction({
      windowId: betaWin.id,
      action: "select_text",
      elementIndex: richEditorIdx,
      text: "RichMarkdownSeed",
      selectionType: "text",
    });

    const mdSample = [
      "# Heading One",
      "",
      "Body with **bold**, *italic*, `inlineCode()`, and [Guide](https://example.com).",
      "",
      "> Quoted insight",
      "",
      "- Bullet Alpha",
      "1. Numbered One",
      "",
      "```js",
      "const ready = true;",
      "```",
    ].join("\n");

    await bridge.performAction({
      windowId: betaWin.id,
      action: "paste",
      elementIndex: richEditorIdx,
      text: mdSample,
      format: "md",
    });

    const afterMdClipboard = execFileSync("/usr/bin/pbpaste", { encoding: "utf8" });
    assert.equal(
      afterMdClipboard,
      sentinel,
      "User clipboard must be 100% restored after background Markdown rich paste",
    );

    const betaAfterMd = await bridge.getWindowState({ windowId: betaWin.id, disableDiff: true });
    assert.match(
      betaAfterMd.fullTree,
      /RichPaste: html=true rtf=true plain=true tags=\[h1,strong,em,code,pre,a,blockquote,ul,ol\]/,
    );
    assert.match(betaAfterMd.fullTree, /Heading One/);

    // Background scroll on RichMarkdownEditor (verifies lock-screen-guarded scroll path)
    const freshRichIdx = findElementIndex(betaAfterMd.fullTree, /RichMarkdownEditor|Heading One/);
    const scrollRes = await bridge.performAction({
      windowId: betaWin.id,
      action: "scroll",
      elementIndex: freshRichIdx ?? richEditorIdx,
      direction: "down",
      pixels: 120,
    });
    assert.equal(scrollRes.ok, true);
  } finally {
    try {
      execFileSync("/usr/bin/pbcopy", { input: originalClipboard, encoding: "utf8" });
    } catch {}
  }

  // 9. Explicit edge-case & error-path verification
  await assert.rejects(
    () => bridge.getWindowState({ windowId: 99999999, autoLaunch: false }),
    /not found|No window/i,
  );
  await assert.rejects(
    () => bridge.performAction({ windowId: alphaWin.id, action: "click", elementIndex: 999999 }),
    /not found in cached AX state/i,
  );
  await assert.rejects(() => bridge.launchApp({ app: "   " }), TypeError);
  await assert.rejects(
    () => bridge.manageWindows({ layout: "nonexistent_layout", targets: [alphaWin.id] }),
    TypeError,
  );
  await assert.rejects(() => bridge.manageWindows({ operations: [] }), TypeError);
});
