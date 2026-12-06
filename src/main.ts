/**
 * orca-box — the command line.
 *
 * One command with subcommands (orca-box setup, orca-box archive, ...);
 * anything that isn't a subcommand is an agent to run in the box.
 */

import { join } from "node:path";
import { CONFIG_FILE_DIR, loadConfig } from "./lib/config.ts";
import { catalogTag, catalogCommit, listHarnesses } from "./lib/harnesses.ts";
import { initEngine } from "./lib/engine.ts";
import { archive, login, runAgent } from "./lib/box.ts";
import { configure } from "./lib/orca.ts";
import { installOrcaApp, removeApp } from "./lib/app.ts";
import { isInstalled, paths } from "./lib/paths.ts";
import { resolveCommand, type CommandName } from "./lib/command.ts";
import {
  orcaCommandPrefix,
  setup,
  uninstall,
  type SetupOptions,
} from "./lib/setup.ts";
import { updateInBackground, update, type UpdateOptions } from "./lib/update.ts";
import { VERSION } from "./lib/version.ts";
import { die, plain, say, setQuiet } from "./lib/output.ts";

const USAGE: Partial<Record<CommandName, string>> = {
  help: `orca-box — run a coding agent inside a container dedicated to the current
Orca worktree, using Podman or Docker (whichever orca-box setup found). Each
agent has an image of its own, made from a shared base image, and the
container is created on first launch, reused by later launches of that agent
in the same worktree, and deletes itself after ORCA_BOX_IDLE_SECONDS
(default 120) with nothing running in it.

  orca-box <agent> [args...]   run an agent (claude, codex, pi, bash, ...)
  orca-box harnesses            list Orca harnesses and their image support
  orca-box setup               install or update orca-box and set up Orca
  orca-box update              update orca-box from its GitHub Releases
  orca-box archive             remove agent boxes now
  orca-box login               sign in to the agents once, for every box
  orca-box configure-orca      point Orca's agents at orca-box
  orca-box install-orca        install or update the Orca app
  orca-box <command> --help    more about a command

Use orca-box configure-orca to set the Command for harnesses with images,
or set a custom agent command such as orca-box claude.
Works both in Orca's terminal tabs and for the background jobs Orca runs
through the same command (model lists, chat, commit messages).

What the container can see:
  - this worktree, read-write, at the same path as on the host
  - the repo's shared .git directory, read-write: agents can stage and
    commit. Anything git could be made to execute on the host stays
    read-only (hooks, config, info/, refs/tags, other worktrees). With
    ORCA_BOX_GIT=ro (env, or ~/.config/orca-box/config) the whole .git is
    read-only and you commit from Orca.
  - a named volume used as $HOME (agent logins), shared by all boxes
  - your skills, from the one folder ~/.agents/skills, mounted in the box
    at ~/.agents/skills; ~/.claude/skills, ~/.codex/skills and
    ~/.pi/agent/skills are links to it, so every agent reads the same
    skills and each skill is found once. Read-write, so a skill an agent
    installs in a box is in your home folder (live both ways: nothing to
    restart). ORCA_BOX_SKILLS=ro makes it read-only, ORCA_BOX_SKILLS=0
    shares nothing. Note that with the default your host agents run the
    skills the box writes.
  - on Podman hosts, a rootless Podman of the box's own: podman, docker
    and docker-compose run containers inside the box (ORCA_BOX_NESTED=0
    to turn off).
  - the GitHub CLI (gh), with your gh credentials: your gh settings
    folder is mounted read-only, and the token \`gh auth token\` gives on
    the host is passed in the environment. Whoever runs in the box can
    read that token and use it from anywhere; ORCA_BOX_GH_AUTH=0 keeps
    your credentials out.
  - the cookies of the sites you are signed in to in a browser on the
    host: ~/.config/orca-box/browser-auth (Playwright storageState files, one
    per site, exported by scripts/browser-auth-export.mjs) is mounted
    read-only, and \`box-browser\` in the box opens the browser with
    them. The folder is empty until you export something, so a box is
    signed in to nothing until then. Whoever runs in the box is signed in
    as you on the sites you have exported; ORCA_BOX_BROWSER_AUTH=0 takes
    the folder away.
  - when Orca starts the agent itself for a chat or a bot, the files that
    launch names: its bridge extension and the probes it writes for pi to
    answer, the chat's scratch folder and instructions, a bot's tools
    extension, and any skill folder on the command line. Nothing else of
    Orca's is shared: not its settings, journal or accounts. A box cannot
    be given a mount once it is running, so a box that does not have what
    a chat's launch names is replaced, which stops agents running in it.
    A chat that resumes one of the host's sessions is not given it, and
    says so.
It cannot see the rest of your home directory, ~/.ssh, or other repos.
Run outside a repo (from ~, a ~/.dotdir or outside ~), it gets a throwaway
box with no host files at all; from another folder under ~, just that folder.

orca-box checks for an update at most once an hour, in the background
(ORCA_BOX_AUTO_UPDATE=0 to turn that off).
`,
  harnesses: `orca-box harnesses [--json] — show the bundled Orca catalog and image support.
The listing works offline. A built-in recipe builds on first use. To supply
an image, set the image field in harnesses.d/<id>.json in the orca-box
config folder. Run orca-box configure-orca to apply the mapping in Orca.
`,
  archive: `orca-box archive — remove agent boxes right away instead of waiting for
them to go idle.

  orca-box archive          remove the box for the current worktree, plus
                            any box whose worktree folder no longer exists
  orca-box archive --all    remove every orca-box container

Optional as Orca's Archive Script; boxes also remove themselves when idle.
Only touches containers made from the orca-agents image or carrying the
orca.worktree label, never your other containers.
`,
  login: `orca-box login — sign in to a harness once, for every box.

  orca-box login                open a shell in the shared base image
  orca-box login claude         start Claude Code, to sign in
  orca-box login codex login    sign in to Codex
  orca-box login pi             start pi, to sign in

Each agent runs in its own image, so the sign-in is done in that agent's
image. Logins are saved in the shared home volume that every orca-box
container mounts. This one-off container uses the host network so browser
logins that call back to localhost (e.g. Codex on port 1455) work; your
workspace boxes keep their own isolated network.
`,
  "configure-orca": `orca-box configure-orca — point Orca's harnesses with built-in recipes
or user-configured images at orca-box.

  orca-box configure-orca           set commands for harnesses with images
  orca-box configure-orca --yolo    also set those agents' permissions to
                                    "Yolo" (safe here: the box is the limit)
  orca-box configure-orca --unset   put back the commands these agents had
                                    before (only where they still point at
                                    orca-box)

This is the same setting as Settings → Agents → <agent> → Command. It talks
to the running Orca app over its private local socket, the way Orca's own
\`orca\` CLI does, so Orca applies and saves the change itself. Orca must be
running; nothing is written to Orca's files directly.
`,
  "install-orca": `orca-box install-orca — install or update the Orca app and add it
to your application menu.

  orca-box install-orca              download the latest release from
                                     github.com/stablyai/orca, verify it,
                                     install it and add the menu entry
  orca-box install-orca --from FILE  install an app file you downloaded
                                     yourself (e.g. from orca.dev)
  orca-box install-orca --remove     remove the installed app and menu entry
                                     (keeps Orca's settings)

On Linux the app is an AppImage: it goes to ~/AppImages/orca.AppImage
(Gear Lever's default folder; change with ORCA_APPIMAGE_DIR). The file stays
writable by you so Orca's built-in updater can keep updating it in place.

On macOS the app is a bundle: the disk image from the release is mounted and
Orca.app is copied to ~/Applications (change with ORCA_APP_DIR). The bundle
is the application-menu entry, so there is no separate menu file.

On Windows the app is an installer: orca-windows-setup.exe is downloaded,
checked and then run, and you finish the wizard it opens.

The download is checked against the SHA-256 digest GitHub publishes for the
file, or else the SHA-512 in the release's checksum file (what Orca's own
updater uses). With neither available it refuses, unless
ORCA_BOX_ALLOW_UNVERIFIED=1.
`,
  update: `orca-box update — update orca-box to the latest release from its GitHub
Releases page (ORCA_BOX_SOURCE_URL to use another copy).

  orca-box update             update orca-box, keeping your settings
  orca-box update --check     only say whether an update is available
  orca-box update --agents    also rebuild the shared base image, so the
                              agents get the newest Claude Code, Codex and pi
  orca-box update --orca      also update the Orca app
  orca-box update --restart   afterwards, remove running boxes so they use the
                              update right away (stops agents running in them);
                              otherwise they switch once they go idle
  --quiet                     print only when something changed

orca-box also runs \`orca-box update --quiet\` by itself, in the background,
at most once an hour (ORCA_BOX_AUTO_UPDATE=0 to turn that off). That never
restarts boxes or rebuilds the image.

The release's SHA256SUMS is checked first, so an up-to-date copy downloads
nothing else. A download must match it, and be a valid orca-box program,
before it's used; the new version's own installer then installs it.
`,
  setup: `orca-box setup — set up Orca with orca-box: the Orca app itself, plus one
container per Orca workspace for Claude Code, Codex and pi. Uses Podman if it
works, otherwise Docker.

  orca-box setup              install/update Orca, install orca-box, build the
                              agent image (and remove running boxes, so they
                              use it), point Orca's agents at orca-box
  orca-box setup --update     same, and rebuild the image with the latest
                              agent versions
  orca-box setup --uninstall  remove orca-box (program, image, containers) and
                              reset Orca's agent commands. Keeps the Orca app
                              and your logins; --purge removes both too

Options:
  --yolo              also set Claude/Codex/pi permissions in Orca to Yolo
                      (no prompts; the box is the boundary)

  --git=ro            take away the agents' ability to stage and commit
                      (they can by default: hooks, git config and other
                      worktrees stay read-only). Saved in
                      ~/.config/orca-box/config
  --gh-auth           give agents in the boxes your GitHub credentials, so
                      their gh commands are logged in as you. Read-only, and
                      anyone in a box can read the token. This is the
                      default; --no-gh-auth takes it away. Saved in
                      ~/.config/orca-box/config
  --no-gh-auth        don't give agents in the boxes your GitHub credentials.
                      Saved in ~/.config/orca-box/config
  --browser-auth      give agents in the boxes the cookies of the sites you
                      are signed in to in a browser on this machine, as
                      Playwright storageState files in
                      ~/.config/orca-box/browser-auth (see
                      scripts/browser-auth-export.mjs). Read-only, and anyone
                      in a box is signed in as you on those sites. This is the
                      default; --no-browser-auth takes it away. Saved in
                      ~/.config/orca-box/config
  --no-browser-auth   don't give agents in the boxes those cookies. Saved in
                      ~/.config/orca-box/config
  --no-nested         don't let agents run containers inside their boxes.
                      They can by default on Podman hosts, with a rootless
                      Podman of the box's own: the boxes keep
                      CAP_SETUID/CAP_SETGID and go without
                      no-new-privileges. --nested turns it back on.
                      Saved in ~/.config/orca-box/config
  --no-orca-app       don't download/update the Orca app or its menu entry
  --orca-from FILE    install Orca from an app file you downloaded yourself
  --no-launch         don't start Orca to apply its settings
  --no-orca           don't change Orca's settings
  --no-build          don't build the agent image
  --keep-boxes        after building the image, leave running boxes alone
                      (they switch to it once they go idle). Without it,
                      they are removed, which stops agents running in them

Orca goes to ~/AppImages/orca.AppImage (ORCA_APPIMAGE_DIR to change) with an
application-menu entry, or to ~/Applications/Orca.app (ORCA_APP_DIR) on
macOS. Orca must be running to change its settings; if it isn't, the
installer starts it (unless --no-launch).

Environment: PREFIX (default ~/.local, %LOCALAPPDATA%\\orca-box on Windows)
             — the command goes to $PREFIX/bin.
             ORCA_BOX_ENGINE=podman|docker to override auto-detection.
`,
};

