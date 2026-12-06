/**
 * The box: a container per Orca workspace.
 *
 * The container sees the worktree, a shared home volume and the host's
 * skills. It cannot see the rest of the host. The .git directory is
 * read-only only when ORCA_BOX_GIT=ro.
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { setting } from "./config.ts";
import { ghAuthExplicit, ghConfigDir, hostGhToken } from "./gh.ts";
import {
  boxIds,
  engineBinary,
  engineMode,
  imageLabel,
  initEngine,
  mountOpt,
  nestedSupported,
  nameOf,
  prepareHome,
  removeBox,
  runCaptured,
  runCapturedQuiet,
  securityArgs,
  spawnEngine,
  spawnProgram,
  userArgs,
  worktreeOf,
} from "./engine.ts";
import { resolveLaunch } from "./images.ts";
import { chatLaunch } from "./chat.ts";
import {
  BROWSER_AUTH_DIR,
  browserAuthExplicit,
  browserAuthHomeDirs,
  browserAuthMounts,
  browserAuthStates,
  browserAuthWanted,
} from "./browserauth.ts";
import { skillHomeDirs, skillHomeLinks, skillMounts, skillsShared, skillsWritable } from "./skills.ts";
import { VERSION } from "./version.ts";
import { isShareableOnMac, isWindows } from "./platform.ts";
import { containerPath } from "./hostpath.ts";
import { die, plain, warn } from "./output.ts";
import { findCommand, runIfPresent } from "./which.ts";

export type GitMode = "ro" | "rw";

/** Which folder to give the box. */
export interface Target {
  /** The worktree, or "" for a throwaway box with no host files. */
  worktree: string;
  /** The repo's shared .git directory, if this is a git worktree. */
  common: string;
  /** Where we are, for the final `exec -w`. */
  here: string;
}

/**
 * Work out which folder to give the box.
 *
 *   git repo/worktree        -> that worktree (+ .git per ORCA_BOX_GIT)
 *   other folder under ~     -> that folder only (Orca folder workspaces)
 *   ~ itself, a ~/.dotdir, or anywhere outside ~ -> nothing: a throwaway box
 *     with no host files, enough for Orca's background checks
 */
