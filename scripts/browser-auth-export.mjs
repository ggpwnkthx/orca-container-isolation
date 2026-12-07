#!/usr/bin/env node
/**
 * browser-auth-export.mjs — hand the box the cookies of a browser you
 * are signed in to.
 *
 * The browser in an orca-box box starts every run with a profile of its
 * own, so it is never signed in; and it has no window to sign in through.
 * This runs on the machine where you *are* signed in — your laptop, where
 * Orca's own browser is — and reads the cookies of the sites you name out
 * of a Chromium over the DevTools protocol. That is the only way to get
 * the HttpOnly ones, and those are the ones a session is made of.
 *
 * Each site is written as a Playwright storageState file:
 *
 *     ~/.config/orca-box/browser-auth/<site>.json
 *
 * which `box-browser` in the box reads (ORCA_BOX_BROWSER_AUTH=1 mounts
 * the folder read-only). Nothing is copied into the image, and the box
 * writes nothing back.
 *
 *   node scripts/browser-auth-export.mjs --cdp http://127.0.0.1:9222 \
 *        --domain example.com --domain other.example
 *
 *   --cdp URL          the browser's DevTools endpoint (default
 *                      http://127.0.0.1:9222). For Orca's own browser,
 *                      start Orca with --remote-debugging-port=9222 if it
 *                      passes its arguments through to Electron; for any
 *                      other Chromium, start it with that flag.
 *   --domain SITE      a site to export; repeatable. Cookies of the site
 *                      and of its subdomains are taken.
 *   --out DIR          where to write (default
 *                      ~/.config/orca-box/browser-auth). 0700.
 *   --push ssh:HOST[:DIR]
 *                      also copy the files to another machine over SSH —
 *                      for a box that lives on an SSH host, where this
 *                      script cannot run because the browser is not
 *                      there. DIR defaults to the same folder on HOST.
 *   --local-storage    also read each site's localStorage. This opens a
 *                      tab on the site, signed in, and closes it again;
 *                      without the flag only cookies are taken.
 *
 * What it writes is a key to your account on those sites: the files are
 * 0600, and it refuses to write into a git repository (a cookie in a
 * repository is a cookie in its history).
 *
 * Node 22 or newer (for the built-in WebSocket and fetch), or Bun.
 */

import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const USAGE = `browser-auth-export.mjs — hand the box the cookies of a browser you are signed in to.

  node scripts/browser-auth-export.mjs --cdp http://127.0.0.1:9222 --domain example.com

  --cdp URL               DevTools endpoint of the browser (default http://127.0.0.1:9222)
  --domain SITE           a site to export; repeatable
  --out DIR               where to write (default ~/.config/orca-box/browser-auth)
  --push ssh:HOST[:DIR]   also copy the files to another machine over SSH
  --local-storage         also read each site's localStorage (opens a tab on the site)
`;

