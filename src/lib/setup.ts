/**
 * The installer: orca-box setup.
 *
 * Sets up Orca with orca-box: the Orca app itself, plus one container per
 * Orca workspace for Claude Code, Codex and pi.
 */

import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CONFIG_FILE_DIR, setConfig, setting } from "./config.ts";
import { LEGACY_COMMANDS } from "./command.ts";
import { appPaths, installOrcaApp, removeApp } from "./app.ts";
import { findWindowsOrca } from "./windowsapp.ts";
import {
  boxIds,
  engineBinary,
  engineMode,
  imageLabel,
  nestedSupported,
  engineSupportsNoNewPrivileges,
  initEngine,
  nameOf,
  rememberEngine,
  removeAllBoxes,
  startStoppedEngine,
  removeBox,
  spawnProgram,
} from "./engine.ts";
import { BUILTIN_RECIPES } from "./harnesses.ts";
import { buildBaseImage, harnessImage } from "./images.ts";
import { bubblewrapWrapper, boxBrowserHelper, containerfile, chromiumWrapper, dropCapsSource, harnessContainerfile } from "../assets/assets.ts";
import { ghConfigDir, hostGhToken } from "./gh.ts";
import { BROWSER_AUTH_DIR, browserAuthStates } from "./browserauth.ts";
import { configure, runningOrca, runtimeFile, userDataDir } from "./orca.ts";
import { isLinux, isMac, isWindows } from "./platform.ts";
import { currentProgram, paths, type Paths } from "./paths.ts";
import { die, plain, say, warn } from "./output.ts";
import { changeUserPath, onPath, processPath } from "./winpath.ts";
import { findCommand, hasCommand, runIfPresent } from "./which.ts";

export interface SetupOptions {
  mode: "install" | "update" | "uninstall";
  purge: boolean;
  yolo: boolean;
  gitMode: string;
  ghAuth: "" | "0" | "1";
  browserAuth: "" | "0" | "1";
  nested: "" | "0" | "1";
  installApp: boolean;
  appFrom: string;
  launch: boolean;
  changeOrca: boolean;
  build: boolean;
  keepBoxes: boolean;
  brief: boolean;
}

/**
 * Your login name.
 *
 * Read from /etc/passwd, matched by uid, rather than asked for: the
 * $USER environment variable isn't set under `su`, in some service
 * managers, or in a bare container, and the runtime's own lookup can fail
 * when the name service isn't reachable. macOS has no /etc/passwd, so the
 * name comes from the environment there.
 */
function currentUsername(): string {
  try {
    const uid = process.getuid?.() ?? -1;
    for (const line of readFileSync("/etc/passwd", "utf8").split("\n")) {
      const parts = line.split(":");
      if (parts.length >= 3 && Number(parts[2]) === uid) return parts[0] ?? "";
    }
  } catch {
    // No passwd file to read.
  }
  const fromEnv = process.env.USER ?? process.env.LOGNAME ?? "";
  if (fromEnv) return fromEnv;
  // Last resort: ask the system.
  try {
    const proc = Bun.spawnSync(["id", "-un"], {
      stdout: "pipe",
      stderr: "ignore",
      stdin: "ignore",
    });
    return new TextDecoder().decode(proc.stdout).trim();
  } catch {
    return "";
  }
}

/**
 * Does your user have a range of subordinate ids in /etc/subuid or
 * /etc/subgid? Rootless Podman needs one to map your user into a
 * container.
 *
 * This is a Linux thing: macOS has no subordinate ids, because the
 * containers run in a virtual machine that maps them itself.
 */
export function hasSubidRange(file: "subuid" | "subgid"): boolean {
  if (!isLinux()) return false;
  const path = join("/etc", file);
  try {
    // The file is keyed by name on some systems and by uid on others, so
    // accept either.
    const user = currentUsername();
    const uid = process.getuid?.() ?? -1;
    return readFileSync(path, "utf8")
      .split("\n")
      .some((line) => {
        // The format is name:start:count.
        const [name, start, count] = line.split(":");
        if (!name || !start || !count) return false;
        if (name !== user && Number(name) !== uid) return false;
        return Number(count) > 0;
      });
  } catch {
    // No such file: no ranges.
    return false;
  }
}

