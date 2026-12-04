/**
 * Orca's structured chat and its bots.
 *
 * For its native chat and its bots Orca starts the agent itself and talks
 * to it as JSON over pipes. With the agent command set to orca-box, that
 * is `orca-box pi --mode rpc …`, and Orca hands pi files of its own: an
 * extension that answers its idle probe, a bot's tools, the chat's
 * standing instructions, a skill folder, and the session to resume. Some
 * of it is named on pi's command line and some in the environment.
 *
 * The box sees none of it: it has the worktree, the host's skills and a
 * home volume of its own, and nothing else of the host's. pi exits when
 * an --extension file is not there, so without this a chat never starts.
 *
 * So a chat launch mounts what Orca's launch refers to, at the path it has
 * on the host, and passes on the variables that name those files. Only
 * that is shared: not Orca's settings, its journal, its accounts or its
 * credentials, which live in the same folder.
 *
 * Two things this does not do, because they would change what the box is:
 *
 *   - pi's own folder (PI_CODING_AGENT_DIR) stays the box's. Orca reads
 *     back the session file pi reports, so a chat's transcript is not on
 *     the host and a chat cannot be resumed from one.
 *   - a bot's HTTP tools are Orca's loopback relay, which the box's own
 *     network cannot reach.
 */

import { existsSync, mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { mountOpt } from "./engine.ts";
import { containerPath } from "./hostpath.ts";
import { userDataDirs } from "./orcadata.ts";

/**
 * The flags of pi's command line whose value is a file or folder of the
 * host's that the box does not already see.
 *
 * A session to resume (--session, --fork) is not here: pi keeps the box's
 * own ~/.pi/agent, so a chat's transcript is not on the host to begin with,
 * and sharing one file per chat would mean remaking the box for each of
 * them.
 */
const PATH_FLAGS: Record<string, "ro" | "rw"> = {
  "--extension": "ro",
  "--append-system-prompt": "ro",
  "--skill": "ro",
};

/**
 * The flags that name a session of the host's to resume or fork.
 *
 * They are not shared, and a launch that has one is said so.
 */
const RESUME_FLAGS = ["--session", "--fork"];

/**
 * The variables Orca sets that name a file or folder of the host's, or
 * carry what a bot's tools are.
 *
 * The values are passed by name, not by value: a bot's tools may hold
 * credentials, and a command line can be read by every process on the
 * machine.
 */
const CHAT_ENV = [
  "ORCA_PI_BACKGROUND_WORK_DIR",
  "ORCA_CHAT_SCRATCH_DIR",
  "ORCA_PI_BOT_TOOLS",
] as const;

/** The variables whose value is a path, and so has to be translated for the box. */
const CHAT_PATH_ENV = new Set<string>(["ORCA_PI_BACKGROUND_WORK_DIR", "ORCA_CHAT_SCRATCH_DIR"]);

/**
 * The folders of Orca's user data a chat launch shares, and how.
 *
 * They are mounted whole, and made when they are not there yet, because
 * a box is made once and then reused: a chat that starts later writes its
 * own files into them, and those have to be in the box as well.
 *
 *   pi-native-chat    the bridge extension, and the probes Orca writes
 *                     into it for pi to answer -- both sides write
 *   chat-scratch      a chat's own scratch folder, which pi writes in
 *   acp-instructions  the standing instructions pi is told to read
 */
const ORCA_CHAT_DIRS: { name: string; mode: "ro" | "rw" }[] = [
  { name: "pi-native-chat", mode: "rw" },
  { name: "chat-scratch", mode: "rw" },
  { name: "acp-instructions", mode: "ro" },
];

export interface ChatLaunch {
  /** Is this one of Orca's chat or bot launches? */
  wanted: boolean;
  /** The engine's arguments that mount what the launch refers to. */
  mounts: string[];
  /** Where those mounts are in the box, in the order they are mounted. */
  targets: string[];
  /** The engine's arguments that pass the launch's variables on. */
  env: string[];
  /** The values of those variables, for the environment the engine is started with. */
  vars: Record<string, string>;
  /** The agent's arguments, with the host's paths written the way the box sees them. */
  argv: string[];
  /** Does the launch ask for a session of the host's, which the box is not given? */
  resuming: boolean;
}

/** An ordinary launch: nothing mounted, nothing passed on, arguments untouched. */
const NONE: ChatLaunch = {
  wanted: false,
  mounts: [],
  targets: [],
  env: [],
  vars: {},
  argv: [],
  resuming: false,
};

/**
 * What a launch needs because Orca started it for a chat or a bot.
 *
 * `args` is the agent's command line as it will be run in the box, and
 * `covered` the host folders the box already sees: something in one of
 * them needs no mount of its own.
 */
export function chatLaunch(args: string[], covered: string[] = []): ChatLaunch {
  const paths = pathArgs(args);
  const vars: Record<string, string> = {};
  for (const key of CHAT_ENV) {
    const value = process.env[key];
    if (value !== undefined && value !== "") vars[key] = value;
  }

  // Orca's own user data folder, when the launch names something in it.
  const data = orcaDataDir([...paths.map((entry) => entry.path), ...Object.values(vars)]);

  // Only a launch of Orca's own is a chat launch. Someone running pi in
  // a terminal with an extension of their own gets the box as it was:
  // no folder of Orca's is mounted for it, and no running box is replaced
  // to make room for one.
  const wanted =
    Object.keys(vars).length > 0 ||
    (data !== "" && paths.some((entry) => inside(entry.path, data)));
  if (!wanted) return { ...NONE, argv: [...args] };

  const argv = args.map((arg, index) => {
    const value = paths.find((entry) => entry.index === index);
    if (!value) return arg;
    // The value of `--flag=VALUE` keeps its flag; a separate argument is
    // only the path.
    const eq = arg.indexOf("=");
    return eq > 0 ? `${arg.slice(0, eq + 1)}${containerPath(value.path)}` : containerPath(value.path);
  });

  const mounts: string[] = [];
  const targets: string[] = [];
  const mounted: string[] = [];
  const mount = (src: string, mode: "ro" | "rw"): void => {
    if (mounted.includes(src)) return;
    mounted.push(src);
    targets.push(containerPath(src));
    mounts.push("-v", `${src}:${containerPath(src)}${mountOpt(mode)}`);
  };

  // Orca's own folders first: whatever the launch names inside them is
  // already covered, and a later launch names files that are not there yet.
  if (data) {
    for (const dir of ORCA_CHAT_DIRS) {
      const src = join(data, dir.name);
      try {
        mkdirSync(src, { recursive: true });
      } catch {
        continue; // Orca's folder is not ours to make; the launch's own paths may still be.
      }
      mount(src, dir.mode);
    }
  }

  for (const entry of paths) {
    if (!isAbsolute(entry.path) || !existsSync(entry.path)) continue;
    if (covered.some((folder) => inside(entry.path, folder))) continue;
    if (mounted.some((folder) => inside(entry.path, folder))) continue;
    mount(entry.path, entry.mode);
  }

  const env: string[] = [];
  const passed: Record<string, string> = {};
  for (const [key, value] of Object.entries(vars)) {
    env.push("-e", key);
    passed[key] = CHAT_PATH_ENV.has(key) ? containerPath(value) : value;
  }

  return { wanted: true, mounts, targets, env, vars: passed, argv, resuming: resuming(args) };
}

/**
 * The arguments that are a host path, with the index they are at.
 *
 * Both spellings: `--extension FILE` and `--extension=FILE`.
 */
function pathArgs(args: string[]): { index: number; path: string; mode: "ro" | "rw" }[] {
  const found: { index: number; path: string; mode: "ro" | "rw" }[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    const eq = arg.indexOf("=");
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const mode = PATH_FLAGS[flag];
    if (!mode) continue;
    if (eq > 0) {
      found.push({ index: i, path: arg.slice(eq + 1), mode });
      continue;
    }
    const value = args[i + 1];
    if (value === undefined || value.startsWith("-")) continue;
    found.push({ index: i + 1, path: value, mode });
    i++;
  }
  return found;
}

/** Does the launch ask for a session of the host's? */
function resuming(args: string[]): boolean {
  return args.some((arg) => RESUME_FLAGS.some((flag) => arg === flag || arg.startsWith(`${flag}=`)));
}

/**
 * The Orca user data folder this launch is using, if it is one of them.
 *
 * Orca may be told to keep its data somewhere else, and an older build
 * may still write where it used to, so the paths the launch names decide
 * which one it is; with none of them inside one, the first that exists is
 * the one a chat would be using.
 */
function orcaDataDir(paths: string[]): string {
  const dirs = userDataDirs();
  for (const dir of dirs) {
    if (paths.some((path) => inside(path, dir))) return dir;
  }
  return dirs.find((dir) => existsSync(dir)) ?? "";
}

/** Is this path the folder itself, or something in it? */
function inside(path: string, folder: string): boolean {
  const normalized = path.split("\\").join("/").replace(/\/+$/, "");
  const root = folder.split("\\").join("/").replace(/\/+$/, "");
  return normalized === root || normalized.startsWith(`${root}/`);
}