export function resolveTarget(): Target {
  const here = process.cwd();
  const homeReal = realpathSync(homedir());
  let worktree = "";
  let common = "";

  const top = Bun.spawnSync([gitBinary(), "rev-parse", "--show-toplevel"], {
    stdout: "pipe",
    stderr: "ignore",
    stdin: "ignore",
  });
  if (top.exitCode === 0) {
    worktree = new TextDecoder().decode(top.stdout).trim();
    // The absolute path of the shared .git directory. --path-format is
    // git 2.31 and newer; older versions (some macOS installs) get the
    // plain one, which is relative to the worktree.
    const dir = Bun.spawnSync(
      [gitBinary(), "-C", worktree, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { stdout: "pipe", stderr: "ignore", stdin: "ignore" },
    );
    common = new TextDecoder().decode(dir.stdout).trim();
    if (!common) {
      const old = Bun.spawnSync(
        [gitBinary(), "-C", worktree, "rev-parse", "--git-common-dir"],
        { stdout: "pipe", stderr: "ignore", stdin: "ignore" },
      );
      const relative = new TextDecoder().decode(old.stdout).trim();
      if (relative) {
        common = isAbsolute(relative)
          ? relative
          : join(worktree, relative);
      }
    }
  } else {
    // Not a repository: a folder under the home directory is given to the
    // box as it is; a dotfolder in the home directory, and anything
    // outside it, gets nothing.
    const resolved = realpathSync(here);
    const separator = resolved.includes("\\") ? "\\" : "/";
    if (resolved === homeReal || resolved.startsWith(`${homeReal}${separator}.`)) {
      worktree = "";
    } else if (resolved.startsWith(`${homeReal}${separator}`)) {
      worktree = here;
    } else {
      worktree = "";
    }
  }
  return { worktree, common, here };
}

/**
 * The gh credentials, if the user asked for them.
 *
 * The config folder is mounted read-only: an agent cannot add or change
 * credentials, but it can read the token in there, so this hands your
 * GitHub token to everyone who runs in the box.
 *
 * The token `gh auth token` gives is also passed in the environment,
 * because the folder is not always where the token is: gh may keep it in
 * the system credential store. It goes under both names gh reads, GH_TOKEN
 * for github.com and GH_ENTERPRISE_TOKEN for an enterprise host, so it
 * works for whichever host gh in the box picks -- the same one the host's
 * gh picked, from the same settings and GH_HOST.
 *
 * The token is passed by name, not by value, so it is not in the command
 * line, where every process on the machine could read it. The engine
 * takes the value from its own environment, so the values go with it
 * (`vars`): the engine passes them on to the container.
 */
export function ghMounts(): {
  mounts: string[];
  env: string[];
  vars: Record<string, string>;
  token: string;
} {
  const none = { mounts: [], env: [], vars: {}, token: "" };
  if (setting("ORCA_BOX_GH_AUTH") === "0") return none;

  const mounts: string[] = [];
  const env: string[] = [];
  const vars: Record<string, string> = {};
  const ghDir = ghConfigDir();
  // The folder is mounted only when there are credentials in it to
  // share. An empty folder would hide the credentials a box wrote to the
  // shared home (orca-box login), and the sign-in would be lost.
  if (existsSync(join(ghDir, "hosts.yml"))) {
    mounts.push("-v", `${ghDir}:/home/node/.config/gh${mountOpt("ro")}`);
  }

  const token = hostGhToken();
  if (token) {
    vars.GH_TOKEN = token;
    vars.GH_ENTERPRISE_TOKEN = token;
    if (process.env.GH_HOST) vars.GH_HOST = process.env.GH_HOST;
    for (const key of Object.keys(vars)) env.push("-e", key);
  }
  return { mounts, env, vars, token };
}

/** Where the box's own Podman keeps its runtime files and its socket. */
const NESTED_RUN = "/tmp/run-1000";

/**
 * Does this box get containers of its own? Only where they can be had,
 * and only when the image was built with Podman in it: a box is never
 * given the rights nested containers need for nothing.
 */
function nestedWanted(image: string): boolean {
  if (!nestedSupported()) {
    // Off by default on Docker, silently; said when it was asked for.
    if (process.env.ORCA_BOX_NESTED === "1" && engineMode() !== "podman") {
      warn("ORCA_BOX_NESTED=1 needs Podman on the host; this box gets no nested containers.");
    }
    return false;
  }
  return imageLabel(image, "orca.nested") === "1";
}

/**
 * The options that let the agents run containers inside the box, with a
 * rootless Podman of the box's own (ORCA_BOX_NESTED=1).
 *
 * Rootless Podman maps the box's user onto a range of subordinate ids
 * with newuidmap and newgidmap, which need CAP_SETUID and CAP_SETGID:
 * the box keeps those two (Podman hands them to the box's processes) and
 * goes without no-new-privileges. It keeps CAP_SYS_CHROOT as well, which
 * Docker gives every container: image builds chroot, and the box's
 * seccomp profile only allows that with the capability. The inner runtime mounts a procfs of
 * its own, which the kernel refuses while paths in the box's /proc are
 * masked or read-only, so they are unmasked; in the box's user namespace
 * they give nothing a box without them lacks.
 * Everything stays inside the user namespace the host's rootless Podman
 * made for the box, which is why this is only offered on Podman hosts.
 * SELinux labels are off for the box, because the containers in it
 * cannot be given labels of their own; /dev/fuse is for fuse-overlayfs
 * and /dev/net/tun for the inner containers' network.
 *
 * Each box keeps its images and containers in a folder of its own in the
 * home volume, so they survive the box, and two boxes never share
 * Podman's state. A Docker-compatible socket is served in the box for
 * testcontainers and docker-compose.
 */
export function nestedArgs(name: string): string[] {
  const args = [
    "--cap-add=SETUID,SETGID,SYS_CHROOT",
    "--security-opt",
    "label=disable",
    "--security-opt",
    "unmask=/proc/*",
    "-e",
    `XDG_RUNTIME_DIR=${NESTED_RUN}`,
    "-e",
    `CONTAINERS_STORAGE_CONF=${NESTED_RUN}/storage.conf`,
    "-e",
    `ORCA_BOX_CONTAINERS=/home/node/.local/share/orca-box-containers/${name}`,
    "-e",
    `DOCKER_HOST=unix://${NESTED_RUN}/podman/podman.sock`,
    // Ryuk, testcontainers' reaper, needs the engine's socket mounted into
    // a container of its own; the box going idle cleans up instead.
    "-e",
    "TESTCONTAINERS_RYUK_DISABLED=true",
  ];
  for (const device of ["/dev/fuse", "/dev/net/tun"]) {
    if (existsSync(device)) args.push("--device", device);
  }
  return args;
}

/** The .git mounts for the box, and the git environment that goes with them. */
export function gitMounts(
  target: Target,
  mode: GitMode,
): { mounts: string[]; env: string[] } {
  const mounts: string[] = [];
  const env: string[] = [];
  const { common, worktree } = target;
  const rw = mountOpt("rw");
  const ro = mountOpt("ro");

  if (!common) {
    // Not a git repo: just the folder.
  } else if (mode === "rw") {
    // Agents may stage and commit, so objects, refs, logs and this
    // worktree's own index/HEAD are writable. Read-only: everything git
    // could later be made to *execute* on the host, or that belongs to other
    // worktrees:
    //   hooks/, config (core.hooksPath, core.fsmonitor, filter drivers,
    //   aliases), info/ (attributes, grafts), refs/tags, other worktrees'
    //   folders, and this worktree's config.worktree when the repo uses them.
    const gitDir = gitDirOf(worktree);
    mounts.push("-v", `${common}:${containerPath(common)}${rw}`);
    for (const part of ["hooks", "config", "info", "refs/tags"]) {
      const dir = join(common, part);
      if (existsSync(dir)) {
        mounts.push("-v", `${dir}:${containerPath(dir)}${ro}`);
      }
    }
    if (existsSync(join(common, "worktrees"))) {
      const worktrees = join(common, "worktrees");
      mounts.push("-v", `${worktrees}:${containerPath(worktrees)}${ro}`);
      if (gitDir !== common) {
        mounts.push("-v", `${gitDir}:${containerPath(gitDir)}${rw}`);
        const cfg = runCaptured("git", [
          "-C",
          worktree,
          "config",
          "--bool",
          "extensions.worktreeConfig",
        ]).trim();
        if (cfg === "true") {
          const worktreeConfig = join(gitDir, "config.worktree");
          if (!existsSync(worktreeConfig)) {
            runIfPresent("touch", [worktreeConfig]);
          }
          mounts.push("-v", `${worktreeConfig}:${containerPath(worktreeConfig)}${ro}`);
        }
      }
    }
    // Commit as you: your global ~/.gitconfig isn't in the box.
    for (const key of ["name", "email"]) {
      const value = runCaptured("git", ["-C", worktree, "config", `user.${key}`]).trim();
      if (!value) continue;
      const upper = key.toUpperCase();
      env.push("-e", `GIT_AUTHOR_${upper}=${value}`, "-e", `GIT_COMMITTER_${upper}=${value}`);
    }
    // No automatic gc/maintenance: it would try to rewrite read-only parts.
    gitConfig(env, "gc.auto", "0");
    gitConfig(env, "maintenance.auto", "false");
  } else {
    mounts.push("-v", `${common}:${containerPath(common)}${ro}`);
  }
  if (isWindows()) {
    // The files Docker Desktop shares with the virtual machine belong to
    // root in the container, and git refuses to work in a repository that
    // belongs to somebody else.
    gitConfig(env, "safe.directory", "*");
  }
  return { mounts, env };
}

/**
 * Add a git setting to the box's environment.
 *
 * Git reads these from GIT_CONFIG_COUNT and the numbered keys and values
 * that go with it, so they apply to every git command in the box without
 * a configuration file.
 */
function gitConfig(env: string[], key: string, value: string): void {
  let count = 0;
  for (const entry of env) {
    if (entry.startsWith("GIT_CONFIG_COUNT=")) {
      count = Number(entry.slice("GIT_CONFIG_COUNT=".length));
    }
  }
  env.push(
    "-e",
    `GIT_CONFIG_COUNT=${count + 1}`,
    "-e",
    `GIT_CONFIG_KEY_${count}=${key}`,
    "-e",
    `GIT_CONFIG_VALUE_${count}=${value}`,
  );
}

/**
 * The absolute path of a worktree's own .git directory.
 *
 * --path-format is git 2.31 and newer; older versions get the plain
 * path, which is relative to the worktree.
 */
function gitDirOf(worktree: string): string {
  const modern = runCaptured("git", [
    "-C",
    worktree,
    "rev-parse",
    "--path-format=absolute",
    "--git-dir",
  ]).trim();
  if (modern) return modern;
  const plain = runCaptured("git", ["-C", worktree, "rev-parse", "--git-dir"]).trim();
  if (!plain) return "";
  return isAbsolute(plain) ? plain : join(worktree, plain);
}

/**
 * Git, found on the PATH.
 *
 * The full path, so that the program is started without the system
 * having to guess the extension (Windows keeps it).
 */
function gitBinary(): string {
  return findCommand("git") || "git";
}

/** The name of a box, derived from its worktree. */
export function boxName(worktree: string): string {
  const slug = basename(worktree)
    .replace(/[^A-Za-z0-9_.-]/g, "-")
    .slice(0, 40);
  const hash = createHash("sha1").update(worktree).digest("hex").slice(0, 8);
  return `orca-${slug}-${hash}`;
}

/**
 * The state of a box: "true 2 <git mode>" for a running one, anything
 * else for anything that needs (re)creating.
 */
export function boxState(name: string): string {
  try {
    // Quietly: a box that isn't there yet is the normal case, and the
    // engine's complaint about it is not the user's problem.
    return runCapturedQuiet(engineBinary(), [
      "inspect",
      "-f",
      '{{.State.Running}} {{index .Config.Labels "orca.box"}} {{index .Config.Labels "orca.git"}}',
      name,
    ]).trim();
  } catch {
    return "";
  }
}

/**
 * The folder in the box where launches meet its idle watchdog. It is in
 * the container's own filesystem, so it goes with the box.
 */
const LAUNCH_DIR = "/tmp/.orca-box";

/**
 * Tell the box a launch is on its way in, and ask whether it is closing.
 *
 * The box's watchdog ends the box once nothing has run in it for a while.
 * A launch that finds the box running still takes a moment to start its
 * agent, and if the watchdog looks in that moment it ends the box and the
 * agent is killed before it begins, without a word. So the two take turns:
 * the launch leaves a file in launches/ before it looks for `closing`, and
 * the watchdog writes `closing` before it takes its last look (which counts
 * those files as something running). Either the watchdog sees the launch
 * and stays, or the launch sees `closing` and waits for the box to go.
 * The agent removes the file as it starts (see agentExecArgs).
 *
 * $1 is the launch's token. Prints "ok" or "closing".
 */
export const LAUNCH_CLAIM = `d=${LAUNCH_DIR}; mkdir -p "$d/launches" && : > "$d/launches/$1" || exit 1
if [ -e "$d/closing" ]; then echo closing; else echo ok; fi`;

/** The engine's arguments that start the agent in the box, and drop the launch's token. */
export function agentExecArgs(token: string, args: string[]): string[] {
  return ["bash", "-c", `rm -f "${LAUNCH_DIR}/launches/$0"; exec "$@"`, token, ...args];
}

/** Ask the box whether it can take the launch: "ok", "closing", or the failure. */
function claimBox(name: string, token: string): { answer: "ok" | "closing" | "failed"; error: string } {
  const probe = spawnProgram(engineBinary(), ["exec", name, "bash", "-c", LAUNCH_CLAIM, "_", token], {
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  if (!probe) return { answer: "ok", error: "" };
  if (probe.exitCode !== 0) {
    return { answer: "failed", error: new TextDecoder().decode(probe.stderr) };
  }
  const out = new TextDecoder().decode(probe.stdout);
  return { answer: /\bclosing\b/.test(out) ? "closing" : "ok", error: "" };
}

function canReuseBox(name: string, state: string, token: string): boolean {
  if (!state.startsWith("true 2 ")) return false;

  // The probe also tells the box this launch is coming (see LAUNCH_CLAIM).
  // It runs before the agent starts, so an agent's exit can never trigger a
  // retry.
  const deadline = Date.now() + 10_000;
  for (;;) {
    const { answer, error } = claimBox(name, token);
    if (answer === "ok") return true;
    if (answer === "failed") {
      // Podman can report a box as running when its OCI runtime has
      // stopped it. Any other failure leaves the box alone.
      if (engineMode() !== "podman") return true;
      return !/^Error: OCI runtime error: [^\r\n]*\bcontainer\b[^\r\n]*\bis not running\b/m.test(error);
    }
    // Closing: the watchdog either sees this launch and stays (and the
    // next look says ok), or ends the box. Wait for whichever it is.
    if (Date.now() > deadline) return false;
    Bun.sleepSync(200);
    if (!boxState(name).startsWith("true 2 ")) return false;
  }
}

/**
 * A label of a running box: orca.version (the orca-box that made it),
 * orca.gh (made with the GitHub credentials), orca.nested (made for
 * nested containers).
 *
 * Empty when the box is not there, or when it was made before the label
 * existed.
 */
export function boxLabel(name: string, label: string): string {
  try {
    return runCapturedQuiet(engineBinary(), [
      "inspect",
      "-f",
      `{{index .Config.Labels "${label}"}}`,
      name,
    ]).trim();
  } catch {
    return "";
  }
}

/**
 * Only one launch may create the box: Orca often starts several agent
 * processes for one workspace at once.
 *
 * The lock is a file created exclusively, with the id of the process that
 * holds it inside, which works the same on every platform. A lock whose
 * process is gone is taken over, so a crashed launch cannot wedge the
 * workspace.
 */
export class BoxLock {
  readonly file: string;
  private held = false;

  constructor(dir: string, name: string) {
    this.file = join(dir, `${name}.lock`);
  }

  /** The folder the lock lives in, checked for safety. */
  static prepare(): string {
    const runtimeDir = process.env.XDG_RUNTIME_DIR;
    const dir =
      runtimeDir && existsSync(runtimeDir)
        ? join(runtimeDir, "orca-box")
        : join(tmpdir(), `orca-box-${process.getuid?.() ?? 0}`);
    try {
      mkdirSync(dir, { mode: 0o700 });
    } catch {
      // It may already exist.
    }
    const st = lstatSync(dir);
    // Windows has no user ids of its own, so the folder there is only
    // checked for being a folder.
    const uid = process.getuid?.();
    if (!st.isDirectory() || (uid !== undefined && st.uid !== uid)) {
      die(`orca-box: lock folder ${dir} isn't a private folder of yours`);
    }
    return dir;
  }

  /**
   * The process that holds the lock, or 0 when no live one does. A lock
   * file that is still empty is one being written: it counts as held for
   * a few seconds.
   */
  holder(): number {
    let pid = 0;
    try {
      pid = Number(readFileSync(this.file, "utf8").trim()) || 0;
      if (!pid) return Date.now() - statSync(this.file).mtimeMs < 5000 ? -1 : 0;
      process.kill(pid, 0);
      return pid;
    } catch (err) {
      // EPERM: the process is there, but it is not ours to signal.
      return (err as NodeJS.ErrnoException).code === "EPERM" ? pid : 0;
    }
  }

  /** Take the lock, waiting up to timeout seconds. False if we timed out. */
  async acquire(timeout: number): Promise<boolean> {
    const deadline = Date.now() + timeout * 1000;
    while (Date.now() < deadline) {
      try {
        writeFileSync(this.file, `${process.pid}\n`, { flag: "wx" });
        this.held = true;
        return true;
      } catch {
        if (!this.holder()) {
          // Stale: the process that made it is gone. Take it over.
          try {
            unlinkSync(this.file);
          } catch {
            // Someone else took it over first.
          }
          continue;
        }
        await Bun.sleep(200);
      }
    }
    return false;
  }

  release(): void {
    if (!this.held) return;
    this.held = false;
    try {
      unlinkSync(this.file);
    } catch {
      // Already gone.
    }
  }
}

/**
 * Make the home volume ready for a box, and say what that cost.
 *
 * The skills are mounted once, at ~/.agents/skills, and the other places
 * the harnesses read are links to it. A box that had skills of its own in
 * one of those places keeps them, under a name nothing reads: the mount
 * used to hide them, and now the link takes the place.
 */
function prepareBoxHome(image: string): void {
  const moved = prepareHome(
    image,
    [...skillHomeDirs(), ...browserAuthHomeDirs()],
    skillHomeLinks(),
  );
  if (moved.length === 0) return;
  warn(
    `A box had skills of its own in ${moved.join(", ")}, where the host's skills go now.\n` +
      "    They are still in the home volume, under those names with .box-local on the end.",
  );
}

/**
 * The note the box leaves for the agents in it.
 *
 * It says what survives and what does not, because the answer is not
 * what a container is expected to do: the box is thrown away and made
 * again, and the things an agent put in /tmp go with it.
 *
 * The skills get a paragraph of their own only when the box has the
 * host's: with ORCA_BOX_SKILLS=0 its skills are its own, and saying
 * otherwise would send an agent looking in the wrong place.
 */
export function boxNote(): string {
  const skills = !skillsShared()
    ? ""
    : skillsWritable()
      ? `
The skills in ~/.agents/skills are the host's, ~/.agents/skills mounted
here. ~/.claude/skills, ~/.codex/skills and ~/.pi/agent/skills are links
to it, so every agent reads the same skills. A skill you install here is
in the user's home folder on the host, and a skill installed on the host
shows up here without a restart.
`
      : `
The skills in ~/.agents/skills are the host's, ~/.agents/skills mounted
here read-only. ~/.claude/skills, ~/.codex/skills and ~/.pi/agent/skills
are links to it, so every agent reads the same skills. Install a skill
here and it is gone when this box goes. A skill installed on the host
shows up here without a restart.
`;
  // The signed-in states, for the agents asked to look at a site the user
  // is signed in to. Only when the box has the folder: saying otherwise
  // would send an agent looking for cookies that are not there.
  const auth = !browserAuthWanted()
    ? ""
    : `
The host exported the cookies of the sites it is signed in to, as
Playwright storageState files in ~/.config/orca-box/browser-auth
(${browserAuthStates()} there now, mounted read-only). box-browser uses
them: \`box-browser list\`, \`box-browser open <site> <url>\`,
\`box-browser run <site> <script.cjs>\`, and \`box-browser jar <site>\`
for a cookie jar curl can read. A state the host exports again shows up
here without a restart. Whoever can read that folder is signed in as the
user on those sites, so nothing else belongs in it.
`;
  return `# This box

Made by orca-box ${VERSION}.

The home folder (/home/node) is a volume. It is shared by every box, and
it survives: the box is thrown away, and the next one finds everything
still there. The worktree is mounted too, and it survives as well.

Everything else -- /tmp, /usr/local, and the rest of the container's own
filesystem -- belongs to this box alone, and goes when the box goes. A
box with nothing running in it is thrown away after a couple of minutes,
and the next launch makes a new one, with an empty /tmp.
${skills}${auth}
So put anything that has to survive in the home folder or in the
worktree. TMPDIR points at this box's own scratch folder in the home
folder, which survives too.

Unless nested containers are off (ORCA_BOX_NESTED=0, or a Docker
host), podman, docker and docker-compose run containers inside the box (DOCKER_HOST points at its
socket). Their images are kept in
~/.local/share/orca-box-containers/<box>, so they survive the box too.

The browser is at /usr/local/bin/chromium. The Playwright browsers are
in $HOME/.cache/ms-playwright, which is in the home folder: the ones the
image brought along are linked in there, and a browser an agent installs
there survives the box.
`;
}

/** The script that runs inside the box as its PID 1. */
export function watchdogScript(): string {
  return `
trap "exit 0" TERM INT
# The scratch folder, in the home folder: it survives the box.
mkdir -p "$TMPDIR" 2>/dev/null || true
# The Playwright browsers: the agents look for them in the home folder,
# which is a volume. The ones the image brought along are linked in
# there, and a browser an agent installs there survives the box.
mkdir -p "$HOME/.cache/ms-playwright" 2>/dev/null || true
for dir in /opt/ms-playwright/*/; do
  [ -d "$dir" ] || continue
  name="\${dir%/}"; name="\${name##*/}"
  [ -e "$HOME/.cache/ms-playwright/$name" ] || ln -s "$dir" "$HOME/.cache/ms-playwright/$name" 2>/dev/null || true
done
# Nested containers: this box's own Podman, with its images in a folder
# of the box's own in the home folder, and a Docker-compatible socket.
if [ -n "$ORCA_BOX_CONTAINERS" ] && command -v podman >/dev/null; then
  mkdir -p -m 700 "$XDG_RUNTIME_DIR" && mkdir -p "$XDG_RUNTIME_DIR/podman" "$ORCA_BOX_CONTAINERS"
  # Rootless Podman takes its storage from rootless_storage_path, not
  # graphroot, in a file that isn't the user's own.
  printf '[storage]\ndriver = "overlay"\nrootless_storage_path = "%s"\nrunroot = "%s/containers"\n' \
    "$ORCA_BOX_CONTAINERS" "$XDG_RUNTIME_DIR" > "$CONTAINERS_STORAGE_CONF"
  podman system service --time=0 "$DOCKER_HOST" >/dev/null 2>&1 &
fi
# A note for the agents, in the home folder, where it survives.
cat > "$HOME/.orca-box.md" <<'ORCA_BOX_NOTE'
${boxNote()}ORCA_BOX_NOTE
# Launches on their way in leave a file in launches/ before they look for
# closing (see LAUNCH_CLAIM in box.ts), and count as something running.
launches=${LAUNCH_DIR}/launches; closing=${LAUNCH_DIR}/closing
mkdir -p "$launches" 2>/dev/null; rm -f "$closing"
busy() {
  # A launch that hasn't arrived within a minute never will.
  find "$launches" -mindepth 1 -mmin +1 -delete 2>/dev/null
  compgen -G "$launches/*" >/dev/null && return 0
  # Nothing runs but this script, and Podman's own service, pause
  # process and network helpers (pasta and aardvark-dns; slirp4netns in
  # images made before Podman 5). A container started in the box (its
  # conmon) counts -- unless the container is gone: Podman 4.3 leaves the
  # conmons of exec sessions behind when a container is removed while
  # they run (testcontainers does that), and those orphans are ended.
  for p in /proc/[0-9]*; do
    [ "\${p#/proc/}" = 1 ] && continue
    comm=""; read -r comm < "$p/comm" 2>/dev/null
    if [ "$comm" = conmon ] && [ -n "$ORCA_BOX_CONTAINERS" ]; then
      cid=""; mapfile -d '' -t args < "$p/cmdline" 2>/dev/null
      for ((i = 0; i + 1 < \${#args[@]}; i++)); do
        [ "\${args[i]}" = -c ] && { cid=\${args[i+1]}; break; }
      done
      if [ -n "$cid" ] && [ ! -d "$ORCA_BOX_CONTAINERS/overlay-containers/$cid" ]; then
        kill "\${p#/proc/}" 2>/dev/null; continue
      fi
    fi
    case "$comm" in podman|"podman pause"|catatonit|slirp4netns|pasta|pasta.avx2|aardvark-dns|"") ;; *) return 0 ;; esac
  done
  return 1
}
step=15; limit=$(( (IDLE_SECONDS + step - 1) / step )); idle=0
while :; do
  sleep "$step" & wait $!
  if busy; then idle=0; else idle=$((idle + 1)); fi
  if [ "$idle" -ge "$limit" ]; then
    # Say the box is closing, then look once more: a launch that came in
    # meanwhile is seen now, or it sees closing and makes a new box.
    : > "$closing"
    busy || exit 0
    rm -f "$closing"; idle=0
  fi
done`;
}

/**
 * Run an agent in the workspace's box.
 *
 * The box is created on first launch, reused by every later agent in the
 * same worktree, and deletes itself after ORCA_BOX_IDLE_SECONDS with
 * nothing running in it.
 */
export async function runAgent(args: string[]): Promise<void> {
  const gitMode = setting("ORCA_BOX_GIT") as GitMode;
  if (gitMode !== "ro" && gitMode !== "rw") {
    // The bash version prints this without the "error:" prefix.
    process.stderr.write("orca-box: ORCA_BOX_GIT must be ro or rw\n");
    process.exit(2);
  }
  const memory = process.env.ORCA_BOX_MEMORY ?? "8g";
  const idleSeconds = Number(setting("ORCA_BOX_IDLE_SECONDS"));

  if (args.length === 0) {
    // The bash version prints this without the "error:" prefix.
    process.stderr.write("usage: orca-box <agent> [args...]\n");
    process.exit(2);
  }

  initEngine();
  const { image, box, argv: launchArgv } = resolveLaunch(args);
  const target = resolveTarget();

  // Orca's chat and bots start the agent with files of Orca's own on its
  // command line and in its environment, which the box cannot see. Those
  // are mounted, and the variables that name them passed on; see chat.ts.
  // The host's skills are not in the list: they are in the box under its
  // home folder, not at the paths they have on the host, so a skill folder
  // a launch names is mounted where it belongs.
  const chat = chatLaunch(launchArgv, [target.worktree]);
  const argv = chat.argv;

  if (chat.resuming) {
    warn(
      "Orca is resuming a chat, and its session file is on the host: the box is not\n" +
        "    given it, so pi in the box cannot open it. pi keeps its own sessions in the\n" +
        "    box's home, so a chat's transcript is not on the host to resume from.",
    );
  }

  // Orca runs the agent command in two ways: in a terminal tab
  // (interactive), and in the background for model lists, chat and commit
  // messages, where it talks to the agent as JSON over plain pipes. Only
  // ask for a terminal when we have one, or that JSON gets mangled.
  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  const io = interactive
    ? ["-it", "-e", `TERM=${process.env.TERM ?? "xterm-256color"}`, "-e", `COLORTERM=${process.env.COLORTERM ?? "truecolor"}`]
    : ["-i"];

  // ORCA_BOX_MEMORY= (empty) drops the limits, for hosts without cgroup
  // delegation (some rootless Docker setups refuse them).
  const limits =
    memory === "" ? [] : ["--pids-limit", "4096", "--memory", memory];

  // The shared memory of the box: the browser needs more than the 64MB
  // the engines give by default. ORCA_BOX_SHM_SIZE= (empty) leaves it at
  // the default.
  const shm = setting("ORCA_BOX_SHM_SIZE");
  const shmArgs = shm ? [`--shm-size=${shm}`] : [];

  // Remove boxes whose worktree no longer exists (deleted workspaces).
  // Only the labelled ones: the bash version uses the label filter here.
  for (const id of runCaptured(engineBinary(), [
    "ps",
    "-aq",
    "--filter",
    "label=orca.worktree",
  ])
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)) {
    const path = worktreeOf(id);
    if (path && !existsSync(path)) removeBox(id);
  }

  if (target.worktree && !isShareableOnMac(target.worktree)) {
    warn(
      `${target.worktree} is in a folder Docker Desktop doesn't share with its virtual\n` +
        "    machine, so the box can't mount it. Move the worktree into your home\n" +
        "    folder, /Volumes or /tmp, or share the folder in Docker Desktop's\n" +
        "    settings (File → Settings → Resources → File sharing).",
    );
  }
  const skills = skillMounts();
  const gh = ghMounts();
  // The signed-in browser states, if the user asked for them. Read-only,
  // and a label on the box, so a later launch can tell that the running
  // box was made without them (or with them, when they are no longer
  // wanted).
  const auth = browserAuthMounts();
  const wantAuth = browserAuthWanted() ? "1" : "0";
  // Said only when the states were asked for: with the default, an empty
  // folder is how it is until something is exported, and saying so on
  // every launch would be noise.
  if (
    wantAuth === "1" &&
    browserAuthExplicit() &&
    auth.mounts.length > 0 &&
    browserAuthStates() === 0
  ) {
    warn(
      `ORCA_BOX_BROWSER_AUTH is on, but ${BROWSER_AUTH_DIR} has no states in it yet.\n` +
        "    Export one from a browser you are signed in to, on the host:\n" +
        "    node scripts/browser-auth-export.mjs --cdp http://127.0.0.1:9222 --domain <site>",
    );
  }
  // Whether this box should have the GitHub credentials. It is a label on
  // the box, so a later launch can tell that the running box was made
  // without them (or with them, when they are no longer wanted).
  const wantGh = setting("ORCA_BOX_GH_AUTH") === "0" ? "0" : "1";

  // The host's gh is set up, but gave no token: say so, rather than let
  // the agent find an unauthenticated gh and wonder why. Said only when
  // the credentials were asked for: with the default, a host whose gh
  // settings are there but whose token is not is not told on every
  // launch. (Someone who signs in inside a box has no gh settings on the
  // host at all, and is never told this.)
  if (wantGh === "1" && !gh.token && gh.mounts.length > 0 && ghAuthExplicit()) {
    warn(
      "`gh auth token` gave no token on this host, so this box gets no gh token.\n" +
        "    Run gh auth login on the host, or sign in inside a box with orca-box login.",
    );
  }

  // Containers inside the box, if they are wanted (a label, like orca.gh).
  const nested = nestedWanted(image);
  const wantNested = nested ? "1" : "0";

  // Options every box gets: the agent's user, no capabilities, and the
  // shared home volume.
  const common = [
    ...userArgs(),
    "--cap-drop=all",
    ...(nested ? [] : securityArgs()),
    ...limits,
    ...shmArgs,
    "-v",
    `${setting("ORCA_BOX_HOME_VOLUME")}:/home/node`,
    "-e",
    "HOME=/home/node",
    // Which orca-box is running the agent, for the agent and for
    // anyone who looks at the box.
    "-e",
    `ORCA_BOX_VERSION=${VERSION}`,
    // The host's signed-in browser states, when they are wanted.
    ...auth.mounts,
    ...auth.env,
  ];

  // The name of the box, and the scratch folder it gets. The scratch
  // folder is in the home volume, so it survives the box being thrown
  // away and made again -- unlike /tmp, which belongs to the box alone.
  //
  // Each harness has an image of its own, so each has a box of its own:
  // a box runs one image, and a box made with one image is not the box
  // for another.
  const workspace = target.worktree ? boxName(target.worktree) : "scratch";
  const name = `${workspace}-${box}`;
  const tmpDir = `/home/node/.tmp/${name}`;
  if (nested) common.push(...nestedArgs(name));

  if (!target.worktree) {
    prepareBoxHome(image);
    const proc = spawnEngine(
      [
        "run",
        "--rm",
        ...io,
        "--label",
        "orca.scratch=1",
        "--label",
        `orca.gh=${wantGh}`,
        ...common,
        "-w",
        "/home/node",
        "-e",
        `TMPDIR=${tmpDir}`,
        ...skills,
        ...gh.mounts,
        ...gh.env,
        ...chat.mounts,
        ...chat.env,
        image,
        ...argv,
      ],
      { stdout: "inherit", stderr: "inherit", stdin: "inherit" },
      { ...gh.vars, ...chat.vars },
    );
    process.exit(await proc.exited);
  }

  const createBox = async (): Promise<void> => {
    const mounts = [
      "-v",
      `${target.worktree}:${containerPath(target.worktree)}${mountOpt("rw")}`,
    ];
    const git = gitMounts(target, gitMode);
    mounts.push(...git.mounts);
    prepareBoxHome(image);
    const proc = spawnEngine(
      [
        "run",
        "-d",
        "--rm",
        "--name",
        name,
        "--label",
        `orca.worktree=${target.worktree}`,
        "--label",
        "orca.box=2",
        "--label",
        `orca.git=${gitMode}`,
        "--label",
        `orca.version=${VERSION}`,
        "--label",
        `orca.gh=${wantGh}`,
        "--label",
        `orca.auth=${wantAuth}`,
        "--label",
        `orca.nested=${wantNested}`,
        // Whether the box has Orca's chat folders in it, and which ones:
        // a chat cannot run in a box that was made without them.
        "--label",
        `orca.chat=${chat.wanted ? "1" : "0"}`,
        "--label",
        `orca.chat.mounts=${chat.targets.join("|")}`,
        ...common,
        ...skills,
        ...gh.mounts,
        ...gh.env,
        ...chat.mounts,
        ...mounts,
        "-w",
        containerPath(target.worktree),
        "-e",
        "PLAYWRIGHT_BROWSERS_PATH=/home/node/.cache/ms-playwright",
        "-e",
        `IDLE_SECONDS=${idleSeconds}`,
        "-e",
        `TMPDIR=${tmpDir}`,
        "-e",
        `ORCA_BOX_VERSION=${VERSION}`,
        ...git.env,
        image,
        "bash",
        "-c",
        watchdogScript(),
      ],
      { stdout: "ignore", stderr: "inherit", stdin: "ignore" },
      gh.vars,
    );
    if ((await proc.exited) !== 0) {
      die("orca-box: could not create the box");
    }
  };

  const lockDir = BoxLock.prepare();
  const lock = new BoxLock(lockDir, name);
  const lockTimeout = Number(process.env.ORCA_BOX_LOCK_TIMEOUT ?? 60);

  // This launch's token, for the box's watchdog (see LAUNCH_CLAIM).
  const token = `${process.pid}-${randomBytes(4).toString("hex")}`;

  let state = boxState(name);

  // A chat cannot run in a box that was made without what its launch
  // names: pi is started with an extension that would not be there, and
  // it exits when it is not. A box cannot be given mounts once it is
  // running, so such a box is replaced, which stops whatever else is
  // running in it.
  const chatMissing = (): boolean => {
    if (!chat.wanted) return false;
    if (boxLabel(name, "orca.chat") !== "1") return true;
    const have = boxLabel(name, "orca.chat.mounts").split("|");
    return chat.targets.some((target) => !have.includes(target));
  };

  if (!canReuseBox(name, state, token) || chatMissing()) {
    const got = await lock.acquire(lockTimeout);
    if (got) {
      try {
        // Another launch may have replaced the box while we waited.
        state = boxState(name);
        if (!canReuseBox(name, state, token) || chatMissing()) {
          if (state) {
            if (state.startsWith("true 2 ")) {
              warn(
                chatMissing()
                  ? "This workspace's box does not have what this chat needs. Creating a new one,\n    which stops agents running in the old one."
                  : "Podman's runtime stopped this workspace's box. Creating a new one.",
              );
            }
            removeBox(name);
          }
          await createBox();
          state = "";
        }
      } finally {
        lock.release();
      }
    } else {
      // The other launch may have finished while we waited.
      state = boxState(name);
      if (!canReuseBox(name, state, token) || chatMissing()) {
        die(
          `orca-box: timed out after ${lockTimeout}s waiting for another launch in this workspace.\n` +
            `orca-box: process ${lock.holder()} holds the lock (${lock.file})`,
        );
      }
    }
  }

  if (state && state !== `true 2 ${gitMode}`) {
    // Agents may be running in it; don't pull the box out from under them.
    process.stderr.write(
      `orca-box: this workspace's box was started with ORCA_BOX_GIT=${state.slice(state.lastIndexOf(" ") + 1)}.\n`,
    );
    process.stderr.write(
      `orca-box: the new setting (${gitMode}) applies once the box goes idle, or run orca-box archive here.\n`,
    );
  }

  // The GitHub credentials and nested containers are decided when the box
  // is made. A box that was made without them (or with them) keeps that
  // for as long as it runs.
  for (const [label, want, what] of [
    ["orca.gh", wantGh, "your gh credentials"],
    ["orca.auth", wantAuth, "your signed-in browser states"],
    ["orca.nested", wantNested, "nested containers"],
  ] as const) {
    const have = boxLabel(name, label);
    if (!have || have === want) continue;
    process.stderr.write(
      `orca-box: this workspace's box was started ${want === "1" ? "without" : "with"} ${what}.\n`,
    );
    process.stderr.write(
      "orca-box: the new setting applies once the box goes idle, or run orca-box archive here.\n",
    );
  }

  // The box was made by another version of orca-box, so it is running
  // the image that one built. Say so, rather than let the agent find an
  // older browser and wonder.
  const madeBy = boxLabel(name, "orca.version");
  if (madeBy && madeBy !== VERSION) {
    process.stderr.write(
      `orca-box: this workspace's box was made by orca-box ${madeBy}; this one is ${VERSION}.\n`,
    );
    process.stderr.write(
      "orca-box: the box keeps running that image until it goes idle, or run orca-box archive here.\n",
    );
  }

  const proc = spawnEngine(
    [
      "exec",
      ...io,
      "-w",
      containerPath(target.here),
      // The scratch folder of this box, in the home volume: it survives
      // the box being thrown away and made again.
      "-e",
      `TMPDIR=${tmpDir}`,
      // A browser the home folder has, for the images that have none.
      ...homeBrowserEnv(name, image),
      // What Orca's chat launch names in the environment.
      ...chat.env,
      name,
      ...agentExecArgs(token, argv),
    ],
    { stdout: "inherit", stderr: "inherit", stdin: "inherit" },
    chat.vars,
  );
  process.exit(await proc.exited);
}

/**
 * The browser in the shared home folder, if there is one.
 *
 * The image has a browser of its own, and that is the one the tools
 * use: there is one browser in a box, and it is the image's. A browser
 * in the home folder -- the shared volume -- is used only by the images
 * that have none (ORCA_BOX_BROWSER=0), and then the agent is told where
 * it is, so it does not have to go looking for it, and the browser tools
 * find it without a path of their own.
 *
 * The wrapper sets the library path itself, so nothing else is passed
 * to the agent: the libraries it needs are only its own.
 */
function homeBrowserEnv(name: string, image: string): string[] {
  const env: string[] = [];
  // The image's browser wins, and it is the one the browser variables
  // already point at. Only an image that says it has no browser gets
  // the home folder's one.
  if (imageLabel(image, "orca.browser") !== "0") return env;
  let found = "";
  try {
    found = runCaptured(engineBinary(), [
      "exec",
      name,
      "sh",
      "-c",
      "test -x /home/node/.local/bin/chromium && echo yes",
    ]).trim();
  } catch {
    return env;
  }
  if (found !== "yes") return env;
  for (const key of ["IMPECCABLE_BROWSER", "CHROME_PATH", "PUPPETEER_EXECUTABLE_PATH"]) {
    env.push("-e", `${key}=/home/node/.local/bin/chromium`);
  }
  return env;
}

/** Remove the boxes, now or all of them. */
export function archive(all: boolean): void {
  const remove = (id: string): void => {
    plain(`removing ${nameOf(id)}`);
    removeBox(id);
  };

  if (all) {
    for (const id of boxIds()) remove(id);
    return;
  }

  const top = Bun.spawnSync([gitBinary(), "rev-parse", "--show-toplevel"], {
    stdout: "pipe",
    stderr: "ignore",
    stdin: "ignore",
  });
  const worktree =
    top.exitCode === 0 ? new TextDecoder().decode(top.stdout).trim() : process.cwd();

  for (const id of boxIds()) {
    const path = worktreeOf(id);
    if (!path || path === worktree || !existsSync(path)) {
      remove(id);
    }
  }
}

/** Open a shell in the box, to sign in to the agents. */
export async function login(args: string[]): Promise<void> {
  const { image, argv } = resolveLaunch(args);
  if (args.length === 0) {
    // The base image has no agent in it, so a shell there cannot sign
    // in to one: say how.
    plain("Sign in with: orca-box login claude | orca-box login codex login | orca-box login pi");
    plain("This shell is the base image, which has no agent in it.");
  }
  prepareHome(image);
  const gh = ghMounts();
  const shm = setting("ORCA_BOX_SHM_SIZE");
  const common = [
    engineBinary(),
    "run",
    "--rm",
    ...userArgs(),
    "--cap-drop=all",
    ...securityArgs(),
    ...(shm ? [`--shm-size=${shm}`] : []),
    "-v",
    `${setting("ORCA_BOX_HOME_VOLUME")}:/home/node`,
    "-e",
    "HOME=/home/node",
    "-w",
    "/home/node",
    "-e",
    `TERM=${process.env.TERM ?? "xterm-256color"}`,
    ...gh.mounts,
    ...gh.env,
  ];

  // The host network lets a browser login call back to localhost (Codex
  // listens on port 1455). Some engines don't have it -- Docker Desktop
  // on macOS only with its host-networking option turned on -- so the
  // login box falls back to the ordinary network.
  let code = await runLogin(image, common, ["--network=host"], argv, gh.vars);
  if (code === null) {
    plain("This engine doesn't have the host network; logging in without it.");
    plain("    A browser login that calls back to localhost may not finish.");
    code = await runLogin(image, common, [], argv, gh.vars);
  }
  process.exit(code ?? 0);
}

/**
 * Run the login container.
 *
 * Returns the container's exit status, or null when the engine refused
 * the container itself (a flag it doesn't know), so the caller can try
 * again without the host network.
 */
async function runLogin(
  image: string,
  common: string[],
  extra: string[],
  args: string[],
  vars: Record<string, string> = {},
): Promise<number | null> {
  const proc = Bun.spawn(
    [
      ...common,
      ...extra,
      "-it",
      image,
      ...(args.length ? args : ["bash"]),
    ],
    {
      stdout: "inherit",
      stderr: "inherit",
      stdin: "inherit",
      // The values the engine passes on to the container.
      env: { ...process.env, ...vars },
    },
  );
  const code = await proc.exited;
  // 125 is what the Docker CLI returns when it refuses a flag.
  if (code === 125) return null;
  return code;
}
