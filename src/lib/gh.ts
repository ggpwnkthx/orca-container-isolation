/**
 * The GitHub CLI on this host.
 *
 * The CLI itself lives in the agent image, so every box has it. What the
 * host shares with the boxes is its settings folder and its token.
 *
 * The token comes from `gh auth token`, run on the host: gh is the one
 * place that knows where its token is (the environment, the system
 * credential store, or its own settings file), so it is the only thing
 * asked. The host's gh is looked for beyond the PATH, because the program
 * is usually started by a desktop app whose PATH is a short one.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { isWindows } from "./platform.ts";
import { findCommand, isExecutable } from "./which.ts";

/** Where the GitHub CLI keeps its settings on this host. */
export function ghConfigDir(): string {
  if (process.env.GH_CONFIG_DIR) return process.env.GH_CONFIG_DIR;
  if (isWindows()) {
    const roaming = process.env.APPDATA ?? join(homedir(), "AppData", "Roaming");
    return join(roaming, "GitHub CLI");
  }
  const xdg = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return join(xdg, "gh");
}

/**
 * Did the user ask for the gh credentials, or is this the default?
 *
 * Only an explicit setting is worth a word when the host's gh has
 * settings but gives no token: with the default, that is the state of
 * things until someone runs `gh auth login`.
 */
export function ghAuthExplicit(): boolean {
  const value = process.env.ORCA_BOX_GH_AUTH;
  return value !== undefined && value !== "";
}

/** The token `gh auth token` gives on the host, or "" when there is none. */
export function hostGhToken(): string {
  const gh = findGh();
  if (!gh) return "";
  try {
    const proc = Bun.spawnSync([gh, "auth", "token"], {
      stdout: "pipe",
      stderr: "ignore",
      stdin: "ignore",
    });
    return proc.exitCode === 0 ? new TextDecoder().decode(proc.stdout).trim() : "";
  } catch {
    return "";
  }
}

/**
 * The GitHub CLI on this host, if it is there.
 *
 * The PATH first, and then the places gh is usually installed in. The
 * program is normally started by a desktop app -- Orca -- and those have
 * a short PATH of their own, so gh in /opt/homebrew/bin or
 * /usr/local/bin would be invisible to them.
 */
export function findGh(): string {
  // The variable go-gh (and gh itself) uses to say where gh is.
  const fromEnv = process.env.GH_PATH;
  if (fromEnv && isExecutable(fromEnv)) return fromEnv;

  const onPath = findCommand("gh");
  if (onPath) return onPath;

  for (const dir of ghInstallDirs()) {
    const full = join(dir, isWindows() ? "gh.exe" : "gh");
    if (isExecutable(full)) return full;
  }
  return "";
}

/** The folders gh is usually installed in. */
function ghInstallDirs(): string[] {
  const home = homedir();
  if (isWindows()) {
    const dirs: string[] = [];
    const programFiles = process.env.ProgramFiles ?? "";
    const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "";
    const local = process.env.LOCALAPPDATA ?? "";
    if (programFiles) dirs.push(join(programFiles, "GitHub CLI", "bin"));
    if (programFilesX86) dirs.push(join(programFilesX86, "GitHub CLI", "bin"));
    if (local) dirs.push(join(local, "Programs", "GitHub CLI", "bin"));
    dirs.push(join(home, "AppData", "Local", "Programs", "GitHub CLI", "bin"));
    return dirs;
  }
  return [
    "/opt/homebrew/bin", // Homebrew on Apple Silicon
    "/usr/local/bin", // Homebrew on Intel, and the manual install
    "/usr/bin",
    join(home, ".local", "bin"),
    join(home, "bin"),
    "/snap/bin",
  ];
}
