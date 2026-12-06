/**
 * Tests for orca-box.
 *
 * These run against a mock container engine and a mock Orca daemon, so
 * nothing here needs Podman, Docker or Orca installed.
 *
 *   bun test
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync, symlinkSync, chmodSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { releaseInfo, sha512FromYml } from "../src/lib/release.ts";
import { assetNames } from "../src/lib/app.ts";
import { hasCommand, findCommand } from "../src/lib/which.ts";
import { findGh } from "../src/lib/gh.ts";
import { hasSubidRange, orcaCommandPrefix, quoteCommandPath } from "../src/lib/setup.ts";
import { BoxLock } from "../src/lib/box.ts";
import { macAssetNames } from "../src/lib/macapp.ts";
import { isMac, isMusl, isWindows, programAsset, programAssetUrl } from "../src/lib/platform.ts";
import { containerPath } from "../src/lib/hostpath.ts";

const MOCKS = join(import.meta.dir, "mocks");

/** A program that is on every system: sh on POSIX, cmd on Windows. */
const A_PROGRAM = isWindows() ? "cmd" : "sh";

let work: string;
let home: string;
let repo: string;
let bin: string;
/**
 * A PATH with the engine and git in it, and no gh.
 *
 * A desktop app -- Orca -- starts the program with a PATH of its own,
 * which is a short one: gh, which most people install somewhere else,
 * is not on it. The folder is what the program is given to find things
 * in, and gh is deliberately not in it.
 */
let noGhBin: string;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "orca-box-test-"));
  home = join(work, "home");
  repo = join(work, "repo");
  bin = join(work, "bin");
  mkdirSync(bin, { recursive: true });
  // The mock engine is a program, so that it can be started the same way
  // on every platform: a .cmd file cannot be started without a shell.
  buildMock("podman", join(bin, mockName("podman")));
  buildMock("curl", join(bin, mockName("curl")));
  buildMock("gh", join(bin, mockName("gh")));
  // The same engine, in a folder without gh in it.
  noGhBin = join(work, "bin-no-gh");
  mkdirSync(noGhBin, { recursive: true });
  copyFileSync(join(bin, mockName("podman")), join(noGhBin, mockName("podman")));
  chmodSync(join(noGhBin, mockName("podman")), 0o755);
  const git = findCommand("git");
  if (git) symlinkSync(git, join(noGhBin, "git"));
  mkdirSync(join(home, ".agents", "skills", "demo"), { recursive: true });
  mkdirSync(join(home, ".claude", "skills"), { recursive: true });
  mkdirSync(join(home, ".config", "gh"), { recursive: true });
  // On Windows the GitHub CLI keeps its credentials under %APPDATA%.
  mkdirSync(join(home, "AppData", "Roaming", "GitHub CLI"), { recursive: true });
  writeFileSync(join(home, ".agents", "skills", "demo", "SKILL.md"), "skill\n");
  mkdirSync(repo, { recursive: true });
  Bun.spawnSync(["git", "init", "-q", repo]);
  Bun.spawnSync(["git", "-C", repo, "config", "user.email", "test@example.com"]);
  Bun.spawnSync(["git", "-C", repo, "config", "user.name", "Test"]);
  Bun.spawnSync(["git", "-C", repo, "commit", "-q", "--allow-empty", "-m", "init"]);
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

/** The name an executable has on this platform. */
function mockName(name: string): string {
  return process.platform === "win32" ? `${name}.exe` : name;
}

/**
 * Put a built program where the setup would put it.
 *
 * The program only behaves like the tool once it is installed: a copy
 * that is not installed sets itself up first.
 */
function installProgram(source: string): string {
  const dir = join(home, ".local", "share", "orca-box");
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, "orca-box");
  copyFileSync(source, dest);
  chmodSync(dest, 0o755);
  return dest;
}

/** Build one of the mock programs into an executable. */
function buildMock(name: string, out: string): void {
  const built = Bun.spawnSync(
    [
      process.execPath,
      "build",
      "--compile",
      "--outfile",
      out,
      join(MOCKS, `${name}.ts`),
    ],
    { stdout: "ignore", stderr: "inherit" },
  );
  if (built.exitCode !== 0) {
    throw new Error(`couldn't build the ${name} mock`);
  }
}

/**
 * This process's environment, without what would leak the host's own
 * GitHub login into the program under test: gh reads these first.
 */
function hostEnv(): Record<string, string | undefined> {
  const env = { ...process.env };
  for (const key of ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GH_HOST", "GH_CONFIG_DIR"]) {
    delete env[key];
  }
  return env;
}

