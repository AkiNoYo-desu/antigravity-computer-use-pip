/**
 * Smart Accessibility Tree Diff Engine
 * Mirrors Codex's getAXState() diffing behavior:
 * - First observation (or disableDiffing: true, or after screenshot-only observation) returns full tree.
 * - Subsequent observations return compact +/- line diffs when <= 75% (0.75) of baseline lines changed,
 *   or full tree when UI changed substantially, keeping token usage minimal while preserving fresh indices.
 * - Normalizes leading `[N]` element indices during line matching so inserting/removing one element does not
 *   churn every downstream unchanged element, while preserving actual current `[N]` indices on `+` lines.
 */

const MAX_REMOVED_LINES = 120;
const MAX_ADDED_LINES = 160;

/**
 * Strip numeric element index `[N]` from the start of an AX line so index shifts alone do not look like mutations.
 * @param {string} line
 * @returns {string}
 */
function normalizeAXLine(line) {
  return line.replace(/^(\s*)\[\d+\](\s+)/, "$1[]$2");
}

/**
 * Compute order- and duplicate-aware line diff on normalized AX keys while returning raw lines
 * (preserving old `[N]` on removed lines and current `[N]` on added lines).
 * @param {string[]} oldBody
 * @param {string[]} newBody
 * @returns {{ removed: string[], added: string[], shiftedCount: number }}
 */
