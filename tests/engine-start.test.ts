/**
 * Starting an engine that is installed but stopped.
 *
 * Only the choice of what to start is tested here; actually starting
 * Docker Desktop or a Podman machine needs the real thing.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPlan } from "../src/lib/engine.ts";

const realPath = process.env.PATH;
const realPlatform = process.platform;

afterEach(() => {
  process.env.PATH = realPath;
  Object.defineProperty(process, "platform", { value: realPlatform, configurable: true });
});

/** A PATH with only these (do-nothing) programs on it. */
function pathWith(...names: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "orca-box-start-"));
  for (const name of names) {
    const file = join(dir, name);
    writeFileSync(file, "#!/bin/sh\nexit 1\n");
    chmodSync(file, 0o755);
  }
  return dir;
}

describe.skipIf(realPlatform === "win32")("startPlan", () => {
  test("an engine that isn't installed isn't started", () => {
    process.env.PATH = pathWith();
    expect(startPlan("docker")).toBeNull();
    expect(startPlan("podman")).toBeNull();
  });

  test("rootless Podman on Linux has no daemon to start", () => {
    Object.defineProperty(process, "platform", { value: "linux", configurable: true });
    process.env.PATH = pathWith("podman");
    expect(startPlan("podman")).toBeNull();
  });

  test("a Podman machine that doesn't exist isn't made", () => {
    Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
    process.env.PATH = pathWith("podman");
    expect(startPlan("podman")).toBeNull();
  });

  test("Docker on Linux without a systemd unit isn't started", () => {
    Object.defineProperty(process, "platform", { value: "linux", configurable: true });
    // systemctl answers "no such unit" to everything.
    process.env.PATH = pathWith("docker", "systemctl");
    expect(startPlan("docker")).toBeNull();
  });
});
