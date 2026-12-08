# orca-box

Run [Claude Code](https://claude.com/claude-code), [Codex](https://openai.com/codex)
and [pi](https://github.com/earendil-works/pi-coding-agent) from
[Orca](https://orca.dev) inside a separate container per agent and workspace, so agents
run without permission prompts and without reaching the rest of your machine.

## Install

Download the program for your machine from the
[releases page](https://github.com/ggpwnkthx/orca-container-isolation/releases/latest) and
run it. There is one file, and it needs nothing else:

| Platform | File |
| --- | --- |
| Linux (x64, glibc) | `orca-box-linux-x64` |
| Linux (x64, musl — Alpine) | `orca-box-linux-x64-musl` |
| Linux (arm64, glibc) | `orca-box-linux-arm64` |
| Linux (arm64, musl) | `orca-box-linux-arm64-musl` |
| macOS (Apple silicon) | `orca-box-darwin-arm64` |
| macOS (Intel) | `orca-box-darwin-x64` |
| Windows | `orca-box-windows-x64.exe` |

```sh
chmod +x orca-box-linux-x64     # Linux and macOS
./orca-box-linux-x64
```

### One line

Or paste one line into a terminal: it downloads the right build, makes it
runnable and starts it, and the program sets itself up from there.

**Linux (x64, glibc)**

```sh
curl -fsSL https://github.com/ggpwnkthx/orca-container-isolation/releases/latest/download/orca-box-linux-x64 -o /tmp/orca-box && chmod +x /tmp/orca-box && /tmp/orca-box
```

**Linux (x64, musl — Alpine)**

The musl builds need Alpine's C++ runtime first: `apk add libstdc++ libgcc`.

```sh
curl -fsSL https://github.com/ggpwnkthx/orca-container-isolation/releases/latest/download/orca-box-linux-x64-musl -o /tmp/orca-box && chmod +x /tmp/orca-box && /tmp/orca-box
```

**Linux (arm64, glibc)**

```sh
curl -fsSL https://github.com/ggpwnkthx/orca-container-isolation/releases/latest/download/orca-box-linux-arm64 -o /tmp/orca-box && chmod +x /tmp/orca-box && /tmp/orca-box
```

**Linux (arm64, musl)**

```sh
curl -fsSL https://github.com/ggpwnkthx/orca-container-isolation/releases/latest/download/orca-box-linux-arm64-musl -o /tmp/orca-box && chmod +x /tmp/orca-box && /tmp/orca-box
```

**macOS (Apple silicon)**

```sh
curl -fsSL https://github.com/ggpwnkthx/orca-container-isolation/releases/latest/download/orca-box-darwin-arm64 -o /tmp/orca-box && chmod +x /tmp/orca-box && /tmp/orca-box
```

**macOS (Intel)**

```sh
curl -fsSL https://github.com/ggpwnkthx/orca-container-isolation/releases/latest/download/orca-box-darwin-x64 -o /tmp/orca-box && chmod +x /tmp/orca-box && /tmp/orca-box
```

**Windows** (PowerShell)

```powershell
Invoke-WebRequest https://github.com/ggpwnkthx/orca-container-isolation/releases/latest/download/orca-box-windows-x64.exe -OutFile "$env:TEMP\orca-box.exe"; & "$env:TEMP\orca-box.exe"
```

If `curl` is not there, `wget -O /tmp/orca-box <url>` does the same
download.

On Windows, run `orca-box-windows-x64.exe`; it asks nothing and needs no
administrator rights.

Running it like that sets everything up. It installs **into your own
account**: the program copies itself to `~/.local/share/orca-box`, the
commands go to `~/.local/bin`, the settings to `~/.config/orca-box`, and
the Orca app to `~/AppImages` (Linux) or `~/Applications` (macOS). Nothing
is written outside your home directory (unless you set `PREFIX`) and
nothing needs `sudo`.

It then builds the agent image, installs the Orca app and points Orca's
Claude Code, Codex and pi agents at orca-box, so that launching them from
Orca runs them in a box.

### The first run

The file you download is not the program you keep: it installs *itself*
and then it is the program you keep, with the `orca-box` command linked
to it. So:

| You run | What happens |
| --- | --- |
| the downloaded file, with no arguments | it installs itself and sets everything up |
| the downloaded file, with an agent (`… claude`) | it sets itself up, then runs the agent |
| `orca-box` with a command or an agent | that, as usual |

Whether the program is set up yet is a question about the program, and
the program answers it by looking at where it is installed.

To check the download, compare it with the checksum in the release:

```sh
sha256sum orca-box-linux-x64     # or: shasum -a 256 orca-box-linux-x64
```

On macOS, `~/.local/bin` isn't on your PATH by default, so add it once:

```sh
export PATH="$HOME/.local/bin:$PATH"
```

On Windows the command goes to `%LOCALAPPDATA%\orca-box\bin`, and the
setup adds that folder to your PATH for you.

### Options

| Option | What it does |
| --- | --- |
| `--git=ro` | take away the agents' ability to stage and commit (they can by default) |
| `--yolo` | set the agents to Yolo permissions (the container is the boundary). Orca has no Yolo mode for every agent: pi has none, and for it the permission is left as it was |
| `--gh-auth` | give agents your GitHub credentials, read-only (on by default; boxes that are already running need `orca-box archive`) |
| `--no-gh-auth` | don't give agents your GitHub credentials |
| `--browser-auth` | give agents the cookies of the sites you are signed in to (on by default) |
| `--no-browser-auth` | don't give agents those cookies |
| `--no-nested` | don't let agents run containers inside their boxes (on by default on Podman hosts; see [Containers in the box](#containers-in-the-box)) |
| `--nested` | turn nested containers back on after `--no-nested` |
| `--no-orca-app` | don't download or update the Orca app |
| `--orca-from FILE` | install Orca from an app file you downloaded yourself |
| `--update` | rebuild the image with the latest agent versions as well |
| `--keep-boxes` | after building the image, leave running boxes alone (they switch once they go idle) |
| `--no-build` | don't build the agent image |
| `--no-orca` | don't change Orca's settings |
| `--no-launch` | don't start Orca to apply its settings |

`--git`, `--gh-auth`, `--no-gh-auth`, `--browser-auth`, `--no-browser-auth` and
`--no-nested` are saved in `~/.config/orca-box/config`.
`orca-box setup --help` has the full list.

Setup also takes a few environment variables:

| Variable | What it does |
| --- | --- |
| `PREFIX` | where to install (default `~/.local`, `%LOCALAPPDATA%\orca-box` on Windows); the command goes to `$PREFIX/bin` |
| `ORCA_BOX_ENGINE` | `podman` or `docker`, instead of detecting it |
| `ORCA_APPIMAGE_DIR` | where the Orca AppImage goes (Linux, default `~/AppImages`) |
| `ORCA_APP_DIR` | where `Orca.app` goes (macOS, default `~/Applications`) |
| `ORCA_BOX_SOURCE_URL` | another copy of the releases to install and update from |
| `ORCA_BOX_ALLOW_UNVERIFIED` | `1` installs an Orca download that has no checksum to check it against |

### Uninstalling

```sh
orca-box setup --uninstall           # the program, the image and the boxes
orca-box setup --uninstall --purge   # and the Orca app and your saved logins
```

Uninstalling also puts back the agent commands Orca had before. Without
`--purge`, it keeps the Orca app and the home volume that holds the logins.

## What gets installed

| Where | What |
| --- | --- |
| `~/.local/share/orca-box/` | the program and its data |
| `~/.local/bin/orca-box` | the `orca-box` command (a link to the above) |
| `~/.local/bin/orca-box-shell` | `orca-box bash`: a shell in the box, for Orca's terminal panes (Linux and macOS) |
| `~/.config/orca-box/` | the settings |
| `~/AppImages/` | the Orca app itself (Linux) |
| `~/Applications/Orca.app` | the Orca app itself (macOS) |
| `~/.local/share/applications/` | the Orca menu entry (Linux) |
| `%LOCALAPPDATA%\orca-box\` | the program (`orca-box.exe`) and its data (Windows) |
| `%LOCALAPPDATA%\orca-box\bin\orca-box.cmd` | the `orca-box` command (Windows) |
| `%APPDATA%\orca-box\` | the settings (Windows) |

There is one command, with subcommands:

| Command | What it does |
| --- | --- |
| `orca-box harnesses [--json]` | list the bundled Orca catalog, Linux launch commands and configured images |
| `orca-box AGENT [ARGS]` | run an agent in the current workspace's box, in that agent's own image |
| `orca-box login <agent> [args...]` | sign in using the shared home volume, e.g. `orca-box login codex login` |
| `orca-box archive [--all]` | remove boxes now instead of waiting for idle |
| `orca-box configure-orca` | point Orca's agents at `orca-box` (or `--unset`) |
| `orca-box install-orca` | install/update the Orca app + menu entry |
| `orca-box update [--check]` | update `orca-box` from the latest release (or only say whether there is one) |
| `orca-box setup` | the installer itself |

The separate `orca-box-*` commands of older versions are gone; setup
takes them away. An Archive Script that names one
(`~/.local/bin/orca-box-archive`) needs changing to `orca-box archive`.
On Windows, where the old Archive Script was
`"…\orca-box.exe" orca-box-archive`, the old name still works as the
first argument.

### Updates

`orca-box` keeps itself up to date: at most once an hour, any run of it
starts `orca-box update --quiet` in the background. The update first
compares the installed program with the release's `SHA256SUMS`, so when
there is nothing new it downloads nothing else. It never restarts boxes or
rebuilds the image; `orca-box update --agents --orca --restart` does all
of that by hand. Set `ORCA_BOX_AUTO_UPDATE=0` (in the environment or
`~/.config/orca-box/config`) to turn the background check off.

### The command Orca runs

`orca-box setup` points Orca agents with a built-in recipe or a configured
image at orca-box, the same setting as Settings → Agents → <agent> → Command. The
command is a little different on each platform:

| Platform | The command |
| --- | --- |
| Linux, macOS | `orca-box claude` (the bare name: Orca finds `~/.local/bin` on its own PATH) |
| Windows | the full path of `orca-box.exe` (a `.cmd` file cannot be started without a shell, and Orca's background jobs start the program itself) |

A path with a space in it is quoted, so that the shell reads it as one
word. With `--yolo`, the agents are set to Yolo permissions as well —
except pi, which has no permission mode in Orca: for it, the permission is
left as it was.

### Orca's terminal panes

Setup also writes `orca-box-shell` next to the `orca-box` command (Linux and
macOS). It is one line: it runs `orca-box bash`, so a shell opens in the box
of the folder it is started in, and it passes on whatever arguments it is
given — including the `-l` Orca adds for a login shell.

Orca can open its own terminal panes in a box with it, in
**Settings → Terminal → Terminal shell → Custom shell**:

```
/home/you/.local/bin/orca-box-shell
```

Shell arguments can stay `-l (default)`. orca-box cannot set this itself:
Orca has no command and no socket method that writes the setting, so it is
a step for you. Orca starts a pane's shell itself, without a shell of its
own, which is why this is a program and not a command line to type into the
field.

It is global: every new local terminal pane in every workspace then opens in
a box, in that workspace's base-image box (not in a running agent's box, which
is an image of its own). A pane Orca opens *with* a command — an agent tab, a
quick command — may type that command before the box's shell is there. On
Windows a pane's shell is a Windows shell, so `orca-box-shell` is not
installed there; run `orca-box bash` for a shell in the box.

## How it works

Each agent gets its own box in each Orca workspace, in that agent's own
image (see [The image](#the-image) below). The box sees:

- the worktree, read-write, at the same path as on the host
- the repo's shared `.git` directory, **read-write**: agents may stage and
  commit, while everything git could later be made to *execute* on the
  host stays read-only (hooks, config, `info/`, `refs/tags`, other
  worktrees). `ORCA_BOX_GIT=ro` makes the whole `.git` read-only and you
  commit from Orca
- a named volume used as `$HOME`, shared by all boxes (so logins are shared)
- your skills, from the one folder `~/.agents/skills`, mounted once in the
  box at `~/.agents/skills`; `~/.claude/skills`, `~/.codex/skills` and
  `~/.pi/agent/skills` are links to it, so every agent reads the same
  skills and each skill is found once, **read-write by default**: a
  skill an agent installs in a box is in your home folder, and a skill you
  install on the host shows up in a running box without a restart.
  `ORCA_BOX_SKILLS=ro` makes it read-only, `ORCA_BOX_SKILLS=0` shares
  nothing. With the default, your host agents run the skills a box writes,
  so treat that folder as something the box may change.
- the GitHub CLI, with your `gh` credentials: your gh settings folder is
  mounted read-only, and the
  token `gh auth token` gives on the host is passed in the environment.
  `ORCA_BOX_GH_AUTH=0` keeps them out of the boxes.
  gh is the one place that knows where its token is (the environment,
  the system credential store, or its own settings file), so it is the
  only thing asked. The host's `gh` is looked for beyond the PATH as
  well, because the program is usually started by Orca, whose own PATH
  is a short one. The token is passed to the engine by name, so it is
  not in the command line, where every process on the machine could
  read it. It goes as both `GH_TOKEN` and `GH_ENTERPRISE_TOKEN`, with
  your `GH_HOST` if you set one, so the box's gh works for whichever
  host the host's gh picked. Both are decided when the box is made: a
  box that is already running keeps the mounts it was made with, so run
  `orca-box archive` after turning the setting on or off. Signing in
  inside a box works too (`orca-box login`, then `gh auth login`): the
  boxes share one home, so
  that login is shared by all of them. On Docker Desktop, use VirtioFS
  file sharing: with the older gRPC-FUSE sharing the credential file
  belongs to root in the container, and the agent cannot read it.
- the cookies of the sites you are signed in to in a browser on the
  host: `~/.config/orca-box/browser-auth` (the Playwright `storageState`
  files [`scripts/browser-auth-export.mjs`](scripts/browser-auth-export.mjs)
  writes, one per site) is mounted read-only, and `box-browser` in the box
  opens the browser with them. The folder is empty until you export
  something, so a box is signed in to nothing until then — but whoever
  runs in a box is signed in as you on the sites you *have* exported.
  `ORCA_BOX_BROWSER_AUTH=0` (or `orca-box setup --no-browser-auth`) takes
  the folder away. See [Signed-in sites](#signed-in-sites).

It cannot see the rest of your home directory, `~/.ssh`, or other repos.

When Orca starts an agent itself -- its native chat and its bots, which
run `orca-box pi --mode rpc …` and talk JSON over pipes -- the launch
names files of Orca's own, and a box made without them cannot start it:
pi exits when an `--extension` file is not there. So a chat launch shares
what that launch names, at the path it has on the host:

- Orca's `pi-native-chat` folder, read-write: the bridge extension that
  answers Orca's idle probe, and the probes themselves, which Orca writes
  and pi deletes
- Orca's `chat-scratch` folder, read-write, and its `acp-instructions`
  folder, read-only
- a bot's tools extension, and any skill folder on the command line that
  the box does not already see (the host's skills are in the box under its
  home folder, not at the paths they have on the host, so a skill folder a
  launch names is mounted at its own path)

The variables that name those files (`ORCA_PI_BACKGROUND_WORK_DIR`,
`ORCA_CHAT_SCRATCH_DIR`, `ORCA_PI_BOT_TOOLS`) are passed on by name, so
their values are not on the command line. Nothing else of Orca's is
shared: not its settings, its journal or its accounts, which live in the
same folder. A box cannot be given a mount once it is running, so a box
that does not have what a chat's launch names -- a box made before this,
or one made before a bot's tools were written -- is replaced, which stops
agents running in it.

Two things a chat still cannot do in a box: pi keeps the box's own
`~/.pi/agent`, so a chat's transcript stays in the box, Orca cannot read
it back, and a chat that resumes one of the host's sessions (`--session`,
`--fork`) is not given it and says so; and a bot's HTTP tools are Orca's
loopback relay, which the box's own network cannot reach.

Run outside a repo, a box sees less. From your home folder itself, a
`~/.dotdir`, or anywhere outside your home, it gets a throwaway box with
no host files at all. From any other folder under your home, it sees
just that folder.

### The image

There is one base image and one image per agent.

The **base image** is built on Fedora
(`registry.fedoraproject.org/fedora:45`), not on the Debian-based `node`
image: Fedora is where Podman's maintainers ship it first, and a stable
Fedora takes new versions as updates, so each rebuild
(`orca-box update --agents`) brings the newest Podman, Compose, Node 24,
Chromium and GitHub CLI. The `node` user (UID 1000, home `/home/node`) is
the same as before.

Setup builds that base from
[`container/Containerfile`](container/Containerfile). It has the tools
every agent has in common: Bun, yarn, Git, Python, a compiler, the
browser and the nested-container tools.

The **built-in agent images** each contain one harness. The first launch of
`claude`, `codex` or `pi` builds its stage from
[`container/HarnessContainerfile`](container/HarnessContainerfile). Each harness
gets its own workspace box. After `orca-box update --agents` rebuilds the
base, the next launch rebuilds the agent image against it.

### Using another Orca harness

`orca-box harnesses` lists every terminal harness in the bundled Orca release,
its Linux command, and its image status. `orca-box harnesses --json` includes
the release tag, source commit, detection aliases, required executables and
project links. Both commands work offline before setup.

To supply an image for Rovo Dev, create
`~/.config/orca-box/harnesses.d/rovo.json` with the following content,
substituting your image reference. On Windows the folder is
`%APPDATA%\orca-box\harnesses.d`. An explicit `XDG_CONFIG_HOME` takes
precedence on every platform.

```json
{ "image": "localhost/orca-rovo:latest" }
```

Build the image on the orca-box base with the harness installed on the
container's PATH. Keep the base image's shell and entrypoint so the box
can manage its workspace and shared home. The engine uses an available
local image or pulls the configured reference on first use.

`orca-box rovo` now runs `acli rovodev run` inside that image. Both
`orca-box rovo [args...]` and `orca-box login rovo [args...]` append your
arguments to that command. Run `orca-box configure-orca` to wire it into
Orca. Removing the JSON file and rerunning that command restores the prior
Orca command if it still points to orca-box. An image mapping can also
override a built-in recipe.

Commands without an image mapping or built-in recipe pass through to the
base image as typed, including `orca-box bash` and tools you installed in
the shared home. A bare `orca-box login` opens a shell in the base image.

### The browser in the image

The image has a browser in it, because some skills look at the page they
are working on: they screenshot it, or drive it with a headless browser
(the impeccable skill's `shot`, the webapp-testing and browser-automation
skills).

- **Chromium Headless Shell** is the only bundled browser executable, and
  there is only one of it: the build fails if a second browser finds its
  way into the image. The `chromium` wrapper and the default headless
  launches from both Node and Python Playwright use it. Headed Chromium
  needs a Chromium of its own, which the image does not have: the shell
  has no window to show, and the wrapper drops the switches that ask for
  one. Workspace agents look for the browsers in `~/.cache/ms-playwright`,
  in the home folder, so a browser an agent installs survives the box;
  the one the image brought along is linked in there when the box starts,
  under the name Playwright looks for.
- **Playwright**, in Node and in Python, at the same version, so both
  drive the same browser and the image holds one copy of it. The
  shared libraries the browser needs come from Fedora; a browser dropped
  into an image without them is missing half of itself (`libnspr4.so` and
  the rest), and cannot start.
- **Fonts**, because a page with no font in it is a page of boxes, and a
  screenshot of that tells nobody anything.
- A **wrapper** at `/usr/local/bin/chromium`, which is what the browser
  tools find (`IMPECCABLE_BROWSER`, `CHROME_PATH` and
  `PUPPETEER_EXECUTABLE_PATH` point at it too). It turns Chromium's own
  sandbox off — the boxes drop every capability, so it cannot start, and
  the container is the sandbox here — and gives every run a profile of
  its own, because the boxes share one home folder.
- `~/.local/bin` on the `PATH`, so a program the user installed once is
  found in every box.

The browser makes the image larger, and the first build
takes a few minutes longer. Build the image without it by setting
`ORCA_BOX_BROWSER=0` before the build.

### Signed-in sites

The browser in a box is never signed in to anything: the wrapper gives
every run a profile of its own, and there is no window to sign in
through. The host can hand it the cookies of a browser that *is* signed
in — Orca's own browser, or any Chromium started with a debugging port —
so that an agent can look at a page as you.

On the host, where that browser is:

```sh
node scripts/browser-auth-export.mjs --cdp http://127.0.0.1:9222 --domain example.com
```

It reads the cookies over the DevTools protocol (the only way to get the
HttpOnly ones, which are the ones a session is made of) and writes
`~/.config/orca-box/browser-auth/example.com.json`, a Playwright
`storageState` file, `0600`. `--local-storage` also takes the site's
localStorage, which opens a tab on the site signed in and closes it
again.

That is all the setup there is: the folder is mounted **read-only** in
every box already, at `~/.config/orca-box/browser-auth`, and
`ORCA_BOX_BROWSER_AUTH_DIR` says where. Nothing is exported until you
run the exporter, so until then a box has an empty folder and is signed
in to nothing. A state you export again shows up in a running box
without a restart. In the box, `box-browser` uses them:

```sh
box-browser list                        # which sites there is a state for
box-browser open example.com https://example.com/settings
box-browser jar example.com --out /tmp/jar.txt   # for curl --cookie
box-browser run example.com ./script.cjs         # a script gets a signed-in page
```

A script for `run` exports a function:

```js
module.exports = async ({ page, context, site }) => {
  await page.goto(`https://${site}/settings`);
  return await page.title();
};
```

What this hands over is the account: whoever runs in a box can read
every cookie in that folder and use it from anywhere. So the mount is
read-only, the exporter refuses to write into a git repository, and
nothing at all is shared until you export a site yourself. To keep it
that way, take the folder away from the boxes:

```sh
orca-box setup --no-browser-auth    # or ORCA_BOX_BROWSER_AUTH=0 in ~/.config/orca-box/config
```

Boxes that are already running keep the mounts they were made with, so
run `orca-box archive` after turning it off. States go stale — a session
that expires or is signed out on the host stops working in the box;
export again.

**On an SSH host** the browser is on your machine and the box is not, so
the exporter runs here and the file has to get there:

```sh
node scripts/browser-auth-export.mjs --cdp http://127.0.0.1:9222 --domain example.com \
     --push ssh:user@host
```

which copies it to `~/.config/orca-box/browser-auth` on `host` (or to
the folder after a second colon). orca-box on that host mounts its own
copy, the same way.

### A browser you can see and drive

Sometimes a snapshot is not enough: a sign-in that wants a code, a
captcha, or a page you want to watch while an agent works on it. Then the
box starts a browser of its own and shows it to you as a web page.

```sh
box-browser screen            # --port N  --profile DIR  --url URL  --site SITE  --install
```

It starts a full Chromium with a profile of its own
(`~/.cache/orca-box-browser/profile`, in the home folder, so a sign-in is
still there in the next box), and serves a page that shows what the
browser renders and passes on your clicks, keys and scrolling. The image
has only the headless shell, so `screen` needs a full Chromium: if there
is none, `box-browser screen --install` fetches one into the home folder.

A box publishes no ports, so the box dials out and you open the page on
your own machine — in Orca's browser, or any other:

```sh
# in the box, as box-browser screen prints
ssh -R 8080:127.0.0.1:8080 you@host.containers.internal
# on your machine
open http://127.0.0.1:8080/
```

`--site SITE` starts it with the cookies of an exported state already in
the profile; `--url` opens a page. It listens on loopback only and has no
password: whoever can reach the port drives that browser, signed in as
its profile, so tunnel it and do not bind it to a network. Ctrl-C closes
the browser properly, which is what writes the profile to disk.

### Containers in the box

On a Podman host the agents can run containers inside their box: `podman`,
`docker` (Podman's stand-in) and `docker-compose` all work, and
`DOCKER_HOST` points at a Docker-compatible socket in the box, so
testcontainers works as well (with its Ryuk reaper off).

It is a rootless Podman of the box's own, and it is only offered when
the host runs Podman, rootless: the containers in the box stay inside
the user namespace the host's Podman made for the box, so they never
own anything outside your own range of subordinate ids. To let it map
users, the box's processes keep `CAP_SETUID` and `CAP_SETGID` (for
`newuidmap` and `newgidmap`; an agent can use them to switch to any user
inside the box) and `CAP_SYS_CHROOT` (for image builds; Docker gives it
to every container), and the box goes without `no-new-privileges`. Its
SELinux labels are off, and the masked and read-only paths in its
`/proc` are unmasked, because the inner runtime cannot mount a `/proc`
of its own otherwise; it gets `/dev/fuse` and `/dev/net/tun` when the
host has them. That is a bigger kernel surface than a box without it: turn it off with
`orca-box setup --no-nested` (or `ORCA_BOX_NESTED=0`), and the boxes go
back to no capabilities at all and `no-new-privileges`.

The image is built with Podman in it only on Podman hosts, and a box
only gets these rights when its image has Podman: an image built before
this was on gives its boxes none until it is rebuilt
(`orca-box update --agents`). On Docker hosts there are no nested
containers and nothing changes.

Each box keeps its images in
`~/.local/share/orca-box-containers/<box>` in the home volume, so they
survive the box; boxes never share Podman's state. The containers in a
box have no cgroups of their own, so resource limits on them (`--memory`,
compose's `deploy.resources`) are not applied. `docker compose` and
`docker-compose` both work (in images built before 1.9.0, with Podman
4.3, only `docker-compose` does). A box is not idle while a container runs in it. The containers in a box
share its hostname: the box's seccomp profile does not let them set
their own. Short image names (`nginx`, `redis`) are looked up on Docker
Hub.

### What survives, and what does not

A box is thrown away when nothing has been running in it for a couple of
minutes, and the next launch makes a new one. That is the difference
between a box and a container you leave running, and it catches people
out: everything in the container's own filesystem goes with it, `/tmp`
included.

Two things survive:

- the **home folder**, which is a volume shared by every box, so a
  login, a downloaded browser, an installed tool and a note are all still
  there in the next box;
- the **worktree**, which is mounted from the host.

`TMPDIR` points at a scratch folder of this box's own, in the home
folder, so the temporary files tools make survive as well. The box also
leaves a note about all of this in `~/.orca-box.md`, for the agents that
work in it.

### Which version is in the box

Every box says which orca-box made it:

- the **label** `orca.version` on the container, so
  `podman inspect` (or `docker inspect`) answers it;
- `ORCA_BOX_VERSION` in the box's environment, for the agents in it;
- the image's own `ORCA_BOX_IMAGE_VERSION`, which is the orca-box that
  built it, and the label `orca.version` on the image.

A box made by an older orca-box says so when it is used, and keeps
running that image until it goes idle.

## What it needs

The host needs very little:

| What | Why | If it's missing |
| --- | --- | --- |
| `git` | finding the worktree | the installer says so |
| Podman (recommended), or Docker | running the boxes | the installer says so, and points at [podman.io/docs/installation](https://podman.io/docs/installation) |

An engine that is installed but not running is started by setup rather
than reported as missing. That covers Docker Desktop on macOS and Windows,
a stopped Podman machine on macOS, and the Docker service on Linux
(through systemd, which asks for a password itself when it needs one). A
Podman machine that doesn't exist yet is not created.

Nothing else is needed: the program brings its own runtime, and it does
its own downloading. Everything else is optional and checked where it is
used: `update-desktop-database` and `desktop-file-validate` (for the menu entry),
`newuidmap` and a `/etc/subuid` range (for rootless Podman). Missing ones
are reported, never fatal.

Two things differ by distribution, and both are handled:

- **glibc or musl.** You pick the build when you download it, and
  updates keep to the same kind: orca-box tells which it is by its own
  dynamic loader. So Alpine works as well as Debian, Ubuntu, Fedora,
  Arch and openSUSE; the musl builds need `libstdc++` and `libgcc`
  (`apk add libstdc++ libgcc`).
- **SELinux or AppArmor.** On SELinux systems (Fedora, Bazzite) the
  bind mounts get the `z` option so the container can read them; on
  AppArmor systems (Debian, Ubuntu) it isn't needed and isn't added.

Rootless Podman also needs a range of subordinate ids for your user. If
`/etc/subuid` doesn't have one, the installer says so and tells you how to
add it:

```sh
sudo usermod --add-subuids $(id -u)-65536 --add-subgids $(id -g)-65536 $(id -un)
```

### On macOS

macOS has no AppImage, so the app is installed differently:

- **The Orca app** is a bundle. The disk image from the Orca release is
  mounted with `hdiutil` and `Orca.app` is copied to `~/Applications`
  (`ORCA_APP_DIR` to change that). The bundle *is* the application-menu
  entry, so there is no `.desktop` file to write.

Docker Desktop is the usual engine on macOS. Two things to know:

- The worktree has to be in a folder Docker Desktop shares with its virtual
  machine: your home folder, `/Volumes`, `/private` or `/tmp`. orca-box says
  so when it isn't.
- Use Docker Desktop's **VirtioFS** file sharing (the default since 4.34).
  With the older gRPC-FUSE sharing, the files in the box belong to root
  rather than to you, and the agents can't write to the worktree.

Podman works on macOS too, through `podman machine`; Docker Desktop is
the smoother choice if you would rather have a desktop app than a virtual
machine. The machine shares your home folder by default,
so keep the worktree there, the same rule as for Docker Desktop.

### On Windows

Windows is the odd one out: the containers are still Linux containers
(Docker Desktop runs them in WSL2), but the host is not. A few things
follow from that.

- **Paths.** A Linux container cannot have a folder called `C:\Users\me`
  in it, so the drive becomes a folder: `C:\Users\me\project` is mounted
  at `/c/Users/me/project` in the box. The shape of the path is kept, so
  it still reads like the path on the host.
- **The engine.** Docker Desktop is the only supported engine on Windows.
  Podman's machine mounts the drives differently (`/mnt/c`, not `/c`) and
  has no host user to map onto a Linux uid, so the installer refuses
  Podman and points at Docker Desktop.
- **The command.** Windows cannot run a program through a link without
  extra privileges, so `orca-box` is a small `.cmd` file in
  `%LOCALAPPDATA%\orca-box\bin` that calls the program. It is meant to
  be typed in a shell. Orca, which starts programs directly and without
  a shell, is given the program itself:
  `"C:\Users\me\AppData\Local\orca-box\orca-box.exe" claude`.
- **The Orca app** is an installer (`orca-windows-setup.exe`), which is
  downloaded, checked and then run: the user finishes the wizard. The
  program it installs is found in `%LOCALAPPDATA%\Programs`.
- **Git in the box.** The files Docker Desktop shares with the virtual
  machine belong to root in the container, so git is told to trust the
  directory (`safe.directory`); without that it refuses to work in the
  repository.

Docker Desktop shares the drives you tell it to (C: by default), so put
your worktrees there.

## The container engine

Podman if it works, otherwise Docker. Both are fine; the difference is in how
your user maps onto the container's (`userns=keep-id` for Podman, your own
UID/GID for Docker, container root for rootless Docker).

**Podman is the recommended one.** Install it from
[podman.io/docs/installation](https://podman.io/docs/installation): that one
page has the command for every Linux distribution, the installer for macOS,
and the `podman machine` steps for macOS and Windows. Docker is the
alternative, and works just as well.

On macOS, Podman runs the containers in a virtual machine, so it needs a
machine of its own:

```sh
podman machine init    # the first time only
podman machine start
```

On Windows, Docker is the only engine (see [On Windows](#on-windows)).
Set `ORCA_BOX_ENGINE=podman` or `docker` to choose instead of detecting.

## Configuration

`~/.config/orca-box/config`, `KEY=VALUE` lines. Environment variables win
over the file; the file wins over the defaults.

| Key | Default | Meaning |
| --- | --- | --- |
| `ORCA_BOX_GIT` | `rw` | `ro` or `rw`: whether agents may commit (`ro` makes the shared `.git` read-only) |
| `ORCA_BOX_IDLE_SECONDS` | `120` | how long a box lives with nothing running |
| `ORCA_BOX_MEMORY` | `8g` | memory limit per box (empty: no limit) |
| `ORCA_BOX_IMAGE` | `localhost/orca-agents:latest` | the agent image |
| `ORCA_BOX_HOME_VOLUME` | `orca-agent-home` | the named volume every box uses as `$HOME` |
| `ORCA_BOX_SKILLS` | `rw` | `rw`, `ro` or `0`: whether a box may change your `~/.agents/skills` |
| `ORCA_BOX_GH_AUTH` | `1` | `0` keeps your `gh` credentials out of the boxes |
| `ORCA_BOX_NO_NEW_PRIVILEGES` | `1` | `0` drops `--security-opt no-new-privileges` (for engines that don't know it) |
| `ORCA_BOX_SHM_SIZE` | `1g` | shared memory per box; the browser needs more than the 64MB the engines give (empty: the default) |
| `ORCA_BOX_BROWSER` | `1` | `0` builds the image without the browser and Playwright |
| `ORCA_BOX_BROWSER_AUTH` | `1` | `0` keeps `~/.config/orca-box/browser-auth` (the signed-in browser states you export) out of the boxes |
| `ORCA_BOX_AUTO_UPDATE` | `1` | `0` turns off the hourly background update check |
| `ORCA_BOX_NESTED` | `1` | `0` takes away each box's rootless Podman of its own (it only exists on Podman hosts) |

## Repository layout

```
build.sh                builds the self-contained executable into dist/
src/
  main.ts               the command line: usage and dispatch
  globals.d.ts          declares the version build.sh bakes in
  lib/
    box.ts              the box: mounts, locking, creation, exec
    command.ts          which subcommand was asked for
    config.ts           ~/.config/orca-box/config
    engine.ts           Podman or Docker
    gh.ts               the GitHub CLI's credentials on this host
    orca.ts             talks to Orca over its private local socket
    app.ts              the Orca app, on any platform
    appimage.ts         the Orca app on Linux: the AppImage and its menu entry
    macapp.ts           the Orca app on macOS: the disk image and the bundle
    windowsapp.ts       the Orca app on Windows: the installer
    hostpath.ts         where a host folder is seen inside the box
    paths.ts            where orca-box puts its files
    platform.ts         which platform are we on
    release.ts          downloads, checksums and the Orca release
    setup.ts            the installer
    update.ts           self-update
    version.ts          the program's version
    winpath.ts          the user's PATH on Windows
    output.ts           say / warn / die
    which.ts            finding programs on PATH
    skills.ts           the host's one skills folder, and where a box gets it
    browserauth.ts      the host's signed-in browser states, and where a box gets them
  assets/
    assets.ts           embeds the Containerfiles and the wrappers
    modules.d.ts        type declarations for the embedded files
container/
  Containerfile         the agent image
  chromium.sh           the browser wrapper
  box-browser.cjs       the browser, signed in from the host's states
scripts/
  browser-auth-export.mjs  exports a browser's cookies on the host
tests/                  the test suite
```

### Building and testing

The program is **TypeScript, running on Bun**. Edit `src/`, then:

```sh
bun install        # once
bun test           # the test suite; it needs no Podman, Docker or Orca
bun x tsc --noEmit # typecheck
./build.sh         # build for this machine, into dist/
./build.sh --all   # build for every released platform
./build.sh --check # check that dist/ is up to date (CI uses it)
```

The tests use a mock container engine and a mock Orca daemon, so they need
neither Podman nor Docker nor Orca installed.

The build produces a **single self-contained executable**: the Containerfiles
and the browser wrapper are embedded at compile
time, so installing it is one file in your own space, with nothing else
to install alongside it.

`./build.sh --all` runs on Linux or macOS and cross-compiles every released
platform: Linux (glibc and musl, x64 and arm64), macOS (x64 and arm64) and
Windows (x64).

On Windows, where `build.sh` doesn't run, build it with Bun directly
(the `--define` bakes in the version; without it the program says
`0.0.0-dev`):

```powershell
$v = (Get-Content VERSION).Trim()
bun build --compile --target bun-windows-x64 --define "ORCA_BOX_VERSION=`"$v`"" --outfile dist\orca-box-windows-x64.exe src\main.ts
```

## License

MIT. See [LICENSE](LICENSE).
