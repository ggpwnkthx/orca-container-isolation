/**
 * The two programs that hand a box the cookies of a signed-in browser:
 * the exporter that runs on the host, and the helper in the image.
 *
 * Neither needs a browser here: what is checked is what they do without
 * one — the arguments they refuse, the files they read and write, and the
 * cookie jar they produce — because that is the part a box depends on.
 *
 * The exporter's own reading of a browser (over the DevTools protocol) is
 * not exercised: it needs a Chromium with a debugging port.
 */

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findCommand } from "../src/lib/which.ts";

const root = join(import.meta.dir, "..");
const exporter = join(root, "scripts", "browser-auth-export.mjs");
const helper = join(root, "container", "box-browser.cjs");

/** Node, if this machine has one: both programs are run with it. */
const node = findCommand("node");

/** Run one of them, and say what it printed and how it ended. */
function run(script: string, args: string[], env: Record<string, string> = {}): {
  output: string;
  code: number;
} {
  const proc = Bun.spawnSync([node, script, ...args], {
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  return {
    output: `${new TextDecoder().decode(proc.stdout)}${new TextDecoder().decode(proc.stderr)}`,
    code: proc.exitCode ?? 0,
  };
}

/** A state with the two kinds of cookie that matter, and one of another site. */
const STATE = {
  cookies: [
    {
      name: "sessionid",
      value: "s3cret",
      domain: ".example.com",
      path: "/",
      expires: -1,
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
    },
    {
      name: "csrftoken",
      value: "tok",
      domain: "example.com",
      path: "/",
      expires: 1893456000,
      httpOnly: false,
      secure: false,
    },
    {
      name: "other",
      value: "nope",
      domain: "elsewhere.test",
      path: "/",
      expires: -1,
      httpOnly: false,
      secure: false,
    },
  ],
  origins: [{ origin: "https://example.com", localStorage: [{ name: "theme", value: "dark" }] }],
};

describe.skipIf(!node)("the exporter, on the host", () => {
  test("it says which site to export when none is given", () => {
    const result = run(exporter, []);
    expect(result.code).toBe(2);
    expect(result.output).toContain("which site?");
    expect(result.output).toContain("--domain");
  });

  test("it refuses a name that is not a host name", () => {
    const result = run(exporter, ["--domain", "../../etc/passwd"]);
    expect(result.code).toBe(2);
    expect(result.output).toContain("is not a host name");
  });

  test("it says how to start a browser when none answers", () => {
    // Port 1 is not a debugging port on anything. The folder is one of the
    // test's own: in a box, the default one is a read-only mount.
    const dir = mkdtempSync(join(tmpdir(), "orca-box-export-"));
    try {
      const result = run(exporter, ["--cdp", "http://127.0.0.1:1", "--domain", "example.com", "--out", dir]);
      expect(result.code).toBe(2);
      expect(result.output).toContain("no browser answered");
      expect(result.output).toContain("--remote-debugging-port");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("it says where to run it when the folder cannot be written to", () => {
    // In a box the states are mounted read-only: the exporter is meant for
    // the machine the browser is on, and says so rather than throwing.
    const dir = mkdtempSync(join(tmpdir(), "orca-box-export-"));
    const file = join(dir, "not-a-folder");
    writeFileSync(file, "x");
    try {
      const result = run(exporter, ["--cdp", "http://127.0.0.1:1", "--domain", "example.com", "--out", file]);
      expect(result.code).toBe(2);
      expect(result.output).toContain("cannot be written to");
      expect(result.output).toContain("--push ssh:HOST");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("it refuses to write cookies into a git repository", () => {
    // This repository is one.
    const result = run(exporter, ["--cdp", "http://127.0.0.1:1", "--domain", "example.com", "--out", join(root, "tmp-auth")]);
    expect(result.code).toBe(2);
    expect(result.output).toContain("git repository");
  });
});

describe.skipIf(!node)("box-browser, in the box", () => {
  test("it says where it looks for the states", () => {
    const result = run(helper, ["--help"]);
    expect(result.code).toBe(0);
    expect(result.output).toContain("box-browser list");
    expect(result.output).toContain("box-browser screen");
    expect(result.output).toContain("ORCA_BOX_BROWSER_AUTH_DIR");
  });

  test("screen refuses a port that is not one, before it starts a browser", () => {
    const result = run(helper, ["screen", "--port", "abc"]);
    expect(result.code).toBe(2);
    expect(result.output).toContain("not a port number");
  });

  test("screen shows the page with a screencast, and takes input back", () => {
    // What makes it a browser you can drive: frames from the page, and
    // clicks, keys and scrolling sent to it. It listens on loopback only,
    // and closes the browser itself so a session is written to the profile.
    const text = readFileSync(helper, "utf8");
    expect(text).toContain("Page.startScreencast");
    expect(text).toContain("Page.screencastFrameAck");
    expect(text).toContain("Input.dispatchMouseEvent");
    expect(text).toContain("Input.dispatchKeyEvent");
    expect(text).toContain("Input.insertText");
    expect(text).toContain('server.listen(port, "127.0.0.1"');
    expect(text).toContain("handleSIGTERM: false");
    expect(text).toContain("--install");
  });

  test("a site with no state is said so, with what to do", () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-box-auth-"));
    try {
      const result = run(helper, ["jar", "example.com"], { ORCA_BOX_BROWSER_AUTH_DIR: dir });
      expect(result.code).toBe(2);
      expect(result.output).toContain("there is no state for example.com");
      expect(result.output).toContain("browser-auth-export.mjs");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a name that is not a host name is refused, so nothing outside the folder is read", () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-box-auth-"));
    try {
      const result = run(helper, ["jar", "../../etc/passwd"], { ORCA_BOX_BROWSER_AUTH_DIR: dir });
      expect(result.code).toBe(2);
      expect(result.output).toContain("is not a host name");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the cookie jar is the one curl reads, HttpOnly cookies included", () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-box-auth-"));
    try {
      writeFileSync(join(dir, "example.com.json"), JSON.stringify(STATE));
      const result = run(helper, ["jar", "example.com"], { ORCA_BOX_BROWSER_AUTH_DIR: dir });
      expect(result.code).toBe(0);
      const lines = result.output.trim().split("\n").filter((line) => !line.startsWith("# Netscape") && !line.startsWith("# Written"));
      // A leading dot in the domain is "and its subdomains"; #HttpOnly_ is
      // how curl is told the cookie is not readable from the page; 0 is a
      // cookie that lasts until the browser closes.
      expect(lines).toContain("#HttpOnly_.example.com\tTRUE\t/\tTRUE\t0\tsessionid\ts3cret");
      expect(lines).toContain("example.com\tFALSE\t/\tFALSE\t1893456000\tcsrftoken\ttok");
      // Nothing of another site.
      expect(result.output).not.toContain("elsewhere.test");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a jar written to a file is private to the user", () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-box-auth-"));
    try {
      writeFileSync(join(dir, "example.com.json"), JSON.stringify(STATE));
      const out = join(dir, "jar.txt");
      const result = run(helper, ["jar", "example.com", "--out", out], {
        ORCA_BOX_BROWSER_AUTH_DIR: dir,
      });
      expect(result.code).toBe(0);
      expect(readFileSync(out, "utf8")).toContain("sessionid");
      expect(statSync(out).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("list says what each state holds", () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-box-auth-"));
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "example.com.json"), JSON.stringify(STATE));
      const result = run(helper, ["list"], { ORCA_BOX_BROWSER_AUTH_DIR: dir });
      expect(result.code).toBe(0);
      expect(result.output).toContain("example.com");
      expect(result.output).toContain("3 cookies, 1 origins");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
