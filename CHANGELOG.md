# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [semantic versioning](https://semver.org/).

## [Unreleased]

## [1.10.14]

### Changed
- The agent image names `libicu`, `openssl` and `openssl-libs` in its
  package list, for the native modules and runtimes that link against
  ICU's C library and libssl instead of bundling their own. A
  self-contained .NET program is one of them: the Bicep CLI that
  `az bicep install` puts in `~/.azure/bin` stops at startup without
  ICU, and the box's user cannot install it there. Rebuild with
  `orca-box update --agents` to get it.

## [1.10.13]

### Added
- `orca-box-shell`, written next to the `orca-box` command by setup (and
  by every update, which runs setup): a one-line program that runs
  `orca-box bash`, so Orca's own terminal panes can open in a box. Point
  Settings → Terminal → Terminal shell → Custom shell at it; Shell
  arguments can stay `-l (default)`, which it passes on to bash in the box.

  orca-box cannot set that setting itself: Orca exposes no command and no
  socket method that writes `terminalDefaultShell`, so the installer's
  summary says where to do it. The command is not installed on Windows,
  where a pane's shell is a Windows shell.

## [1.10.12]

### Added
- `box-browser screen`: a browser of the box's own that you can see and
  drive from somewhere else. It starts a full Chromium with a profile in
  the home folder (`~/.cache/orca-box-browser/profile`, so a sign-in is
  there in the next box) and serves a page that shows what it renders
  (a DevTools screencast) and passes on clicks, keys and scrolling. A box
  publishes no ports, so it prints an `ssh -R` line to run in the box; the
  page is then opened on your machine, in Orca's browser or any other.
  `--site` starts it signed in from an exported state, `--url` opens a
  page, and `--install` fetches the full Chromium the image does not
  have. It listens on loopback only and has no password.

  The browser is closed properly on Ctrl-C, which is what writes the
  profile to disk: Playwright's own signal handling ends it abruptly, and
  an abrupt end loses a session that was only in memory.

## [1.10.11]

### Changed
- `ORCA_BOX_GH_AUTH` is on by default: every box gets your gh settings
  read-only and the token `gh auth token` gives in the environment.
  `ORCA_BOX_GH_AUTH=0`, or the new `orca-box setup --no-gh-auth`, keeps
  them out. A host whose gh has settings but gives no token is only told
  so when the credentials were asked for.

  What it means: whoever runs in a box can read that token and use it
  from anywhere, so a box can push to your repositories and read your
  private ones as you.
- `ORCA_BOX_GIT` is `rw` by default: agents may stage and commit in the
  worktree's repository. Hooks, git config, `info/`, `refs/tags` and other
  worktrees stay read-only whatever it is, as before. `ORCA_BOX_GIT=ro`
  (or `orca-box setup --git=ro`) makes the whole shared `.git` read-only
  and you commit from Orca. A box that is already running keeps the mode
  it was made with, and says so.
- `ORCA_BOX_BROWSER_AUTH` is on by default: every box is given
  `~/.config/orca-box/browser-auth` read-only, so a state the host
  exports is there for the agents without a setting to turn on. Nothing
  is exported until you run `scripts/browser-auth-export.mjs` yourself,
  so a box is signed in to nothing until you do; and the mount is still
  read-only. `ORCA_BOX_BROWSER_AUTH=0`, or the new
  `orca-box setup --no-browser-auth`, keeps the folder out of the boxes.

  What it means is worth saying plainly: for every site you export,
  whoever runs in a box is signed in as you on it, from anywhere. An
  empty folder is not complained about any more unless the setting was
  asked for explicitly.

## [1.10.10]

### Fixed
- The agent image builds again. 1.10.9's Containerfile copies
  `box-browser.cjs` into the image, but the build context orca-box makes
  for the base image did not have the file in it, so `orca-box setup` and
  `orca-box update --agents` failed at that step with
  `copier: stat: "/box-browser.cjs": no such file or directory`. The
  context is written from one list now, and a test checks every COPY in
  the Containerfile against it, so a file the recipe names and the
  context lacks fails here rather than on a machine that builds an image.

## [1.10.9]

### Added
- The browser in a box can be signed in to the sites you are signed in
  to on the host. `scripts/browser-auth-export.mjs` reads the cookies of
  the sites you name out of a browser over the DevTools protocol (the
  HttpOnly ones included) and writes them as Playwright `storageState`
  files in `~/.config/orca-box/browser-auth`, 0600, and refuses to write
  into a git repository. With `ORCA_BOX_BROWSER_AUTH=1` (or
  `orca-box setup --browser-auth`) that folder is mounted read-only in
  every box, `ORCA_BOX_BROWSER_AUTH_DIR` says where, and the new
  `box-browser` in the image uses it: `list`, `path`, `jar` (a Netscape
  cookie jar for curl), `open` and `run` (a script gets a signed-in
  page). A state exported again shows up in a running box without a
  restart; `--push ssh:HOST` copies the files to an SSH host, where the
  browser is not.

  Off by default, and read-only: whoever runs in a box is signed in as
  you on those sites.

