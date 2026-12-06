#!/usr/bin/env node
/**
 * box-browser -- the browser in the box, signed in.
 *
 * The browser in the image starts every run with a profile of its own
 * (see chromium.sh), so it is never signed in to anything. The host can
 * export the cookies of a browser it is signed in to -- Orca's own
 * browser, or any Chromium started with a debugging port -- as a
 * Playwright storageState file, one per site, in the folder mounted at
 * $ORCA_BOX_BROWSER_AUTH_DIR. This reads those files.
 *
 *   box-browser list                      the sites there is a state for
 *   box-browser path <site>               where a site's state is
 *   box-browser jar <site> [--out FILE]   a Netscape cookie jar, for curl
 *   box-browser open <site> <url>         load a page signed in, say where
 *                                         it ended up (--screenshot FILE)
 *   box-browser run <site> <script.cjs>   run a script against a signed-in
 *                                         page
 *
 * <site> is a host name, and defaults to $ORCA_BOX_BROWSER_AUTH_DOMAIN.
 * The state of a site is $ORCA_BOX_BROWSER_AUTH_DIR/<site>.json.
 *
 * A script for `run` exports a function, and is given what it needs:
 *
 *   module.exports = async ({ browser, context, page, state, site, args }) => {
 *     await page.goto("https://example.com/settings");
 *     return await page.title();
 *   };
 *
 * Whoever can read a state file is signed in as you on that site: the
 * folder is mounted read-only, and nothing here writes to it.
 */

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const DIR =
  process.env.ORCA_BOX_BROWSER_AUTH_DIR || "/home/node/.config/orca-box/browser-auth";
const DEFAULT_SITE = process.env.ORCA_BOX_BROWSER_AUTH_DOMAIN || "";
const CHROMIUM = process.env.CHROME_PATH || "/usr/local/bin/chromium";

const USAGE = `box-browser -- the browser in the box, signed in.

  box-browser list                       the sites there is a state for
  box-browser path <site>                where a site's state is
  box-browser jar <site> [--out FILE]    a Netscape cookie jar, for curl
  box-browser open <site> <url> [--screenshot FILE] [--timeout MS]
                                         load a page signed in, say where
                                         it ended up
  box-browser run <site> <script.cjs> [args...]
                                         run a script against a signed-in page

<site> is a host name, and defaults to $ORCA_BOX_BROWSER_AUTH_DOMAIN.
States are read from $ORCA_BOX_BROWSER_AUTH_DIR (${DIR}).
`;

/** Say what went wrong, and stop. */
function fail(message, code = 2) {
  process.stderr.write(`box-browser: ${message}\n`);
  process.exit(code);
}

/** A site name as it is used for a file name: a host name, nothing else. */
function siteName(value) {
  const site = String(value || "").trim().toLowerCase().replace(/^\.+/, "");
  if (!site) {
    fail(
      "which site? Give one, or set ORCA_BOX_BROWSER_AUTH_DOMAIN.\n" +
        "    box-browser list says which sites there is a state for.",
    );
  }
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(site)) {
    fail(`"${value}" is not a host name`);
  }
  return site;
}

/** Where a site's state is. */
function statePath(site) {
  return path.join(DIR, `${site}.json`);
}

/** A site's state, read and checked. */
function readState(site) {
  const file = statePath(site);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    fail(
      `there is no state for ${site} in ${DIR}.\n` +
        "    Export one on the host (scripts/browser-auth-export.mjs in orca-box),\n" +
        "    or ask for the box to have the folder: ORCA_BOX_BROWSER_AUTH=1.",
    );
  }
  let state;
  try {
    state = JSON.parse(text);
  } catch (err) {
    fail(`${file} is not JSON (${err.message})`);
  }
  if (!state || !Array.isArray(state.cookies)) {
    fail(`${file} is not a Playwright storageState (no cookies in it)`);
  }
  return { file, state: { cookies: state.cookies, origins: state.origins ?? [] } };
}

/** Playwright, from wherever the image put it. */
function loadPlaywright() {
  try {
    return require("playwright");
  } catch {
    // Not on this script's own path: the image installs it globally.
  }
  const roots = [];
  try {
    roots.push(execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim());
  } catch {
    // No npm: the usual places are still worth a try.
  }
  roots.push("/usr/local/lib/node_modules", "/usr/lib/node_modules");
  for (const root of roots) {
    try {
      return require(path.join(root, "playwright"));
    } catch {
      // The next one.
    }
  }
  fail(
    "Playwright is not in this image, so there is no browser to drive.\n" +
      "    Images built with ORCA_BOX_BROWSER=0 have none.",
  );
}

/** A browser, started the way the image starts it. */
async function launch() {
  const { chromium } = loadPlaywright();
  const options = { headless: true };
  // The wrapper in the image: it turns Chromium's own sandbox off (the
  // box has no capabilities for it) and drops the switches that ask for
  // a window. Without it, Playwright's own browser is used.
  if (fs.existsSync(CHROMIUM)) options.executablePath = CHROMIUM;
  return chromium.launch(options);
}

/** A context signed in as the state says. */
async function signedIn(browser, state) {
  return browser.newContext({ storageState: state });
}

/** The options after the command's own arguments. */
function options(args) {
  const found = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--out" || arg === "--screenshot" || arg === "--timeout") {
      const value = args[++i];
      if (value === undefined) fail(`${arg} needs a value`);
      found[arg.slice(2)] = value;
    } else {
      rest.push(arg);
    }
  }
  return { found, rest };
}

