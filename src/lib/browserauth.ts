/**
 * Signed-in sites: the cookies of a browser on the host, for the box.
 *
 * The browser in the box starts every run with a profile of its own, so
 * it is never signed in to anything, and it has no window to sign in
 * through. The host can: Orca's own browser, or any Chromium started
 * with a debugging port, is signed in to the sites you use. A small
 * script on the host reads the cookies of the sites you name out of that
 * browser over the DevTools protocol (which is the only way to get the
 * HttpOnly ones, and they are the ones that matter) and writes them as
 * Playwright storageState files, one per site, in a folder of your own:
 *
 *     ~/.config/orca-box/browser-auth/<site>.json
 *
 * With ORCA_BOX_BROWSER_AUTH=1 that folder is mounted read-only in every
 * box, and `box-browser` in the image opens the browser with it. Nothing
 * is copied into the image and nothing is written back: the box reads the
 * cookies, and a state the host exports again shows up in a running box
 * without a restart, because a bind mount is live.
 *
 * What this hands over is the account itself: whoever runs in a box can
 * read every cookie in the folder and use them from anywhere. So the
 * folder is read-only, the states are kept out of the worktree (a cookie
 * in a repository is a cookie in git history), and ORCA_BOX_BROWSER_AUTH=0
 * takes the folder away from the boxes.
 *
 * It is on by default, which costs nothing until something is exported:
 * the folder is empty, and a box that has an empty folder is signed in to
 * nothing. What is exported is the user's own decision, per site.
 */

import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_FILE_DIR, setting } from "./config.ts";
import { mountOpt } from "./engine.ts";
import { warn } from "./output.ts";

/** The folder the states are exported into, on the host. */
export const BROWSER_AUTH_DIR = join(CONFIG_FILE_DIR, "browser-auth");

/** Where that folder is in the box, under its home folder. */
export const BROWSER_AUTH_MOUNT_DIR = ".config/orca-box/browser-auth";

/** The variable that says so in the box, for box-browser and the agents. */
export const BROWSER_AUTH_ENV = "ORCA_BOX_BROWSER_AUTH_DIR";

/** Does a box get the host's signed-in states? */
export function browserAuthWanted(): boolean {
  return setting("ORCA_BOX_BROWSER_AUTH") !== "0";
}

/**
 * Did the user ask for the states, or is this the default?
 *
 * Only an explicit setting is worth a word when the folder is empty: with
 * the default, an empty folder is the normal state of things until the
 * user exports something.
 */
export function browserAuthExplicit(): boolean {
  const value = process.env.ORCA_BOX_BROWSER_AUTH;
  return value !== undefined && value !== "";
}

/**
 * The folder to make in the home volume for the mount to land on.
 *
 * Made before the box starts, like the skills folders: a folder the
 * engine makes in a volume belongs to root, and the box's user could not
 * read the files the host puts in it.
 */
export function browserAuthHomeDirs(): string[] {
  return browserAuthWanted() ? [BROWSER_AUTH_MOUNT_DIR] : [];
}

/**
 * The engine's arguments that give a box the states.
 *
 * Read-only, always: the box reads cookies and writes none. The folder
 * is made when it is not there yet -- with 0700, because everything in
 * it is a key to an account -- and a box is still given the (empty)
 * folder when it cannot be made, so that a state exported later shows up
 * without the box being remade.
 */
export function browserAuthMounts(): { mounts: string[]; env: string[] } {
  if (!browserAuthWanted()) return { mounts: [], env: [] };
  try {
    mkdirSync(BROWSER_AUTH_DIR, { recursive: true, mode: 0o700 });
  } catch {
    warn(`${BROWSER_AUTH_DIR} could not be made, so this box gets no signed-in sites.`);
    return { mounts: [], env: [] };
  }
  return {
    mounts: [
      "-v",
      `${BROWSER_AUTH_DIR}:/home/node/${BROWSER_AUTH_MOUNT_DIR}${mountOpt("ro")}`,
    ],
    env: ["-e", `${BROWSER_AUTH_ENV}=/home/node/${BROWSER_AUTH_MOUNT_DIR}`],
  };
}

/** How many states the host has exported, for the note when there are none. */
export function browserAuthStates(): number {
  try {
    return readdirSync(BROWSER_AUTH_DIR).filter((name) => name.endsWith(".json")).length;
  } catch {
    return 0;
  }
}