## [1.10.8]

### Fixed
- The skills no longer collide in a box. The host's `~/.agents/skills`
  was mounted at all four places the agents read skills from, and an
  agent that reads two of them found every skill twice: pi reads both
  `~/.pi/agent/skills` and `~/.agents/skills`, so it started with one
  `"<name>" collision` warning per skill and skipped half of them.

  The folder is mounted once now, at `~/.agents/skills`, and
  `~/.claude/skills`, `~/.codex/skills` and `~/.pi/agent/skills` are
  links to it in the box's home volume: the same four places, one set of
  files. A box that had skills of its own in one of those places keeps
  them, moved aside to `<place>.box-local` (a mount used to hide them),
  and orca-box says so when it does that.

## [1.10.7]

### Changed
- The skills come from one folder now: `~/.agents/skills` on the host is
  mounted in every box at each place the agents read skills from
  (`~/.agents/skills`, `~/.claude/skills`, `~/.codex/skills`,
  `~/.pi/agent/skills`), and **read-write by default**. A skill an agent
  installs in a box lands in your home folder instead of in the box's
  home volume (where it was only reachable under
  `/var/lib/docker/volumes/orca-agent-home/_data` on a Docker host), and
  a skill installed on the host shows up in a running box without a
  restart, as before.

  With that, a box can change the skills your host agents run, so
  `ORCA_BOX_SKILLS=ro` gives the box the folder read-only, and
  `ORCA_BOX_SKILLS=0` shares nothing. The default changed from `1` (read
  only) to `rw`.

  Skills in the other three host folders (`~/.claude/skills` and so on)
  are not mounted any more, and skills kept outside those folders (a link
  out of a shared store) are not mounted individually: move them into
  `~/.agents/skills`. Skills an agent installed inside a box before this
  are still in the home volume, and are hidden by the mounts: with
  `ORCA_BOX_SKILLS=0` they are where they were. The four folders are
  made in the home volume before a box starts, so that the engine does
  not make them as root.

  Orca's chat launches name a skill folder on the command line; those are
  mounted at their own path now, as the box no longer sees the host's
  skill folders at the paths they have on the host. A running box made
  before this is replaced for such a launch, once.

### Removed
- The skill-sync script (`container/skill-sync.sh`) and the sweep that
  linked the host's skills into a running box: a bind mount is live, so
  there is nothing to link or sweep. `src/assets/skill-sync.ts` is now
  `src/assets/assets.ts`.

## [1.10.6]

### Added
- Orca's native chat and its bots start in the boxes. For those Orca
  runs the agent itself (`orca-box pi --mode rpc …`) and hands pi files
  of its own: a bridge extension that answers its idle probe, a bot's
  tools, the chat's instructions and scratch folder, and a skill folder.
  A box sees none of them, and pi exits when an `--extension` file is
  not there, so a chat never started. A chat launch now mounts what
  Orca's launch names, at the path it has on the host, and passes on the
  variables that name those files (`ORCA_PI_BACKGROUND_WORK_DIR`,
  `ORCA_CHAT_SCRATCH_DIR`, `ORCA_PI_BOT_TOOLS`) by name, so their values
  are not on the command line. Nothing else of Orca's is shared: not its
  settings, journal or accounts. A box cannot be given a mount once it
  is running, so a box that does not have what a chat's launch names is
  replaced, which stops agents running in it. An ordinary launch -- pi
  with an extension of your own in a terminal -- is left as it was.

  Two things a chat still cannot do in a box: pi keeps the box's own
  `~/.pi/agent`, so a chat's transcript stays in the box, Orca cannot
  read it back, and a chat that resumes one of the host's sessions
  (`--session`, `--fork`) is not given it and says so; and a bot's HTTP
  tools are Orca's loopback relay, which the box's own network cannot
  reach.

## [1.10.5]

### Fixed
- `orca-box setup --update` can build the shared base image in Docker
  when the builder restricts namespace creation. The build still checks
  that the box user can run the Bubblewrap wrapper.

## [1.10.4]