/**
 * Podman, found on the PATH.
 */
function podmanBinary(): string {
  return findCommand("podman") || "podman";
}

/**
 * The command Orca should use to start an agent.
 *
 * Orca adds ~/.local/bin to its own PATH, so the bare name works for
 * terminal tabs and background jobs alike, and is the same on every
 * machine. A literal "~" would not work: Orca runs background jobs
 * without a shell. With a custom PREFIX, Orca can't find the bare name,
 * so use the full path.
 *
 * A path with a space in it is quoted, because Orca runs the command
 * through a shell: without the quotes, the shell would see two words.
 *
 * On Windows a .cmd file cannot be started without a shell, so the
 * program itself is named.
 */
export function orcaCommandPrefix(): string {
  const { bin, program } = paths();
  if (isWindows()) return program;
  const localBin = join(homedir(), ".local", "bin");
  if (bin !== localBin) {
    return quoteCommandPath(join(bin, "orca-box"));
  }
  return "orca-box";
}

/**
 * A path as it can be written in a command: quoted when it has a space
 * in it, so that the shell reads it as one word.
 *
 * The quotes are the shell's own (single quotes on Unix), and Orca
 * takes them off again when it reads the command back.
 */
export function quoteCommandPath(path: string): string {
  if (!/\s/.test(path)) return path;
  if (path.includes("'")) {
    // A single quote inside the path: close the quotes, escape it, and
    // open them again.
    return `'${path.replace(/'/g, `'\\''`)}'`;
  }
  return `'${path}'`;
}

/** Point Orca's agents at orca-box. */
async function configureOrca(yolo: boolean): Promise<boolean> {
  const { program } = paths();
  const saved = join(CONFIG_FILE_DIR, "orca-previous-commands.json");
  const prefix = orcaCommandPrefix();

  try {
    return await configure({
      action: "set",
      yolo,
      boxPath: program,
      savedPath: saved,
      prefix,
    });
  } catch (err) {
    // The reason Orca gave, not a guess: it may have refused the
    // change, or the socket may be gone.
    warn(`Orca's settings weren't changed: ${(err as Error).message}`);
    return false;
  }
}

/** Remove orca-box: the scripts, the image and the containers. */
export async function uninstall(options: SetupOptions): Promise<void> {
  const { data, bin } = paths();
  const app = appPaths();

  if (options.changeOrca) {
    say("Restoring Orca's agent commands");
    try {
      await configure({
        action: "unset",
        yolo: false,
        boxPath: paths().program,
        savedPath: join(CONFIG_FILE_DIR, "orca-previous-commands.json"),
        // The command we would have set: the one that is ours, and the
        // one that has to be put back.
        prefix: orcaCommandPrefix(),
      });
    } catch (err) {
      warn(
        `Orca's agent commands weren't reset: ${(err as Error).message}\n` +
          "    Reset them in Settings → Agents yourself.",
      );
    }
  }

  try {
    initEngine();
    say(`Removing orca-box containers (${engineBinary()})`);
    for (const id of boxIds()) {
      plain(`    ${nameOf(id)}`);
      removeBox(id);
    }
    say(`Removing image ${setting("ORCA_BOX_IMAGE")}`);
    const builtImages = BUILTIN_RECIPES.map(harnessImage).filter((image, index) =>
      imageLabel(image, "orca.harness") === BUILTIN_RECIPES[index]
    );
    spawnProgram(engineBinary(), ["rmi", "-f", ...builtImages, setting("ORCA_BOX_IMAGE")], {
      stdout: "ignore",
      stderr: "ignore",
    });
    if (options.purge) {
      say(`Deleting saved logins (volume ${setting("ORCA_BOX_HOME_VOLUME")})`);
      spawnProgram(engineBinary(), ["volume", "rm", "-f", setting("ORCA_BOX_HOME_VOLUME")], {
        stdout: "ignore",
        stderr: "ignore",
      });
    } else {
      plain(
        `    Saved logins kept in volume '${setting("ORCA_BOX_HOME_VOLUME")}' (use --uninstall --purge to delete).`,
      );
    }
  } catch {
    warn("no working container engine found; skipping containers, image and volume");
  }

  if (options.purge) {
    say(
      `Removing the Orca app and its menu entry (Orca's settings stay in ${userDataDir()})`,
    );
    removeApp();
  } else if (existsSync(app.dest)) {
    plain(
      `    The Orca app stays installed at ${app.dest} (use --uninstall --purge to remove it).`,
    );
  }

  say(`Removing orca-box from ${bin}, and its settings`);
  removeLegacyCommands(bin);
  removeLegacyTimer();
  removeIfThere(join(bin, isWindows() ? "orca-box.cmd" : "orca-box"));
  removeIfThere(join(bin, SHELL_COMMAND));
  if (isWindows()) {
    const removed = changeUserPath("remove", bin);
    if (removed === "removed") say(`Removed ${bin} from your PATH`);
    else if (removed === "failed") warn(`couldn't take ${bin} off your PATH; remove it yourself`);
  }
  rmSync(data, { recursive: true, force: true });
  rmSync(CONFIG_FILE_DIR, { recursive: true, force: true });
  say(
    "Done. If you added orca-box custom agents or an Archive Script in Orca, remove them.",
  );
}

