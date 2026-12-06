/**
 * The container engine: Podman if it works, otherwise Docker.
 *
 * Everything that talks to a container goes through here, so the rest of the
 * code never has to care which engine is in use.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CONFIG_FILE_DIR, setting } from "./config.ts";
import { VERSION } from "./version.ts";
import { isLinux, isMac, isWindows } from "./platform.ts";
import { die, say, warn } from "./output.ts";
import { findCommand, hasCommand } from "./which.ts";

export type EngineMode = "podman" | "docker" | "docker-rootless";

/**
 * Where Podman is installed from.
 *
 * One page for every platform and distribution, kept up to date upstream:
 * it has the command for each Linux distribution, the installer for macOS
 * and Windows, and the `podman machine` steps for the two that need a
 * virtual machine.
 */
export const PODMAN_INSTALL_URL = "https://podman.io/docs/installation";

/** Where Docker is installed from. */
export const DOCKER_INSTALL_URL = "https://docs.docker.com/engine/install/";

let mode: EngineMode | null = null;

/**
 * Can Podman be used on this platform?
 *
 * Not on Windows: the boxes mount the worktree at the path Docker Desktop
 * gives it and map the host user onto a Linux uid, and Podman's machine has
 * neither. Docker is the engine there.
 */
export function podmanSupported(): boolean {
  return !isWindows();
}

/** The engine binary: "podman" or "docker". */
export function engineBinary(): "podman" | "docker" {
  if (mode === null) initEngine();
  return mode === "podman" ? "podman" : "docker";
}

/** The full mode, including whether Docker is rootless. */
export function engineMode(): EngineMode {
  if (mode === null) initEngine();
  return mode as EngineMode;
}

/** True if the Docker daemon is running rootless. */
export function dockerIsRootless(): boolean {
  try {
    const out = runCaptured("docker", [
      "info",
      "--format",
      "{{json .SecurityOptions}}",
    ]);
    return out.includes("rootless");
  } catch {
    return false;
  }
}

function engineHelp(): void {
  const has = (bin: string) => hasCommand(bin);
  if (has("docker")) {
    if (isMac()) {
      process.stderr.write(
        "orca-box: Docker is installed but not usable. Start Docker Desktop\n" +
          "and wait for it to come up, or install Podman instead\n" +
          `(${PODMAN_INSTALL_URL}), then 'podman machine init && podman machine\n` +
          "start'.\n",
      );
      return;
    }
    if (isWindows()) {
      process.stderr.write(
        "orca-box: Docker is installed but not usable. Start Docker Desktop\n" +
          "and wait for it to come up.\n",
      );
      return;
    }
    process.stderr.write(
      "orca-box: Docker is installed but not usable by your user. Start it with\n" +
        "  sudo systemctl enable --now docker\n" +
        'and add yourself to the docker group (sudo usermod -aG docker "$USER", then\n' +
        "log out and back in), or install Podman instead\n" +
        `(${PODMAN_INSTALL_URL}).\n`,
    );
  } else if (has("podman")) {
    if (isMac()) {
      process.stderr.write(
        "orca-box: podman is installed but 'podman info' fails. On macOS the\n" +
          "containers run in a virtual machine, which has to exist and be\n" +
          "running:\n" +
          "  podman machine init    (the first time only)\n" +
          "  podman machine start\n" +
          "and try again.\n",
      );
      return;
    }
    if (isWindows()) {
      process.stderr.write(
        "orca-box: podman is installed, but Podman is not supported on Windows.\n" +
          "Install Docker Desktop and try again.\n",
      );
      return;
    }
    process.stderr.write(
      "orca-box: podman is installed but 'podman info' fails; run it to see why.\n",
    );
  } else {
    if (isWindows()) {
      process.stderr.write(
        "orca-box: neither Podman nor Docker was found. Docker Desktop is the\n" +
          "engine on Windows (Podman is not supported here):\n" +
          "  https://docs.docker.com/desktop/install/windows-install/\n",
      );
      return;
    }
    if (isMac()) {
      process.stderr.write(
        "orca-box: neither Podman nor Docker was found.\n" +
          `Podman is the recommended engine: ${PODMAN_INSTALL_URL}\n` +
          "It has an installer for macOS; after installing it, run\n" +
          "  podman machine init    (the first time only)\n" +
          "  podman machine start\n" +
          "Docker Desktop is the alternative:\n" +
          "  https://docs.docker.com/desktop/install/mac-install/\n",
      );
      return;
    }
    process.stderr.write(
      "orca-box: neither Podman nor Docker was found.\n" +
        `Podman is the recommended engine: ${PODMAN_INSTALL_URL}\n` +
        "That page has the command for your distribution. Docker works too:\n" +
        `  ${DOCKER_INSTALL_URL}\n`,
    );
  }
}

