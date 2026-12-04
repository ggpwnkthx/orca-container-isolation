/**
 * Where Orca keeps its user data.
 *
 * The app writes orca-runtime.json there, and its structured chats and
 * bots keep the files they hand to the agents in it. On macOS that is
 * the Library folder; on Linux it is the XDG config folder. Orca may also
 * be told to use another place, so that one is checked first.
 *
 * This is its own module because both halves of the program need it: the
 * installer talks to Orca over its socket (orca.ts), and a chat launch
 * mounts the folders Orca's launch refers to (chat.ts).
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { configHome, isMac, isWindows } from "./platform.ts";

export function userDataDir(): string {
  if (process.env.ORCA_USER_DATA_PATH) return process.env.ORCA_USER_DATA_PATH;
  return defaultUserDataDir();
}

/** The default place Orca's user data lives on this platform. */
function defaultUserDataDir(): string {
  if (isMac()) {
    return join(homedir(), "Library", "Application Support", "orca");
  }
  if (isWindows()) {
    // Electron's own folder: %APPDATA%\orca
    const roaming = process.env.APPDATA ?? join(homedir(), "AppData", "Roaming");
    return join(roaming, "orca");
  }
  return join(configHome(), "orca");
}

/** The places Orca's user data might be, most likely first. */
export function userDataDirs(): string[] {
  const dirs: string[] = [];
  if (process.env.ORCA_USER_DATA_PATH) dirs.push(process.env.ORCA_USER_DATA_PATH);
  dirs.push(defaultUserDataDir());
  if (!isMac() && !isWindows()) {
    // Orca built before the macOS layout, or started with an older
    // config home, may still write here.
    dirs.push(join(homedir(), ".config", "orca"));
  } else if (isMac()) {
    dirs.push(join(homedir(), "Library", "Application Support", "Orca"));
  } else {
    const local = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
    dirs.push(join(local, "orca"));
  }
  return dirs;
}
