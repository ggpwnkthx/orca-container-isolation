/**
 * Self-update: orca-box update.
 *
 * The update comes from the project's GitHub Releases, so a tagged release
 * is what users get: a broken main branch can never reach them.
 *
 * The release's SHA256SUMS is looked at first: when the installed program
 * is the one it lists, there is nothing to download. That keeps the check
 * cheap enough to run in the background, at most once an hour.
 */

import { chmodSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { die, plain, say } from "./output.ts";
import { setting } from "./config.ts";
import { currentProgram, paths } from "./paths.ts";
import { isWindows, programAsset, programAssetUrl } from "./platform.ts";
import { allowUnverified, fetchText, fetchToFile, sha256File } from "./release.ts";
import { removeAllBoxes } from "./engine.ts";

/** Where the update is fetched from: this machine's program in the release. */
const SOURCE_URL = process.env.ORCA_BOX_SOURCE_URL ?? programAssetUrl();

const HOUR = 60 * 60 * 1000;

export interface UpdateOptions {
  check: boolean;
  agents: boolean;
  orca: boolean;
  restart: boolean;
  quiet: boolean;
}

/**
 * Start `orca-box update --quiet` in the background, at most once an hour.
 *
 * Only the installed program does this (not a copy run from source), and
 * never when ORCA_BOX_AUTO_UPDATE=0. Nothing here may get in the way of
 * the command that was asked for, so every failure is ignored.
 */
export function updateInBackground(): void {
  if (setting("ORCA_BOX_AUTO_UPDATE") === "0" || !currentProgram()) return;
  const { data, program } = paths();
  const stamp = join(data, "last-update-check");
  try {
    if (Date.now() - statSync(stamp).mtimeMs < HOUR) return;
  } catch {
    // Never checked.
  }
  try {
    mkdirSync(data, { recursive: true });
    writeFileSync(stamp, `${new Date().toISOString()}\n`);
    Bun.spawn([program, "update", "--quiet"], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      detached: true,
    }).unref();
  } catch {
    // Try again next time.
  }
}

/** The SHA-256 the release publishes for this machine's program, or "". */
async function publishedChecksum(): Promise<string> {
  const asset = programAsset();
  try {
    const sums = await fetchText(SOURCE_URL.replace(/\/[^/]+$/, "/SHA256SUMS"));
    const line = sums
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.endsWith(` ${asset}`));
    return line?.split(/\s+/)[0] ?? "";
  } catch {
    return "";
  }
}

/** Download the release's program and check it against `want`. */
async function download(want: string): Promise<string> {
  if (!want) allowUnverified(programAsset());
  const { data } = paths();
  mkdirSync(data, { recursive: true });
  // The name has to end in .exe on Windows, or the program cannot be run.
  const tmp = join(data, isWindows() ? `.update.${process.pid}.exe` : `.update.${process.pid}`);
  try {
    await fetchToFile(SOURCE_URL, tmp);
  } catch (err) {
    die(`couldn't download ${SOURCE_URL} (${(err as Error).message})`);
  }
  chmodSync(tmp, 0o755);
  if (want) {
    if (sha256File(tmp) !== want) {
      rmSync(tmp, { force: true });
      die("the download doesn't match the published checksum; not updating");
    }
    say("Verified SHA-256 against the published checksum");
  }
  return tmp;
}

/** The version a program reports. */
function versionOf(path: string): string {
  const proc = Bun.spawnSync([path, "--version"], { stdout: "pipe", stderr: "ignore" });
  return new TextDecoder().decode(proc.stdout).trim() || "unknown";
}

/** Update orca-box. */
export async function update(options: UpdateOptions): Promise<void> {
  const installed = paths().program;
  const have = existsSync(installed);
  const oldVersion = have ? versionOf(installed) : "(not installed)";

  const want = await publishedChecksum();
  const current = Boolean(want) && have && sha256File(installed) === want;
  const tmp = current ? "" : await download(want);
  const newVersion = tmp ? versionOf(tmp) : oldVersion;
  const changed = newVersion !== oldVersion;

  try {
    if (options.check) {
      plain(
        changed
          ? `Update available: ${oldVersion} -> ${newVersion}. Run: orca-box update`
          : `orca-box is up to date (${oldVersion}).`,
      );
      return;
    }

    if (!changed && !options.agents && !options.orca) {
      say(`orca-box is up to date (${oldVersion}).`);
      if (options.restart) removeAllBoxes();
      return;
    }

    // Install the new version (or run the installed one's setup), and let
    // it do the rest.
    if (changed) {
      process.stdout.write(`\x1b[1m==>\x1b[0m Updating orca-box: ${oldVersion} -> ${newVersion}\n`);
    }
    const args = [
      "setup",
      "--brief",
      "--no-launch",
      "--keep-boxes",
      options.agents ? "--update" : "--no-build",
      ...(options.orca ? [] : ["--no-orca-app"]),
    ];
    const proc = Bun.spawnSync([changed ? tmp : installed, ...args], {
      stdout: options.quiet ? "ignore" : "inherit",
      stderr: "inherit",
    });
    if (proc.exitCode !== 0) {
      die("the update's installer failed; run orca-box update to see why");
    }
  } finally {
    if (tmp) rmSync(tmp, { force: true });
  }

  if (options.restart) {
    say("Removing running boxes so the next launch uses the update");
    removeAllBoxes();
  } else {
    say("Running boxes switch to the update once they go idle (or: orca-box update --restart).");
  }
}