/**
 * Work out which engine to use and remember it.
 *
 * The choice is recorded in the config dir, so a later run uses the same one
 * (Docker's rootless-ness in particular cannot be re-detected reliably).
 */
export function initEngine(force = false): EngineMode {
  if (mode !== null && !force) return mode;

  const engineFile = join(CONFIG_FILE_DIR, "engine");
  let saved = "";
  if (existsSync(engineFile)) {
    try {
      saved = readFileSync(engineFile, "utf8").trim();
    } catch {
      saved = "";
    }
  }

  const wanted = process.env.ORCA_BOX_ENGINE ?? "";
  if (wanted) {
    if (wanted === "podman") {
      mode = "podman";
    } else if (wanted === "docker") {
      // Reuse the recorded rootless/rootful mode, else detect it.
      mode = saved.startsWith("docker") ? (saved as EngineMode) : dockerIsRootless() ? "docker-rootless" : "docker";
    } else {
      die("orca-box: ORCA_BOX_ENGINE must be podman or docker");
    }
  } else if (saved) {
    mode = saved as EngineMode;
  } else {
    mode = detectMode();
    if (!mode) {
      engineHelp();
      process.exit(1);
    }
  }

  if (mode === "podman" && !podmanSupported()) {
    die(
      "orca-box: Podman is not supported on Windows. The boxes use Docker\n" +
        "Desktop's path layout and Linux user ids, which Podman's machine does\n" +
        "not have. Install Docker Desktop and try again, or set\n" +
        "ORCA_BOX_ENGINE=docker.",
    );
  }

  const bin = engineBinary();
  if (!hasCommand(bin)) {
    die(
      `orca-box: ${bin} not found (recorded in ${engineFile}); rerun orca-box setup`,
    );
  }
  return mode;
}

function detectMode(): EngineMode | null {
  // Podman is not supported on Windows: orca-box mounts the worktree at the
  // path Docker Desktop gives it and maps the host user onto a Linux uid,
  // and Podman's machine has neither. So only Docker is looked for there.
  if (podmanSupported() && commandWorks("podman", ["info"])) return "podman";
  if (commandWorks("docker", ["info"])) {
    return dockerIsRootless() ? "docker-rootless" : "docker";
  }
  return null;
}

/** A way to start an engine that is installed but not running. */
interface StartPlan {
  /** What is being started, for the messages. */
  label: string;
  /** The command that starts it. */
  argv: string[];
  /** Left running on its own (an app), rather than waited for. */
  detached: boolean;
  /** How long to wait for the engine to answer once started, in seconds. */
  wait: number;
}

/**
 * The engines to consider, in the order detectMode() prefers them, or
 * only the one ORCA_BOX_ENGINE asks for.
 */
function wantedEngines(): Array<"podman" | "docker"> {
  const wanted = process.env.ORCA_BOX_ENGINE ?? "";
  if (wanted === "podman" || wanted === "docker") return [wanted];
  return podmanSupported() ? ["podman", "docker"] : ["docker"];
}

/** Does a systemd unit by this name exist (for the user, or the system)? */
function hasUnit(unit: string, user: boolean): boolean {
  if (!hasCommand("systemctl")) return false;
  const args = user ? ["--user", "cat", unit] : ["cat", unit];
  return commandWorks("systemctl", args);
}

/** The first of these files that is there, or "". */
function firstExisting(paths: string[]): string {
  return paths.find((path) => existsSync(path)) ?? "";
}

/**
 * How to start an installed engine on this machine, or null when there is
 * nothing to start: rootless Podman on Linux has no daemon, so when it
 * fails it is broken rather than stopped.
 */
