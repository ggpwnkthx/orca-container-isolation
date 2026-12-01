/**
 * A fake container engine for the test suite.
 *
 * It logs every invocation (so a test can assert on the exact commands the
 * program would run) and answers the few queries the program makes.
 *
 * It is built into an executable by the test suite, so it works the same
 * on Linux, macOS and Windows.
 *
 * Environment:
 *   FAKE_LOG        file to append the command log to
 *   FAKE_ENV_LOG    file to append the environment the engine was started
 *                   with to. It is a file of its own, so that the token
 *                   does not end up in the command log.
 *   FAKE_EXISTING   1 (default) if a box already exists, 0 if not
 *   FAKE_GIT        the git mode of the existing box (ro/rw)
 *   FAKE_GH         whether the existing box has the gh credentials (0/1)
 *   FAKE_NESTED     whether the existing box has nested containers (0/1)
 *   FAKE_IMAGE_NESTED  whether the image was built with Podman in it (0/1)
 *   FAKE_EXEC_FAILURE  "stale" for an OCI runtime that stopped the box,
 *                      or "permission" for an unrelated engine failure
 *   FAKE_CLOSING    the existing box's watchdog is closing it when the
 *                   launch arrives: "stay" if it then sees the launch and
 *                   stays, "end" if it ends the box
 */

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const log = process.env.FAKE_LOG ?? "/tmp/fake-podman.log";
try {
  appendFileSync(log, `PODMAN ${process.argv.slice(2).join(" ")}\n`);
} catch (err) {
  // The log is for the tests to read; the engine still has to answer.
  process.stderr.write(
    `the mock engine could not write its log (${log}): ${(err as Error).message}\n`,
  );
}

// The environment the engine was started with: the values the engine
// passes on to the container come from there.
const envLog = process.env.FAKE_ENV_LOG;
if (envLog) {
  try {
    appendFileSync(
      envLog,
      `GH_TOKEN=${process.env.GH_TOKEN ?? ""} GH_HOST=${process.env.GH_HOST ?? ""} GH_ENTERPRISE_TOKEN=${process.env.GH_ENTERPRISE_TOKEN ?? ""}\n`,
    );
  } catch {
    // The log is for the tests to read.
  }
}

const args = process.argv.slice(2);
const existing = process.env.FAKE_EXISTING ?? "1";
const git = process.env.FAKE_GIT ?? "ro";
const gh = process.env.FAKE_GH ?? "0";
const closing = process.env.FAKE_CLOSING ?? "";

/** How many launches have asked the box whether it is closing. */
function claims(): number {
  try {
    return readFileSync(log, "utf8").split("\n").filter((l) => /^PODMAN exec \S+ bash -c d=/.test(l)).length;
  } catch {
    return 0;
  }
}

/** Whether a box has been made. */
function made(): boolean {
  try {
    return readFileSync(log, "utf8").includes("\nPODMAN run -d ");
  } catch {
    return false;
  }
}

// The image the engine has: it is there once it has been built.
const builtMarker = `${log}.built`;
const built = existsSync(builtMarker);

// image inspect -f FORMAT IMAGE: the image's labels.
if (args[0] === "image" && args[1] === "inspect") {
  const asked = args.join(" ");
  const missing = process.env.FAKE_IMAGE_MISSING === "1" && !built;
  if (asked.includes("orca.role") && !missing) console.log(process.env.FAKE_IMAGE_ROLE ?? "base");
  if (asked.includes("{{.Id}}") && !missing) console.log("test-base-id");
  if (asked.includes("orca.base")) console.log(process.env.FAKE_IMAGE_BASE ?? "test-base-id");
  if (asked.includes("orca.nested")) console.log(process.env.FAKE_IMAGE_NESTED ?? "1");
  if (asked.includes("orca.browser")) console.log(process.env.FAKE_IMAGE_BROWSER ?? "1");
  process.exit(0);
}

// build: the image is there afterwards.
if (args[0] === "build") {
  try {
    writeFileSync(builtMarker, "1");
  } catch {
    // The marker is for the tests; the build itself is not the point.
  }
}

switch (args[0]) {
  case "info": {
    // podman info --format '{{json .SecurityOptions}}'
    if (args[1] === "--format") {
      console.log('["name=seccomp,profile=builtin"]');
    }
    break;
  }
  case "version": {
    console.log("4.9.4");
    break;
  }
  case "ps": {
    // ps -aq --filter ... : the ids of matching containers
    if (existing === "1") console.log("deadbeef");
    break;
  }
  case "inspect": {
    // inspect -f FORMAT NAME
    let format = "";
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "-f") {
        format = args[i + 1] ?? "";
        i++;
      }
    }
    if (format.includes("orca.worktree")) {
      console.log("/tmp");
    } else if (format.includes("State.Running")) {
      // A box its watchdog ended is no longer running.
      const ended = closing === "end" && claims() > 0 && !made();
      if (existing === "1") console.log(`${ended ? "false" : "true"} 2 ${git}`);
    } else if (format.includes("orca.gh")) {
      console.log(gh);
    } else if (format.includes("orca.nested")) {
      console.log(process.env.FAKE_NESTED ?? "1");
    } else if (format.includes("Name")) {
      console.log("/name");
    }
    break;
  }
  case "exec": {
    switch (process.env.FAKE_EXEC_FAILURE) {
      case "stale":
        if (!readFileSync(log, "utf8").includes("\nPODMAN run -d ")) {
          console.error("Error: OCI runtime error: crun: the container `deadbeef` is not running");
          process.exit(126);
        }
        break;
      case "permission":
        console.error("Error: permission denied");
        process.exit(125);
    }
    if (args[2] === "bash" && (args[4] ?? "").startsWith("d=") && !made()) {
      if (closing === "end" || (closing === "stay" && claims() === 1)) {
        console.log("closing");
        process.exit(0);
      }
    }
    if (args[2] === "bash" && (args[4] ?? "").startsWith("d=")) {
      console.log("ok");
      process.exit(0);
    }
    break;
  }
  default:
    break;
}

process.exit(0);