/** Install orca-box: the commands, the image and Orca's settings. */
export async function setup(options: SetupOptions): Promise<void> {
  const { data, bin, program, containerfile: containerfilePath, harnessContainerfile: harnessPath, chromium: chromiumPath, boxBrowser: boxBrowserPath } = paths();

  // --- checks -------------------------------------------------------------
  if (process.getuid?.() === 0) {
    die("run this as your normal user, not root or sudo");
  }
  // git is the only host program the box itself needs; the agents bring
  // their own runtimes, and everything else is optional and checked where
  // it is used.
  for (const tool of ["git"]) {
    if (!hasCommand(tool)) {
      die(`${tool} not found`);
    }
  }
  // --- 1. the Orca app ----------------------------------------------------
  if (options.installApp) {
    try {
      await installOrcaApp(options.appFrom);
    } catch (err) {
      die(
        `installing Orca failed (${(err as Error).message}). Download it from https://orca.dev and rerun with --orca-from FILE, or use --no-orca-app to skip this step.`,
      );
    }
  }

  // --- 2. container engine ------------------------------------------------
  // Pick the engine fresh (ignore any earlier recording) unless overridden.
  try {
    unlinkSync(join(CONFIG_FILE_DIR, "engine"));
  } catch {
    // Not there.
  }
  // An engine that is installed but stopped (Docker Desktop not opened,
  // a stopped Podman machine, the Docker service not running) is started
  // rather than reported as missing.
  startStoppedEngine();
  try {
    initEngine(true);
  } catch {
    die("no usable container engine (see above)");
  }

  switch (engineMode()) {
    case "podman": {
      const version = Bun.spawnSync([podmanBinary(), "version", "--format", "{{.Client.Version}}"], {
        stdout: "pipe",
        stderr: "ignore",
      });
      const ver = new TextDecoder().decode(version.stdout).trim() || "0";
      const [major = "0", minor = "0"] = ver.split(".");
      if (Number(major) < 4 || (Number(major) === 4 && Number(minor) < 3)) {
        die(
          `podman ${ver} is too old; need 4.3 or newer (or set ORCA_BOX_ENGINE=docker)`,
        );
      }
      say(`Using Podman ${ver} (rootless)`);

      if (isMac()) {
        // Podman on macOS runs the containers in a virtual machine. The
        // user mapping is done by the machine, so the Linux helpers and
        // subordinate ids aren't needed -- but the machine has to exist.
        plain("    Note: on macOS, Podman runs in a virtual machine (podman machine).");
        plain("    Docker Desktop is usually the smoother choice here.");
      }

      // Rootless Podman maps your user into the container with
      // --userns=keep-id, which needs the setuid helpers and a range of
      // subordinate ids. Some distributions ship Podman without them, and
      // the failure only shows up much later, as a box that won't start.
      if (isLinux() && !hasCommand("newuidmap")) {
        warn(
          "newuidmap isn't installed, so rootless Podman can't map your user into a box.\n" +
            "    Install it with your package manager: uidmap (Debian, Ubuntu),\n" +
            "    shadow-utils (Fedora), shadow (Arch), or use Docker instead.",
        );
      }
      if (isLinux() && (!hasSubidRange("subuid") || !hasSubidRange("subgid"))) {
        warn(
          "your user has no subuid/subgid range, so rootless Podman can't map\n" +
            "    your user into a box. Add one, or use Docker instead:\n" +
            `      sudo usermod --add-subuids \$(id -u)-65536 --add-subgids \$(id -g)-65536 $(id -un)`,
        );
      }
      break;
    }
    case "docker":
      say("Using Docker");
      plain("    Note: access to the Docker daemon is root-equivalent on this machine;");
      plain("    the boxes themselves still run as your user with no capabilities.");
      if (isMac()) {
        plain("    On macOS this is Docker Desktop: the containers run in a virtual");
        plain("    machine, and the worktree has to be in a folder Docker shares");
        plain("    (your home folder, /Volumes, /private or /tmp).");
      }
      break;
    case "docker-rootless":
      say("Using rootless Docker");
      plain("    Agents run as container root (your user on the host). Claude Code needs");
      plain("    IS_SANDBOX=1 to skip permissions as root; orca-box sets it.");
      break;
  }

  // --- 3. orca-box --------------------------------------------------------
  say(`Installing orca-box to ${program}, commands in ${bin}`);
  mkdirSync(CONFIG_FILE_DIR, { recursive: true });

  // One copy of the program, the commands that start it, and the two
  // files the box needs.
  installFiles(
    {
      data,
      bin,
      program,
      containerfile: containerfilePath,
      harnessContainerfile: harnessPath,
      chromium: chromiumPath,
      boxBrowser: boxBrowserPath,
    },
    currentProgram(),
  );
  rememberEngine();
  removeLegacyTimer();

  if (options.gitMode) {
    setConfig("ORCA_BOX_GIT", options.gitMode);
    if (options.gitMode === "rw") {
      say("Agents can stage and commit (hooks, git config and other worktrees stay read-only)");
    } else {
      say("Agents get a read-only .git; commit from Orca's source control tab");
    }
  }
  if (options.nested === "1" && engineMode() !== "podman") {
    die("--nested needs Podman: the boxes' own containers stay inside the user namespace rootless Podman gives them");
  }
  if (options.nested) setConfig("ORCA_BOX_NESTED", options.nested);
  if (nestedSupported()) {
    say("Agents can run containers in their boxes (podman, docker, docker-compose)");
    plain("    The boxes keep CAP_SETUID/CAP_SETGID for newuidmap, and go without");
    plain("    no-new-privileges and SELinux labels. --no-nested turns this off.");
  } else if (options.nested === "0") {
    say("Agents can't run containers in their boxes (--nested turns this on)");
  }
  if (options.browserAuth) {
    setConfig("ORCA_BOX_BROWSER_AUTH", options.browserAuth);
    if (options.browserAuth === "0") {
      say("Agents in the boxes get no cookies from the sites you are signed in to");
      plain("    The boxes are not given ~/.config/orca-box/browser-auth at all.");
    } else {
      say(
        "Agents in the boxes can use the cookies of the sites you are signed in to (read-only; anyone in a box is signed in as you)",
      );
      plain(`    ${BROWSER_AUTH_DIR} is mounted read-only in every box; box-browser`);
      plain("    in the box opens the browser with the states it holds. This is the");
      plain("    default; --no-browser-auth takes it away.");
      if (browserAuthStates() === 0) {
        plain("    There are no states in it yet. Export one from a browser you are");
        plain("    signed in to, on this machine:");
        plain("    node scripts/browser-auth-export.mjs --cdp http://127.0.0.1:9222 --domain <site>");
      }
    }
    plain("    Boxes that are already running keep the mounts they were made with;");
    plain("    run orca-box archive to start them again.");
  }
  if (options.ghAuth) {
    setConfig("ORCA_BOX_GH_AUTH", options.ghAuth);
    if (options.ghAuth === "0") {
      say("Agents in the boxes get none of your gh credentials");
      plain("    The boxes are given neither your gh settings nor your token.");
    } else {
      say(
        "Agents in the boxes can use your gh credentials (read-only; anyone in a box can read the token)",
      );
      plain("    This is the default; --no-gh-auth takes it away.");
      // Say what there is to share, so an empty share is not a mystery.
      const hosts = join(ghConfigDir(), "hosts.yml");
      if (hostGhToken()) {
        plain("    Sharing the token `gh auth token` gives: it is passed in the");
        plain("    environment, and your gh settings are mounted read-only.");
      } else if (existsSync(hosts)) {
        plain(`    Sharing ${hosts}; \`gh auth token\` gave no token to pass on.`);
      } else {
        plain("    There are no gh credentials on this host yet: there is no");
        plain(`    ${hosts}, and \`gh auth token\` gave nothing.`);
        plain("    Run gh auth login on the host, or sign in inside a box with");
        plain("    orca-box login: the boxes share one home, so that login is shared too.");
      }
    }
    plain("    Boxes that are already running keep the mounts they were made with;");
    plain("    run orca-box archive to start them again.");
  }

  if (options.build) {
    const update = options.mode === "update";
    say(
      update
        ? `Rebuilding ${setting("ORCA_BOX_IMAGE")} as the shared base image`
        : `Building ${setting("ORCA_BOX_IMAGE")} (first build takes a few minutes)`,
    );
    // The agents have an image of their own, made from this one: they
    // are built when they are first needed, and again when the base is
    // built again.
    //
    // A box keeps the image it was made with for as long as it runs, and
    // one with an agent in it never goes idle: so the boxes go, unless
    // they are to be kept (the background update keeps them).
    if (!buildBaseImage(update)) die("could not build the shared base image");
    const boxes = boxIds();
    if (boxes.length > 0 && !options.keepBoxes) {
      say(`Removing ${boxes.length} running box(es) so new launches use the new image`);
      removeAllBoxes();
    } else if (boxes.length > 0) {
      say("Running boxes switch to the new image once they go idle (or: orca-box archive --all)");
    }
  } else if (nestedSupported() && imageLabel(setting("ORCA_BOX_IMAGE"), "orca.nested") !== "1") {
    plain("    The agent image has no Podman in it yet; nested containers start");
    plain("    working once it is rebuilt: orca-box update --agents");
  }
  if (options.nested) {
    plain("    Running boxes keep what they were made with; orca-box archive restarts them.");
  }

  // Does the engine know --security-opt no-new-privileges? Older Docker
  // Desktop versions on macOS don't, and a box that can't start is worse
  // than one without that extra guard.
  if (setting("ORCA_BOX_NO_NEW_PRIVILEGES") !== "0" && !engineSupportsNoNewPrivileges()) {
    setConfig("ORCA_BOX_NO_NEW_PRIVILEGES", "0");
    warn(
      "this container engine doesn't accept --security-opt no-new-privileges;\n" +
        "    turning it off (the boxes still drop all capabilities and run as you)",
    );
  }

  if (!onPath(bin, processPath())) {
    if (isWindows()) {
      // On Windows the commands are only found if their folder is on the
      // PATH. It may be there already, for terminals opened since.
      switch (changeUserPath("add", bin)) {
        case "added":
          say(`Added ${bin} to your PATH (open a new terminal to use it)`);
          break;
        case "present":
          plain(`    ${bin} is on your PATH (open a new terminal to use it)`);
          break;
        default:
          warn(`${bin} is not on your PATH; add it to use the commands by name`);
      }
    } else {
      warn(`${bin} is not on your PATH; Orca uses the full paths, so that's fine.`);
      if (isMac()) {
        plain(
          `    To run the commands by name, add this to your shell profile:\n      export PATH="$HOME/.local/bin:$PATH"`,
        );
      }
    }
  }

  // --- 4. Orca settings ----------------------------------------------------
  let orcaDone = false;
  let runningFrom = "";
  if (options.changeOrca) {
    let running = runningOrca();
    if (running.pid === 0 && options.launch && existsSync(appPaths().dest)) {
      say("Starting Orca to apply its settings");
      startApp(appPaths().dest);
      for (let i = 0; i < 90; i++) {
        await Bun.sleep(1000);
        running = runningOrca();
        if (running.pid !== 0) break;
      }
      if (running.pid === 0) warn("Orca didn't start within 90 seconds");
    }
    if (running.pid !== 0) {
      runningFrom = running.appimage;
      say("Configuring Orca commands for harnesses with images");
      orcaDone = await configureOrca(options.yolo);
      if (!orcaDone) warn("Not all of Orca's settings were changed (see above).");
    } else {
      warn(`Orca isn't running (no live ${runtimeFile()}), so its settings weren't changed.`);
    }
  }

  if (options.brief) {
    say("orca-box installed");
    return;
  }

  printSummary(options, orcaDone, runningFrom);
}