/** Print a command's usage and exit. */
function usage(name: CommandName): never {
  plain(USAGE[name] ?? USAGE.help);
  process.exit(0);
}

/** Reject an option a command doesn't know. */
function unknown(arg: string): never {
  process.stderr.write(`unknown option: ${arg} (see --help)\n`);
  process.exit(2);
}

/** The setup's options. */
function parseSetupOptions(args: string[]): SetupOptions {
  const options: SetupOptions = {
    mode: "install",
    purge: false,
    yolo: false,
    gitMode: "",
    ghAuth: "",
    browserAuth: "",
    nested: "",
    installApp: true,
    appFrom: "",
    launch: true,
    changeOrca: true,
    build: true,
    keepBoxes: false,
    brief: false,
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    switch (arg) {
      case "--update":
        options.mode = "update";
        break;
      case "--uninstall":
        options.mode = "uninstall";
        break;
      case "--purge":
        options.purge = true;
        break;
      case "--yolo":
        options.yolo = true;
        break;
      case "--git=ro":
      case "--git=rw":
        options.gitMode = arg.slice("--git=".length);
        break;
      case "--gh-auth":
        options.ghAuth = "1";
        break;
      case "--no-gh-auth":
        options.ghAuth = "0";
        break;
      case "--browser-auth":
        options.browserAuth = "1";
        break;
      case "--no-browser-auth":
        options.browserAuth = "0";
        break;
      case "--nested":
        options.nested = "1";
        break;
      case "--no-nested":
        options.nested = "0";
        break;
      case "--no-orca-app":
        options.installApp = false;
        break;
      case "--orca-from": {
        const value = args[++i];
        if (!value) die("--orca-from needs a file");
        options.appFrom = value;
        break;
      }
      case "--no-launch":
        options.launch = false;
        break;
      case "--no-orca":
        options.changeOrca = false;
        break;
      case "--no-build":
        options.build = false;
        break;
      case "--keep-boxes":
        options.keepBoxes = true;
        break;
      case "--brief":
        options.brief = true;
        break;
      default:
        unknown(arg);
    }
  }
  return options;
}

