/**
 * Configuration: ~/.config/orca-box/config.
 *
 * The file holds KEY=VALUE lines, one per setting. Environment variables win
 * over the file; the file wins over the defaults.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configHome } from "./platform.ts";

export const CONFIG_DIR = configHome();
export const CONFIG_FILE_DIR = join(CONFIG_DIR, "orca-box");
export const CONFIG_FILE = join(CONFIG_FILE_DIR, "config");

/** The settings the config file may set. */
export const SETTINGS_KEYS = [
  "ORCA_BOX_GIT",
  "ORCA_BOX_IDLE_SECONDS",
  "ORCA_BOX_MEMORY",
  "ORCA_BOX_IMAGE",
  "ORCA_BOX_HOME_VOLUME",
  "ORCA_BOX_SKILLS",
  "ORCA_BOX_GH_AUTH",
  "ORCA_BOX_NO_NEW_PRIVILEGES",
  "ORCA_BOX_SHM_SIZE",
  "ORCA_BOX_BROWSER",
  "ORCA_BOX_BROWSER_AUTH",
  "ORCA_BOX_AUTO_UPDATE",
  "ORCA_BOX_NESTED",
] as const;

export type SettingKey = (typeof SETTINGS_KEYS)[number];

const DEFAULTS: Record<SettingKey, string> = {
  // rw: agents may stage and commit. Hooks, config, info/, refs/tags and
  // other worktrees stay read-only whatever this is; ORCA_BOX_GIT=ro takes
  // the whole shared .git away from the agents, and you commit from Orca.
  ORCA_BOX_GIT: "rw",
  ORCA_BOX_IDLE_SECONDS: "120",
  ORCA_BOX_MEMORY: "8g",
  ORCA_BOX_IMAGE: "localhost/orca-agents:latest",
  ORCA_BOX_HOME_VOLUME: "orca-agent-home",
  ORCA_BOX_SKILLS: "rw",
  // Your gh credentials in every box: the settings folder read-only, and
  // the token `gh auth token` gives in the environment. On by default;
  // ORCA_BOX_GH_AUTH=0 keeps them out. Whoever runs in a box can read the
  // token, and use it from anywhere.
  ORCA_BOX_GH_AUTH: "1",
  // Engines that don't know the option (some Docker Desktop versions)
  // turn this off; the setup checks.
  ORCA_BOX_NO_NEW_PRIVILEGES: "1",
  // The browser needs more than the default 64MB of shared memory.
  ORCA_BOX_SHM_SIZE: "1g",
  // The image gets a browser (and Playwright) unless this is 0.
  ORCA_BOX_BROWSER: "1",
  // The folder of signed-in browser states (Playwright storageState
  // files, one per site) that the host exports, mounted read-only in
  // every box. On by default: whoever runs in a box is signed in as you
  // on the sites you have exported, so ORCA_BOX_BROWSER_AUTH=0 takes the
  // folder away. Nothing is exported until you run the exporter, so a
  // box gets an empty folder until then.
  ORCA_BOX_BROWSER_AUTH: "1",
  // Check for an update at most once an hour, in the background.
  ORCA_BOX_AUTO_UPDATE: "1",
  // Containers inside the boxes (rootless Podman; Podman hosts only).
  ORCA_BOX_NESTED: "1",
};

const known = new Set<string>(SETTINGS_KEYS);

/** Read the config file into the environment, without overriding it. */
export function loadConfig(): void {
  if (!existsSync(CONFIG_FILE)) return;
  let text: string;
  try {
    text = readFileSync(CONFIG_FILE, "utf8");
  } catch {
    return;
  }
  for (const line of text.split("\n")) {
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1);
    if (!known.has(key)) continue;
    // An environment variable wins over the file.
    if (process.env[key] !== undefined) continue;
    process.env[key] = value;
  }
}

/** Set a setting in the config file, replacing any earlier line for it. */
export function setConfig(key: SettingKey, value: string): void {
  mkdirSync(CONFIG_FILE_DIR, { recursive: true });
  let existing = "";
  if (existsSync(CONFIG_FILE)) {
    try {
      existing = readFileSync(CONFIG_FILE, "utf8");
    } catch {
      existing = "";
    }
  }
  const kept = existing
    .split("\n")
    .filter((line) => !(line.startsWith(`${key}=`) || line === `${key} =`));
  const next = [...kept.filter((line) => line !== ""), `${key}=${value}`].join("\n");
  // Write via a temporary file and rename, so a reader never sees a
  // half-written config.
  const tmp = join(CONFIG_FILE_DIR, `.config.${process.pid}.tmp`);
  writeFileSync(tmp, `${next}\n`);
  renameSync(tmp, CONFIG_FILE);
}

/** A setting's effective value: environment, then file, then default. */
export function setting(key: SettingKey): string {
  const fromEnv = process.env[key];
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
  return DEFAULTS[key];
}
