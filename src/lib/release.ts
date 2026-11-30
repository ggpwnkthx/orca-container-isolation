/**
 * Downloads, and the releases they come from.
 *
 * The Orca app is published on GitHub; each release carries the files for
 * every platform and, for most of them, a checksum: the SHA-256 digest
 * GitHub publishes for the file, or else the SHA-512 in Electron Builder's
 * latest*.yml (what Orca's own updater uses). With neither available a
 * download is refused, unless ORCA_BOX_ALLOW_UNVERIFIED=1.
 */

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { die, say, warn } from "./output.ts";

const HEADERS = { "User-Agent": "orca-box" };

/** Fetch a URL, following redirects. Returns the response body. */
export async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, { redirect: "follow", headers: HEADERS });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return await response.text();
}

/** Fetch a URL to a file, following redirects. */
export async function fetchToFile(url: string, dest: string): Promise<void> {
  const response = await fetch(url, { redirect: "follow", headers: HEADERS });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  await Bun.write(dest, response);
}

/** The SHA-256 of a file, as hex. */
export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** The SHA-512 of a file, as base64 (how the yml lists it). */
export function sha512FileBase64(path: string): string {
  return createHash("sha512").update(readFileSync(path)).digest("base64");
}

/**
 * The SHA-512 a release's latest*.yml publishes for an asset.
 *
 * The file is a YAML list; the sha512 belongs to the entry whose url is
 * the asset.
 */
export function sha512FromYml(yml: string, asset: string): string {
  let current = "";
  for (const raw of yml.split("\n")) {
    const line = raw.trim().replace(/^-\s*/, "").trim();
    if (line.startsWith("url:")) {
      current = line.slice("url:".length).trim().replace(/^["']|["']$/g, "");
    } else if (line.startsWith("sha512:") && current === asset) {
      return line.slice("sha512:".length).trim().replace(/^["']|["']$/g, "");
    }
  }
  return "";
}

/** Go on without a checksum only when the user said so. */
export function allowUnverified(what: string): void {
  if (process.env.ORCA_BOX_ALLOW_UNVERIFIED === "1") {
    warn(`no checksum published for ${what}; going on unverified (ORCA_BOX_ALLOW_UNVERIFIED=1)`);
    return;
  }
  die(
    `no checksum published for ${what}, so it can't be verified. Set ORCA_BOX_ALLOW_UNVERIFIED=1 to go on anyway.`,
  );
}

export interface ReleaseInfo {
  version: string;
  url: string;
  sha256: string;
  ymlUrl: string;
}

export interface ReleaseAsset {
  name?: string;
  browser_download_url?: string;
  digest?: string;
}

/**
 * Look up an asset in a release.
 *
 * Returns the tag, the asset's URL, its SHA-256 (if the release publishes
 * one) and the URL of the checksum file (if any).
 */
export function releaseInfo(
  release: { tag_name?: string; assets?: ReleaseAsset[] },
  names: { asset: string; yml: string },
): ReleaseInfo {
  const assets = new Map((release.assets ?? []).map((a) => [a.name ?? "", a] as const));
  const digest = assets.get(names.asset)?.digest ?? "";
  return {
    version: release.tag_name ?? "",
    url: assets.get(names.asset)?.browser_download_url ?? "",
    sha256: digest.startsWith("sha256:") ? digest.slice("sha256:".length) : "",
    ymlUrl: assets.get(names.yml)?.browser_download_url ?? "",
  };
}

const GET_IT_YOURSELF =
  "Download Orca from https://orca.dev and run: orca-box install-orca --from FILE";

/**
 * Put the Orca app file for this machine at `dest`.
 *
 * `from` is a file the user downloaded themselves; when it is empty the
 * latest release's file is downloaded and verified. `ymls` are the
 * checksum files the release may carry, most likely first. When
 * `installed` already is the release's file, nothing is downloaded and
 * `fetched` is false.
 */
export async function fetchOrca(options: {
  from: string;
  dest: string;
  asset: string;
  ymls: string[];
  installed?: string;
}): Promise<{ version: string; fetched: boolean }> {
  const { from, dest, asset, ymls, installed } = options;
  if (from) {
    if (!existsSync(from)) die(`no such file: ${from}`);
    say(`Installing ${from}`);
    copyFileSync(from, dest);
    return { version: "", fetched: true };
  }

  say("Looking up the latest Orca release");
  const api = process.env.ORCA_BOX_GITHUB_API ?? "https://api.github.com";
  let release: Parameters<typeof releaseInfo>[0] = {};
  try {
    release = JSON.parse(await fetchText(`${api}/repos/stablyai/orca/releases/latest`));
  } catch {
    die(`couldn't reach GitHub's API. ${GET_IT_YOURSELF}`);
  }
  const names = new Set((release.assets ?? []).map((a) => a.name));
  const yml = ymls.find((name) => names.has(name)) ?? ymls[0] ?? "";
  const info = releaseInfo(release, { asset, yml });
  if (!info.url) die(`release ${info.version || "latest"} has no ${asset}. ${GET_IT_YOURSELF}`);

  // Already have exactly this build? (Orca's updater may have got there first.)
  if (installed && info.sha256 && existsSync(installed) && sha256File(installed) === info.sha256) {
    say(`Orca ${info.version} is already installed at ${installed}`);
    return { version: info.version, fetched: false };
  }

  say(`Downloading Orca ${info.version} (${asset})`);
  try {
    await fetchToFile(info.url, dest);
  } catch (err) {
    die(`couldn't download Orca: ${(err as Error).message}`);
  }

  if (info.sha256) {
    if (sha256File(dest) !== info.sha256) {
      die("SHA-256 of the download doesn't match GitHub's digest; not installing");
    }
    say("Verified SHA-256 against GitHub's digest");
  } else {
    const text = info.ymlUrl ? await fetchText(info.ymlUrl).catch(() => "") : "";
    if (text) {
      const want = sha512FromYml(text, asset);
      if (!want) die(`no sha512 for this file in ${yml}; not installing`);
      if (sha512FileBase64(dest) !== want) {
        die(`the download doesn't match the SHA-512 in ${yml}; not installing`);
      }
      say(`Verified SHA-512 against ${yml}`);
    } else {
      allowUnverified(asset);
    }
  }
  return { version: info.version, fetched: true };
}
