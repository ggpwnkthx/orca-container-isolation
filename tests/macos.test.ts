/**
 * Installing the Orca app on macOS.
 *
 * macOS isn't available on every machine the tests run on, so the disk
 * image is stood in for: a fake `hdiutil` puts a fake application bundle
 * where the real one would mount it, and the rest of the installer runs
 * as it would on a Mac.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { isZipFile, macAppPaths, removeMacApp } from "../src/lib/macapp.ts";
import { isWindows } from "../src/lib/platform.ts";
import { hasCommand } from "../src/lib/which.ts";

const MOCKS = join(import.meta.dir, "mocks");

let work: string;
let apps: string;
let image: string;
let bundle: string;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "orca-box-mac-"));
  apps = join(work, "Applications");
  bundle = join(work, "image", "Orca.app");

  // The bundle that is inside the disk image.
  mkdirSync(join(bundle, "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(bundle, "Contents", "Info.plist"), "<plist/>\n");
  writeFileSync(join(bundle, "Contents", "MacOS", "Orca"), "#!/bin/sh\n");

  // The disk image itself; its contents are never looked at.
  image = join(work, "orca-macos.dmg");
  writeFileSync(image, "not a real disk image");

  // A stand-in for hdiutil.
  const bin = join(work, "bin");
  mkdirSync(bin, { recursive: true });
  const hdiutil = join(bin, "hdiutil");
  writeFileSync(
    hdiutil,
    `#!/bin/sh
# A stand-in for hdiutil: "attach" puts the fake image's contents in the
# mount point, "detach" does nothing.
case "$1" in
  attach)
    shift
    mount=""
    while [ $# -gt 0 ]; do
      case "$1" in
        -mountpoint) mount="$2"; shift ;;
      esac
      shift
    done
    [ -n "$mount" ] || exit 1
    mkdir -p "$mount"
    cp -R "$FAKE_IMAGE_CONTENTS/." "$mount/"
    ;;
  detach) ;;
  *) exit 1 ;;
esac
exit 0
`,
  );
  chmodSync(hdiutil, 0o755);
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

/** Run the macOS installer with the stand-in tools on the PATH. */
function install(file = image): { output: string; code: number } {
  const proc = Bun.spawnSync(
    [process.execPath, join(MOCKS, "mac-install.ts"), file],
    {
      env: {
        ...process.env,
        PATH: `${join(work, "bin")}${delimiter}${process.env.PATH ?? ""}`,
        HOME: work,
        ORCA_APP_DIR: apps,
        XDG_DATA_HOME: join(work, "data"),
        FAKE_IMAGE_CONTENTS: join(work, "image"),
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  return {
    output: `${new TextDecoder().decode(proc.stdout)}${new TextDecoder().decode(proc.stderr)}`,
    code: proc.exitCode ?? 0,
  };
}

describe("telling a zip from a disk image", () => {
  test("a zip is known by its first bytes, not its name", () => {
    const zip = join(work, "looks-like-anything");
    writeFileSync(zip, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]));
    expect(isZipFile(zip)).toBe(true);
    expect(isZipFile(image)).toBe(false);
  });
});

// The stand-in for hdiutil is a shell script, so these tests only run
// where there is a shell.
describe.skipIf(isWindows())("installing Orca on macOS", () => {
  test("the bundle ends up in the Applications folder", () => {
    const { output, code } = install();
    expect(code).toBe(0);
    expect(output).toContain("Installed");

    const dest = join(apps, "Orca.app");
    expect(existsSync(join(dest, "Contents", "MacOS", "Orca"))).toBe(true);
    expect(existsSync(join(dest, "Contents", "Info.plist"))).toBe(true);
  });

  // The archive is made with ditto (macOS) or zip, whichever is there.
  test.skipIf(!hasCommand("ditto") && !hasCommand("zip"))(
    "a zip is unpacked rather than mounted, whatever its name",
    () => {
    // A zip from --from: the installer saves it under a name of its own,
    // so it has to be told by its contents.
    const zipped = join(work, "orca-from-somewhere.download");
    Bun.spawnSync(
      hasCommand("ditto")
        ? ["ditto", "-c", "-k", "--keepParent", "Orca.app", zipped]
        : ["zip", "-qr", zipped, "Orca.app"],
      { cwd: join(work, "image") },
    );
    rmSync(join(apps, "Orca.app"), { recursive: true, force: true });

    const { output, code } = install(zipped);
    expect(code).toBe(0);
    expect(output).toContain("Unpacking the application bundle");
    expect(existsSync(join(apps, "Orca.app", "Contents", "MacOS", "Orca"))).toBe(true);
    },
  );

  test("it can be removed again", () => {
    const saved = process.env.ORCA_APP_DIR;
    process.env.ORCA_APP_DIR = apps;
    try {
      expect(existsSync(macAppPaths().dest)).toBe(true);
      removeMacApp();
      expect(existsSync(macAppPaths().dest)).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.ORCA_APP_DIR;
      else process.env.ORCA_APP_DIR = saved;
    }
  });
});
