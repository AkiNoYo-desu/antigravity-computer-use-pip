/**
 * Browser Safety Policy & Anti-Bot / CAPTCHA Handoff Detector (`src/safety-policy.mjs`)
 *
 * Enforces two core guardrails:
 * 1. Blocks navigation to sensitive credential/password manager internal pages and sensitive system files.
 * 2. Detects anti-bot / CAPTCHA gates (Cloudflare Turnstile, Google reCAPTCHA, hCaptcha, Altcha) in AX snapshots
 *    and appends an explicit handoff directive so agents NEVER attempt to solve or bypass challenges.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const CAPTCHA_HANDOFF_BANNER =
  "[HANDOFF REQUIRED: Anti-bot/CAPTCHA challenge detected — do not attempt to solve; call mark_tab status='handoff' and ask the user]";

const BLOCKED_INTERNAL_URL_PATTERNS = [
  {
    pattern: /^(?:chrome|brave|edge|arc|vivaldi|opera):\/\/(?:settings\/passwords|password-manager|settings\/autofill|settings\/payments)/i,
    reason: "Browser password manager & payment autofill settings are blocked by safety policy.",
  },
  {
    pattern: /^(?:chrome|brave|edge|arc|vivaldi|opera):\/\/(?:extensions|settings|inspect)(?:[/?#]|$)/i,
    reason: "Internal browser settings, extension, and debugger inspection pages are blocked by safety policy.",
  },
];

const BLOCKED_FILE_PATH_PATTERNS = [
  /^\/(?:private\/)?etc(?:\/|$)/i,
  /^\/(?:private\/)?var\/db(?:\/|$)/i,
  /\/\.ssh(?:\/|$)/i,
  /\/\.aws(?:\/|$)/i,
  /\/\.gnupg(?:\/|$)/i,
  /\/\.config\/gcloud(?:\/|$)/i,
  /\/\.gemini\/config(?:\/|$)/i,
  /\/Library\/Keychains(?:\/|$)/i,
  /\/Cookies(?:-journal|-wal|-shm)?$/i,
  /\/Login Data(?:-journal|-wal|-shm)?$/i,
  /(?:^|\/)[^/]*Safe Storage[^/]*$/i,
];

const CLOUD_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "169.254.169.253",
  "metadata.google.internal",
  "metadata.goog",
  "::ffff:a9fe:a9fe",
  "::ffff:a9fe:a9fd",
  "::ffff:169.254.169.254",
  "::ffff:169.254.169.253",
  "fd00:ec2::254",
]);

function normalizeHostForSafety(rawHostname) {
  let host = String(rawHostname ?? "").trim().toLowerCase().replace(/\.+$/, "");
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  const zoneIdx = host.indexOf("%");
  if (zoneIdx !== -1) {
    host = host.slice(0, zoneIdx);
  }
  return host;
}

function isCloudMetadataHostname(rawHostname) {
  const host = normalizeHostForSafety(rawHostname);
  if (!host) return false;
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "0:0:0:0:0:0:0:1"
  ) {
    return false;
  }
  if (CLOUD_METADATA_HOSTS.has(host)) {
    return true;
  }
  if (
    host.endsWith(".metadata.google.internal") ||
    host.endsWith(".metadata.goog")
  ) {
    return true;
  }
  // Catch expanded IPv6 representations of fd00:ec2::254 or ::ffff:a9fe:a9f[e|d]
  if (
    /^(?:0+:){5}ffff:(?:a9fe:a9f[ed]|169\.254\.169\.25[34])$/i.test(host) ||
    /^fd00:0*ec2:(?:0+:){4,}0*254$/i.test(host)
  ) {
    return true;
  }
  return false;
}

function findMatchedSensitivePathRule(candidatePath) {
  const normalized = String(candidatePath ?? "").replace(/\\/g, "/");
  return BLOCKED_FILE_PATH_PATTERNS.find((rx) => rx.test(normalized)) ?? null;
}

function resolveCandidatePathsForSafety(rawPath) {
  let input = String(rawPath ?? "").trim();
  if (!input) return [];
  if (input === "~" || input.startsWith("~/")) {
    input = path.join(os.homedir(), input.slice(1));
  }
  const resolved = path.resolve(input);
  const candidates = [resolved];
  try {
    const real = fs.realpathSync(resolved);
    if (real && !candidates.includes(real)) {
      candidates.push(real);
    }
  } catch {
    // Target might not exist yet; still check lexical parent symlinks if present
    try {
      const parentReal = fs.realpathSync(path.dirname(resolved));
      const viaParent = path.join(parentReal, path.basename(resolved));
      if (!candidates.includes(viaParent)) {
        candidates.push(viaParent);
      }
    } catch {}
  }
  return candidates;
}

/**
 * Validate whether a local file path is safe to upload into a browser page.
 * Resolves `~` and symlink targets so links to credentials or system secrets are blocked.
 * @param {string} filePath
 * @returns {{ safe: boolean, resolvedPath?: string, reason?: string }}
 */
export function checkUploadPathSafety(filePath) {
  const candidates = resolveCandidatePathsForSafety(filePath);
  if (candidates.length === 0) {
    return { safe: false, reason: "Upload path must be a non-empty file path." };
  }
  for (const candidate of candidates) {
    if (findMatchedSensitivePathRule(candidate)) {
      return {
        safe: false,
        reason: `Sensitive credential or system path blocked by safety policy: ${candidate}`,
      };
    }
  }
  return { safe: true, resolvedPath: candidates[candidates.length - 1] };
}