/** Run the program with the mock engine, capturing the engine's log. */
function run(args: string[], env: Record<string, string> = {}): {
  output: string;
  log: string;
  envLog: string;
  code: number;
  path: string;
} {
  const log = join(work, "engine.log");
  const envLog = join(work, "engine-env.log");
  writeFileSync(log, "");
  writeFileSync(envLog, "");
  // The mock engine remembers what it has built, in a file of its own.
  rmSync(`${log}.built`, { force: true });
  const path = `${bin}${delimiter}${process.env.PATH ?? ""}`;
  const proc = Bun.spawnSync(
    [process.execPath, join(import.meta.dir, "..", "src", "main.ts"), ...args],
    {
      cwd: repo,
      env: {
        ...hostEnv(),
        HOME: home,
        // Windows asks for the home folder under another name.
        USERPROFILE: home,
        HOMEDRIVE: "",
        HOMEPATH: "",
        // And for the settings and the app data under others.
        XDG_CONFIG_HOME: join(home, ".config"),
        APPDATA: join(home, "AppData", "Roaming"),
        LOCALAPPDATA: join(home, "AppData", "Local"),
        PATH: path,
        FAKE_LOG: log,
        FAKE_ENV_LOG: envLog,
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  return {
    output: `${new TextDecoder().decode(proc.stdout)}${new TextDecoder().decode(proc.stderr)}`,
    log: readFileSync(log, "utf8"),
    envLog: readFileSync(envLog, "utf8"),
    code: proc.exitCode ?? 0,
    path,
  };
}

describe("the agent image", () => {
  test("the Containerfile is embedded and complete", async () => {
    const { containerfile } = await import("../src/assets/assets.ts");
    const text = containerfile();
    // Fedora, for the newest Podman, Compose and Node 24 on every rebuild.
    expect(text).toContain("FROM registry.fedoraproject.org/fedora:");
    expect(text).toContain("nodejs24");
    // ICU's full data: without it Intl.Segmenter segfaults Node, and pi with it.
    expect(text).toContain("nodejs24-full-i18n");
    expect(text).toContain("new Intl.Segmenter(");
    expect(text).toContain("useradd --uid 1000");
    // Docker builders can restrict namespace creation even when bwrap is installed.
    expect(text).toMatch(/^RUN bwrap --version$/m);
    expect(text).not.toContain("--unshare-all");
    // Bun, with its install script, which puts the native binary in place.
    expect(text).toMatch(/npm install -g bun\b/);
    // The image says what it is: the base, the harnesses are built on it.
    expect(text).toContain("LABEL orca.role=base");
  });

  test("the harnesses have an image of their own", async () => {
    const { harnessContainerfile } = await import("../src/assets/assets.ts");
    const text = harnessContainerfile();
    // One stage per agent, each one on top of the base image.
    expect(text).toContain("ARG BASE_IMAGE");
    expect(text).toContain("FROM ${BASE_IMAGE} AS claude");
    expect(text).toContain("FROM ${BASE_IMAGE} AS codex");
    expect(text).toContain("FROM ${BASE_IMAGE} AS pi");
    // The agents are not in the base image: they are only here.
    const { containerfile } = await import("../src/assets/assets.ts");
    expect(containerfile()).not.toContain("@openai/codex");
    expect(containerfile()).not.toContain("downloads.claude.ai");
    expect(containerfile()).not.toContain("earendil-works/pi");
    // Claude Code is its native build, checked against its release's manifest.
    expect(text).toContain("https://downloads.claude.ai/claude-code-releases");
    expect(text).toContain('echo "$checksum  /usr/local/bin/claude" | sha256sum -c -');
    expect(text).not.toContain("@anthropic-ai/claude-code");
    expect(text).toContain("@openai/codex");
    // pi is its standalone build, checked against its release's checksums.
    expect(text).toContain("https://github.com/earendil-works/pi/releases/latest/download");
    expect(text).toContain('grep " $tarball\\$" SHA256SUMS | sha256sum -c -');
    expect(text).toContain("ln -s /opt/pi/pi /usr/local/bin/pi");
    expect(text).not.toContain("pi-coding-agent");
  });

  test("Podman for nested containers is only in the image when asked for", async () => {
    const { containerfile } = await import("../src/assets/assets.ts");
    const text = containerfile();
    expect(text).toContain("ARG ORCA_BOX_NESTED=0");
    expect(text).toContain('if [ "$ORCA_BOX_NESTED" = "1" ]');
    expect(text).toContain("podman podman-docker fuse-overlayfs");
    // Podman 5 and later have no slirp4netns: pasta is the network.
    expect(text).toContain("passt docker-compose");
    expect(text).not.toContain("slirp4netns");
    // The box's seccomp refuses sethostname; Docker Hub for short names.
    expect(text).toContain('utsns = \"host\"');
    expect(text).toContain('unqualified-search-registries = [\"docker.io\"]');
    expect(text).toContain("node:1:999");
    // Setuid helpers can't open uid_map without CAP_DAC_OVERRIDE, and
    // the box's /proc/sys is read-only.
    expect(text).toContain("chmod 0755 /usr/bin/newuidmap /usr/bin/newgidmap");
    expect(text).toContain("setcap -r /usr/bin/newuidmap");
    expect(text).toContain("default_sysctls = []");
  });

  test("the GitHub CLI comes from a repository, not a tarball", async () => {
    // A tarball has to be fetched for the right architecture, which means
    // detecting the architecture and keeping a checksum per architecture.
    // Fedora's repository has one package per architecture and dnf picks
    // the right one, so there is nothing to detect.
    const { containerfile } = await import("../src/assets/assets.ts");
    const text = containerfile();
    expect(text).toContain("git gh ripgrep");
    expect(text).not.toMatch(/linux_(amd64|arm64)/);
    expect(text).not.toMatch(/uname -m/);
  });

  test("the image has a browser, and Playwright to drive it", async () => {
    const { containerfile } = await import("../src/assets/assets.ts");
    const text = containerfile();
    // One Chromium, Playwright's; its shared libraries come from Fedora.
    expect(text).toContain("chromium");
    expect(text).toContain("nspr nss");
    expect(text).not.toMatch(/dnf -y install[^\n]*\\\n\s+chromium/);
    // Node's Playwright is pinned to Python's, so one browser build serves
    // both, and Python's driver runs on the image's Node.
    expect(text).toContain('npm install -g --ignore-scripts "playwright@$version"');
    expect(text).toContain('ln -sf /usr/bin/node "$driver/node"');
    expect(text).toContain("-fonts");
    // Playwright, for the skills that drive a browser.
    expect(text).toContain("playwright");
    // npm's own CLI: pip's playwright command replaces npm's on the PATH.
    expect(text).toContain('node "$root/playwright/cli.js" install --only-shell chromium');
    // The agents look for the browsers in the home folder, which is a
    // volume: a browser an agent installs there survives the box.
    expect(text).toContain("PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright");
    // The browser tools look for these.
    expect(text).toContain("IMPECCABLE_BROWSER=");
    expect(text).toContain("CHROME_PATH=");
    expect(text).toContain("PUPPETEER_EXECUTABLE_PATH=");
    // The user's own tools are on the PATH in every box.
    expect(text).toContain("PATH=/home/node/.local/bin");
  });

  test("the image has one browser, and it is the headless shell", async () => {
    const { containerfile } = await import("../src/assets/assets.ts");
    const text = containerfile();
    // Only the headless shell is downloaded: the full Chromium is not, so
    // there is no second browser in the image for the tools to disagree
    // about.
    expect(text).toContain("--only-shell chromium");
    expect(text).not.toMatch(/install chromium\b/);
    // The build fails when there is more than one browser in the image.
    expect(text).toContain("chromium_headless_shell-*");
    expect(text).toContain("test \"$(printf '%s\\n' \"$browsers\" | grep -c .)\" -eq 1");
    // And when a full Chromium is in there as well.
    expect(text).toContain("-name 'chromium-*'");
  });

  test("the browser wrapper is embedded", async () => {
    const { chromiumWrapper } = await import("../src/assets/assets.ts");
    const script = chromiumWrapper();
    // The box drops every capability, so Chromium's own sandbox cannot
    // start: the wrapper turns it off.
    expect(script).toContain("--no-sandbox");
    // Every run gets a profile of its own: the boxes share one home.
    expect(script).toContain("--user-data-dir");
    // The browser in the image is the headless shell: it is headless
    // already, and it does not know the new headless mode.
    expect(script).toContain("--headless | --headless=*");
    expect(script).not.toContain("--headless=new");
    // Playwright's Chromium: the image has one browser, not two.
    expect(script).toContain("/usr/local/lib/chromium/chrome");
  });

  test("the image has box-browser, for the states the host exports", async () => {
    const { containerfile, boxBrowserHelper } = await import("../src/assets/assets.ts");
    // The helper is copied into the image beside the browser wrapper.
    expect(containerfile()).toContain("COPY box-browser.cjs /usr/local/bin/box-browser");
    const helper = boxBrowserHelper();
    // It reads Playwright storageState files, and writes a cookie jar
    // curl can read (HttpOnly cookies included: they are the session).
    expect(helper).toContain("storageState");
    expect(helper).toContain("#HttpOnly_");
    expect(helper).toContain("ORCA_BOX_BROWSER_AUTH_DIR");
  });

  test("every file the Containerfile copies is in the build context", async () => {
    // The base image is built from a folder of its own, made for the
    // build: a COPY whose file is not written into that folder fails the
    // build on the user's machine, and nothing else here builds an image.
    const { containerfile, harnessContainerfile } = await import("../src/assets/assets.ts");
    const { baseContextFiles } = await import("../src/lib/images.ts");
    const copied = (text: string): string[] =>
      text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("COPY "))
        .map((line) => line.split(/\s+/)[1] ?? "");
    const context = baseContextFiles().map((file) => file.name);

    for (const source of copied(containerfile())) {
      expect(context).toContain(source);
    }
    // And nothing is written into the context that the recipe never uses.
    for (const name of context) {
      if (name === "Containerfile") continue;
      expect(copied(containerfile())).toContain(name);
    }
    // The harness images copy nothing: they are the base plus one agent.
    expect(copied(harnessContainerfile())).toEqual([]);
  });

  test("the skill folders are the ones each agent reads", async () => {
    const { SKILL_DIRS, SKILL_LINKS, SKILLS_DIR, SKILLS_MOUNT_DIR } = await import("../src/lib/skills.ts");
    expect(SKILL_DIRS).toEqual([
      ".agents/skills",
      ".claude/skills",
      ".codex/skills",
      ".pi/agent/skills",
    ]);
    // One folder on the host, wherever the agents look for them in the box.
    expect(SKILLS_DIR.endsWith(join(".agents", "skills"))).toBe(true);
    // It is mounted once, and the other places are links to that mount:
    // a harness that reads two of them (pi reads .pi and .agents) would
    // otherwise find every skill twice and call it a collision.
    expect(SKILLS_MOUNT_DIR).toBe(".agents/skills");
    expect(SKILL_LINKS).toEqual([
      { dir: ".claude/skills", target: "../.agents/skills" },
      { dir: ".codex/skills", target: "../.agents/skills" },
      { dir: ".pi/agent/skills", target: "../../.agents/skills" },
    ]);
    expect([SKILLS_MOUNT_DIR, ...SKILL_LINKS.map((link) => link.dir)].sort()).toEqual(
      [...SKILL_DIRS].sort(),
    );
  });
});

describe("the images", () => {
  test("a harness image is the base image with the harness's tag", async () => {
    const { harnessImage } = await import("../src/lib/images.ts");
    const before = process.env.ORCA_BOX_IMAGE;
    try {
      process.env.ORCA_BOX_IMAGE = "localhost/orca-agents:latest";
      expect(harnessImage("claude")).toBe("localhost/orca-agents:latest-claude");
      // An image without a tag gets one.
      process.env.ORCA_BOX_IMAGE = "localhost/orca-agents";
      expect(harnessImage("codex")).toBe("localhost/orca-agents:codex");
      // A port in the name is not a tag.
      process.env.ORCA_BOX_IMAGE = "localhost:5000/orca";
      expect(harnessImage("pi")).toBe("localhost:5000/orca:pi");
    } finally {
      if (before === undefined) delete process.env.ORCA_BOX_IMAGE;
      else process.env.ORCA_BOX_IMAGE = before;
    }
  });

  test("the offline catalog lists Orca commands independently of image support", () => {
    const result = run(["harnesses", "--json"]);
    expect(result.code).toBe(0);
    expect(result.log).toBe("");
    const catalog = JSON.parse(result.output);
    expect(catalog.tag).toMatch(/^v[0-9]/);
    expect(catalog.commit).toMatch(/^[a-f0-9]{40}$/);
    expect(catalog.harnesses.filter((h: { recipe?: string }) => h.recipe)
      .map((h: { id: string }) => h.id)).toEqual(["claude", "codex", "pi"]);
    expect(catalog.harnesses).toContainEqual(expect.objectContaining({
      id: "rovo", detect: ["acli"], launch: ["acli", "rovodev", "run"],
    }));
    expect(run(["harnesses"]).output).toMatch(/rovo +acli rovodev run +needs image/);
  });
});

describe("the release lookup", () => {
  test("it reads the tag, URL and digest", async () => {
    const info = await releaseInfo(
      {
        tag_name: "v1.2.3",
        assets: [
          {
            name: "orca-linux.AppImage",
            browser_download_url: "https://example/orca-linux.AppImage",
            digest: "sha256:abc123",
          },
          { name: "latest-linux.yml", browser_download_url: "https://example/latest-linux.yml" },
        ],
      },
      { asset: "orca-linux.AppImage", yml: "latest-linux.yml" },
    );
    expect(info.version).toBe("v1.2.3");
    expect(info.url).toBe("https://example/orca-linux.AppImage");
    expect(info.sha256).toBe("abc123");
    expect(info.ymlUrl).toBe("https://example/latest-linux.yml");
  });

  test("it copes with a release that publishes no digest", async () => {
    const info = await releaseInfo(
      {
        tag_name: "v1.0.0",
        assets: [{ name: "orca-linux.AppImage", browser_download_url: "https://example/a" }],
      },
      { asset: "orca-linux.AppImage", yml: "latest-linux.yml" },
    );
    expect(info.sha256).toBe("");
  });

  test("it picks the asset for this architecture", () => {
    const { asset } = assetNames();
    if (isMac()) {
      expect(asset).toMatch(/^orca-macos-(x64|arm64)\.dmg$/);
    } else if (isWindows()) {
      expect(asset).toBe("orca-windows-setup.exe");
    } else {
      expect(asset).toMatch(/^orca-linux(-arm64)?\.AppImage$/);
    }
  });
});

describe("the checksum from latest-linux.yml", () => {
  test("it finds the sha512 of the asset", () => {
    const yml = [
      "version: 1.0.0",
      "files:",
      "  - url: other.AppImage",
      "    sha512: OTHERHASH",
      "  - url: orca-linux.AppImage",
      "    sha512: WANTEDHASH",
      "  - url: third.AppImage",
      "    sha512: THIRDHASH",
    ].join("\n");
    expect(sha512FromYml(yml, "orca-linux.AppImage")).toBe("WANTEDHASH");
  });

  test("it returns nothing when the asset is not listed", () => {
    const yml = "files:\n  - url: other.AppImage\n    sha512: OTHERHASH\n";
    expect(sha512FromYml(yml, "orca-linux.AppImage")).toBe("");
  });
});

/**
 * The worktree as the program sees it.
 *
 * Git gives the path, with the real name of every folder (on Windows
 * the temporary folder may be named in the short form, RUNNER~1, and
 * git writes the long one) and with forward slashes.
 */
function worktreePath(): string {
  const top = Bun.spawnSync(
    ["git", "-C", repo, "rev-parse", "--show-toplevel"],
    { stdout: "pipe", stderr: "ignore", stdin: "ignore" },
  );
  const out = new TextDecoder().decode(top.stdout).trim();
  return (out || repo).replace(/\\/g, "/");
}

/**
 * The .git directory, as the program sees it.
 *
 * Git gives this one too, with forward slashes; the folders inside it
 * are then joined the way the system writes them.
 */
function gitCommonDir(): string {
  const dir = Bun.spawnSync(
    ["git", "-C", repo, "rev-parse", "--path-format=absolute", "--git-common-dir"],
    { stdout: "pipe", stderr: "ignore", stdin: "ignore" },
  );
  const out = new TextDecoder().decode(dir.stdout).trim();
  return out || `${worktreePath()}/.git`;
}

/** Where the GitHub CLI keeps its credentials, as the program looks for them. */
function ghDir(): string {
  if (isWindows()) return join(home, "AppData", "Roaming", "GitHub CLI");
  return join(home, ".config", "gh");
}

/**
 * Put a hosts.yml in the test home, and return the way to take it away.
 *
 * The file is what says the host's gh is set up, with settings to share.
 */
function writeHosts(host: string): () => void {
  const dir = ghDir();
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "hosts.yml");
  writeFileSync(file, `${host}:\n    user: test\n    git_protocol: ssh\n`);
  return () => rmSync(file, { force: true });
}

/**
 * The engine's log, and what the program said.
 *
 * Both are looked at, so that a failure says why the engine was not
 * called: the program usually explains itself on stderr.
 */
function engineLog(result: {
  log: string;
  output: string;
  code: number;
  path: string;
}): string {
  let mocks = "";
  try {
    mocks = readdirSync(bin).join(", ");
  } catch {
    mocks = "(none)";
  }
  return `${result.log}\n(exit ${result.code})\nPATH ${result.path}\nmocks: ${mocks}\n${result.output}`;
}

describe("running a box", () => {
  test("a supplied image uses the catalog command for workspace and login launches", () => {
    const config = join(work, "rovo-config");
    const dir = join(config, "orca-box", "harnesses.d");
    mkdirSync(dir, { recursive: true });
    const image = "localhost/rovo:test";
    writeFileSync(join(dir, "rovo.json"), JSON.stringify({ image }));
    const env = { XDG_CONFIG_HOME: config, FAKE_EXISTING: "0" };

    const launch = run(["rovo", "--help"], env);
    expect(launch.code).toBe(0);
    expect(launch.log).toContain(`${image} bash -c`);
    expect(launch.log).toMatch(/--name orca-[^ ]+-rovo-[a-f0-9]+ /);
    expect(launch.log).toContain(" acli rovodev run --help");
    expect(launch.log).not.toContain("PODMAN build");
    const login = run(["login", "rovo", "one argument"], { ...env, FAKE_IMAGE_MISSING: "1" });
    expect(login.code).toBe(0);
    expect(login.log).toContain(`PODMAN pull ${image}`);
    expect(login.log).toContain(`-it ${image} acli rovodev run one argument`);

    const ordinary = run(["acli", "jira"], env);
    expect(ordinary.code).toBe(0);
    expect(ordinary.log).toContain("localhost/orca-agents:latest bash -c");
    expect(ordinary.log).toContain(" acli jira");
    expect(ordinary.log).not.toContain(image);
    const unconfigured = run(["login", "rovo"], { XDG_CONFIG_HOME: join(work, "empty-config") });
    expect(unconfigured.log).toContain("-it localhost/orca-agents:latest rovo");
  });

  test("invalid image mappings report the file before running an image", () => {
    const config = join(work, "invalid-config");
    const dir = join(config, "orca-box", "harnesses.d");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "rovo.json");
    writeFileSync(path, '{"image":"--help"}');
    const bad = run(["login", "rovo"], { XDG_CONFIG_HOME: config });
    expect(bad.code).not.toBe(0);
    expect(bad.output).toContain(path);
    expect(bad.log).not.toContain("PODMAN run");
  });

  test("the mock engine runs", () => {
    // The program starts the engine by name; the mock has to work.
    const log = join(work, "mock.log");
    const proc = Bun.spawnSync([join(bin, mockName("podman")), "info"], {
      env: { ...process.env, FAKE_LOG: log },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(`exit ${proc.exitCode}\\n${new TextDecoder().decode(proc.stderr)}`).toBe(
      "exit 0\\n",
    );
    expect(readFileSync(log, "utf8")).toContain("PODMAN info");
  });

  test("it runs the agent in the workspace's box", () => {
    // The box is made here, so the log says which worktree it is for.
    const result = run(["claude"], { FAKE_EXISTING: "0" });
    expect(engineLog(result)).toContain("PODMAN exec -i");
    expect(engineLog(result)).toContain(worktreePath());
  });

  test("each agent runs in an image of its own", () => {
    const claude = run(["claude"], { FAKE_EXISTING: "0" });
    expect(claude.log).toContain("localhost/orca-agents:latest-claude");
    // The box is named after the agent too: a box runs one image, so the
    // agents do not fight over one.
    expect(claude.log).toMatch(/--name orca-[a-z0-9-]+-claude /);
    const codex = run(["codex"], { FAKE_EXISTING: "0" });
    expect(codex.log).toContain("localhost/orca-agents:latest-codex");
    expect(codex.log).toMatch(/--name orca-[a-z0-9-]+-codex /);
    // Everything else runs in the base image, which has no agent in it.
    const bash = run(["bash"], { FAKE_EXISTING: "0" });
    expect(bash.log).toContain("localhost/orca-agents:latest ");
    expect(bash.log).not.toContain("localhost/orca-agents:latest-");
  });

  test("the harness image is built when it isn't there", () => {
    // The image says which base it was made from: a base that has been
    // built again has a new id, and the harness image is built again.
    const result = run(["claude"], { FAKE_EXISTING: "0", FAKE_IMAGE_BASE: "an-older-base" });
    expect(result.log).toContain("PODMAN build --target claude");
    expect(result.log).toContain("--build-arg BASE_IMAGE=localhost/orca-agents:latest");
    expect(result.log).toContain("-t localhost/orca-agents:latest-claude");
    expect(result.code).toBe(0);
  });

  test("the base image is built when it isn't there", () => {
    const result = run(["claude"], { FAKE_EXISTING: "0", FAKE_IMAGE_MISSING: "1" });
    expect(result.log).toContain("PODMAN build");
    expect(result.log).toContain("-t localhost/orca-agents:latest");
    expect(result.code).toBe(0);
  });

  test("an existing box is reused, not recreated", () => {
    const { log } = run(["claude"]);
    expect(log).not.toContain("PODMAN run -d");
  });

  test("a box Podman reports as running is replaced if crun says it is stopped", () => {
    const result = run(["pi", "--model", "test-model"], {
      FAKE_EXEC_FAILURE: "stale",
    });
    const actions = result.log
      .split("\n")
      .filter((line) => /^PODMAN (rm -f|run -d|exec -i) /.test(line))
      .map((line) => line.split(" ")[1]);
    expect(actions).toEqual(["rm", "run", "exec"]);
    expect(result.log).toContain(" pi --model test-model");
    expect(result.code).toBe(0);
  });

  test("an unrelated Podman exec failure leaves the existing box in place", () => {
    const { log, code } = run(["claude"], {
      FAKE_EXEC_FAILURE: "permission",
    });
    expect(log).not.toContain("PODMAN rm -f");
    expect(log).not.toContain("PODMAN run -d");
    expect(code).toBe(125);
  });

  test("a launch tells the box it is coming, and the agent clears that as it starts", () => {
    const { log } = run(["claude"]);
    expect(log).toMatch(/^PODMAN exec \S+ bash -c d=\/tmp\/\.orca-box;[\s\S]*? _ \d+-[0-9a-f]{8}$/m);
    expect(log).toMatch(/exec -i .* bash -c rm -f "\/tmp\/\.orca-box\/launches\/\$0"; exec "\$@" \d+-[0-9a-f]{8} claude$/m);
  });

  test("a box closing as the launch arrives is kept when its watchdog sees the launch", () => {
    const result = run(["claude"], { FAKE_CLOSING: "stay" });
    expect(result.log).not.toContain("PODMAN rm -f");
    expect(result.log).not.toContain("PODMAN run -d");
    expect(engineLog(result)).toContain("PODMAN exec -i");
    expect(result.code).toBe(0);
  });

  test("a box closing as the launch arrives is replaced when its watchdog ends it", () => {
    const result = run(["claude"], { FAKE_CLOSING: "end" });
    const actions = result.log
      .split("\n")
      .filter((line) => /^PODMAN (rm -f|run -d|exec -i) /.test(line))
      .map((line) => line.split(" ")[1]);
    expect(actions).toEqual(["rm", "run", "exec"]);
    expect(result.code).toBe(0);
  });

  test("the watchdog says it is closing, then looks once more before it ends the box", () => {
    const result = run(["claude"], { FAKE_EXISTING: "0" });
    const log = engineLog(result);
    expect(log).toContain(': > "$closing"');
    expect(log).toContain("busy || exit 0");
    expect(log).toContain('compgen -G "$launches/*"');
  });

  test("the container drops all capabilities", () => {
    // Nested containers off: they keep two (see below).
    const result = run(["claude"], { FAKE_EXISTING: "0", ORCA_BOX_NESTED: "0" });
    expect(engineLog(result)).toContain("--cap-drop=all");
    expect(engineLog(result)).toContain("--security-opt no-new-privileges");
  });

  test("the scratch folder is in the home folder, so it survives the box", () => {
    const result = run(["claude"], { FAKE_EXISTING: "0" });
    // TMPDIR is in the home volume, not in the container's own
    // filesystem: /tmp goes when the box goes.
    expect(engineLog(result)).toContain("TMPDIR=/home/node/.tmp/");
    expect(engineLog(result)).not.toContain("TMPDIR=/tmp");
  });

  test("the box says what survives, for the agents in it", () => {
    const result = run(["claude"], { FAKE_EXISTING: "0" });
    expect(engineLog(result)).toContain(".orca-box.md");
    expect(engineLog(result)).toContain("ms-playwright");
  });

  test("nested containers get rootless Podman's few rights, and no more", () => {
    // On by default, on a Podman host, with an image that has Podman.
    const result = run(["claude"], { FAKE_EXISTING: "0" });
    const log = engineLog(result);
    expect(log).toContain("orca.nested=1");
    // newuidmap is setuid: it needs these two in the bounding set, and
    // no-new-privileges would stop it.
    expect(log).toContain("--cap-drop=all");
    // ...and SYS_CHROOT, which image builds need and Docker grants anyway.
    expect(log).toContain("--cap-add=SETUID,SETGID,SYS_CHROOT");
    expect(log).not.toContain("no-new-privileges");
    expect(log).toContain("--security-opt label=disable");
    // A fresh procfs for the inner containers needs an unmasked /proc.
    expect(log).toContain("--security-opt unmask=/proc/*");
    // A socket for testcontainers and docker-compose, and storage of the
    // box's own.
    expect(log).toContain("-e DOCKER_HOST=unix:///tmp/run-1000/podman/podman.sock");
    expect(log).toMatch(/ORCA_BOX_CONTAINERS=\/home\/node\/\.local\/share\/orca-box-containers\/orca-repo-[0-9a-f]{8}/);
    expect(log).toContain("podman system service");
    // Rootless Podman reads rootless_storage_path, not graphroot.
    expect(log).toContain("rootless_storage_path");
    // Podman 4.3 leaves exec sessions' conmons behind when a container is
    // removed under them: the idle check ends those orphans.
    expect(log).toContain('[ ! -d "$ORCA_BOX_CONTAINERS/overlay-containers/$cid" ]');
    // Podman's network helpers don't keep a box awake.
    expect(log).toContain("pasta|pasta.avx2|aardvark-dns");
  });

  test("ORCA_BOX_NESTED=0 turns nested containers off", () => {
    const result = run(["claude"], { FAKE_EXISTING: "0", ORCA_BOX_NESTED: "0" });
    expect(result.log).toContain("orca.nested=0");
    expect(result.log).toContain("--security-opt no-new-privileges");
    expect(result.log).not.toContain("--cap-add");
    expect(result.log).not.toContain("-e DOCKER_HOST");
  });

  test("an image without Podman in it gets no extra rights", () => {
    // An image built before nesting was on: the box would give up
    // no-new-privileges for nothing.
    const result = run(["claude"], { FAKE_EXISTING: "0", FAKE_IMAGE_NESTED: "0" });
    expect(result.log).toContain("orca.nested=0");
    expect(result.log).toContain("--security-opt no-new-privileges");
    expect(result.log).not.toContain("--cap-add");
  });

  test("the agent's image keeps the base's nested label", () => {
    // The labels of a base image are not inherited by the image built on
    // top of it, so the one that says whether the image has Podman in it
    // has to be passed on. Without it the agent's box loses the rights
    // nested containers need.
    const result = run(["claude"], { FAKE_EXISTING: "0", FAKE_IMAGE_BASE: "another-base-id" });
    expect(engineLog(result)).toContain("--label orca.nested=1");
    expect(engineLog(result)).toContain("--cap-add=SETUID,SETGID,SYS_CHROOT");
    expect(engineLog(result)).not.toContain("no-new-privileges");
  });

  test("a box made without nested containers says so", () => {
    const result = run(["claude"], { FAKE_NESTED: "0" });
    expect(result.output).toContain("started without nested containers");
  });

  test("the box says which orca-box made it", () => {
    const result = run(["claude"], { FAKE_EXISTING: "0" });
    // A label on the box, so it can be traced back to the program that
    // made it, and a version in the environment, for the agent in it.
    expect(engineLog(result)).toContain("orca.version=");
    expect(engineLog(result)).toContain("-e ORCA_BOX_VERSION=");
  });

  test("the .git directory is read-write by default, but hooks stay read-only", () => {
    // Agents may stage and commit; anything git could later be made to
    // execute on the host, or that belongs to other worktrees, cannot be
    // changed.
    const result = run(["claude"], { FAKE_EXISTING: "0" });
    const gitDir = gitCommonDir();
    const hooks = join(gitDir, "hooks");
    const config = join(gitDir, "config");
    expect(engineLog(result)).toContain(`-v ${gitDir}:${containerPath(gitDir)}`);
    expect(engineLog(result)).toContain(`-v ${hooks}:${containerPath(hooks)}:ro`);
    expect(engineLog(result)).toContain(`-v ${config}:${containerPath(config)}:ro`);
    expect(engineLog(result)).toContain("GIT_CONFIG_KEY_1=maintenance.auto");
  });

  test("ORCA_BOX_GIT=ro takes the whole .git away", () => {
    const result = run(["claude"], { FAKE_EXISTING: "0", ORCA_BOX_GIT: "ro" });
    const gitDir = gitCommonDir();
    expect(engineLog(result)).toContain(`-v ${gitDir}:${containerPath(gitDir)}:ro`);
    expect(engineLog(result)).not.toContain("GIT_CONFIG_KEY_1=maintenance.auto");
  });

  test("rw mode is what the box is made with", () => {
    const result = run(["claude"], {
      FAKE_EXISTING: "0",
      ORCA_BOX_GIT: "rw",
    });
    const gitDir = gitCommonDir();
    // The folders inside .git are joined the way the system writes them.
    const hooks = join(gitDir, "hooks");
    const config = join(gitDir, "config");
    expect(engineLog(result)).toContain(`-v ${gitDir}:${containerPath(gitDir)}`);
    expect(engineLog(result)).toContain(`-v ${hooks}:${containerPath(hooks)}:ro`);
    expect(engineLog(result)).toContain(`-v ${config}:${containerPath(config)}:ro`);
    expect(engineLog(result)).toContain("GIT_CONFIG_KEY_1=maintenance.auto");
  });

  test("the host's one skills folder is mounted once, and linked where the agents read it", () => {
    const result = run(["claude"], { FAKE_EXISTING: "0" });
    // The host side of the mount is the path as the system writes it.
    const skills = join(home, ".agents/skills");
    expect(engineLog(result)).toContain(`-v ${skills}:/home/node/.agents/skills `);
    // Once: a second mount of the same folder at ~/.pi/agent/skills has
    // pi reading every skill twice, and warning about each one.
    for (const dir of [".claude/skills", ".codex/skills", ".pi/agent/skills"]) {
      expect(engineLog(result)).not.toContain(`-v ${skills}:/home/node/${dir}`);
    }
    // The other three places are links to the mount, made in the home
    // volume before the box.
    expect(engineLog(result)).toContain(".claude/skills ../.agents/skills");
    expect(engineLog(result)).toContain(".codex/skills ../.agents/skills");
    expect(engineLog(result)).toContain(".pi/agent/skills ../../.agents/skills");
    // Read-write by default: a skill installed in a box lands in the
    // user's home folder, not in the box's volume.
    expect(engineLog(result)).not.toContain(`-v ${skills}:/home/node/.agents/skills:ro`);
    // The folders are made in the home volume before the box, so that the
    // engine does not make them as root.
    expect(engineLog(result)).toContain(
      `PODMAN run --rm --userns=keep-id:uid=1000,gid=1000 --user 1000:1000 -v orca-agent-home:/home/node`,
    );
  });

  test("ORCA_BOX_SKILLS=ro mounts the skills read-only", () => {
    const result = run(["claude"], { FAKE_EXISTING: "0", ORCA_BOX_SKILLS: "ro" });
    const skills = join(home, ".agents/skills");
    expect(engineLog(result)).toContain(`-v ${skills}:/home/node/.agents/skills:ro`);
    // Still one mount, still linked.
    expect(engineLog(result)).not.toContain(`-v ${skills}:/home/node/.pi/agent/skills`);
    expect(engineLog(result)).toContain(".pi/agent/skills ../../.agents/skills");
  });

  test("ORCA_BOX_SKILLS=0 turns the skill mounts off", () => {
    const { log } = run(["claude"], {
      FAKE_EXISTING: "0",
      ORCA_BOX_SKILLS: "0",
    });
    expect(log).not.toContain(".agents/skills");
    // No links either: a box with its own skills keeps them where they are.
    for (const dir of [".claude/skills", ".codex/skills", ".pi/agent/skills"]) {
      expect(log).not.toContain(dir);
    }
  });

  test("the gh credentials are mounted by default, and kept out by ORCA_BOX_GH_AUTH=0", () => {
    const hosts = writeHosts("github.com");
    try {
      const with_ = run(["claude"], { FAKE_EXISTING: "0" });
      expect(engineLog(with_)).toContain(`${ghDir()}:/home/node/.config/gh:ro`);

      const without = run(["claude"], { FAKE_EXISTING: "0", ORCA_BOX_GH_AUTH: "0" });
      expect(without.log).not.toContain(ghDir());
    } finally {
      hosts();
    }
  });

  test("a gh folder with no credentials in it is not mounted", () => {
    // An empty folder would hide the credentials a box wrote to the
    // shared home (orca-box login), and the sign-in would be lost.
    const result = run(["claude"], {
      FAKE_EXISTING: "0",
      ORCA_BOX_GH_AUTH: "1",
    });
    expect(result.log).not.toContain(ghDir());
  });

  test("the box says whether it was made with the gh credentials", () => {
    const with_ = run(["claude"], { FAKE_EXISTING: "0" });
    expect(with_.log).toContain("orca.gh=1");

    const without = run(["claude"], { FAKE_EXISTING: "0", ORCA_BOX_GH_AUTH: "0" });
    expect(without.log).toContain("orca.gh=0");
  });

  test("the gh token is passed in the environment, not on the command line", () => {
    // On macOS and Windows gh keeps the token in the system credential
    // store, so it is not in the file that is mounted: it has to be
    // passed another way.
    const result = run(["claude"], {
      FAKE_EXISTING: "0",
      ORCA_BOX_GH_AUTH: "1",
    });
    expect(result.log).toContain("-e GH_TOKEN");
    // The token is passed by name, so it is not in the command line,
    // where every process on the machine could read it.
    expect(result.log).not.toContain("gho_testtoken");
  });

  test("the gh token reaches the container", () => {
    // The engine takes the value of a variable it is given by name from
    // its own environment, so the token has to be in the environment the
    // engine is started with.
    const result = run(["claude"], {
      FAKE_EXISTING: "0",
      ORCA_BOX_GH_AUTH: "1",
    });
    expect(result.envLog).toContain("GH_TOKEN=gho_testtoken");
  });

  test("the token is asked of the host's gh, and of nothing else", () => {
    // gh knows where its token is: the environment, the credential store
    // or its settings file.
    const result = run(["claude"], {
      FAKE_EXISTING: "0",
      ORCA_BOX_GH_AUTH: "1",
    });
    expect(result.log).toContain("GH auth token\n");
  });

  test("the token works for an enterprise host too", () => {
    // gh ignores GH_TOKEN for an enterprise host and reads
    // GH_ENTERPRISE_TOKEN there; GH_HOST says which host the host's gh
    // picked, so the box's gh picks the same one.
    const result = run(["claude"], {
      FAKE_EXISTING: "0",
      ORCA_BOX_GH_AUTH: "1",
      GH_HOST: "ghe.example.com",
    });
    expect(result.log).toContain("-e GH_ENTERPRISE_TOKEN");
    expect(result.log).toContain("-e GH_HOST");
    expect(result.envLog).toContain("GH_ENTERPRISE_TOKEN=gho_testtoken");
    expect(result.envLog).toContain("GH_HOST=ghe.example.com");
  });

  test("gh is found without being on the PATH", () => {
    // The program is usually started by a desktop app, whose PATH is a
    // short one.
    const result = run(["claude"], {
      FAKE_EXISTING: "0",
      ORCA_BOX_GH_AUTH: "1",
      PATH: noGhBin,
      GH_PATH: join(bin, mockName("gh")),
    });
    expect(result.envLog).toContain("GH_TOKEN=gho_testtoken");
  });

  test("no token is passed when the host is not logged in", () => {
    const result = run(["claude"], {
      FAKE_EXISTING: "0",
      ORCA_BOX_GH_AUTH: "1",
      FAKE_GH_TOKEN: "",
    });
    expect(result.log).not.toContain("-e GH_TOKEN");
  });

  test("the box says when the host's gh gave no token, and only when asked for", () => {
    // gh is set up on the host, but not logged in: say so, rather than
    // let the agent find an unauthenticated gh. With the default that is
    // the state of things until someone runs gh auth login, so it is said
    // only when the credentials were asked for.
    const hosts = writeHosts("github.com");
    try {
      const result = run(["claude"], {
        FAKE_EXISTING: "0",
        ORCA_BOX_GH_AUTH: "1",
        FAKE_GH_TOKEN: "",
      });
      expect(result.output).toContain("gave no token");
      expect(result.output).toContain("orca-box login");

      const quiet = run(["claude"], { FAKE_EXISTING: "0", FAKE_GH_TOKEN: "" });
      expect(quiet.output).not.toContain("gave no token");
    } finally {
      hosts();
    }
  });

  test("a box made without the gh credentials says so", () => {
    // The credentials are a mount, so a box that is already running keeps
    // the mounts it was made with: say so, rather than let the agent
    // find an unauthenticated gh and wonder why.
    const result = run(["claude"], {
      FAKE_EXISTING: "1",
      FAKE_GH: "0",
    });
    expect(result.output).toContain("started without your gh credentials");
    expect(result.output).toContain("orca-box archive");
  });

  test("an invalid ORCA_BOX_GIT is rejected", () => {
    const { output, code } = run(["claude"], { ORCA_BOX_GIT: "maybe" });
    expect(output).toContain("ORCA_BOX_GIT must be ro or rw");
    expect(code).toBe(2);
  });
});

describe("signed-in sites", () => {
  /** The folder the states are exported into, on the host. */
  function authDir(): string {
    return isWindows()
      ? join(home, "AppData", "Roaming", "orca-box", "browser-auth")
      : join(home, ".config", "orca-box", "browser-auth");
  }

  test("the states are mounted by default, and taken away by ORCA_BOX_BROWSER_AUTH=0", () => {
    const with_ = run(["claude"], { FAKE_EXISTING: "0" });
    // Read-only, always: the box reads the cookies and writes none.
    expect(engineLog(with_)).toContain(
      `-v ${authDir()}:/home/node/.config/orca-box/browser-auth:ro`,
    );
    // And the box is told where they are, for box-browser.
    expect(with_.log).toContain(
      "-e ORCA_BOX_BROWSER_AUTH_DIR=/home/node/.config/orca-box/browser-auth",
    );

    const without = run(["claude"], { FAKE_EXISTING: "0", ORCA_BOX_BROWSER_AUTH: "0" });
    expect(without.log).not.toContain("browser-auth");
  });

  test("the folder is made in the home volume before the box", () => {
    // A folder the engine makes in a volume belongs to root, and the
    // box's user could not read what the host puts in it.
    const result = run(["claude"], { FAKE_EXISTING: "0" });
    expect(engineLog(result)).toContain("_ .agents/skills .config/orca-box/browser-auth");
  });

  test("the box says whether it was made with the states", () => {
    const with_ = run(["claude"], { FAKE_EXISTING: "0" });
    expect(with_.log).toContain("orca.auth=1");

    const without = run(["claude"], { FAKE_EXISTING: "0", ORCA_BOX_BROWSER_AUTH: "0" });
    expect(without.log).toContain("orca.auth=0");
  });

  test("a box made without the states says so", () => {
    // The states are a mount, so a box that is already running keeps the
    // mounts it was made with: say so, rather than let the agent look
    // for cookies that are not there and wonder why.
    const result = run(["claude"], { FAKE_EXISTING: "1", FAKE_AUTH: "0" });
    expect(result.output).toContain("started without your signed-in browser states");
    expect(result.output).toContain("orca-box archive");
  });

  test("a box made with them is left alone", () => {
    const result = run(["claude"], { FAKE_EXISTING: "1", FAKE_AUTH: "1" });
    expect(result.output).not.toContain("signed-in browser states");
    expect(result.log).not.toContain("PODMAN run -d");
  });

  test("an empty folder is said so only when the states were asked for", () => {
    // With the default an empty folder is how it is until something is
    // exported, and saying so on every launch would be noise.
    const quiet = run(["claude"], { FAKE_EXISTING: "0" });
    expect(quiet.output).not.toContain("has no states in it yet");

    const asked = run(["claude"], { FAKE_EXISTING: "0", ORCA_BOX_BROWSER_AUTH: "1" });
    expect(asked.output).toContain("has no states in it yet");
    expect(asked.output).toContain("browser-auth-export.mjs");
  });

  test("the box's note says how to use them, and only when it has them", () => {
    const with_ = run(["claude"], { FAKE_EXISTING: "0" });
    expect(with_.log).toContain("box-browser list");
    expect(with_.log).toContain("storageState");

    const without = run(["claude"], { FAKE_EXISTING: "0", ORCA_BOX_BROWSER_AUTH: "0" });
    expect(without.log).not.toContain("box-browser");
  });

  test("the setup can take the states and the gh credentials away again", () => {
    const help = run(["setup", "--help"]);
    expect(help.code).toBe(0);
    expect(help.output).toContain("--no-browser-auth");
    expect(help.output).toContain("--no-gh-auth");
    expect(help.output).toContain("--git=ro");
  });
});

describe("Orca's chat and bots", () => {
  /** A folder standing in for Orca's user data, and what a chat launch names in it. */
  function orcaData(): {
    data: string;
    chat: string;
    extension: string;
    probes: string;
    scratch: string;
    botTools: string;
  } {
    const data = join(work, "orca-data");
    const chat = join(data, "pi-native-chat");
    mkdirSync(chat, { recursive: true });
    const extension = join(chat, "orca-background-work.ts");
    writeFileSync(extension, "export default function () {}\n");
    return {
      data,
      chat,
      extension,
      probes: join(chat, "probes", "1234-abcd"),
      scratch: join(data, "chat-scratch", "0123456789abcdef0123456789abcdef"),
      botTools: join(data, "orca-bot-tools.ts"),
    };
  }

  /** How a host folder is mounted in the box: its options, or null when it is not. */
  function mountOf(log: string, src: string): string | null {
    const needle = `-v ${src}:${containerPath(src)}`;
    const at = log.indexOf(needle);
    if (at < 0) return null;
    const rest = log.slice(at + needle.length);
    if (!rest.startsWith(":")) return "";
    const end = rest.indexOf(" ");
    return end < 0 ? rest.slice(1) : rest.slice(1, end);
  }

  /** A chat launch: pi in RPC mode, with Orca's bridge extension. */
  function chatArgs(extension: string): string[] {
    return ["pi", "--mode", "rpc", "--extension", extension];
  }

  /** The chat mounts a box made for this Orca data folder has, as the box sees them. */
  function chatMounts(data: string): string {
    return ["pi-native-chat", "chat-scratch", "acp-instructions"]
      .map((name) => containerPath(join(data, name)))
      .join("|");
  }

  test("a chat launch mounts what Orca's launch names", () => {
    const { data, chat, extension } = orcaData();
    const result = run(chatArgs(extension), {
      FAKE_EXISTING: "0",
      ORCA_USER_DATA_PATH: data,
    });
    const log = engineLog(result);
    // The extension is on pi's command line, at the path it has on the
    // host: without the mount pi exits before it starts.
    expect(log).toContain(`--extension ${containerPath(extension)}`);
    // The folder it is in is shared both ways: Orca writes probes into
    // it, and pi's bridge answers them by deleting them.
    const opts = mountOf(log, chat);
    expect(opts).not.toBeNull();
    expect(opts).not.toContain("ro");
    // The chat's own folders are made and shared, so a chat that starts
    // later finds its files in the box as well.
    expect(mountOf(log, join(data, "chat-scratch"))).not.toBeNull();
    expect(mountOf(log, join(data, "acp-instructions"))).toContain("ro");
    expect(existsSync(join(data, "chat-scratch"))).toBe(true);
    // And nothing else of Orca's: not its settings, journal or accounts.
    expect(mountOf(log, data)).toBeNull();
    expect(log).toContain("--label orca.chat=1");
  });

  test("the variables Orca sets are passed on, by name", () => {
    const { data, extension, probes, scratch } = orcaData();
    const tools = JSON.stringify({ relay: { url: "http://127.0.0.1:9/mcp" } });
    const result = run(chatArgs(extension), {
      FAKE_EXISTING: "0",
      ORCA_USER_DATA_PATH: data,
      ORCA_PI_BACKGROUND_WORK_DIR: probes,
      ORCA_CHAT_SCRATCH_DIR: scratch,
      ORCA_PI_BOT_TOOLS: tools,
    });
    const log = engineLog(result);
    // The bridge answers nothing without its folder, so the variable has
    // to reach pi in the box.
    expect(log).toContain("-e ORCA_PI_BACKGROUND_WORK_DIR");
    expect(log).toContain("-e ORCA_CHAT_SCRATCH_DIR");
    expect(log).toContain("-e ORCA_PI_BOT_TOOLS");
    // The values come from the engine's own environment: a bot's tools
    // may hold credentials, and a command line can be read by anyone.
    expect(log).not.toContain(tools);
    expect(result.envLog).toContain(`ORCA_PI_BACKGROUND_WORK_DIR=${containerPath(probes)}`);
    expect(result.envLog).toContain(`ORCA_CHAT_SCRATCH_DIR=${containerPath(scratch)}`);
    expect(result.envLog).toContain(`ORCA_PI_BOT_TOOLS=${tools}`);
  });

  test("an ordinary launch shares nothing of Orca's", () => {
    const { data, chat } = orcaData();
    const result = run(["claude"], { FAKE_EXISTING: "0", ORCA_USER_DATA_PATH: data });
    expect(mountOf(result.log, chat)).toBeNull();
    expect(result.log).toContain("--label orca.chat=0");
  });

  test("a box made without the chat folders is replaced for a chat", () => {
    const { data, extension } = orcaData();
    // The box is already running, and was made before this: pi would not
    // find its extension in it, and exits when it does not.
    const result = run(chatArgs(extension), {
      FAKE_EXISTING: "1",
      FAKE_CHAT: "0",
      ORCA_USER_DATA_PATH: data,
    });
    expect(result.output).toContain("does not have what this chat needs");
    expect(engineLog(result)).toContain("PODMAN run -d");
    expect(engineLog(result)).toContain("--label orca.chat=1");
  });

  test("a box that has them is kept", () => {
    const { data, extension } = orcaData();
    const result = run(chatArgs(extension), {
      FAKE_EXISTING: "1",
      FAKE_CHAT: "1",
      FAKE_CHAT_MOUNTS: chatMounts(data),
      ORCA_USER_DATA_PATH: data,
    });
    expect(result.output).not.toContain("does not have what this chat needs");
    expect(result.log).not.toContain("PODMAN run -d");
  });

  test("a box without a file this launch names is replaced", () => {
    // A bot's tools extension is written the first time a bot with tools
    // starts, which can be after the box was made. A box cannot be given
    // a mount once it is running.
    const { data, extension, botTools } = orcaData();
    writeFileSync(botTools, "export default function () {}\n");
    const result = run([...chatArgs(extension), "--extension", botTools], {
      FAKE_EXISTING: "1",
      FAKE_CHAT: "1",
      FAKE_CHAT_MOUNTS: chatMounts(data),
      ORCA_USER_DATA_PATH: data,
    });
    expect(result.output).toContain("does not have what this chat needs");
    expect(engineLog(result)).toContain("PODMAN run -d");
    expect(mountOf(engineLog(result), botTools)).toContain("ro");
  });

  test("a folder the box already sees is not mounted twice", async () => {
    const { chatLaunch } = await import("../src/lib/chat.ts");
    const { data, extension } = orcaData();
    const inWorktree = join(repo, "skills");
    mkdirSync(inWorktree, { recursive: true });
    const before = process.env.ORCA_USER_DATA_PATH;
    process.env.ORCA_USER_DATA_PATH = data;
    try {
      const launch = chatLaunch(["pi", "--extension", extension, "--skill", inWorktree], [repo]);
      expect(launch.wanted).toBe(true);
      expect(launch.mounts.join(" ")).not.toContain(inWorktree);
      // Both spellings of a flag are read, and the arguments are left as
      // they are on the platforms where the box sees the host's paths.
      const withValue = chatLaunch(["pi", `--extension=${extension}`], []);
      expect(withValue.argv).toEqual(["pi", `--extension=${containerPath(extension)}`]);
    } finally {
      if (before === undefined) delete process.env.ORCA_USER_DATA_PATH;
      else process.env.ORCA_USER_DATA_PATH = before;
    }
  });

  test("a chat that resumes says the box is not given the session", () => {
    const { data, extension } = orcaData();
    const session = join(home, ".pi", "agent", "sessions", "a-session.jsonl");
    mkdirSync(join(home, ".pi", "agent", "sessions"), { recursive: true });
    writeFileSync(session, "{}\n");
    const result = run([...chatArgs(extension), "--session", session], {
      FAKE_EXISTING: "0",
      ORCA_USER_DATA_PATH: data,
    });
    expect(result.output).toContain("resuming a chat");
    // Not shared: one file per chat would mean remaking the box for each.
    expect(mountOf(engineLog(result), session)).toBeNull();
  });

  test("an extension of the user's own is not a chat launch", async () => {
    const { chatLaunch } = await import("../src/lib/chat.ts");
    const { data } = orcaData();
    const own = join(work, "my-extension.ts");
    writeFileSync(own, "export default function () {}\n");
    const before = process.env.ORCA_USER_DATA_PATH;
    process.env.ORCA_USER_DATA_PATH = data;
    try {
      // Nothing of Orca's is named, so nothing of Orca's is shared, and
      // no running box is replaced for it.
      const launch = chatLaunch(["pi", "--extension", own], []);
      expect(launch.wanted).toBe(false);
      expect(launch.mounts).toEqual([]);
      expect(launch.argv).toEqual(["pi", "--extension", own]);
    } finally {
      if (before === undefined) delete process.env.ORCA_USER_DATA_PATH;
      else process.env.ORCA_USER_DATA_PATH = before;
    }
  });
});

describe("the host's gh", () => {
  test("gh is found where it is installed, not only on the PATH", () => {
    // GH_PATH is the variable gh itself uses to say where it is.
    const fake = join(work, "gh-in-a-folder");
    writeFileSync(fake, "#!/bin/sh\nexit 0\n");
    chmodSync(fake, 0o755);
    const before = process.env.GH_PATH;
    process.env.GH_PATH = fake;
    try {
      expect(findGh()).toBe(fake);
    } finally {
      if (before === undefined) delete process.env.GH_PATH;
      else process.env.GH_PATH = before;
    }
  });
});

describe("the command line", () => {
  test("every command prints its usage", () => {
    const { output } = run(["--help"]);
    expect(output).toContain("orca-box <agent>");
    for (const command of ["archive", "login", "configure-orca", "install-orca", "update", "setup"]) {
      const { output } = run([command, "--help"]);
      expect(output).toContain(`orca-box ${command}`);
    }
  });

  test("an unknown option is rejected", () => {
    const { output, code } = run(["update", "--nope"]);
    expect(output).toContain("unknown option");
    expect(code).toBe(2);
  });

  test("orca-box with no arguments says how to use it", () => {
    const { output, code } = run([]);
    expect(output).toContain("orca-box <agent>");
    expect(code).toBe(0);
  });

  test("an agent's own --help goes to the agent", () => {
    const { log } = run(["claude", "--help"]);
    expect(log).toContain(" claude --help");
  });
});

describe("talking to Orca", () => {
  /** Start the mock Orca daemon, and hand its socket to the caller. */
  async function withMockOrca(
    name: string,
    run: (
      run: (args: string[]) => ReturnType<typeof Bun.spawnSync>,
    ) => Promise<void>,
    env: Record<string, string> = {},
  ): Promise<void> {
    // Windows has no unix sockets: Orca publishes a named pipe there, and
    // the mock daemon cannot make one.
    if (isWindows()) return;
    // Its own socket and data folder per test: the daemon of the last
    // test may still be holding the old one.
    const dataDir = join(work, `orca-data-${name}`);
    const sock = join(work, `orca-${name}.sock`);
    const daemon = Bun.spawn(
      [process.execPath, join(import.meta.dir, "mocks", "orca-daemon.ts"), dataDir, sock],
      { stdout: "ignore", stderr: "ignore", env: { ...process.env, ...env } },
    );
    try {
      for (let i = 0; i < 50; i++) {
        if (existsSync(sock)) break;
        await Bun.sleep(100);
      }
      expect(existsSync(sock)).toBe(true);

      await run((args: string[]) =>
        Bun.spawnSync(
          [
            process.execPath,
            join(import.meta.dir, "..", "src", "main.ts"),
            "configure-orca",
            ...args,
          ],
          {
            env: {
              ...process.env,
              HOME: home,
              ORCA_USER_DATA_PATH: dataDir,
              XDG_CONFIG_HOME: join(work, "config"),
              ...env,
            },
            stdout: "pipe",
            stderr: "pipe",
          },
        ),
      );
    } finally {
      daemon.kill();
    }
  }

  test("it points the agents at orca-box, and puts them back", async () => {
    await withMockOrca("set", async (run) => {
      const set = run([]);
      const setOut = new TextDecoder().decode(set.stdout);
      expect(setOut).toContain("orca-box claude");
      expect(setOut).toContain("orca-box codex");
      expect(setOut).toContain("orca-box pi");

      // The command codex had before is remembered, so --unset restores it.
      const unset = run(["--unset"]);
      const unsetOut = new TextDecoder().decode(unset.stdout);
      expect(unsetOut).toContain("codex --yolo");
    });
  });

  test("adding and removing an image configures and restores only that extra agent", async () => {
    const config = join(work, "orca-extra-config");
    const dir = join(config, "orca-box", "harnesses.d");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "rovo.json");
    writeFileSync(file, '{"image":"localhost/rovo:test"}');
    await withMockOrca("extra", async (configure) => {
      const set = configure([]);
      expect(set.exitCode).toBe(0);
      expect(new TextDecoder().decode(set.stdout)).toContain("orca-box rovo");
      expect(new TextDecoder().decode(set.stdout)).not.toContain("orca-box kiro");
      rmSync(file);
      const restored = configure([]);
      expect(restored.exitCode).toBe(0);
      expect(new TextDecoder().decode(restored.stdout)).toContain("orca-box rovo -> acli custom");
      expect(new TextDecoder().decode(configure(["--unset"]).stdout)).not.toContain("rovo");
    }, { XDG_CONFIG_HOME: config });
  });

  test("yolo is set where Orca has a permission mode for the agent", async () => {
    await withMockOrca("yolo", async (run) => {
      const set = run(["--yolo"]);
      const setOut = new TextDecoder().decode(set.stdout);
      expect(setOut).toContain("claude  permissions: Yolo");
      expect(setOut).toContain("codex   permissions: Yolo");
      // Orca has no permission mode for pi, and refuses the change. That
      // is said, and it does not stop the other agents, or the command
      // for pi itself, from being set.
      expect(setOut).toContain("pi      permissions: left as they were");
      expect(setOut).toContain("orca-box pi");
      // The whole change is still a success.
      expect(set.exitCode).toBe(0);
    });
  });

  test("a refused agent is said, and the others are still changed", async () => {
    await withMockOrca(
      "refuse",
      async (run) => {
        const set = run([]);
        const out = new TextDecoder().decode(set.stdout);
        expect(out).toContain("orca-box claude");
        expect(out).toContain("codex   command: left as codex --yolo (refused by the test)");
        // pi comes after the refused agent, and is still changed.
        expect(out).toContain("orca-box pi");
        expect(set.exitCode).toBe(1);
      },
      { ORCA_MOCK_REFUSE_COMMAND: "codex" },
    );
  });

  test("it warns when it can't read what the agents had before", async () => {
    await withMockOrca(
      "noread",
      async (run) => {
        const set = run([]);
        const out = new TextDecoder().decode(set.stdout);
        const err = new TextDecoder().decode(set.stderr);
        expect(err).toContain("couldn't read Orca's current agent commands");
        expect(out).toContain("claude  command: (unknown) -> orca-box claude");
        expect(set.exitCode).toBe(0);
      },
      { ORCA_MOCK_REFUSE_READ: "1" },
    );
  });

  test("a path with a space in it is quoted, and is still ours", async () => {
    // Orca runs the command through a shell, so a path with a space in
    // it has to be quoted -- or the shell sees two words.
    const prefix = join(home, "my programs");
    await withMockOrca(
      "space",
      async (run) => {
        const set = run([]);
        const setOut = new TextDecoder().decode(set.stdout);
        expect(setOut).toContain(`'${join(prefix, "bin", "orca-box")}' claude`);

        // The quoted path is recognized as ours, so --unset puts back
        // what was there before.
        const unset = run(["--unset"]);
        const unsetOut = new TextDecoder().decode(unset.stdout);
        expect(unsetOut).toContain("(default)");
      },
      { PREFIX: prefix },
    );
  });
});

describe("the command Orca is given", () => {
  test("it is the bare name when the commands are in ~/.local/bin", () => {
    expect(orcaCommandPrefix()).toBe("orca-box");
  });

  test("a path with a space in it is quoted", () => {
    // Orca runs the command through a shell: without the quotes, the
    // shell would read it as two words.
    expect(quoteCommandPath("/home/me/my programs/orca-box")).toBe(
      "'/home/me/my programs/orca-box'",
    );
  });

  test("a path with a quote in it is quoted as well", () => {
    expect(quoteCommandPath("/home/me/it's here/orca-box")).toBe(
      "'/home/me/it'\\''s here/orca-box'",
    );
  });

  test("a path without a space in it is left as it is", () => {
    expect(quoteCommandPath("/home/me/bin/orca-box")).toBe(
      "/home/me/bin/orca-box",
    );
  });
});

describe("the platforms", () => {
  test("the release asset is named after the machine", () => {
    const asset = programAsset();
    if (isMac()) {
      expect(asset).toMatch(/^orca-box-darwin-(x64|arm64)$/);
    } else if (isWindows()) {
      expect(asset).toMatch(/^orca-box-windows-x64\.exe$/);
    } else {
      expect(asset).toMatch(/^orca-box-linux-(x64|arm64)(-musl)?$/);
    }
    expect(programAssetUrl()).toContain(asset);
  });

  test("the release asset is one the release publishes", () => {
    // The updater downloads this name and looks it up in SHA256SUMS: it
    // has to be one of the files build.sh makes.
    const build = readFileSync(join(import.meta.dir, "..", "build.sh"), "utf8");
    const published = new Set(build.match(/orca-box-[a-z]+-[a-z0-9]+(-musl)?(\.exe)?(?=["\s])/g) ?? []);
    expect(published.has("orca-box-windows-x64.exe")).toBe(true);
    expect(published.has(programAsset())).toBe(true);
  });

  test("musl is told by the program's own loader", () => {
    expect(isMusl("7f00-7f01 r-xp 0 08:01 1 /lib/ld-musl-x86_64.so.1\n")).toBe(true);
    expect(isMusl("7f00-7f01 r-xp 0 08:01 1 /usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2\n")).toBe(false);
  });

  test("the Orca app asset is one for this platform", () => {
    const { asset } = assetNames();
    if (isMac()) {
      expect(asset).toMatch(/^orca-macos-(x64|arm64)\.dmg$/);
    } else if (isWindows()) {
      expect(asset).toBe("orca-windows-setup.exe");
    } else {
      expect(asset).toMatch(/^orca-linux(-arm64)?\.AppImage$/);
    }
  });

  test("the macOS assets are the disk images the release publishes", () => {
    const { asset, yml } = macAssetNames();
    expect(asset).toMatch(/^orca-macos-(x64|arm64)\.dmg$/);
    expect(yml).toMatch(/^latest-mac(-arm64)?\.yml$/);
  });
});

describe("the lock on the box", () => {
  test("it is taken and given back", async () => {
    const dir = join(work, "locks");
    mkdirSync(dir, { recursive: true });
    const lock = new BoxLock(dir, "demo");
    expect(await lock.acquire(5)).toBe(true);
    expect(readFileSync(lock.file, "utf8").trim()).toBe(String(process.pid));
    lock.release();
    expect(existsSync(lock.file)).toBe(false);
  });

  test("a held lock makes the next launch wait", async () => {
    const dir = join(work, "locks-held");
    mkdirSync(dir, { recursive: true });
    const first = new BoxLock(dir, "demo");
    expect(await first.acquire(5)).toBe(true);
    try {
      // This process is alive, so the lock is held.
      expect(await new BoxLock(dir, "demo").acquire(0.5)).toBe(false);
    } finally {
      first.release();
    }
  });

  test("a lock left by a process that is gone is taken over", async () => {
    const dir = join(work, "locks-stale");
    mkdirSync(dir, { recursive: true });
    const lock = new BoxLock(dir, "demo");
    // A process that has exited: its id is free.
    const gone = Bun.spawnSync([process.execPath, "--version"]).pid;
    writeFileSync(lock.file, `${gone}\n`);
    expect(await lock.acquire(5)).toBe(true);
    lock.release();
  });
});

describe("finding programs on PATH", () => {
  test("it finds a program that is there", () => {
    // sh is in every POSIX system; cmd is in every Windows one.
    expect(hasCommand(A_PROGRAM)).toBe(true);
  });

  test("it does not find a program that isn't", () => {
    expect(hasCommand("orca-box-not-a-real-program")).toBe(false);
  });

  test("it does not need `which` to be installed", () => {
    // The point of doing it ourselves: `which` isn't on every system.
    const saved = process.env.PATH;
    try {
      process.env.PATH = "/nonexistent";
      expect(hasCommand(A_PROGRAM)).toBe(false);
    } finally {
      process.env.PATH = saved;
    }
  });

  test("a directory is not a program", () => {
    expect(hasCommand("/tmp")).toBe(false);
  });
});

describe("the subordinate id ranges", () => {
  test("it reads /etc/subuid and /etc/subgid", () => {
    // Both are name:start:count lines. Whatever this machine has, the
    // answers must be booleans and must agree with the files.
    const uid = process.getuid?.() ?? -1;
    const subuid = hasSubidRange("subuid");
    const subgid = hasSubidRange("subgid");
    expect(typeof subuid).toBe("boolean");
    expect(typeof subgid).toBe("boolean");

    // macOS has no subordinate ids: the virtual machine maps them.
    if (!existsSync("/etc/subuid")) {
      expect(subuid).toBe(false);
      expect(subgid).toBe(false);
      return;
    }

    // If the file names our uid, the range has to be there.
    const text = readFileSync("/etc/subuid", "utf8");
    const hasOurs = text
      .split("\n")
      .some((line) => {
        const [name, , count] = line.split(":");
        return count && Number(count) > 0 && Number(name) === uid;
      });
    if (hasOurs) expect(subuid).toBe(true);
  });
});

describe("the installed command", () => {
  test.skipIf(isWindows())("a link to the installed program runs its subcommands", () => {
    // The setup puts the program in place and links orca-box to it.
    const built = join(work, "orca-box-bin");
    if (!existsSync(built)) {
      Bun.spawnSync([
        process.execPath,
        "build",
        "--compile",
        "--outfile",
        built,
        join(import.meta.dir, "..", "src", "main.ts"),
      ]);
    }
    const installed = installProgram(built);
    const link = join(work, "link-bin", "orca-box");
    mkdirSync(join(work, "link-bin"), { recursive: true });
    if (!existsSync(link)) symlinkSync(installed, link);

    const proc = Bun.spawnSync([link, "archive", "--help"], {
      env: { ...hostEnv(), HOME: home, ORCA_BOX_AUTO_UPDATE: "0" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const output = new TextDecoder().decode(proc.stdout);
    expect(output).toContain("orca-box archive");
    expect(output).toContain("remove agent boxes right away");
  });
});