/**
 * Put the program's own files in place: the program itself, the
 * orca-box command that starts it, and the two files the box needs.
 *
 * Split out of the setup so that it can be checked on its own: the tests
 * install into a folder of their own and look at what is there.
 */
export function installFiles(target: Paths, source: string): void {
  mkdirSync(target.bin, { recursive: true });
  mkdirSync(target.data, { recursive: true });
  installProgramFile(source, target.program);
  removeLegacyCommands(target.bin);
  installCommand(target.bin, target.program);
  installShellCommand(target.bin, target.program);
  writeFileSync(target.containerfile, containerfile());
  // The recipe for the harness images: the base image, plus one agent.
  writeFileSync(target.harnessContainerfile, harnessContainerfile());
  // The Containerfile copies this into the image: the browser is started
  // through it, because the box has no capabilities for Chromium's own
  // sandbox.
  writeFileSync(target.chromium, chromiumWrapper());
  chmodSync(target.chromium, 0o755);
  // And the helper that opens that browser signed in, from the states
  // the host exports.
  writeFileSync(target.boxBrowser, boxBrowserHelper());
  chmodSync(target.boxBrowser, 0o755);
  // The Containerfile copies these into the image too: bubblewrap is
  // started through the wrapper, which drops the capabilities the box's
  // user holds, and the helper does the dropping.
  writeFileSync(join(dirname(target.containerfile), "bwrap.sh"), bubblewrapWrapper());
  writeFileSync(join(dirname(target.containerfile), "drop-caps.c"), dropCapsSource());
}