/**
 * Throw an explicit error if `filePath` points to a sensitive local secret/credential path.
 * @param {string} filePath
 * @returns {string} resolved safe path
 */
export function assertSafeUploadPath(filePath) {
  const res = checkUploadPathSafety(filePath);
  if (!res.safe) {
    throw new Error(`Blocked unsafe upload path (${filePath}): ${res.reason}`);
  }
  return res.resolvedPath;
}

/**
 * Validate whether a target URL is safe for automated agent navigation.
 * @param {string} rawUrl
 * @returns {{ safe: boolean, reason?: string }}
 */
export function checkBrowserUrlSafety(rawUrl, depth = 0) {
  if (depth > 4) {
    return { safe: false, reason: "Nested URL scheme exceeded safety validation depth." };
  }
  // Strip ASCII control/whitespace chars that browsers ignore inside scheme prefixes.
  const trimmed = String(rawUrl ?? "").replace(/[\u0000-\u001f\u007f]+/g, "").trim();
  if (!trimmed || trimmed === "about:blank") {
    return { safe: true };
  }

  if (/^javascript:/i.test(trimmed)) {
    return {
      safe: false,
      reason: "javascript: URLs are blocked by safety policy.",
    };
  }

  if (/^view-source:/i.test(trimmed)) {
    const inner = trimmed.slice("view-source:".length).trim();
    if (/^file:/i.test(inner)) {
      return {
        safe: false,
        reason: "view-source:file: URLs are blocked by safety policy.",
      };
    }
    const innerRes = checkBrowserUrlSafety(inner, depth + 1);
    if (!innerRes.safe) {
      return innerRes;
    }
    return { safe: true };
  }

  if (/^blob:/i.test(trimmed)) {
    const inner = trimmed.slice("blob:".length).trim();
    if (/^file:/i.test(inner)) {
      return {
        safe: false,
        reason: "blob:file: URLs are blocked by safety policy.",
      };
    }
    if (inner && /^[a-z][a-z0-9+.-]*:/i.test(inner)) {
      const innerRes = checkBrowserUrlSafety(inner, depth + 1);
      if (!innerRes.safe) {
        return innerRes;
      }
    }
    return { safe: true };
  }

  for (const rule of BLOCKED_INTERNAL_URL_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      return { safe: false, reason: rule.reason };
    }
  }

  if (/^file:/i.test(trimmed)) {
    let decodedPath = "";
    try {
      const u = new URL(trimmed);
      decodedPath = decodeURIComponent(u.pathname || "");
    } catch {
      decodedPath = trimmed.replace(/^file:\/\//i, "");
    }
    if (
      findMatchedSensitivePathRule(decodedPath) ||
      resolveCandidatePathsForSafety(decodedPath).some((p) => findMatchedSensitivePathRule(p))
    ) {
      return {
        safe: false,
        reason: `Sensitive local filesystem URL blocked by safety policy: ${trimmed}`,
      };
    }
    return { safe: true };
  }

  try {
    const parsed = new URL(trimmed);
    if (isCloudMetadataHostname(parsed.hostname)) {
      return {
        safe: false,
        reason: `Cloud metadata / link-local SSRF host (${parsed.hostname}) is blocked by safety policy.`,
      };
    }
  } catch {
    // Non-standard / partial URL strings handled cleanly.
  }

  return { safe: true };
}

/**
 * Throw an explicit error if `rawUrl` violates browser safety policy.
 * @param {string} rawUrl
 */
export function assertSafeBrowserUrl(rawUrl) {
  const res = checkBrowserUrlSafety(rawUrl);
  if (!res.safe) {
    throw new Error(`Blocked unsafe URL (${rawUrl}): ${res.reason}`);
  }
}

/**
 * Detect whether a page snapshot exhibits an active anti-bot / CAPTCHA challenge.
 * @param {{
 *   url?: string,
 *   title?: string,
 *   lines?: string[],
 *   captchaSignals?: string[]
 * }} snap
 * @returns {{ detected: boolean, providers: string[], banner: string | null }}
 */
export function detectCaptchaChallenge(snap = {}) {
  const providers = new Set(Array.isArray(snap.captchaSignals) ? snap.captchaSignals : []);
  const url = String(snap.url || "");
  const title = String(snap.title || "");
  const joinedLines = Array.isArray(snap.lines) ? snap.lines.slice(0, 120).join("\n") : "";

  if (/challenges\.cloudflare\.com|\/cdn-cgi\/challenge-platform\//i.test(url)) {
    providers.add("cloudflare-turnstile");
  }
  if (/^Just a moment\.{3}$|^Attention Required! \| Cloudflare/i.test(title.trim())) {
    if (/verify you are human|checking if the site connection is secure|cloudflare/i.test(joinedLines) || url) {
      providers.add("cloudflare-turnstile");
    }
  }
  if (/verify you are human|complete the security check to access/i.test(joinedLines) && /cloudflare|turnstile/i.test(joinedLines)) {
    providers.add("cloudflare-turnstile");
  }
  if (/google\.com\/recaptcha|recaptcha\.net\/recaptcha/i.test(url) || /\breCAPTCHA\b/i.test(joinedLines) && /I'm not a robot/i.test(joinedLines)) {
    providers.add("recaptcha");
  }
  if (/hcaptcha\.com/i.test(url) || /\bhCaptcha\b/i.test(joinedLines) && /I am human/i.test(joinedLines)) {
    providers.add("hcaptcha");
  }

  const detected = providers.size > 0;
  return {
    detected,
    providers: Array.from(providers),
    banner: detected ? CAPTCHA_HANDOFF_BANNER : null,
  };
}