/** The updater's options. */
function parseUpdateOptions(args: string[]): UpdateOptions {
  const options: UpdateOptions = {
    check: false,
    agents: false,
    orca: false,
    restart: false,
    quiet: false,
  };
  for (const arg of args) {
    switch (arg) {
      case "--check":
        options.check = true;
        break;
      case "--agents":
        options.agents = true;
        break;
      case "--orca":
        options.orca = true;
        break;
      case "--restart":
        options.restart = true;
        break;
      case "--quiet":
        options.quiet = true;
        setQuiet(true);
        break;
      default:
        unknown(arg);
    }
  }
  return options;
}

async function main(): Promise<void> {
  loadConfig();
  const argv = process.argv.slice(2);

  if (argv[0] === "--version" || argv[0] === "-V") {
    plain(VERSION);
    process.exit(0);
  }

  const installed = isInstalled();
  const { name, args } = resolveCommand(argv, installed);

  // Asking for help needs nothing set up. An agent's own --help goes to
  // the agent.
  if (name === "help") usage("help");
  if (name !== "run" && (args[0] === "-h" || args[0] === "--help")) usage(name);

  if (name === "harnesses") {
    if (args.length && (args.length !== 1 || args[0] !== "--json")) unknown(args.join(" "));
    const harnesses = listHarnesses();
    if (args.length) {
      plain(JSON.stringify({ tag: catalogTag, commit: catalogCommit, harnesses }, null, 2));
    } else {
      plain(`Orca ${catalogTag} · ${harnesses.length} terminal harnesses`);
      plain(`${"ID".padEnd(20)} ${"LINUX COMMAND".padEnd(30)} IMAGE`);
      for (const harness of harnesses) {
        const image = harness.image ?? (harness.recipe ? "built-in recipe" : "needs image");
        plain(`${harness.id.padEnd(20)} ${harness.launch.join(" ").padEnd(30)} ${image}`);
      }
    }
    return;
  }

  // A copy that has not been set up yet sets itself up first, and then
  // does what was asked.
  if (!installed && name !== "setup") {
    say("This copy of orca-box hasn't been set up yet, so it sets itself up first.");
    await setup(parseSetupOptions([]));
  }

  if (name !== "setup" && name !== "update") updateInBackground();

  switch (name) {
    case "run":
      await runAgent(args);
      break;
    case "archive":
      initEngine();
      archive(args.includes("--all"));
      break;
    case "login":
      initEngine();
      await login(args);
      break;
    case "configure-orca": {
      let action: "set" | "unset" = "set";
      let yolo = false;
      for (const arg of args) {
        if (arg === "--unset") action = "unset";
        else if (arg === "--yolo") yolo = true;
        else unknown(arg);
      }
      try {
        const ok = await configure({
          action,
          yolo,
          boxPath: paths().program,
          savedPath: join(CONFIG_FILE_DIR, "orca-previous-commands.json"),
          prefix: orcaCommandPrefix(),
        });
        process.exit(ok ? 0 : 1);
      } catch (err) {
        die(`orca-box configure-orca: ${(err as Error).message}`, 3);
      }
      break;
    }
    case "install-orca": {
      let from = "";
      let remove = false;
      for (let i = 0; i < args.length; i++) {
        const arg = args[i] ?? "";
        if (arg === "--from") {
          const value = args[++i];
          if (!value) die("--from needs a file");
          from = value;
        } else if (arg === "--remove") {
          remove = true;
        } else {
          unknown(arg);
        }
      }
      if (remove) removeApp();
      else await installOrcaApp(from);
      break;
    }
    case "update":
      await update(parseUpdateOptions(args));
      break;
    case "setup": {
      const options = parseSetupOptions(args);
      if (options.mode === "uninstall") await uninstall(options);
      else await setup(options);
      break;
    }
  }
}

await main();