/** A Netscape cookie jar: what curl --cookie and wget --load-cookies read. */
function jar(state, site) {
  const lines = [
    "# Netscape HTTP Cookie File",
    "# Written by box-browser. Use it with: curl --cookie <file> ...",
  ];
  for (const cookie of state.cookies) {
    // Only the site's own cookies: a state file is trusted to be the
    // site's, and a jar is handed to programs that would send whatever
    // is in it to whatever host it names.
    const domain = String(cookie.domain ?? "").replace(/^\./, "").toLowerCase();
    if (domain !== site && !domain.endsWith(`.${site}`)) continue;
    const fields = [
      // A leading dot in the domain is what says "and its subdomains".
      String(cookie.domain ?? ""),
      String(cookie.domain ?? "").startsWith(".") ? "TRUE" : "FALSE",
      cookie.path || "/",
      cookie.secure ? "TRUE" : "FALSE",
      // 0 is a cookie that lasts until the browser closes.
      typeof cookie.expires === "number" && cookie.expires > 0 ? Math.floor(cookie.expires) : 0,
      cookie.name,
      cookie.value,
    ].map((field) => String(field).replace(/[\t\r\n]/g, " "));
    // curl reads HttpOnly cookies from the file, under this prefix.
    lines.push((cookie.httpOnly ? "#HttpOnly_" : "") + fields.join("\t"));
  }
  return `${lines.join("\n")}\n`;
}

async function main() {
  const [command, ...argv] = process.argv.slice(2);

  if (!command || command === "-h" || command === "--help" || command === "help") {
    process.stdout.write(USAGE);
    process.exit(0);
  }

  if (command === "list") {
    let files = [];
    try {
      files = fs.readdirSync(DIR).filter((name) => name.endsWith(".json")).sort();
    } catch {
      fail(`there is no ${DIR} in this box (ORCA_BOX_BROWSER_AUTH=1 gives it one)`);
    }
    if (files.length === 0) {
      process.stdout.write(`no states in ${DIR}\n`);
      return;
    }
    for (const name of files) {
      const site = name.slice(0, -".json".length);
      let text = "";
      try {
        text = fs.readFileSync(path.join(DIR, name), "utf8");
      } catch {
        // A file that went away between the two calls.
      }
      let summary = "unreadable";
      try {
        const state = JSON.parse(text);
        const cookies = Array.isArray(state.cookies) ? state.cookies.length : 0;
        const origins = Array.isArray(state.origins) ? state.origins.length : 0;
        const when = fs.statSync(path.join(DIR, name)).mtime.toISOString().slice(0, 19);
        summary = `${cookies} cookies, ${origins} origins, exported ${when}Z`;
      } catch {
        // Left as it is.
      }
      process.stdout.write(`${site.padEnd(40)} ${summary}\n`);
    }
    return;
  }

  const { found, rest } = options(argv);

  if (command === "path") {
    const site = siteName(rest[0] ?? DEFAULT_SITE);
    process.stdout.write(`${statePath(site)}\n`);
    return;
  }

  if (command === "jar") {
    const site = siteName(rest[0] ?? DEFAULT_SITE);
    const { state } = readState(site);
    const text = jar(state, site);
    if (found.out) {
      // 0600: it is a key to the account.
      fs.writeFileSync(found.out, text, { mode: 0o600 });
      process.stdout.write(`${found.out}\n`);
    } else {
      process.stdout.write(text);
    }
    return;
  }

  if (command === "open") {
    const site = siteName(rest[0] ?? DEFAULT_SITE);
    const url = rest[1];
    if (!url) fail("open needs a URL");
    const { state } = readState(site);
    const browser = await launch();
    try {
      const context = await signedIn(browser, state);
      const page = await context.newPage();
      const timeout = Number(found.timeout ?? 30000);
      await page.goto(url, { waitUntil: "domcontentloaded", timeout });
      // Where it ended up: a sign-in page means the state is stale.
      process.stdout.write(`url:   ${page.url()}\n`);
      process.stdout.write(`title: ${await page.title()}\n`);
      const cookies = await context.cookies();
      const mine = cookies.filter((cookie) => {
        const domain = String(cookie.domain).replace(/^\./, "");
        return domain === site || domain.endsWith(`.${site}`);
      });
      process.stdout.write(`cookies for ${site}: ${mine.length}\n`);
      if (found.screenshot) {
        await page.screenshot({ path: found.screenshot, fullPage: true });
        process.stdout.write(`screenshot: ${found.screenshot}\n`);
      }
    } finally {
      await browser.close();
    }
    return;
  }

  if (command === "run") {
    const site = siteName(rest[0] ?? DEFAULT_SITE);
    const file = rest[1];
    if (!file) fail("run needs a script: box-browser run <site> <script.cjs> [args...]");
    const { state } = readState(site);
    let script;
    try {
      script = require(path.resolve(file));
    } catch (err) {
      fail(`could not load ${file}: ${err.message}`);
    }
    if (typeof script !== "function") {
      fail(`${file} does not export a function (module.exports = async ({ page }) => {...})`);
    }
    const { chromium } = loadPlaywright();
    const browser = await launch();
    let code = 0;
    try {
      const context = await signedIn(browser, state);
      const page = await context.newPage();
      const result = await script({
        browser,
        context,
        page,
        state,
        site,
        chromium,
        args: rest.slice(2),
      });
      if (result !== undefined) {
        process.stdout.write(
          typeof result === "string" ? `${result}\n` : `${JSON.stringify(result, null, 2)}\n`,
        );
      }
    } catch (err) {
      process.stderr.write(`box-browser: ${err && err.stack ? err.stack : err}\n`);
      code = 1;
    } finally {
      await browser.close();
    }
    process.exit(code);
  }

  fail(`unknown command: ${command} (see box-browser --help)`);
}

main().catch((err) => {
  process.stderr.write(`box-browser: ${err && err.stack ? err.stack : err}\n`);
  process.exit(1);
});
