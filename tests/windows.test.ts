/**
 * The Windows half of the program.
 *
 * Windows isn't available on every machine the tests run on, so the
 * platform is mocked: the code asks "are we on Windows?" and the answer
 * is forced here. What matters is that the paths, the assets and the
 * commands are the ones Windows needs.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { containerPath, hostPath } from "../src/lib/hostpath.ts";
import { assetNames } from "../src/lib/app.ts";
import { windowsAssetNames } from "../src/lib/windowsapp.ts";
import { configHome, dataHome, isWindows, programAsset } from "../src/lib/platform.ts";
import { paths } from "../src/lib/paths.ts";
import { podmanSupported } from "../src/lib/engine.ts";
import { changeUserPath, onPath, userPathScript } from "../src/lib/winpath.ts";

const realPlatform = process.platform;

/** Pretend to be Windows for the length of a test. */
function pretendWindows(): void {
  Object.defineProperty(process, "platform", {
    value: "win32",
    configurable: true,
  });
}

afterEach(() => {
  Object.defineProperty(process, "platform", {
    value: realPlatform,
    configurable: true,
  });
});

describe("on Windows", () => {
  test("the program knows it is on Windows", () => {
    pretendWindows();
    expect(isWindows()).toBe(true);
  });

  test("the release asset is the Windows one", () => {
    pretendWindows();
    const asset = programAsset();
    // The release's Windows program keeps its .exe.
    expect(asset).toBe("orca-box-windows-x64.exe");
  });

  test("the Orca app comes as an installer", () => {
    pretendWindows();
    const { asset, yml } = assetNames();
    expect(asset).toBe(windowsAssetNames().asset);
    expect(asset).toBe("orca-windows-setup.exe");
    expect(yml).toBe("latest.yml");
  });

  test("a drive letter becomes a folder in the box", () => {
    pretendWindows();
    // A Linux container cannot have a folder called C:\Users\me in it.
    expect(containerPath("C:\\Users\\me\\project")).toBe("/c/Users/me/project");
    expect(containerPath("C:\\Users\\me")).toBe("/c/Users/me");
    expect(containerPath("D:\\work\\repo")).toBe("/d/work/repo");
  });

  test("the path back to the host is the drive letter again", () => {
    pretendWindows();
    expect(hostPath("/c/Users/me/project")).toBe("C:\\Users\\me\\project");
    expect(hostPath(containerPath("C:\\Users\\me\\project"))).toBe(
      "C:\\Users\\me\\project",
    );
  });

  test("a network folder gets a folder of its own", () => {
    pretendWindows();
    expect(containerPath("\\\\server\\share\\folder")).toBe(
      "/host/server/share/folder",
    );
  });

  test("on Linux and macOS the path is left alone", () => {
    pretendWindows();
    // Back to the real platform for this one.
    Object.defineProperty(process, "platform", {
      value: realPlatform,
      configurable: true,
    });
    expect(containerPath("/Users/me/project")).toBe("/Users/me/project");
  });
});