/**
 * Write the orca-box command.
 *
 * On Linux and macOS it is a link to the program. Windows cannot start a
 * program through a link without extra privileges, so there it is a .cmd
 * file -- the name cmd.exe and PowerShell look for -- that runs it.
 */
export function installCommand(bin: string, program: string): void {
  const link = join(bin, "orca-box");
  removeIfThere(link);
  if (isWindows()) {
    writeFileSync(`${link}.cmd`, `@echo off\r\n"${program}" %*\r\n`);
    return;
  }
  symlinkSync(program, link);
}

/** The command that opens a shell in the box, for Orca's terminal panes. */
export const SHELL_COMMAND = "orca-box-shell";

/**
 * The text of the orca-box-shell command.
 *
 * Orca starts a pane's shell itself, without a shell of its own, so what
 * it is given has to be a program rather than a command line: Settings →
 * Terminal → Terminal shell → Custom shell. Orca passes -l (a login
 * shell), which bash in the box takes, and anything else Orca adds goes to
 * bash as well.
 */
export function shellCommandText(program: string): string {
  return `#!/bin/sh
# ${SHELL_COMMAND}: a shell in the box of the folder it is started in.
#
# Point Orca's Settings -> Terminal -> Terminal shell -> Custom shell at
# this file to open Orca's terminal panes in a box. Orca passes -l, which
# bash in the box takes as a login shell; any other arguments go to it too.
exec ${shWord(program)} bash "$@"
`;
}

