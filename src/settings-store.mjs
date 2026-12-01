import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SETTINGS_PATH = path.join(os.homedir(), ".gemini", "config", "computer-use-settings.json");

export const DEFAULT_SETTINGS = Object.freeze({
  computerUseEnabled: true,
  pipEnabled: true,
});

export function readComputerUseSettings() {
  try {
    const raw = fs.readFileSync(SETTINGS_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return {
      computerUseEnabled: parsed?.computerUseEnabled !== false,
      pipEnabled: parsed?.pipEnabled !== false,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function writeComputerUseSettings(patch = {}) {
  const current = readComputerUseSettings();
  const next = {
    computerUseEnabled:
      typeof patch.computerUseEnabled === "boolean" ? patch.computerUseEnabled : current.computerUseEnabled,
    pipEnabled: typeof patch.pipEnabled === "boolean" ? patch.pipEnabled : current.pipEnabled,
  };
  fs.mkdirSync(path.dirname(SETTINGS_PATH), { recursive: true });
  fs.writeFileSync(SETTINGS_PATH, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return next;
}