export function startPlan(bin: "podman" | "docker"): StartPlan | null {
  if (!hasCommand(bin)) return null;
  if (bin === "podman") {
    // Only macOS runs Podman in a machine that has to be started. A
    // machine that doesn't exist yet is not made here: that downloads a
    // whole virtual machine, which is the user's call.
    if (!isMac()) return null;
    const machines = runCapturedQuiet("podman", ["machine", "list", "--format", "{{.Name}}"]);
    if (!machines.trim()) return null;
    return { label: "the Podman machine", argv: ["podman", "machine", "start"], detached: false, wait: 60 };
  }
  if (isMac()) {
    const app = firstExisting([
      "/Applications/Docker.app",
      join(homedir(), "Applications", "Docker.app"),
    ]);
    if (!app) return null;
    return { label: "Docker Desktop", argv: ["open", "-g", app], detached: false, wait: 180 };
  }
  if (isWindows()) {
    const roots = [process.env.ProgramFiles, process.env.ProgramW6432, "C:\\Program Files"];
    const exe = firstExisting(
      roots.filter((root): root is string => !!root).map((root) =>
        join(root, "Docker", "Docker", "Docker Desktop.exe"),
      ),
    );
    if (!exe) return null;
    return { label: "Docker Desktop", argv: [exe], detached: true, wait: 180 };
  }
  if (isLinux()) {
    // Rootless Docker and Docker Desktop are the user's own services; the
    // system daemon is started through systemd, which asks for a password
    // itself (polkit) when one is needed -- no sudo.
    if (hasUnit("docker.service", true)) {
      return { label: "rootless Docker", argv: ["systemctl", "--user", "start", "docker.service"], detached: false, wait: 30 };
    }
    if (hasUnit("docker-desktop.service", true)) {
      return { label: "Docker Desktop", argv: ["systemctl", "--user", "start", "docker-desktop.service"], detached: false, wait: 180 };
    }
    if (hasUnit("docker.service", false)) {
      return { label: "the Docker service", argv: ["systemctl", "start", "docker.service"], detached: false, wait: 30 };
    }
  }
  return null;
}

/** Can this engine be used right now? */
function engineAnswers(bin: "podman" | "docker"): boolean {
  return commandWorks(bin, ["info"]);
}

/** Wait for an engine to answer, up to some seconds. */
function waitForEngine(bin: "podman" | "docker", seconds: number): boolean {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (engineAnswers(bin)) return true;
    Bun.sleepSync(2000);
  }
  return engineAnswers(bin);
}

/**
 * Start a container engine that is installed but not running.
 *
 * Used by the setup, before the engine is picked: Docker Desktop that
 * hasn't been opened, a Podman machine that is stopped, a Docker service
 * that isn't enabled. Nothing is done when an engine already works. When
 * none can be started, the engine's own help (engineHelp) says what to do.
 */