describe("the commands", () => {
  test("a subcommand is named as the first argument", () => {
    // One program file, and the subcommand as the first argument.
    const proc = Bun.spawnSync(
      [
        process.execPath,
        join(import.meta.dir, "..", "src", "main.ts"),
        "archive",
        "--help",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const output = new TextDecoder().decode(proc.stdout);
    expect(output).toContain("orca-box archive");
    expect(output).toContain("remove agent boxes right away");
  });

  test("a program called orca-box runs an agent", () => {
    // What Windows does: one program file, started by its path.
    const dir = mkdtempSync(join(tmpdir(), "orca-box-win-test-"));
    const home = join(dir, "home");
    // A compiled program keeps the .exe on Windows.
    const built = join(dir, isWindows() ? "built.exe" : "built");
    mkdirSync(home, { recursive: true });
    if (!existsSync(built)) {
      Bun.spawnSync(
        [
          process.execPath,
          "build",
          "--compile",
          "--outfile",
          built,
          join(import.meta.dir, "..", "src", "main.ts"),
        ],
        { stdout: "ignore", stderr: "ignore" },
      );
    }
    // Installed, as the setup puts it: a copy that is not installed sets
    // itself up first.
    const data = join(home, ".local", "share", "orca-box");
    mkdirSync(data, { recursive: true });
    const installed = join(data, isWindows() ? "orca-box.exe" : "orca-box");
    copyFileSync(built, installed);
    chmodSync(installed, 0o755);

    const proc = Bun.spawnSync([installed, "--help"], {
      env: { ...process.env, HOME: home },
      stdout: "pipe",
      stderr: "pipe",
    });
    const output = new TextDecoder().decode(proc.stdout);
    expect(output).toContain("orca-box — run a coding agent inside a container");
    rmSync(dir, { recursive: true, force: true });
  });

  test("the installation lives in the user's own folders", () => {
    pretendWindows();
    // The program under %LOCALAPPDATA%, the settings under %APPDATA%.
    const local = process.env.LOCALAPPDATA ?? "";
    const roaming = process.env.APPDATA ?? "";
    expect(typeof local).toBe("string");
    expect(typeof roaming).toBe("string");

    const savedLocal = process.env.LOCALAPPDATA;
    const savedRoaming = process.env.APPDATA;
    const savedXdgConfig = process.env.XDG_CONFIG_HOME;
    const savedXdgData = process.env.XDG_DATA_HOME;
    process.env.LOCALAPPDATA = join(tmpdir(), "orca-box-local");
    process.env.APPDATA = join(tmpdir(), "orca-box-roaming");
    // The XDG variables win over the platform's own folders, so they
    // have to be out of the way here: this is about what Windows does.
    delete process.env.XDG_CONFIG_HOME;
    delete process.env.XDG_DATA_HOME;
    try {
      // The program's own folder is %LOCALAPPDATA%\orca-box, with the
      // commands beside it in a bin folder -- the same folder the
      // program itself is in, not a folder inside it.
      expect(dataHome()).toBe(process.env.LOCALAPPDATA);
      const p = paths();
      expect(p.data).toBe(join(process.env.LOCALAPPDATA, "orca-box"));
      expect(p.program).toBe(join(process.env.LOCALAPPDATA, "orca-box", "orca-box.exe"));
      expect(p.bin).toBe(join(process.env.LOCALAPPDATA, "orca-box", "bin"));
      // The settings are in the roaming folder, so they follow the user
      // between machines.
      expect(configHome()).toBe(process.env.APPDATA);
    } finally {
      if (savedLocal === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = savedLocal;
      if (savedRoaming === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = savedRoaming;
      if (savedXdgConfig === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = savedXdgConfig;
      if (savedXdgData === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = savedXdgData;
    }
  });

  test("Podman is not offered on Windows", () => {
    // The boxes mount the worktree at Docker Desktop's path and map the
    // host user onto a Linux uid; Podman's machine has neither.
    pretendWindows();
    expect(podmanSupported()).toBe(false);
    // Everywhere else Podman is fine.
    Object.defineProperty(process, "platform", {
      value: "linux",
      configurable: true,
    });
    expect(podmanSupported()).toBe(true);
  });
});

describe("the commands' folder on the Windows PATH", () => {
  const dir = "C:\\Users\\O'Brien\\AppData\\Local\\orca-box\\bin";

  test("a folder on the PATH is found, whatever its case or trailing backslash", () => {
    const path = `C:\\Windows\\system32;c:\\users\\o'brien\\appdata\\local\\orca-box\\BIN\;C:\\Tools`;
    expect(onPath(dir, path, true)).toBe(true);
    expect(onPath(dir, `"${dir}";C:\\Tools`, true)).toBe(true);
  });

  test("the drive letters' colons are not taken for separators", () => {
    // Split on ":", nothing on a Windows PATH ever matched.
    expect(onPath(dir, `C:\\Windows;${dir}`, true)).toBe(true);
    expect(onPath(dir, "C:\\Windows;C:\\Tools", true)).toBe(false);
  });

  test("Linux and macOS PATHs are split on colons, and case matters", () => {
    expect(onPath("/home/me/.local/bin", "/usr/bin:/home/me/.local/bin/", false)).toBe(true);
    expect(onPath("/home/me/.local/bin", "/usr/bin:/home/me/.LOCAL/bin", false)).toBe(false);
  });

  test("the folder reaches PowerShell outside the script", () => {
    // A ' in the user name would end a quoted string in the script.
    for (const action of ["add", "remove"] as const) {
      const script = userPathScript(action);
      expect(script).toContain("$env:ORCA_BOX_PATH_DIR");
      expect(script).not.toContain("O'Brien");
    }
  });

  test("the PATH is read as stored, so %VARIABLES% in it stay as they are", () => {
    const script = userPathScript("add");
    expect(script).toContain("DoNotExpandEnvironmentNames");
    expect(script).toContain("GetValueKind('Path')");
    expect(script).not.toContain("GetEnvironmentVariable('Path'");
  });

  test("a user without a PATH of their own gets one", () => {
    // The old script only appended to a PATH that was there.
    const script = userPathScript("add");
    expect(script).toContain("else { $d }");
    expect(script).toContain("ExpandString");
  });

  test("removing it takes out only that folder", () => {
    const script = userPathScript("remove");
    expect(script).toContain("Where-Object { -not (Same $_) }");
    expect(script).toContain("'absent'");
  });

  /** A fake powershell on the PATH, which says `reply` and records what it got. */
  function fakePowershell(reply: string, code = 0): { log: string; restore: () => void } {
    const work = mkdtempSync(join(tmpdir(), "orca-box-ps-"));
    const log = join(work, "log");
    const program = join(work, "powershell");
    writeFileSync(
      program,
      `#!/bin/sh\nprintf '%s\\n' "$ORCA_BOX_PATH_DIR" "$@" > '${log}'\nprintf '${reply}'\nexit ${code}\n`,
    );
    chmodSync(program, 0o755);
    const saved = process.env.PATH;
    process.env.PATH = `${work}${delimiter}${saved ?? ""}`;
    return {
      log,
      restore: () => {
        process.env.PATH = saved;
        rmSync(work, { recursive: true, force: true });
      },
    };
  }

  test.skipIf(realPlatform === "win32")("what PowerShell says it did is what is reported", () => {
    for (const [reply, code, want] of [
      ["added\\r\\n", 0, "added"],
      ["some warning\\npresent\\n", 0, "present"],
      ["removed\\n", 0, "removed"],
      ["absent\\n", 0, "absent"],
      // A script that ran but said nothing did not add anything.
      ["", 0, "failed"],
      ["added\\n", 1, "failed"],
    ] as const) {
      const fake = fakePowershell(reply, code);
      try {
        expect(changeUserPath("add", dir)).toBe(want);
      } finally {
        fake.restore();
      }
    }
  });

  test.skipIf(realPlatform === "win32")("the folder and the script reach PowerShell intact", () => {
    const fake = fakePowershell("added\\n");
    try {
      changeUserPath("add", dir);
      const [got, ...args] = readFileSync(fake.log, "utf8").trimEnd().split("\n");
      expect(got).toBe(dir);
      expect(args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
      const script = Buffer.from(args[3] ?? "", "base64").toString("utf16le");
      expect(script).toBe(userPathScript("add"));
    } finally {
      fake.restore();
    }
  });

  test("no PowerShell is a failure, not a success", () => {
    const saved = process.env.PATH;
    process.env.PATH = mkdtempSync(join(tmpdir(), "orca-box-empty-"));
    try {
      expect(changeUserPath("add", dir)).toBe("failed");
    } finally {
      process.env.PATH = saved;
    }
  });
});