function fail(message, code = 2) {
  process.stderr.write(`browser-auth-export: ${message}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const options = {
    cdp: "http://127.0.0.1:9222",
    domains: [],
    out: join(homedir(), ".config", "orca-box", "browser-auth"),
    push: "",
    localStorage: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined) fail(`${arg} needs a value`);
      return next;
    };
    switch (arg) {
      case "-h":
      case "--help":
        process.stdout.write(USAGE);
        process.exit(0);
        break;
      case "--cdp":
        options.cdp = value();
        break;
      case "--domain":
        options.domains.push(value());
        break;
      case "--out":
        options.out = value();
        break;
      case "--push":
        options.push = value();
        break;
      case "--local-storage":
        options.localStorage = true;
        break;
      default:
        fail(`unknown option: ${arg}\n${USAGE}`);
    }
  }
  if (options.domains.length === 0) fail(`which site? Give --domain <site>.\n${USAGE}`);
  options.domains = options.domains.map((domain) => normalizeSite(domain));
  return options;
}

/** A site as a host name: lower case, no leading dot, nothing else. */
function normalizeSite(value) {
  const site = String(value).trim().toLowerCase().replace(/^\.+/, "").replace(/\/.*$/, "");
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(site)) {
    fail(`"${value}" is not a host name`);
  }
  return site;
}

/** Is this cookie one of the site's, or of a subdomain of it? */
function ofSite(cookie, site) {
  const domain = String(cookie.domain ?? "").replace(/^\./, "").toLowerCase();
  return domain === site || domain.endsWith(`.${site}`);
}

/** A DevTools connection: one WebSocket, ids for the calls, sessions for the targets. */
class Devtools {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    socket.addEventListener("message", (event) => {
      let frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        return;
      }
      if (frame.id !== undefined) {
        const call = this.pending.get(frame.id);
        if (!call) return;
        this.pending.delete(frame.id);
        if (frame.error) call.reject(new Error(`${call.method}: ${frame.error.message}`));
        else call.resolve(frame.result);
        return;
      }
      this.events.push(frame);
    });
    socket.addEventListener("close", () => {
      for (const call of this.pending.values()) call.reject(new Error("the browser closed the connection"));
      this.pending.clear();
    });
  }

  static async connect(url) {
    if (typeof WebSocket === "undefined") {
      fail("this Node has no built-in WebSocket; use Node 22 or newer, or Bun");
    }
    const socket = new WebSocket(url);
    await new Promise((resolvePromise, rejectPromise) => {
      socket.addEventListener("open", resolvePromise, { once: true });
      socket.addEventListener("error", () => rejectPromise(new Error(`could not connect to ${url}`)), {
        once: true,
      });
    });
    return new Devtools(socket);
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    const frame = { id, method, params };
    if (sessionId) frame.sessionId = sessionId;
    return new Promise((resolvePromise, rejectPromise) => {
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, method });
      this.socket.send(JSON.stringify(frame));
    });
  }

  /** Attach to a target, and say which session it is. */
  async attach(targetId) {
    const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
    return sessionId;
  }

  /** A value from a page's JavaScript. */
  async evaluate(sessionId, expression) {
    const result = await this.send(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    if (result.exceptionDetails) {
      const details = result.exceptionDetails;
      throw new Error(details.exception?.description ?? details.text ?? "the page threw");
    }
    return result.result.value;
  }

  close() {
    try {
      this.socket.close();
    } catch {
      // Already gone.
    }
  }
}

/** The browser's own WebSocket address, from its HTTP endpoint. */
async function browserSocketUrl(cdp) {
  const base = cdp.replace(/\/+$/, "");
  let response;
  try {
    response = await fetch(`${base}/json/version`);
  } catch (err) {
    fail(
      `no browser answered at ${base} (${err.message}).\n` +
        "    Start the browser you are signed in to with a debugging port, e.g.\n" +
        "    --remote-debugging-port=9222, and pass the same port to --cdp.",
    );
  }
  if (!response.ok) fail(`${base}/json/version answered ${response.status}`);
  const version = await response.json();
  if (!version.webSocketDebuggerUrl) fail(`${base}/json/version gave no webSocketDebuggerUrl`);
  return version.webSocketDebuggerUrl;
}

/** A session on a page of the browser, made if there is none. */
async function anyPage(devtools) {
  const { targetInfos } = await devtools.send("Target.getTargets");
  const page = targetInfos.find((target) => target.type === "page");
  if (page) return { sessionId: await devtools.attach(page.targetId), made: "" };
  // No tab open: make a blank one, and take it away afterwards.
  const { targetId } = await devtools.send("Target.createTarget", { url: "about:blank" });
  return { sessionId: await devtools.attach(targetId), made: targetId };
}

/** A site's localStorage, from a tab that is signed in. */
async function localStorageOf(devtools, site) {
  const { targetId } = await devtools.send("Target.createTarget", { url: `https://${site}/` });
  try {
    const sessionId = await devtools.attach(targetId);
    await devtools.send("Page.enable", {}, sessionId);
    // The tab starts on about:blank, where there is no storage to read
    // and localStorage itself throws. Wait for the navigation to commit
    // and finish before touching it.
    const deadline = Date.now() + 20_000;
    for (;;) {
      const state = await devtools
        .evaluate(sessionId, "location.href !== 'about:blank' && document.readyState === 'complete'")
        .catch(() => false);
      if (state === true) break;
      if (Date.now() > deadline) throw new Error("the page did not load in 20s");
      await new Promise((r) => setTimeout(r, 250));
    }
    const origin = await devtools.evaluate(sessionId, "location.origin");
    // "null" is an opaque origin: the tab is on an error page, or still
    // on its way somewhere.
    if (!/^https?:\/\//.test(String(origin))) {
      throw new Error(`the page ended up at ${origin}`);
    }
    const host = new URL(origin).hostname.replace(/^www\./, "");
    if (host !== site && !host.endsWith(`.${site}`)) {
      // Signed out, or redirected somewhere else: that page's storage is
      // not the site's.
      throw new Error(`the page ended up on ${host}`);
    }
    const entries = JSON.parse(
      (await devtools.evaluate(
        sessionId,
        "JSON.stringify(Object.entries(localStorage).map(([name, value]) => ({ name, value })))",
      )) || "[]",
    );
    if (entries.length === 0) return null;
    return { origin, localStorage: entries };
  } finally {
    await devtools.send("Target.closeTarget", { targetId }).catch(() => {});
  }
}

/** A cookie as Playwright's storageState keeps it. */
function toStateCookie(cookie) {
  const state = {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: cookie.path || "/",
    // -1 is a cookie that lasts until the browser closes.
    expires: typeof cookie.expires === "number" ? cookie.expires : -1,
    httpOnly: Boolean(cookie.httpOnly),
    secure: Boolean(cookie.secure),
  };
  if (cookie.sameSite) state.sameSite = cookie.sameSite;
  return state;
}

/** Write a file 0600, by a temporary name, so a reader never sees half of it. */
function writePrivate(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

/** Copy a file to another machine, over SSH. */
function pushOverSsh(spec, name, text) {
  const rest = spec.slice("ssh:".length);
  const colon = rest.indexOf(":");
  const host = colon === -1 ? rest : rest.slice(0, colon);
  const dir = colon === -1 ? "~/.config/orca-box/browser-auth" : rest.slice(colon + 1);
  if (!host || !dir) fail(`--push ${spec} is not ssh:HOST[:DIR]`);
  // The remote shell is given the folder and the name as arguments, and
  // ssh joins the arguments with spaces: a space or a quote in either
  // would be re-parsed on the far side.
  if (/[\s"'$`\\]/.test(dir) || /[\s"'$`\\]/.test(name)) {
    fail("--push: the folder on the far side cannot have spaces or quotes in it");
  }
  return new Promise((resolvePromise, rejectPromise) => {
    // The remote shell is given the folder and the name as arguments, so
    // neither has to be quoted into the command itself.
    const child = spawn(
      "ssh",
      [
        host,
        "sh",
        "-c",
        'd=$1; f=$2; mkdir -p "$d" && chmod 700 "$d" && cat > "$d/$f" && chmod 600 "$d/$f"',
        "_",
        dir,
        name,
      ],
      { stdio: ["pipe", "inherit", "inherit"] },
    );
    child.on("error", rejectPromise);
    child.on("close", (code) =>
      code === 0 ? resolvePromise() : rejectPromise(new Error(`ssh exited with ${code}`)),
    );
    child.stdin.end(text);
  });
}

/** Refuse to write cookies into a git repository. */
function refuseRepository(dir) {
  // The folder may not exist yet: git is asked about the nearest folder
  // above it that does, so nothing is made inside a repository.
  let probe = dir;
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) return;
    probe = parent;
  }
  try {
    const top = execFileSync("git", ["-C", probe, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (top) {
      fail(
        `${dir} is inside the git repository ${top}.\n` +
          "    Cookies in a repository are cookies in its history. Export into a folder\n" +
          "    outside it (the default is ~/.config/orca-box/browser-auth).",
      );
    }
  } catch (err) {
    if (err && err.status === undefined && err.code !== "ENOENT") throw err;
    // git said no (not a repository), or is not installed: nothing to refuse.
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const out = resolve(options.out);
  // Before anything is made: a folder inside a repository is refused.
  refuseRepository(out);
  try {
    mkdirSync(out, { recursive: true, mode: 0o700 });
    chmodSync(out, 0o700);
  } catch (err) {
    fail(
      `${out} cannot be written to (${err.code ?? err.message}).\n` +
        "    This runs on the machine where the browser you are signed in to is:\n" +
        "    in a box that folder is mounted read-only, so run it on the host and\n" +
        "    use --push ssh:HOST to send the states to the box's machine.",
    );
  }

  const devtools = await Devtools.connect(await browserSocketUrl(options.cdp));
  let made = "";
  try {
    const page = await anyPage(devtools);
    made = page.made;
    // Every cookie of the browser context this tab is in — HttpOnly ones
    // included, which is the point.
    const { cookies } = await devtools.send("Storage.getCookies", {}, page.sessionId);

    for (const site of options.domains) {
      const mine = cookies.filter((cookie) => ofSite(cookie, site)).map(toStateCookie);
      if (mine.length === 0) {
        process.stderr.write(
          `browser-auth-export: no cookies for ${site} in this browser; not writing a file.\n` +
            "    Sign in to it in that browser first.\n",
        );
        continue;
      }
      const origins = [];
      if (options.localStorage) {
        try {
          const origin = await localStorageOf(devtools, site);
          if (origin) origins.push(origin);
        } catch (err) {
          process.stderr.write(
            `browser-auth-export: ${site}: no localStorage taken (${err.message})\n`,
          );
        }
      }
      const text = `${JSON.stringify({ cookies: mine, origins }, null, 2)}\n`;
      const file = join(out, `${site}.json`);
      writePrivate(file, text);
      process.stdout.write(`${site}: ${mine.length} cookies, ${origins.length} origins -> ${file}\n`);
      if (options.push.startsWith("ssh:")) {
        await pushOverSsh(options.push, `${site}.json`, text);
        process.stdout.write(`${site}: copied to ${options.push}\n`);
      }
    }
  } finally {
    if (made) await devtools.send("Target.closeTarget", { targetId: made }).catch(() => {});
    devtools.close();
  }
}

await main();