function diffNormalizedBodyLines(oldBody, newBody) {
  const oldNorm = oldBody.map(normalizeAXLine);
  const newNorm = newBody.map(normalizeAXLine);

  let prefix = 0;
  const minLen = Math.min(oldBody.length, newBody.length);
  while (prefix < minLen && oldNorm[prefix] === newNorm[prefix]) {
    prefix++;
  }

  let oldEnd = oldBody.length;
  let newEnd = newBody.length;
  while (oldEnd > prefix && newEnd > prefix && oldNorm[oldEnd - 1] === newNorm[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }

  let shiftedCount = 0;
  for (let k = 0; k < prefix; k++) {
    if (oldBody[k] !== newBody[k]) shiftedCount++;
  }
  const suffixLen = oldBody.length - oldEnd;
  for (let k = 0; k < suffixLen; k++) {
    if (oldBody[oldEnd + k] !== newBody[newEnd + k]) shiftedCount++;
  }

  const m = oldEnd - prefix;
  const n = newEnd - prefix;
  if (m === 0 && n === 0) {
    return { removed: [], added: [], shiftedCount };
  }
  if (m === 0) {
    return { removed: [], added: newBody.slice(prefix, newEnd), shiftedCount };
  }
  if (n === 0) {
    return { removed: oldBody.slice(prefix, oldEnd), added: [], shiftedCount };
  }

  // Exact LCS when middle matrix fits comfortably in memory; multiset fallback for huge trees
  if (m * n <= 250_000) {
    const cols = n + 1;
    const dp = new Int32Array((m + 1) * cols);
    for (let i = m - 1; i >= 0; i--) {
      const oKey = oldNorm[prefix + i];
      const rowOffset = i * cols;
      const nextRowOffset = (i + 1) * cols;
      for (let j = n - 1; j >= 0; j--) {
        if (oKey === newNorm[prefix + j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
        } else {
          const down = dp[nextRowOffset + j];
          const right = dp[rowOffset + j + 1];
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    const removed = [];
    const added = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (oldNorm[prefix + i] === newNorm[prefix + j]) {
        if (oldBody[prefix + i] !== newBody[prefix + j]) {
          shiftedCount++;
        }
        i++;
        j++;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
        removed.push(oldBody[prefix + i]);
        i++;
      } else {
        added.push(newBody[prefix + j]);
        j++;
      }
    }
    while (i < m) {
      removed.push(oldBody[prefix + i]);
      i++;
    }
    while (j < n) {
      added.push(newBody[prefix + j]);
      j++;
    }
    return { removed, added, shiftedCount };
  }

  // Multiset count diff (preserves exact duplicate multiplicities)
  const remainingNew = new Map();
  for (let j = prefix; j < newEnd; j++) {
    const k = newNorm[j];
    remainingNew.set(k, (remainingNew.get(k) ?? 0) + 1);
  }
  const removed = [];
  for (let i = prefix; i < oldEnd; i++) {
    const k = oldNorm[i];
    const c = remainingNew.get(k) ?? 0;
    if (c > 0) {
      remainingNew.set(k, c - 1);
    } else {
      removed.push(oldBody[i]);
    }
  }

  const remainingOld = new Map();
  for (let i = prefix; i < oldEnd; i++) {
    const k = oldNorm[i];
    remainingOld.set(k, (remainingOld.get(k) ?? 0) + 1);
  }
  const added = [];
  for (let j = prefix; j < newEnd; j++) {
    const k = newNorm[j];
    const c = remainingOld.get(k) ?? 0;
    if (c > 0) {
      remainingOld.set(k, c - 1);
    } else {
      added.push(newBody[j]);
    }
  }
  return { removed, added, shiftedCount };
}

export class AXDiffTracker {
  constructor() {
    /** @type {Map<string, { tree: string, lines: string[], needsFull: boolean }>} */
    this.snapshots = new Map();
  }

  /**
   * Mark that a screenshot-only observation occurred on `key`,
   * forcing the next AX observation to emit a full tree per Codex spec.
   * @param {string} key
   */
  markScreenshotOnly(key) {
    const prev = this.snapshots.get(key);
    if (prev) {
      prev.needsFull = true;
    }
  }

  /**
   * Clear stored snapshot(s).
   * @param {string} [key]
   */
  reset(key) {
    if (key) {
      this.snapshots.delete(key);
    } else {
      this.snapshots.clear();
    }
  }

  /**
   * Compute full or diffed AX state string and update snapshot.
   * @param {string} key
   * @param {string} fullTree
   * @param {{ disableDiffing?: boolean }} [options]
   * @returns {{ text: string, isDiff: boolean, unchanged: boolean }}
   */
  format(key, fullTree, options = {}) {
    const normalized = String(fullTree ?? "").trimEnd();
    const newLines = normalized.split("\n");
    const prev = this.snapshots.get(key);
    const disableDiff = Boolean(options.disableDiffing);

    this.snapshots.set(key, {
      tree: normalized,
      lines: newLines,
      needsFull: false,
    });

    if (!prev || disableDiff || prev.needsFull) {
      return { text: normalized, isDiff: false, unchanged: false };
    }

    if (prev.tree === normalized) {
      const header = newLines[0] ?? "";
      return {
        text: `${header}\n(No accessibility tree changes since previous observation)`,
        isDiff: true,
        unchanged: true,
      };
    }

    const oldLines = prev.lines;
    const { removed, added, shiftedCount } = diffNormalizedBodyLines(
      oldLines.slice(1),
      newLines.slice(1),
    );

    const totalBaseline = Math.max(1, newLines.length - 1);
    if (removed.length + added.length > totalBaseline * 0.75 && newLines.length > 8) {
      return { text: normalized, isDiff: false, unchanged: false };
    }

    const shiftNote = shiftedCount > 0 ? `, ${shiftedCount} reindexed` : "";
    const out = [
      newLines[0] ?? "",
      `[AX Diff: +${added.length} added/updated, -${removed.length} removed${shiftNote} — pass disableDiffing: true for full tree]`,
    ];
    for (const r of removed.slice(0, MAX_REMOVED_LINES)) {
      out.push(`- ${r}`);
    }
    if (removed.length > MAX_REMOVED_LINES) {
      out.push(`- ... (+${removed.length - MAX_REMOVED_LINES} more removed)`);
    }
    for (const a of added.slice(0, MAX_ADDED_LINES)) {
      out.push(`+ ${a}`);
    }
    if (added.length > MAX_ADDED_LINES) {
      out.push(`+ ... (+${added.length - MAX_ADDED_LINES} more added)`);
    }
    return { text: out.join("\n"), isDiff: true, unchanged: false };
  }
}
