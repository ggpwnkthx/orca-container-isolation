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
 *   box-browser screen                    a browser of the box's own that
 *                                         you can see and drive from
 *                                         somewhere else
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
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { createServer } = require("node:http");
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
  box-browser screen [--port N] [--profile DIR] [--url URL] [--site SITE]
                     [--install]         a browser of the box's own, shown as
                                         a web page you can click and type in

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
const VALUE_FLAGS = new Set([
  "out",
  "screenshot",
  "timeout",
  "port",
  "profile",
  "url",
  "site",
]);
const BOOLEAN_FLAGS = new Set(["install"]);

function options(args) {
  const found = {};
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const name = arg.startsWith("--") ? arg.slice(2) : "";
    if (VALUE_FLAGS.has(name)) {
      const value = args[++i];
      if (value === undefined) fail(`${arg} needs a value`);
      found[name] = value;
    } else if (BOOLEAN_FLAGS.has(name)) {
      found[name] = true;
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

// ---------------------------------------------------------------------------
// screen: a browser of the box's own, shown as a web page.
//
// The image's browser is the headless shell and has no window, and the box
// has no display to give it one. So this starts a full Chromium with a
// profile of its own, and serves a page that shows what it renders
// (Page.startScreencast) and passes on clicks, keys and scrolling
// (Input.dispatch*). Open that page anywhere that can reach the port --
// an Orca browser tab will do -- and you are looking at the box's
// browser, signed in to whatever its profile holds.
// ---------------------------------------------------------------------------

const VIEWER = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>box-browser</title>
<style>
  html, body { margin: 0; height: 100%; background: #1b1d21; color: #d7dae0; font: 13px/1.4 system-ui, sans-serif; }
  #bar { display: flex; gap: 6px; align-items: center; padding: 6px 8px; background: #262a31; }
  #bar button { background: #343a44; color: inherit; border: 0; border-radius: 4px; padding: 4px 9px; cursor: pointer; }
  #url { flex: 1; background: #16181c; color: inherit; border: 1px solid #3a404a; border-radius: 4px; padding: 4px 8px; }
  #status { opacity: .7; min-width: 12em; text-align: right; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #stage { height: calc(100% - 42px); display: flex; align-items: flex-start; justify-content: center; overflow: auto; }
  #view { background: #fff; max-width: 100%; cursor: default; outline: none; }
</style>
<div id="bar">
  <button id="back" title="Back">&#8592;</button>
  <button id="fwd" title="Forward">&#8594;</button>
  <button id="reload" title="Reload">&#8635;</button>
  <input id="url" spellcheck="false" autocomplete="off">
  <button id="go">Go</button>
  <span id="status">connecting...</span>
</div>
<div id="stage"><img id="view" tabindex="0" draggable="false" alt=""></div>
<script>
(() => {
  const view = document.getElementById("view");
  const url = document.getElementById("url");
  const status = document.getElementById("status");
  // The size of the page in its own pixels, as the last frame said.
  let frame = { width: 1280, height: 800 };
  const ws = new WebSocket("ws://" + location.host + "/ws");
  const send = (m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
  ws.onopen = () => { status.textContent = "connected"; view.focus(); };
  ws.onclose = () => { status.textContent = "disconnected"; };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "frame") {
      frame = { width: m.width, height: m.height };
      view.src = "data:image/jpeg;base64," + m.data;
    } else if (m.type === "page") {
      if (document.activeElement !== url) url.value = m.url;
      status.textContent = m.title || m.url;
    }
  };
  // Where a pointer event is, in the page's own pixels.
  const at = (e) => {
    const box = view.getBoundingClientRect();
    return {
      x: Math.round((e.clientX - box.left) * (frame.width / box.width)),
      y: Math.round((e.clientY - box.top) * (frame.height / box.height)),
    };
  };
  const mods = (e) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
  const button = (e) => (e.button === 2 ? "right" : e.button === 1 ? "middle" : "left");
  view.addEventListener("mousedown", (e) => {
    view.focus();
    send({ type: "click", ...at(e), button: button(e), modifiers: mods(e) });
    e.preventDefault();
  });
  view.addEventListener("mousemove", (e) => {
    if (e.buttons) send({ type: "move", ...at(e), buttons: e.buttons, modifiers: mods(e) });
  });
  view.addEventListener("wheel", (e) => {
    send({ type: "wheel", ...at(e), deltaX: e.deltaX, deltaY: e.deltaY, modifiers: mods(e) });
    e.preventDefault();
  }, { passive: false });
  view.addEventListener("contextmenu", (e) => e.preventDefault());
  const SPECIAL = new Set(["Enter", "Tab", "Backspace", "Delete", "Escape", "ArrowLeft",
    "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);
  window.addEventListener("keydown", (e) => {
    if (document.activeElement === url) return;
    e.preventDefault();
    if (SPECIAL.has(e.key) || e.ctrlKey || e.metaKey || e.altKey) {
      send({ type: "key", key: e.key, code: e.code, modifiers: mods(e) });
    } else if (e.key.length === 1) {
      send({ type: "text", text: e.key });
    }
  });
  const go = () => {
    if (url.value.trim()) send({ type: "navigate", url: url.value.trim() });
    view.focus();
  };
  document.getElementById("go").addEventListener("click", go);
  url.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
  document.getElementById("back").addEventListener("click", () => send({ type: "history", delta: -1 }));
  document.getElementById("fwd").addEventListener("click", () => send({ type: "history", delta: 1 }));
  document.getElementById("reload").addEventListener("click", () => send({ type: "reload" }));
  // Ask for a page as wide as the window, keeping the shape of the last frame.
  const fit = () => {
    const width = Math.max(320, Math.round(view.clientWidth || frame.width));
    const height = Math.max(240, Math.round((width * frame.height) / frame.width));
    send({ type: "resize", width, height });
  };
  window.addEventListener("resize", fit);
  ws.addEventListener("open", fit);
})();
</script>
</html>
`;

/** A full Chromium in the home folder or the image, or "" when there is none. */
function fullChromium() {
  const roots = [path.join(os.homedir(), ".cache", "ms-playwright")];
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) roots.push(process.env.PLAYWRIGHT_BROWSERS_PATH);
  for (const root of roots) {
    let entries = [];
    try {
      entries = fs.readdirSync(root);
    } catch {
      continue;
    }
    const builds = entries
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort((a, b) => Number(b.slice("chromium-".length)) - Number(a.slice("chromium-".length)));
    for (const build of builds) {
      const binary = path.join(root, build, "chrome-linux", "chrome");
      if (fs.existsSync(binary)) return binary;
    }
  }
  return "";
}

/** Install a full Chromium into the home folder, where it survives the box. */
function installChromium() {
  let cli = "";
  try {
    cli = path.join(execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim(), "playwright", "cli.js");
  } catch {
    // No npm: nothing to install with.
  }
  if (!cli || !fs.existsSync(cli)) {
    fail("Playwright's command line is not in this image, so a browser cannot be installed here.");
  }
  process.stdout.write("Installing a full Chromium into ~/.cache/ms-playwright (it stays for the next box)...\n");
  execFileSync(process.execPath, [cli, "install", "chromium"], {
    stdio: "inherit",
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: path.join(os.homedir(), ".cache", "ms-playwright") },
  });
}

/** The value a WebSocket handshake answers with. */
function wsAccept(key) {
  return createHash("sha1")
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");
}

/**
 * One WebSocket client, enough of the protocol for the viewer: text
 * frames, in both directions, with the masking a browser sends.
 */
class WsClient {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.closed = false;
    this.onmessage = () => {};
    this.onclose = () => {};
  }

  /** Take what is in the buffer, as far as whole frames go. */
  drain() {
    for (;;) {
      if (this.buffer.length < 2) return;
      const first = this.buffer[0];
      const second = this.buffer[1];
      const fin = (first & 0x80) !== 0;
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        length = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLength = masked ? 4 : 0;
      if (this.buffer.length < offset + maskLength + length) return;
      let payload = this.buffer.subarray(offset + maskLength, offset + maskLength + length);
      if (masked) {
        const mask = this.buffer.subarray(offset, offset + 4);
        const plain = Buffer.alloc(length);
        for (let i = 0; i < length; i++) plain[i] = payload[i] ^ mask[i & 3];
        payload = plain;
      }
      this.buffer = this.buffer.subarray(offset + maskLength + length);
      if (opcode === 0x8) {
        this.close();
        return;
      }
      if (opcode === 0x9) {
        this.frame(0x0a, payload);
        continue;
      }
      if (opcode === 0x0a) continue;
      this.fragments.push(payload);
      if (!fin) continue;
      const text = Buffer.concat(this.fragments).toString("utf8");
      this.fragments = [];
      this.onmessage(text);
    }
  }

  /** One frame out; a server does not mask what it sends. */
  frame(opcode, payload) {
    if (this.closed) return;
    let header;
    if (payload.length < 126) {
      header = Buffer.alloc(2);
      header[1] = payload.length;
    } else if (payload.length < 65536) {
      header = Buffer.alloc(4);
      header[1] = 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    header[0] = 0x80 | opcode;
    try {
      this.socket.write(Buffer.concat([header, payload]));
    } catch {
      this.closed = true;
    }
  }

  send(text) {
    this.frame(0x01, Buffer.from(text, "utf8"));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.frame(0x08, Buffer.alloc(0));
      this.socket.end();
    } catch {
      // Already gone.
    }
    this.onclose();
  }
}

/** What the keys a page cannot take as text are called, to Chromium. */
const KEY_CODES = {
  Enter: 13,
  Tab: 9,
  Backspace: 8,
  Delete: 46,
  Escape: 27,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Home: 36,
  End: 35,
  PageUp: 33,
  PageDown: 34,
};

/** A browser of the box's own, and a page that shows it. */
async function screen(found) {
  const port = Number(found.port ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail("--port is not a port number");
  const profile = path.resolve(
    found.profile ?? path.join(os.homedir(), ".cache", "orca-box-browser", "profile"),
  );

  let executable = fullChromium();
  if (!executable && found.install) {
    installChromium();
    executable = fullChromium();
  }
  if (!executable) {
    fail(
      "there is no full Chromium in this box, and screen needs one (the image's browser\n" +
        "    is the headless shell, which cannot be shown).\n" +
        "    Install it with: box-browser screen --install\n" +
        "    It goes in the home folder, so it is there in the next box too.",
    );
  }

  fs.mkdirSync(profile, { recursive: true });
  const { chromium } = loadPlaywright();
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: true,
      executablePath: executable,
      // The box drops every capability, so Chromium's own sandbox cannot
      // start: the container is the sandbox here.
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
      viewport: { width: 1280, height: 800 },
      // Playwright's own signal handling ends the browser abruptly, and
      // an abrupt end loses what was only in memory -- the cookies of a
      // session signed in on this screen. This program closes it itself,
      // below, so that the profile is written.
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    });
  } catch (err) {
    fail(
      `Chromium would not start with the profile ${profile}: ${String(err.message).split("\n")[0]}\n` +
        "    Another screen may be using that profile; give this one --profile of its own.",
    );
  }

  let page = context.pages()[0] ?? (await context.newPage());
  let cdp = null;
  let casting = false;
  let announced = "";
  const clients = new Set();

  const broadcast = (message) => {
    const text = JSON.stringify(message);
    for (const client of clients) client.send(text);
  };
  const announce = async () => {
    const url = page.url();
    const title = await page.title().catch(() => "");
    // The page moved on while its title was being read: the navigation
    // that followed says where it is now, so this one is not said.
    if (url !== page.url()) return;
    const state = `${url}\n${title}`;
    if (state === announced) return;
    announced = state;
    broadcast({ type: "page", url, title });
  };
  const startCast = async () => {
    if (casting) return;
    casting = true;
    await cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: 70,
      maxWidth: 1600,
      maxHeight: 1200,
      everyNthFrame: 1,
    });
  };
  const stopCast = async () => {
    if (!casting) return;
    casting = false;
    await cdp.send("Page.stopScreencast").catch(() => {});
  };

  /** The DevTools session of the page being shown, and what it sends. */
  const follow = async (target) => {
    page = target;
    cdp = await context.newCDPSession(page);
    casting = false;
    announced = "";
    cdp.on("Page.screencastFrame", (frame) => {
      broadcast({
        type: "frame",
        data: frame.data,
        width: frame.metadata.deviceWidth,
        height: frame.metadata.deviceHeight,
      });
      // Without the acknowledgement the frames stop coming.
      cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
    });
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) announce();
    });
    page.on("load", announce);
    if (clients.size > 0) await startCast();
    await announce();
  };
  await follow(page);
  // A site that opens a window: show that one instead.
  context.on("page", (opened) => {
    follow(opened).catch(() => {});
  });

  const handle = async (m) => {
    const modifiers = Number(m.modifiers ?? 0);
    switch (m.type) {
      case "click": {
        const button = m.button ?? "left";
        const point = { x: Number(m.x), y: Number(m.y) };
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point, modifiers });
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          ...point,
          button,
          clickCount: 1,
          modifiers,
        });
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          ...point,
          button,
          clickCount: 1,
          modifiers,
        });
        break;
      }
      case "move":
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: Number(m.x),
          y: Number(m.y),
          button: m.buttons ? "left" : "none",
          modifiers,
        });
        break;
      case "wheel":
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: Number(m.x),
          y: Number(m.y),
          deltaX: Number(m.deltaX ?? 0),
          deltaY: Number(m.deltaY ?? 0),
          modifiers,
        });
        break;
      case "text":
        await cdp.send("Input.insertText", { text: String(m.text ?? "") });
        break;
      case "key": {
        const code = KEY_CODES[m.key] ?? 0;
        const base = {
          key: String(m.key ?? ""),
          code: String(m.code ?? ""),
          windowsVirtualKeyCode: code,
          nativeVirtualKeyCode: code,
          modifiers,
        };
        // Ctrl+A and Ctrl+Z are commands to the field, not keys to it.
        const letter = String(m.key ?? "").toLowerCase();
        const commands =
          modifiers & 2 && letter === "a"
            ? ["selectAll"]
            : modifiers & 2 && letter === "z"
              ? ["undo"]
              : undefined;
        await cdp.send("Input.dispatchKeyEvent", {
          type: commands ? "rawKeyDown" : "keyDown",
          ...base,
          ...(commands ? { commands } : {}),
        });
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
        break;
      }
      case "navigate": {
        const wanted = String(m.url ?? "").trim();
        if (!wanted) break;
        await cdp.send("Page.navigate", {
          url: /^[a-z][a-z0-9+.-]*:/i.test(wanted) ? wanted : `https://${wanted}`,
        });
        break;
      }
      case "reload":
        await cdp.send("Page.reload");
        break;
      case "history": {
        const { currentIndex, entries } = await cdp.send("Page.getNavigationHistory");
        const entry = entries[currentIndex + Number(m.delta ?? 0)];
        if (entry) await cdp.send("Page.navigateToHistoryEntry", { entryId: entry.id });
        break;
      }
      case "resize":
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width: Math.max(320, Number(m.width) || 1280),
          height: Math.max(240, Number(m.height) || 800),
          deviceScaleFactor: 1,
          mobile: false,
        });
        break;
      default:
        break;
    }
  };

  // A state for a site, in the profile: so a screen can start signed in.
  if (found.site) {
    const site = siteName(found.site);
    const { state } = readState(site);
    await context.addCookies(state.cookies);
    if (state.origins.length > 0) {
      process.stderr.write(
        `box-browser: ${site}: the state's localStorage is not put in the profile; sign in on the screen if a page needs it.\n`,
      );
    }
  }

  const server = createServer((req, res) => {
    const path_ = (req.url ?? "/").split("?")[0];
    if (path_ === "/" || path_ === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(VIEWER);
      return;
    }
    if (path_ === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, url: page.url() }));
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found\n");
  });
  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    if (!key || !(req.url ?? "").startsWith("/ws")) {
      socket.destroy();
      return;
    }
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${wsAccept(String(key))}`,
        "",
        "",
      ].join("\r\n"),
    );
    socket.setNoDelay(true);
    const client = new WsClient(socket);
    clients.add(client);
    client.onmessage = (text) => {
      let message;
      try {
        message = JSON.parse(text);
      } catch {
        return;
      }
      handle(message).catch(() => {});
    };
    client.onclose = () => {
      clients.delete(client);
      if (clients.size === 0) stopCast().catch(() => {});
    };
    socket.on("data", (chunk) => {
      client.buffer = Buffer.concat([client.buffer, chunk]);
      client.drain();
    });
    socket.on("close", () => client.close());
    socket.on("error", () => client.close());
    startCast().catch(() => {});
    announce().catch(() => {});
  });
  await new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    // Loopback only: this is a browser with a session in it.
    server.listen(port, "127.0.0.1", resolvePromise);
  }).catch((err) => {
    fail(`could not listen on 127.0.0.1:${port}: ${err.message}`);
  });

  if (found.url) {
    await cdp.send("Page.navigate", {
      url: /^[a-z][a-z0-9+.-]*:/i.test(found.url) ? found.url : `https://${found.url}`,
    });
  }

  process.stdout.write(
    `box-browser screen: this box's browser, at http://127.0.0.1:${port}/\n` +
      `    profile: ${profile}\n` +
      `    chromium: ${executable}\n` +
      "A box publishes no ports, so from here run:\n" +
      `    ssh -R ${port}:127.0.0.1:${port} <you>@host.containers.internal\n` +
      `and open http://127.0.0.1:${port}/ on that machine (an Orca browser tab will do).\n` +
      "It listens on loopback and has no password: whoever can reach the port drives\n" +
      "this browser, signed in as its profile. Ctrl-C stops it.\n",
  );

  const stop = async () => {
    process.stdout.write("box-browser screen: stopping, and closing the browser so the profile is kept\n");
    for (const client of [...clients]) client.close();
    server.close();
    // Closing the context is what writes the profile to disk: cookies and
    // all. Killing the browser instead loses what was only in memory.
    await context.close().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  // Stay up until a signal: the browser and the page are the point.
  await new Promise(() => {});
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

  if (command === "screen") {
    await screen(found);
    return;
  }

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