export function startStoppedEngine(): void {
  const engines = wantedEngines();
  if (engines.some(engineAnswers)) return;
  for (const bin of engines) {
    const plan = startPlan(bin);
    if (!plan) continue;
    say(`Starting ${plan.label}`);
    let started = false;
    try {
      if (plan.detached) {
        Bun.spawn(plan.argv, { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
        started = true;
      } else {
        // The terminal is passed through, so a password prompt (polkit)
        // and the engine's own errors reach the user.
        const proc = Bun.spawnSync(plan.argv, { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
        started = proc.exitCode === 0;
      }
    } catch (err) {
      warn(`couldn't start ${plan.label}: ${(err as Error).message}`);
      continue;
    }
    if (!started) {
      warn(`couldn't start ${plan.label} (${plan.argv.join(" ")} failed)`);
      continue;
    }
    if (waitForEngine(bin, plan.wait)) {
      say(`${plan.label} is running`);
      return;
    }
    warn(`${plan.label} was started but ${bin} didn't answer within ${plan.wait} seconds`);
  }
}

/** Run a command and return its output, "" if it can't be run. Nothing is shown. */
export function runCapturedQuiet(bin: string, args: string[]): string {
  try {
    const proc = spawnProgram(bin, args, { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
    return proc && proc.exitCode === 0 ? new TextDecoder().decode(proc.stdout) : "";
  } catch {
    return "";
  }
}

/**
 * The programs to try for a name: its full path, and the name itself.
 *
 * Windows keeps the extension, and the system does not always add it
 * when a program is started by name, so both are tried.
 */
export function programs(bin: string): string[] {
  const full = findCommand(bin);
  return full && full !== bin ? [full, bin] : [bin];
}

/** Start a program, by its full path or by its name. */
export function spawnProgram(
  bin: string,
  args: string[],
  options: Parameters<typeof Bun.spawnSync>[1],
): ReturnType<typeof Bun.spawnSync> | null {
  let last: unknown = null;
  for (const candidate of programs(bin)) {
    try {
      return Bun.spawnSync([candidate, ...args], options);
    } catch (err) {
      last = err;
    }
  }
  if (last) throw last;
  return null;
}

/**
 * Start a program and wait for it, by its full path or by its name.
 *
 * `extraEnv` adds variables to the engine's own environment. The engine
 * passes a variable on to the container when it is named in its arguments
 * without a value (`-e NAME`), and it takes the value from its own
 * environment -- so this is how a token reaches the container without
 * being in the command line.
 */
export function spawnEngine(
  args: string[],
  options: Parameters<typeof Bun.spawn>[1],
  extraEnv?: Record<string, string>,
): Bun.Subprocess {
  const bin = engineBinary();
  // A variable set in this process's environment is not in the
  // environment the engine is started with, so the values are passed on
  // explicitly.
  const spawnOptions = extraEnv
    ? { ...options, env: { ...process.env, ...extraEnv } }
    : options;
  let last: unknown = null;
  for (const candidate of programs(bin)) {
    try {
      return Bun.spawn([candidate, ...args], spawnOptions);
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

function commandWorks(bin: string, args: string[]): boolean {
  try {
    const proc = spawnProgram(bin, args, {
      stdout: "ignore",
      stderr: "ignore",
      stdin: "ignore",
    });
    return proc ? proc.exitCode === 0 : false;
  } catch {
    return false;
  }
}

/** Record the engine in use, so later runs agree. */
export function rememberEngine(): void {
  mkdirSync(CONFIG_FILE_DIR, { recursive: true });
  writeFileSync(join(CONFIG_FILE_DIR, "engine"), `${engineMode()}\n`);
}

/**
 * Run an engine command, returning its output.
 *
 * The engine's stderr is passed through, so the user sees podman's own
 * error messages.
 */
export function runCaptured(bin: string, args: string[]): string {
  const proc = spawnProgram(bin, args, {
    stdout: "pipe",
    stderr: "inherit",
    stdin: "ignore",
  });
  return proc ? new TextDecoder().decode(proc.stdout) : "";
}

/**
 * Run an engine command, inheriting stdio, and return its exit status.
 *
 * Used for the long-running, interactive commands: the agent in the box,
 * the login shell. The child's stdin and stdout are the terminal itself.
 */
export function runInteractive(bin: string, args: string[]): number {
  const proc = Bun.spawnSync([bin, ...args], {
    stdout: "inherit",
    stderr: "inherit",
    stdin: "inherit",
  });
  return proc.exitCode ?? 0;
}

/** Run an engine command quietly, ignoring failures. */
export function runQuiet(bin: string, args: string[]): void {
  try {
    Bun.spawnSync([bin, ...args], {
      stdout: "ignore",
      stderr: "ignore",
      stdin: "ignore",
    });
  } catch {
    // The engine may not be there; the caller checks for that separately.
  }
}

/**
 * The user and security flags every container gets.
 *
 *   podman:          map your user onto the image's node user (UID 1000)
 *   docker:          run as your own UID/GID
 *   docker-rootless: container root *is* your user on the host; IS_SANDBOX=1
 *                    lets Claude Code skip permissions as root (undocumented)
 */
export function userArgs(): string[] {
  switch (engineMode()) {
    case "podman":
      return ["--userns=keep-id:uid=1000,gid=1000", "--user", "1000:1000"];
    case "docker":
      if (isWindows()) {
        // Windows has no user ids of its own. The files Docker Desktop
        // shares with the virtual machine belong to root in the container,
        // but everyone may write to them, so the agent runs as the image's
        // own user (the one that owns the home volume).
        return ["--user", "1000:1000"];
      }
      return ["--user", `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`];
    case "docker-rootless":
      return ["--user", "0:0", "-e", "IS_SANDBOX=1"];
  }
}

/** A link to make in the home volume: `dir` (relative to home) -> `target`. */
export interface HomeLink {
  dir: string;
  target: string;
}

/**
 * Make the shared home volume ready for a box.
 *
 * Three things, all done in a throwaway container before the box is made:
 *
 *   - on Docker, where the user the agents run as is not the image's
 *     UID 1000, the volume belongs to them;
 *   - the folders the skills are mounted over (`dirs`, relative to the
 *     home folder) are there, and belong to that user. The engine makes a
 *     mount's destination as root when it is not there, and an empty
 *     folder of root's would keep the box's user from writing skills into
 *     its own home once the mount is gone -- with ORCA_BOX_SKILLS=0, or
 *     after a version that mounts them somewhere else.
 *   - the links (`links`) are there, so that the places the harnesses
 *     read skills from are all the one mounted folder. A link is made
 *     whatever is in the way, except a folder with something in it: that
 *     is a box's own skills, from a version that mounted over it, and it
 *     is moved aside rather than lost.
 *
 * Returns the folders it moved aside, as the box sees them, so that the
 * caller can say so.
 */
export function prepareHome(
  image: string,
  dirs: string[] = [],
  links: HomeLink[] = [],
): string[] {
  const volume = setting("ORCA_BOX_HOME_VOLUME");

  let owner = "";
  switch (engineMode()) {
    case "docker":
      if (isWindows()) {
        // The home volume keeps the ownership the image gives it, which is
        // the user the agents run as.
        break;
      }
      owner = `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`;
      break;
    case "docker-rootless":
      owner = "0:0";
      break;
    default:
      break;
  }

  // First, so that the user can make the folders below.
  if (owner && owner !== "1000:1000") {
    Bun.spawnSync(
      [
        engineBinary(),
        "run",
        "--rm",
        "--user",
        "0:0",
        "-v",
        `${volume}:/home/node`,
        image,
        "sh",
        "-c",
        '[ "$(stat -c %u:%g /home/node)" = "$1" ] || chown -R "$1" /home/node',
        "_",
        owner,
      ],
      { stdout: "ignore", stderr: "ignore", stdin: "ignore" },
    );
  }

  if (dirs.length === 0 && links.length === 0) return [];
  if (dirs.length > 0) {
    Bun.spawnSync(
      [
        engineBinary(),
        "run",
        "--rm",
        ...userArgs(),
        "-v",
        `${volume}:/home/node`,
        image,
        "sh",
        "-c",
        'for d in "$@"; do mkdir -p "/home/node/$d"; done',
        "_",
        ...dirs,
      ],
      { stdout: "ignore", stderr: "ignore", stdin: "ignore" },
    );
  }
  if (links.length === 0) return [];
  // The links. Each is two arguments (the folder, then what it points
  // at), so that a path with a space in it is still one path.
  const linked = Bun.spawnSync(
    [
      engineBinary(),
      "run",
      "--rm",
      ...userArgs(),
      "-v",
      `${volume}:/home/node`,
      image,
      "sh",
      "-c",
      `while [ $# -ge 2 ]; do
  d="/home/node/$1"; t="$2"; shift 2
  mkdir -p "$(dirname "$d")"
  if [ -L "$d" ]; then
    ln -sfn "$t" "$d"
    continue
  fi
  if [ -d "$d" ]; then
    # Nothing in it: the folder the mount used to land on.
    if [ -z "$(ls -A "$d")" ]; then
      rmdir "$d"
    fi
  fi
  if [ -e "$d" ]; then
    # A box's own skills, which a mount used to hide. Out of the way,
    # under a name nothing reads, and never over another one.
    b="$d.box-local"; n=0
    while [ -e "$b" ] || [ -L "$b" ]; do n=$((n + 1)); b="$d.box-local.$n"; done
    mv "$d" "$b"
    echo "\${b#/home/node/}"
  fi
  ln -s "$t" "$d"
done`,
      "_",
      ...links.flatMap((link) => [link.dir, link.target]),
    ],
    { stdout: "pipe", stderr: "ignore", stdin: "ignore" },
  );
  return linked.stdout
    .toString()
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * The mount option for a bind mount: "ro" or "rw".
 *
 * SELinux relabeling ("z") is added on hosts that have SELinux. macOS has
 * no SELinux, so nothing is added there.
 */
export function mountOpt(mode: "ro" | "rw"): string {
  let opts = mode === "ro" ? "ro" : "";
  if (existsSync("/sys/fs/selinux/enforce")) {
    opts = opts ? `${opts},z` : "z";
  }
  return opts ? `:${opts}` : "";
}

/**
 * The security options every box gets.
 *
 * no-new-privileges keeps a setuid program in the box from giving itself
 * more rights. Some container engines (older Docker Desktop versions on
 * macOS) don't know the option, so it can be turned off; the setup works
 * out whether the engine accepts it.
 */
export function securityArgs(): string[] {
  if (setting("ORCA_BOX_NO_NEW_PRIVILEGES") === "0") return [];
  return ["--security-opt", "no-new-privileges"];
}

/**
 * Can this engine run a container with no-new-privileges?
 *
 * The image has to be there to try it. When it isn't, the answer is
 * "yes, as far as we know": the engines on Linux all take the option,
 * and it is only some Docker Desktop versions on macOS that don't.
 */
export function engineSupportsNoNewPrivileges(): boolean {
  const image = setting("ORCA_BOX_IMAGE");
  if (!image) return true;
  const probe = Bun.spawnSync(
    [
      engineBinary(),
      "run",
      "--rm",
      "--security-opt",
      "no-new-privileges",
      image,
      "true",
    ],
    { stdout: "ignore", stderr: "pipe", stdin: "ignore" },
  );
  if (probe.exitCode === 0) return true;
  const err = new TextDecoder().decode(probe.stderr ?? new Uint8Array());
  // Only the option itself means "not supported"; anything else (no such
  // image, no engine running) is a different problem.
  if (/no-new-privileges/i.test(err)) return false;
  return true;
}

/** The ids of every orca-box container, found by label or by image. */
export function boxIds(): string[] {
  const bin = engineBinary();
  const ids = new Set<string>();
  for (const args of [
    ["ps", "-aq", "--filter", "label=orca.worktree"],
    ["ps", "-aq", "--filter", "label=orca.scratch"],
    ["ps", "-aq", "--filter", `ancestor=${setting("ORCA_BOX_IMAGE")}`],
  ]) {
    try {
      for (const line of runCaptured(bin, args).split("\n")) {
        const id = line.trim();
        if (id) ids.add(id);
      }
    } catch {
      // A missing engine just means no boxes.
    }
  }
  return [...ids];
}

/** Remove a box (a container id or name), quietly. */
export function removeBox(id: string): void {
  spawnProgram(engineBinary(), ["rm", "-f", id], {
    stdout: "ignore",
    stderr: "ignore",
    stdin: "ignore",
  });
}

/** Remove every box. */
export function removeAllBoxes(): void {
  for (const id of boxIds()) removeBox(id);
}

/** The worktree a container was created for, if any. */
export function worktreeOf(id: string): string {
  try {
    return runCaptured(engineBinary(), [
      "inspect",
      "-f",
      '{{index .Config.Labels "orca.worktree"}}',
      id,
    ]).trim();
  } catch {
    return "";
  }
}

/** A container's name, without the engine's leading slash. */
export function nameOf(id: string): string {
  let name = id;
  try {
    name = runCaptured(engineBinary(), ["inspect", "-f", "{{.Name}}", id]).trim();
  } catch {
    // Fall back to the id.
  }
  return name.replace(/^\//, "");
}

/**
 * Can the boxes have containers of their own? Wanted (ORCA_BOX_NESTED,
 * on by default) and possible: only rootless Podman keeps them inside the
 * user namespace it gives the box.
 */
export function nestedSupported(): boolean {
  return setting("ORCA_BOX_NESTED") === "1" && engineMode() === "podman";
}

/** A label of an image, or "" when the image or the label isn't there. */
export function imageLabel(image: string, label: string): string {
  try {
    return runCaptured(engineBinary(), [
      "image",
      "inspect",
      "-f",
      `{{index .Config.Labels "${label}"}}`,
      image,
    ]).trim();
  } catch {
    return "";
  }
}

/** Build the agent image from a folder holding the Containerfile. False if it failed. */
export function buildImage(dir: string, update = false): boolean {
  const args = ["build", "-f", join(dir, "Containerfile"), "-t", setting("ORCA_BOX_IMAGE")];
  // Which orca-box built the image, in the image itself and in its
  // label: so that a box can be traced back to the program that made
  // it.
  args.push("--label", `orca.version=${VERSION}`);
  args.push("--build-arg", `ORCA_BOX_VERSION=${VERSION}`);
  // The browser layer is skipped when the setting is 0, for the images
  // that do not want a browser in them.
  args.push("--build-arg", `ORCA_BOX_BROWSER=${setting("ORCA_BOX_BROWSER")}`);
  // Podman for containers inside the boxes, only where they can be had.
  // The label says whether the image has it, so a box is only given the
  // rights nested containers need when its image can use them.
  const nested = nestedSupported() ? "1" : "0";
  args.push("--build-arg", `ORCA_BOX_NESTED=${nested}`);
  args.push("--label", `orca.nested=${nested}`);
  if (update) {
    if (engineBinary() === "podman") args.push("--pull=always", "--no-cache");
    else args.push("--pull", "--no-cache");
  }
  args.push(dir);
  const proc = Bun.spawnSync([engineBinary(), ...args], {
    stdout: "inherit",
    stderr: "inherit",
    stdin: "inherit",
  });
  if (proc.exitCode !== 0) {
    warn("the agent image could not be built; see the errors above");
    return false;
  }
  return true;
}
