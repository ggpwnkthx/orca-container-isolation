/**
 * Installing the Orca app on macOS.
 *
 * There is no AppImage on macOS: the release carries a disk image with an
 * application bundle in it. The installer mounts the image, copies the
 * bundle into the user's own Applications folder, and unmounts it again.
 * The bundle is the application-menu entry, so there is no .desktop file
 * to write.
 *
 * The download is checked against the SHA-256 digest GitHub publishes for
 * the file, or else against the SHA-512 in the release's latest-mac.yml.
 * With neither available it refuses, unless ORCA_BOX_ALLOW_UNVERIFIED=1.
 */

import { closeSync, existsSync, mkdirSync, openSync, readSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fetchOrca } from "./release.ts";
import { dataWork } from "./paths.ts";
import { die, say } from "./output.ts";
import { runIfPresent } from "./which.ts";

/** The name of the application bundle inside the disk image. */
const BUNDLE = "Orca.app";

/** Where the app lives, and where it is mounted while it is installed. */
export function macAppPaths(): { dir: string; dest: string } {
  const dir = process.env.ORCA_APP_DIR ?? join(homedir(), "Applications");
  return { dir, dest: join(dir, BUNDLE) };
}

/** The disk image for this machine, and the yml file that may list it. */
export function macAssetNames(): { asset: string; yml: string } {
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  return {
    asset: `orca-macos-${arch}.dmg`,
    // Electron Builder publishes the checksums of the macOS files in
    // latest-mac.yml; some releases have one per architecture.
    yml: "latest-mac.yml",
  };
}

/** The checksum files a release may carry for macOS, most likely first. */
function macYmlCandidates(): string[] {
  return process.arch === "arm64"
    ? ["latest-mac-arm64.yml", "latest-mac.yml"]
    : ["latest-mac.yml", "latest-mac-arm64.yml"];
}

/**
 * Install the Orca app on macOS.
 *
 * `from` is a disk image (or zip) the user downloaded themselves; when it
 * is empty the latest release is used.
 */
export async function installMacApp(from: string): Promise<void> {
  const { asset } = macAssetNames();
  const { dir, dest } = macAppPaths();

  mkdirSync(dir, { recursive: true });
  const work = join(dataWork(), "macapp");
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });

  const download = join(work, "download");
  await fetchOrca({ from, dest: download, asset, ymls: macYmlCandidates() });

  // --- get the bundle out of the disk image ------------------------------
  const mount = join(work, "mnt");
  mkdirSync(mount, { recursive: true });

  let source = "";
  if (isZipFile(download)) {
    say("Unpacking the application bundle");
    // ditto unpacks a zip and keeps the bundle's structure; unzip, when
    // it is there, is the fallback.
    const unpacked = runIfPresent("ditto", ["-x", "-k", download, work]);
    if (unpacked !== 0) {
      runIfPresent("unzip", ["-q", "-o", download, "-d", work]);
    }
    source = findBundle(work);
    if (!source) {
      die("the archive doesn't contain an application bundle");
    }
  } else {
    const attached = runIfPresent("hdiutil", [
      "attach",
      "-nobrowse",
      "-readonly",
      "-mountpoint",
      mount,
      download,
    ]);
    if (attached !== 0) {
      die("couldn't mount the disk image");
    }
    try {
      source = findBundle(mount);
      if (!source) {
        die("the disk image doesn't contain an application bundle");
      }
    } finally {
      runIfPresent("hdiutil", ["detach", mount]);
    }
  }

  // --- put the bundle in place -------------------------------------------
  say(`Installing ${BUNDLE} to ${dir}`);
  // The old copy goes first: copying over a bundle leaves stale files
  // from the previous version behind.
  rmSync(dest, { recursive: true, force: true });
  // ditto keeps the bundle's structure, its permissions and its symlinks.
  const copied = runIfPresent("ditto", [source, dest]);
  if (copied !== 0) {
    runIfPresent("cp", ["-R", source, dest]);
  }

  if (!existsSync(dest)) {
    die("the application bundle wasn't installed");
  }

  // The download was verified, so the quarantine flag that stops a
  // downloaded app from starting can go: it would ask the user to
  // confirm an app that came from this very installer.
  runIfPresent("xattr", ["-dr", "com.apple.quarantine", dest]);

  say(`Installed ${dest}`);
  say("It is in your Applications folder; open it from there.");
  rmSync(work, { recursive: true, force: true });
}

/**
 * Is this file a zip archive?
 *
 * The download is saved under a name of its own, so the name says
 * nothing about what it is: a zip is told by its first four bytes.
 */
export function isZipFile(path: string): boolean {
  const head = Buffer.alloc(4);
  const fd = openSync(path, "r");
  try {
    readSync(fd, head, 0, 4, 0);
  } finally {
    closeSync(fd);
  }
  return head.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
}

/** Find the application bundle in a folder, however deep it is. */
function findBundle(root: string): string {
  let entries: string[] = [];
  try {
    entries = readdirSync(root);
  } catch {
    return "";
  }
  for (const entry of entries) {
    if (entry.endsWith(".app")) return join(root, entry);
  }
  // One level down: some images have the bundle inside a folder.
  for (const entry of entries) {
    const full = join(root, entry);
    try {
      const inner = readdirSync(full);
      for (const name of inner) {
        if (name.endsWith(".app")) return join(full, name);
      }
    } catch {
      // Not a folder.
    }
  }
  return "";
}

/** Remove the app. */
export function removeMacApp(): void {
  const { dest } = macAppPaths();
  if (!existsSync(dest)) {
    say(`There is no Orca app at ${dest}.`);
    return;
  }
  rmSync(dest, { recursive: true, force: true });
  say(`Removed ${dest} (Orca's settings in ~/Library/Application Support/orca are untouched).`);
}