/** A path as one sh word, quoted whatever it contains. */
function shWord(path: string): string {
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

/**
 * Write the orca-box-shell command.
 *
 * Not on Windows: Orca starts a pane's shell itself there too, but a .cmd
 * file cannot be started without a shell, and a Windows pane's shell is a
 * Windows shell whatever this file says.
 */
export function installShellCommand(bin: string, program: string): void {
  if (isWindows()) return;
  const dest = join(bin, SHELL_COMMAND);
  // Written beside the destination and moved into place, so that a pane
  // already running the old one keeps it until it exits.
  const tmp = `${dest}.${process.pid}.tmp`;
  writeFileSync(tmp, shellCommandText(program));
  chmodSync(tmp, 0o755);
  renameSync(tmp, dest);
}

/** Take away the command per subcommand older versions installed. */
function removeLegacyCommands(bin: string): void {
  for (const command of [...LEGACY_COMMANDS, "lib.sh"]) {
    removeIfThere(join(bin, `orca-box-${command}`));
    removeIfThere(join(bin, `orca-box-${command}.cmd`));
  }
}

/**
 * Take away the daily update timer older versions could set up: it ran
 * orca-box-update, which is gone. orca-box now checks by itself.
 */
function removeLegacyTimer(): void {
  if (isMac()) {
    const plist = join(homedir(), "Library", "LaunchAgents", "dev.orca-box.update.plist");
    if (!existsSync(plist)) return;
    runIfPresent("launchctl", ["bootout", `gui/${process.getuid?.() ?? 0}/dev.orca-box.update`]);
    removeIfThere(plist);
  } else if (isWindows()) {
    runIfPresent("schtasks", ["/delete", "/tn", "orca-box daily update", "/f"]);
  } else {
    const units = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "systemd", "user");
    const timer = join(units, "orca-box-update.timer");
    if (!existsSync(timer)) return;
    runIfPresent("systemctl", ["--user", "disable", "--now", "orca-box-update.timer"]);
    removeIfThere(timer);
    removeIfThere(join(units, "orca-box-update.service"));
    runIfPresent("systemctl", ["--user", "daemon-reload"]);
  }
}