### Fixed
- Nested containers work in the agents' boxes again. The image of an
  agent is built on top of the base image, and the labels of an image
  are not inherited by the image built on top of it: the label that
  says the image has Podman in it was left behind on the base, so a box
  running Claude Code, Codex or pi was given no nested containers, and
  said nothing about it. The label is passed on now, and an agent image
  made before is built again. A plain `orca-box bash` was not affected:
  it runs in the base image.

## [1.10.3]

### Changed
- Podman is the recommended container engine, and the messages that
  come up when no engine is installed now point at
  [podman.io/docs/installation](https://podman.io/docs/installation),
  which has the steps for every platform and distribution. The macOS
  message also says how to create the virtual machine the containers
  run in (`podman machine init`, then `podman machine start`).

## [1.10.2]

### Added
- The image has bubblewrap, and it is started through a wrapper. The
  agents that sandbox their own commands look for bubblewrap on the PATH
  (Codex does, and warns when it is not there), so the image carries one
  at `/usr/bin/bwrap`. Bubblewrap refuses to start when it holds
  capabilities and is not setuid, and the box's user does hold a few,
  so the wrapper drops them first and then runs the real thing. The
  image's build checks the wrapper works as the box's own user.

## [1.10.1]

### Added
- One image per agent. The shared base image holds the tools every agent
  has in common, and each agent has an image of its own on top of it, so
  a box running Codex has no Claude Code in it. `orca-box claude`,
  `orca-box codex` and `orca-box pi` build their image the first time
  they are used and reuse it afterwards; the image says which base it
  was made from, so a rebuilt base refreshes them. Everything else,
  `orca-box bash` included, runs in the base.

### Changed
- The image has one browser, and it is Chromium's headless shell: the
  full Chromium is no longer downloaded, and the build fails if a second
  browser finds its way in. The `chromium` wrapper drops the switches
  that ask for a window, which the headless shell cannot show anyway.
- Each agent has a box of its own in a workspace, because a box runs one
  image.
- `orca-box login` takes the agent to sign in as an argument:
  `orca-box login claude`, `orca-box login codex login`,
  `orca-box login pi`. A bare `orca-box login` opens a shell in the
  base image.

## [1.10.0]

### Changed
- pi comes from its standalone build on pi's GitHub release (checked
  against the release's SHA256SUMS) instead of npm. It carries its own
  runtime, as Claude Code does, and a broken new release of one of its
  npm dependencies can no longer break the image build.
- Claude Code comes from its native build on Anthropic's download
  channel, the one its own installer uses (checked against the
  release's manifest), instead of npm. The npm package depends on npm
  running its install script, which npm is moving away from by default.
  Codex stays on npm: its package is already its native build, with no
  install script.

### Fixed
- pi starts again in the Fedora image. Fedora's Node left out ICU's
  full data (`nodejs24-full-i18n`), so `Intl.Segmenter`, which pi's
  TUI uses as it starts, crashed Node with a segfault, and so would any
  other Node program that splits text into characters. The image has
  the data again, and its build checks `Intl.Segmenter` works. Rebuild
  with `orca-box update --agents` to get it.

## [1.9.0]

### Added
- Bun (and bunx) in the agent image, from Bun's own npm package, so the
  newest release comes with every rebuild.

### Changed
- The agent image is built on Fedora 45 instead of the Debian bookworm
  `node` image. Fedora carries the newest Podman and takes new versions
  as updates, so the containers in a box now run Podman 6 (was 4.3) with
  crun 1.31 and pasta networking, and every rebuild picks up the newest
  Podman, Compose, Node 24, Chromium and GitHub CLI. Rebuild with
  `orca-box update --agents` to get it.
- `docker compose` works in the box, as well as `docker-compose`.
  Compose comes from Fedora rather than Docker's apt repository.
- The box's idle check ignores Podman 6's network helpers (pasta,
  aardvark-dns), so they don't keep a box awake.

- The agent image is about 2 GB smaller (4.9 GB to 2.9 GB, with the
  browser and nested containers). It has one Chromium instead of
  three: the `chromium` command uses Playwright's build, not Fedora's
  package (which also brought GPU drivers and LLVM), and Node's
  Playwright is pinned to the version on PyPI, so Node and Python share
  one browser build. Python Playwright's driver runs on the image's
  Node instead of its own copy, yarn comes from npm instead of Fedora's
  74 MB package, and npm's cache is cleared.

### Fixed
- Node Playwright has its own browser in the image again. pip's
  `playwright` command replaced npm's on the PATH, so only the Python
  package's browser was installed, and Node Playwright couldn't launch
  whenever the two versions differed.

## [1.8.8]

### Added
- Setup starts a container engine that is installed but not running,
  instead of stopping with "no usable container engine": Docker Desktop
  on macOS and Windows, a stopped Podman machine on macOS, and on Linux
  the Docker service through systemd (rootless Docker, Docker Desktop, or
  the system service, where systemd asks for a password itself). A Podman
  machine that doesn't exist yet is not created.

## [1.8.7]

### Fixed
- On Windows, setup sets Orca's agent commands again. When Orca wasn't
  already running, setup started it and waited for it to exit, so the
  settings step never ran while Orca was open. Orca is now started and
  left to run.
- Setup says when Orca isn't running and its settings were left alone,
  instead of saying nothing.
- An agent Orca refuses to change no longer stops the others. The
  refusal and its reason are said for that agent, the rest are still
  changed, and the output shows which ones were.
- `configure-orca` warns when it can't read Orca's current agent
  commands. They can't be saved then, so `--unset` would put back the
  defaults rather than them.
- Uninstall gives Orca's reason when it can't reset the agent commands,
  instead of always saying Orca couldn't be reached.

## [1.8.6]

### Fixed
- An agent no longer exits without a word now and then when it is
  launched into a box that has sat idle for nearly
  `ORCA_BOX_IDLE_SECONDS`. The box's idle check could end the box in the
  moment between the launch finding it running and the agent starting in
  it, which killed the agent. A launch now tells the box it is coming, and
  the idle check says it is closing and looks once more before it ends the
  box: either it sees the launch and stays, or the launch waits for it to
  go and makes a new one. Boxes made by an older version keep the old
  check until they go idle.
- On Windows, adding orca-box's folder to your PATH works as it says.
  Setup no longer says "Added … to your PATH" every time (it split the
  PATH on `:`, so it never saw the folder already there); a user without a
  PATH of their own gets one instead of being told it was added; a `'` in
  the user name no longer breaks it; and entries such as
  `%USERPROFILE%\AppData\Local\Microsoft\WindowsApps` are no longer
  written back expanded. `orca-box setup --uninstall` now takes the folder
  off the PATH again.

## [1.8.5]

### Fixed
- Windows and musl (Alpine) copies update themselves. The updater asked
  the release for `orca-box-windows-x64` and `orca-box-linux-x64`, but the
  release publishes `orca-box-windows-x64.exe` and
  `orca-box-linux-x64-musl`, so a Windows copy found nothing and a musl
  copy downloaded the glibc build, which cannot run there. Both have to
  be updated by hand once, to this version.
- The README says that the musl builds need `libstdc++` and `libgcc`.

## [1.8.4]

### Fixed
- A box with nested containers goes idle after testcontainers has run in
  it. Podman 4.3 leaves the `conmon` of an exec session behind for good
  when the container is removed while the exec runs, which testcontainers'
  port check does every time, and the idle check counted those as
  containers still running. The idle check now ends a `conmon` whose
  container is gone.

## [1.8.3]

### Fixed
- Nested containers, tried for real in a 1.8.2 box, needed more:
  - the inner containers share the box's UTS namespace, because the
    box's seccomp profile refuses `sethostname`;
  - a nested box keeps `CAP_SYS_CHROOT`, without which seccomp refuses
    the `chroot` image builds need;
  - the box's storage is set with `rootless_storage_path`, which rootless
    Podman reads, instead of `graphroot`, which it ignored, so the images
    went to the default folder;
  - the folder for the Docker-compatible socket is made, so the service
    starts;
  - short image names resolve on Docker Hub;
  - `docker-compose` is Compose v2, from Docker's signed apt repository:
    bookworm's 1.29 failed against the socket;
  - Podman's pause process and network helper no longer keep a box from
    going idle.
  Rebuild the image (`orca-box update --agents`).

## [1.8.2]

### Fixed
- Nested containers start. In 1.8.1 the box's Podman could not start a
  container at all: the setuid `newuidmap` could not open `uid_map`
  (root in the box has no `CAP_DAC_OVERRIDE`), crun could not set
  Podman's default sysctls in a read-only `/proc/sys`, and the kernel
  refused a fresh `/proc` while the box's `/proc` had masked paths. The
  image's `newuidmap`/`newgidmap` lose their setuid bit and run with the
  capabilities the box hands its processes, the image clears
  `default_sysctls`, and a nested box gets `--security-opt
  unmask=/proc/*`. Rebuild the image (`orca-box update --agents`).

## [1.8.1]

### Fixed
- `orca-box setup` removes running boxes after it builds the agent image,
  as `orca-box setup --update` already did, so they use the new image.
  A box only switched images once it went idle, and one with an agent in
  it never does. `--keep-boxes` leaves them running; the background
  update always does. A failed build removes nothing.

## [1.8.0]

### Added
- Containers inside the boxes, for testcontainers, `docker-compose` and
  image builds: on Podman hosts each box gets a rootless Podman of its
  own, with `docker`, `docker-compose` and a Docker-compatible socket at
  `DOCKER_HOST`. It is on by default; `orca-box setup --no-nested` (or
  `ORCA_BOX_NESTED=0`) turns it off. The boxes keep
  `CAP_SETUID`/`CAP_SETGID` and go without `no-new-privileges` and
  SELinux labels while it is on, and only once the agent image has been
  rebuilt with Podman in it (`orca-box update --agents`). Docker hosts
  are unchanged.

### Changed
- One command: `orca-box setup`, `orca-box update`, `orca-box archive`,
  `orca-box login`, `orca-box configure-orca` and `orca-box install-orca`
  replace the separate `orca-box-*` commands, which setup takes away. An
  Archive Script that runs `~/.local/bin/orca-box-archive` needs changing
  to `orca-box archive`; the old names still work as the first argument.
- Updates are automatic: any run of `orca-box` starts
  `orca-box update --quiet` in the background, at most once an hour
  (`ORCA_BOX_AUTO_UPDATE=0` to turn it off). The update compares the
  installed program with the release's `SHA256SUMS` first, so it downloads
  nothing when there is nothing new. `--enable-auto` and `--disable-auto`
  are gone, and setup removes the systemd timer, launchd agent or
  scheduled task they made.
- The GitHub token comes from `gh auth token` alone, and is passed as both
  `GH_TOKEN` and `GH_ENTERPRISE_TOKEN` (with `GH_HOST`, if set). orca-box
  no longer reads gh's settings file or the macOS keychain itself.
- The lock on a workspace's box is a lock file with the holder's process
  id on every platform, instead of `flock`, `lockf` or a lock file
  depending on the platform.

### Fixed
- `orca-box install-orca --from FILE.zip` on macOS unpacks the zip. The
  installer told a zip from a disk image by the name it saved the download
  under, which never ends in `.zip`, so a zip was mounted as a disk image
  and failed. It now looks at the file's first bytes.
- The tests no longer pick up the GitHub token of whoever runs them.

## [1.7.23]

### Fixed
- Recreate the workspace container when Podman reports it as running but
  crun reports that it has stopped. Concurrent agent launches share the
  replacement container.

## [1.7.22]

### Fixed
- The Windows commands are `.cmd` files again. They were written into
  `%LOCALAPPDATA%\orca-box\bin` under their bare names, and neither
  cmd.exe nor PowerShell can start a file without an extension, so
  `orca-box-update` was not found when it was typed by name. The
  installer writes `orca-box-update.cmd` and the rest now, and takes the
  old files away.

## [1.7.21]

### Fixed
- The Orca settings are set on every platform. On Windows the program
  was installed one folder too deep
  (`%LOCALAPPDATA%\orca-box\orca-box\orca-box.exe` instead of
  `%LOCALAPPDATA%\orca-box\orca-box.exe`), so the command Orca was told
  to run pointed at a folder that is not the one the README (and the
  commands beside it) say.
- `--yolo` no longer stops at the first agent Orca refuses it for.
  Orca has no permission mode for pi, and refused the change; that
  ended the whole setting, so the other agents were left half done and
  the reason was reported as "couldn't reach Orca". The refusal is now
  said, per agent, and the rest of the settings are still made.
- A command with a path that has a space in it is quoted, so that the
  shell reads it as one word -- and the quoted path is recognized as
  ours again, so `--unset` and a second setup put back what was there
  before instead of losing it.
- The command is compared with the one that was set the way the
  platform compares paths: on Windows a path is the same path whatever
  its case, so `C:\Users\Me` and `c:\users\me` are the same program.

## [1.7.20]

### Added
- The agent image has a browser in it, so the skills that look at a page
  work: Chromium from Debian (with the shared libraries it needs -- a
  browser that was put into an image by hand cannot start, because half
  of it is missing), Playwright in Node and in Python with the browser
  it drives, and the fonts a page needs to be readable. The Playwright
  browsers are found in the home folder, so one an agent installs
  survives the box.
- The browser is started through a wrapper that turns Chromium's own
  sandbox off (the boxes drop every capability, so it cannot start; the
  container is the sandbox here) and gives every run a profile of its
  own (the boxes share one home folder, and two browsers with one
  profile refuse to start). The browser tools find it: it is named
  chromium, so it comes first on the PATH, and IMPECCABLE_BROWSER,
  CHROME_PATH and PUPPETEER_EXECUTABLE_PATH point at it.
- ~/.local/bin is on the PATH in a box, so a program the user installed
  once is found in every box.
- TMPDIR in a box points at a scratch folder of that box's own, in the
  home folder: the temporary files tools make survive the box, which
  /tmp does not.
- A box leaves a note in ~/.orca-box.md saying what survives and what
  does not, for the agents that work in it.
- ORCA_BOX_SHM_SIZE (1g): the shared memory a box gets. The default 64MB
  the engines give is too little for a browser.
- ORCA_BOX_BROWSER (1): set it to 0 to build the image without the
  browser and Playwright, for the images that do not want them.
- The boxes say which orca-box made them: the label orca.version on the
  container, ORCA_BOX_VERSION in the box's environment, and
  ORCA_BOX_IMAGE_VERSION (and the same label) in the image. A box made
  by an older orca-box says so when it is used, instead of the agent
  finding an older image and wondering about it.

### Fixed
- The browser in a box survives the box being thrown away and made
  again. A box is thrown away when nothing has been running in it for a
  couple of minutes, and the next launch makes a new one -- with an
  empty /tmp, and without anything the agent had put there. The home
  folder is a volume, so it survives; that is where the tools that have
  to outlive a box belong.

## [1.7.19]

### Fixed
- The host's GitHub credentials are found even when gh is not on the
  PATH. The token was only ever asked of the host's `gh`, and gh was
  only looked for on the PATH -- but the program is usually started by
  Orca, a desktop app whose PATH is a short one, and gh is then in
  /opt/homebrew/bin where Orca cannot see it. So the token was never
  found, nothing was passed to the boxes, and the agent's gh was not
  logged in. Updating and making new boxes could not help, because the
  token was never there to be passed on.
- The token is looked for where gh looks for it: in the environment, in
  the gh settings file (where gh writes it in plain text when there is
  no credential store), and in the credential store -- which the host's
  gh is asked for, and which the macOS keychain is asked about when
  there is no gh to ask.
- The host's gh is found where it is installed, not only on the PATH:
  Homebrew's folders, ~/.local/bin, the Windows install folders, and
  GH_PATH, which is the variable gh itself uses to say where it is.
- The gh host is passed with the token, so that gh in the box asks the
  host the host's gh was asked about.
- A box says when no GitHub token could be found on the host, and what
  to do about it, rather than leaving the agent with an unauthenticated
  gh to wonder about.

## [1.7.18]

### Fixed
- The gh token reaches the containers. The token was put in the
  program's own environment and passed to the engine by name (`-e
  GH_TOKEN`), but the engine takes the value of a variable it is given
  by name from the environment *it* is started with -- and a variable set
  in the program's environment is not in that one. So the containers got
  no token at all: the settings folder was mounted, but the token, which
  on macOS and Windows is in no file to mount, never arrived, and the
  agent's gh was not logged in. The values now go to the engine with
  it.
- A GitHub Enterprise host gets the token as GITHUB_ENTERPRISE_TOKEN,
  which is the name gh looks for there: gh ignores GH_TOKEN for an
  enterprise host, so the agent's gh was not logged in to it.
- The host's gh is asked for the token of the host it is logged in to,
  so the token and the host that goes with it agree.
- The gh settings folder is mounted only when there are credentials in
  it. An empty folder hid the credentials a box wrote to the shared
  home, so signing in inside a box (orca-box-login) was lost.

## [1.7.17]

### Fixed
- The macOS build runs on the Intel runner image. `macos-latest` is the
  arm64 image now, and the arm64 pool is much smaller, so the job waited
  a long time for a runner -- twenty-five minutes in one run -- before
  it started.

### Changed
- The CI does less: the program has no npm packages, so the jobs that
  only build it install no dependencies, the release no longer repeats
  the tests that have already run, and the Linux job builds every
  platform once instead of twice.

## [1.7.16]

### Changed
- The project moved to
  https://github.com/ggpwnkthx/orca-container-isolation, and the program
  looks for its releases and its updates there.

## [1.7.15]

### Added
- The GitHub credentials are a mount, and a mount is decided when the box
  is made. A box now carries a label saying whether it was made with
  them, and a launch into a box that has the wrong ones says so and
  says how to start a new box.

### Changed
- The gh token is asked of the host's gh and passed in the environment.
  gh keeps the token in the system credential store -- the keychain on
  macOS, the credential manager on Windows -- and falls back to a plain
  text file only where there is no credential store, so on macOS and
  Windows it was in no file to mount: the mounted folder carried the
  settings and not the token, and the agent found an unauthenticated gh.
  The token is passed by name, so it is not in the command line.
- The setup says what there is to share when `--gh-auth` is used: the
  host's credentials, a token in the environment, or nothing yet, and
  what to do about it.
- The login box gets the GitHub credentials too, so `gh` works in it.

## [1.7.14]

### Added
- The README has a one-line install command for every platform:
  paste it and the program installs itself.

### Changed
- Podman is refused on Windows. The boxes need Docker Desktop's path
  layout and Linux user ids, which Podman's machine does not have, so
  the installer says so and points at Docker Desktop instead of
  failing later, as a box that will not start.

## [1.7.13]

### Changed
- The CI has one job for the program itself and one job for
  each platform's build, and the release is made only when all of
  them have passed.

## [1.7.12]

### Fixed
- The container engine is looked up on the PATH and started by
  its full path, and by its name as well, so that Windows finds it
  whichever way the system resolves a program.

### Changed
- The tests say whether the mock engine itself runs, so that a
  failure says which part is at fault.

## [1.7.11]

### Fixed
- The container engine was found by name, and Windows does not
  always add the .exe extension when a program is started, so it was
  never found there. It is looked up on the PATH and started by its
  full path now.

### Changed
- The release is made with the tag that gh makes, and says in the
  annotations why it could not be made.

## [1.7.10]

### Changed
- The CI no longer copies the test output into the annotations;
  the job log has it.
- A release is now made for every version that reaches the main
  branch: the release workflow makes the tag and attaches the
  executables and their checksums.

## [1.7.9]

### Fixed
- The programs the box starts are now found on the PATH and
  started by their full path, so that Windows finds them without having
  to guess the extension.

## [1.7.8]

### Changed
- The tests say what the program answered when the container engine
  was not called, so that a failure says why.

## [1.7.7]

### Changed
- The CI runs the tests with a longer timeout, so a slow machine
  does not fail them.

## [1.7.6]

### Changed
- The tests follow git for the .git directory too, and for the
  folders inside it, which are joined the way the system writes them.

## [1.7.5]

### Changed
- The tests follow git for the worktree's path now: git writes it
  with the real name of every folder (Windows names its temporary
  folders in the short form) and with forward slashes.

## [1.7.4]

### Fixed
- On Windows the program found no programs at all: the programs
  there have a .exe extension, and only the name without it was looked
  for. The container engine was never found there.

### Changed
- The tests run on every platform now: they no longer expect the
  Linux paths, and the parts that need a shell or a unix socket are
  skipped where there is none.

## [1.7.3]

### Fixed
- Asking the program for help no longer sets it up first: a copy
  that has not been set up yet prints its usage and stops, instead of
  building the agent image and installing the app first.

## [1.7.2]

### Changed
- The README and CONTRIBUTING describe macOS, Windows and the
  program that installs itself.

## [1.7.1]

### Added
- Tests for the command resolution, the platform helpers, the macOS
  and Windows paths, and a mock container engine that is a program, so
  the tests run on Windows too.

## [1.7.0]

### Added
- The release carries an executable for every platform: Linux (x64
  and arm64, glibc and musl), macOS (Apple silicon and Intel) and
  Windows.

### Fixed
- `build.sh` no longer needs `readlink -f` and `sha256sum`, which
  macOS doesn't have.

## [1.6.1]

### Fixed
- The worktree is found with older versions of git too (before 2.31,
  which introduced `--path-format`).
- The program no longer shells out to `rm`, `mv` and `cp`, which
  Windows doesn't have.
- The login box falls back to the ordinary network when the engine
  has no host network (Docker Desktop on macOS, unless it is turned on).

## [1.6.0]

### Added
- **macOS support.** The program now runs on macOS as well as on
  Linux:
  - the Orca app is installed from the release's disk image: the
    image is mounted and `Orca.app` is copied to `~/Applications`
    (`ORCA_APP_DIR`)
  - the daily update is a launchd agent (`~/Library/LaunchAgents`)
    instead of a systemd timer
  - the per-workspace lock uses `lockf` (macOS) as well as `flock`
    (Linux), and falls back to a lock file of its own when neither is
    there
  - the name a command was called by is read from `ps`, since macOS
    has no `/proc`
  - `~/.local/bin` is not on the PATH by default on macOS, so the
    setup says how to add it

## [1.5.0]

### Added
- **Windows support.** The program now runs on Windows as well as on
  Linux and macOS:
  - a Windows drive becomes a folder inside the box, so the worktree
    at `C:\Users\me\project` is mounted at `/c/Users/me/project`
  - the commands are small `.cmd` files, because Windows cannot run
    a program through a link; a command can also be named as the first
    argument, which is how Orca starts them
  - the Orca app is installed from the release's installer, which is
    downloaded, checked and then run
  - the daily update is a task in the Task Scheduler
  - git is told to trust the worktree, because the files Docker
    Desktop shares with its virtual machine belong to root in the container

## [1.4.0]

### Changed
- **The program is installed by downloading it.** The release carries
  one executable per platform, and people download the one for their
  machine and run it: it copies itself into place, builds the agent
  image, installs the Orca app and points Orca's agents at orca-box.
  There is no bootstrapper script any more, so nothing needs Bun or
  curl on the machine that runs it.

### Fixed
- **The program had two entry behaviours, decided by the name it was
  called by.** A downloaded copy set itself up; a copy renamed to
  `orca-box` did not, and said something confusing instead. The two
  questions are now answered separately: the name says which command to
  run, and whether the file is the installed program says whether it has
  to be set up first. A copy that has not been set up now sets itself up
  and then does what was asked.

## [1.3.2]

### Added
- `ORCA_BOX_NO_NEW_PRIVILEGES` turns the `no-new-privileges`
  security option off, for engines that don't know it (some Docker
  Desktop versions on macOS). The setup works out whether the engine
  accepts it.

## [1.3.1]

### Changed
- The settings and Orca's own data are found where the platform
  keeps them: the XDG folders, ~/Library/Application Support or
  %APPDATA%.

## [1.3.0]

### Added
- The Orca app is installed the way the platform does it: an
  AppImage on Linux, an application bundle from the release's disk
  image on macOS, and the release's installer on Windows.

## [1.2.1]

### Fixed
- The self-update now checks the download against the checksum the
  release publishes, and refuses an update that doesn't match.

## [1.2.0]

### Added
- The self-update fetches the release asset for the machine it runs
  on, instead of the Linux one.
- The daily update is a launchd agent on macOS and a task in the
  Task Scheduler on Windows, instead of a systemd timer.

## [1.1.1]

### Fixed
- The program now knows which command it was started as on every
  platform: the name in the environment (Windows), the first word of
  the command line (Linux and macOS) or the program itself.

## [1.1.0]

### Added
- A GitHub Actions workflow that typechecks, tests and builds every push.
- A release workflow: tag `v1.2.3` and the executables are attached to the
  GitHub Release, with their checksums.
- A test suite (`bun test`) that runs against a mock container engine and a
  mock Orca daemon, so it needs nothing installed.
- `orca-box-update` now reports versions rather than hashes.

### Fixed
- The agent image builds on arm64: the GitHub CLI was pinned to the amd64
  build, so `gh` in the box was the wrong architecture. It now comes from
  the official apt repository the GitHub CLI maintainers publish, which has
  a package per architecture: apt picks the right one, so there is no
  architecture to detect and no per-architecture checksum to maintain.
- `fd` is linked in the box. Debian installs it as `fdfind`, and the agents
  ask for `fd`.
- `orca-box-update --disable-auto` no longer fails on a system without
  systemd.
- Finding a program no longer shells out to `which`, which isn't installed
  on every system, and a missing program no longer crashes the program.
- The installer no longer asks for `python3`; nothing needs it any more.
- On a system without FUSE, Orca is extracted instead of mounted, so the
  menu entry works.

### Changed
- **The project moved from a gist to this repository.**
- **The implementation is now TypeScript, running on Bun.** The bash
  sources and the Python helpers are gone; the program is built from `src/`
  into a single self-contained executable.
- **Everything installs into the user's own space.** The bootstrapper puts
  Bun in `~/.bun` if it isn't there, and the program, the commands, the
  settings and the Orca app all go under the user's home directory.
  Nothing needs `sudo`.
- `orca-box-update` fetches the latest *release* rather than the latest
  revision of a branch, so a broken `main` can never reach users.
- musl builds (Alpine) are released alongside the glibc ones, and the
  installer picks the right one.
- Internal: the platform, the paths, the commands and the release
  information moved into modules of their own, so the rest of the program
  asks one place where it is running.

## [1.0.0]

The last release made as a gist.

- One container per Orca workspace, for Claude Code, Codex and pi.
- Read-only `.git` by default; `ORCA_BOX_GIT=rw` lets agents stage and
  commit while keeping hooks and git config read-only.
- The host's skills are mounted into the box read-only, and appear in it
  live: a skill installed while a box runs shows up without a restart.
- The Orca app is installed and updated, with an application-menu entry.
- `orca-box-login` signs in to the agents once, for every box.
- `orca-box-update` self-updates, and can refresh the agent image and the
  Orca app at the same time.