/** Take a file away, if it is there. */
function removeIfThere(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Not there.
  }
}

/**
 * Start the Orca app, detached from this process.
 *
 * On Linux that is the AppImage, started with setsid so it outlives the
 * installer. On macOS it is an application bundle, started with `open`.
 * On Windows it is the installed Orca.exe, started and not waited for.
 */
export function startApp(app: string): void {
  if (isMac()) {
    runIfPresent("open", ["-a", app], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    return;
  }
  if (isWindows()) {
    // Orca is an installed program; start the one that is installed.
    const installed = findWindowsOrca() || app;
    if (!installed) {
      warn("Orca isn't installed yet; install it and run orca-box configure-orca");
      return;
    }
    // Started and let go: Orca runs until the user quits it, and waiting
    // for it would hold the setup until then -- so the settings were
    // never changed.
    Bun.spawn([installed], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      detached: true,
    }).unref();
    return;
  }
  runIfPresent("setsid", ["-f", app], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
}

/** What to say when there is no program to install. */
const NO_PROGRAM =
  "this is a source checkout, not a program that can be installed.\n" +
  "    Run ./build.sh and install the program it writes to dist/, or\n" +
  "    download the release for your platform.";

/**
 * Put a program file in place.
 *
 * The copy is made beside the destination and moved into place, so that
 * a program which is running is replaced rather than refused.
 */
export function installProgramFile(source: string, dest: string): void {
  if (!source) die(NO_PROGRAM);
  if (source === dest) return;
  const tmp = `${dest}.${process.pid}.tmp`;
  copyFileSync(source, tmp);
  chmodSync(tmp, 0o755);
  // Windows will not replace a program that is running, but it will let
  // it be renamed: the old copy is moved out of the way first.
  const old = `${dest}.old`;
  try {
    renameSync(dest, old);
  } catch {
    // There was no old copy.
  }
  renameSync(tmp, dest);
  try {
    rmSync(old, { force: true });
  } catch {
    // It was still running; it goes when the program does.
  }
}

/** The installer's closing summary. */
function printSummary(
  options: SetupOptions,
  orcaDone: boolean,
  runningFrom: string,
): void {
  const app = appPaths();
  const cmd = typedCommand();

  plain();
  say("Installed.");
  plain();
  plain(" 1. " + appStep(options, app.dest, runningFrom));
  plain();
  plain(" 2. Sign in once per agent (the logins are shared by every box):");
  plain(`      ${cmd} login claude     (/login)\n      ${cmd} login codex login\n      ${cmd} login pi         (/login)`);
  plain();
  plain(" 3. " + settingsStep(options, orcaDone, cmd));
  plain();
  plain(" 4. Optional, per repository in Orca: set the Archive Script to");
  plain(`      ${cmd} archive`);
  plain("    (boxes also delete themselves after 2 minutes with nothing running).");
  plain();
  plain(" 5. " + terminalStep());
  plain();
  plain(" orca-box updates itself, checking at most once an hour; run");
  plain(` ${cmd} update --agents --orca to refresh the agent images and Orca too.`);
}

/**
 * The orca-box command by its full path, as it can be typed or given to
 * Orca whether or not its folder is on the PATH. On Windows that is the
 * program itself: another program cannot start a .cmd file without a
 * shell.
 */
function typedCommand(): string {
  const { bin, program } = paths();
  return isWindows() ? `"${program}"` : quoteCommandPath(join(bin, "orca-box"));
}

/**
 * What to say about Orca's own terminal panes.
 *
 * orca-box cannot set this: Orca keeps the setting to itself (no command
 * and no socket method writes it), so it stays a step for the person. The
 * command makes it one field to fill in, and it takes Orca's -l, so the
 * arguments can be left alone.
 */
function terminalStep(): string {
  if (isWindows()) {
    return (
      "Orca's terminal panes stay Windows shells, so orca-box-shell is not\n" +
      "    installed here; for a shell in the box, run orca-box bash (or add a\n" +
      "    custom agent in Orca with that command)."
    );
  }
  const shell = join(paths().bin, SHELL_COMMAND);
  return (
    "Optional: open Orca's terminal panes in a box. Orca has no setting\n" +
    "    orca-box can write, so do it in Settings → Terminal → Terminal shell →\n" +
    `    Custom shell: ${shell}\n` +
    '    (Shell arguments can stay "-l (default)".)'
  );
}

function appStep(options: SetupOptions, dest: string, runningFrom: string): string {
  if (!options.installApp) return "Orca app: unchanged (--no-orca-app).";
  let text = isMac()
    ? `Orca app: ${dest}, in your Applications folder.`
    : isWindows()
      ? `Orca app: ${dest || "not installed yet"}.`
      : `Orca app: ${dest}, in your application menu as "Orca".`;
  text += "\n    Orca keeps itself updated; orca-box setup --update reinstalls the latest.";
  if (runningFrom && runningFrom !== dest) {
    text += `\n    Orca is running from ${runningFrom} right now. Quit it and start`;
    text += "\n    Orca from the application menu to switch to the installed copy;";
    text += `\n    then you can delete ${runningFrom}.`;
  }
  return text;
}

function settingsStep(options: SetupOptions, orcaDone: boolean, cmd: string): string {
  if (orcaDone) {
    let text =
      "Done: Orca agents with configured images now launch\n    through orca-box (see Settings → Agents → Command).";
    if (!options.yolo) {
      text +=
        "\n    They still ask for permissions; to stop that, set them to Yolo in\n    Settings → Agents, or rerun with --yolo.";
    }
    return text;
  }
  return (
    `Start Orca, then run:  ${cmd} configure-orca${options.yolo ? " --yolo" : ""}` +
    "\n    (or set each agent's Command in Settings → Agents to" +
    "\n    orca-box <harness-id> from the orca-box harnesses listing)" +
    `\n    Optional: add a custom agent '${cmd} bash' for a shell in the box.`
  );
}
