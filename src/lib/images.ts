/**
 * The images the boxes run in.
 *
 * There is one base image: the tools every agent has in common -- Node,
 * Bun, Git, the browser, and so on. And there is one image per harness
 * on top of it: the base, plus that one agent, and nothing else. So a
 * box running Codex has no Claude Code in it, and the image is a good
 * deal smaller than one with all three in it.
 *
 * The harness images are built when they are first needed, and again
 * when the base image changes: each one says which base it was made
 * from (the label orca.base), and a base with a new id means the
 * harness image is out of date.
 *
 * Everything else -- the containers, the engine -- is in engine.ts.
 */

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bubblewrapWrapper, boxBrowserHelper, containerfile, chromiumWrapper, dropCapsSource, harnessContainerfile } from "../assets/assets.ts";
import { setting } from "./config.ts";
import { buildImage, engineBinary, runCapturedQuiet } from "./engine.ts";
import { die, say, warn } from "./output.ts";
import { findHarness, type Recipe } from "./harnesses.ts";
import { VERSION } from "./version.ts";

/**
 * The image of a harness: the base image's name, with the harness's tag.
 *
 * "localhost/orca-agents:latest" becomes "localhost/orca-agents:latest-claude",
 * and an image without a tag becomes "localhost/orca-agents:claude".
 */
export function harnessImage(harness: Recipe): string {
  const base = setting("ORCA_BOX_IMAGE");
  const tagged = base.lastIndexOf(":") > base.lastIndexOf("/");
  return `${base}${tagged ? "-" : ":"}${harness}`;
}

/** The base image's name. */
export function baseImage(): string {
  return setting("ORCA_BOX_IMAGE");
}

/** A label of an image, quietly: "" when the image or the label isn't there. */
function label(image: string, name: string): string {
  return runCapturedQuiet(engineBinary(), [
    "image",
    "inspect",
    "-f",
    `{{index .Config.Labels "${name}"}}`,
    image,
  ]).trim();
}

/**
 * Whether the image says it has Podman in it, as "1" or "0".
 *
 * An image that says nothing about it has no Podman in it: the label is
 * only on the images that were built with it.
 */
function nestedLabel(image: string): "1" | "0" {
  return label(image, "orca.nested") === "1" ? "1" : "0";
}

/** The id of an image, or "" when the engine has no such image. */
function id(image: string): string {
  return runCapturedQuiet(engineBinary(), ["image", "inspect", "-f", "{{.Id}}", image]).trim();
}

/** What the base image is. */
type BaseState = "base" | "old" | "custom" | "missing";

function baseState(image: string): BaseState {
  if (label(image, "orca.role") === "base") return "base";
  // An image orca-box built before the harnesses were split has the
  // version label, but not the role label.
  if (label(image, "orca.version")) return "old";
  // An image the user made themselves is theirs: it is left alone.
  return id(image) ? "custom" : "missing";
}

/**
 * The files the base image is built from, by the name the Containerfile
 * copies them under.
 *
 * Everything the Containerfile's COPY lines name has to be here: the
 * build context is a folder of its own, made for the build, so a file
 * that is not written into it is a file the build cannot find. The tests
 * check that against the Containerfile itself, so a new COPY without a
 * file here fails before a release rather than on a user's machine.
 */
export function baseContextFiles(): { name: string; text: string }[] {
  return [
    { name: "Containerfile", text: containerfile() },
    // The Containerfile copies these into the image.
    { name: "chromium.sh", text: chromiumWrapper() },
    { name: "bwrap.sh", text: bubblewrapWrapper() },
    { name: "drop-caps.c", text: dropCapsSource() },
    { name: "box-browser.cjs", text: boxBrowserHelper() },
  ];
}

/**
 * A folder with the image recipes in it, to build from.
 *
 * The recipes are embedded in the program, so the build needs nothing
 * from the disk but a folder of its own.
 */
function imageContext(recipe: "base" | "harness"): string {
  const dir = mkdtempSync(join(tmpdir(), "orca-image-"));
  if (recipe === "base") {
    for (const file of baseContextFiles()) writeFileSync(join(dir, file.name), file.text);
  } else {
    writeFileSync(join(dir, "HarnessContainerfile"), harnessContainerfile());
  }
  return dir;
}

/** Build the base image. False when the build failed. */
export function buildBaseImage(update = false): boolean {
  const dir = imageContext("base");
  try {
    return buildImage(dir, update);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Build the image of a harness: the base image, plus that one agent.
 *
 * False when the build failed.
 */
export function buildHarnessImage(harness: Recipe, base: string): boolean {
  const baseId = id(base);
  if (!baseId) {
    warn(`the base image ${base} is not there, so the ${harness} image cannot be built`);
    return false;
  }
  const dir = imageContext("harness");
  try {
    const args = [
      "build",
      // The stage of this agent in the Containerfile.
      "--target",
      harness,
      "--build-arg",
      `BASE_IMAGE=${base}`,
      "--label",
      `orca.harness=${harness}`,
      // Which base this image was made from: when the base is built
      // again, its id changes, and this image is out of date.
      "--label",
      `orca.base=${baseId}`,
      // The labels of a base image are not inherited by the image built
      // on top of it, so the one that says whether the image has Podman
      // in it is passed on. Without it a box would give up the rights
      // nested containers need, for an image that has them.
      "--label",
      `orca.nested=${nestedLabel(base)}`,
      "--label",
      `orca.version=${VERSION}`,
      "-t",
      harnessImage(harness),
      "-f",
      join(dir, "HarnessContainerfile"),
      dir,
    ];
    const proc = Bun.spawnSync([engineBinary(), ...args], {
      stdout: "inherit",
      stderr: "inherit",
      stdin: "inherit",
    });
    if (proc.exitCode !== 0) {
      warn(`the ${harness} image could not be built; see the errors above`);
      return false;
    }
    return true;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The base image, built when it isn't there.
 *
 * An image orca-box built before the harnesses were split (all three
 * agents in one image) is built again, so the agents can be had one at a
 * time. An image the user made themselves is left alone: it is theirs,
 * and the harness images are built on top of it.
 */
export function ensureBaseImage(): string {
  const base = baseImage();
  const state = baseState(base);
  if (state === "base" || state === "custom") return base;
  if (state === "old") {
    say("The agent image was made before the agents were split; building it again");
  }
  if (!buildBaseImage(false)) die("could not build the shared base image");
  return base;
}

/**
 * The image of a harness, built when it isn't there or is out of date.
 *
 * The harness image says which base it was made from (the label
 * orca.base). A base that has been built again has a new id, and the
 * harness image is built again on top of it.
 */
export function ensureHarnessImage(harness: Recipe, base: string): string {
  const image = harnessImage(harness);
  const baseId = id(base);
  // The harness image has to say the same about nested containers as the
  // base does: an image made before the label was passed on says
  // nothing, and is built again.
  if (baseId && label(image, "orca.base") === baseId && label(image, "orca.nested") === nestedLabel(base)) {
    return image;
  }
  say(`Building the ${harness} image (the first time takes a minute)`);
  if (!buildHarnessImage(harness, base)) die(`could not build the ${harness} image`);
  return image;
}

/** Resolve both the image and its command before choosing a workspace box. */
export function resolveLaunch(args: string[]) {
  const harness = findHarness(args[0]);
  if (harness?.image) {
    const image = harness.image;
    if (!id(image)) {
      const proc = Bun.spawnSync([engineBinary(), "pull", image], { stdout: 2, stderr: "inherit" });
      if (proc.exitCode !== 0) die(`could not pull the ${harness.id} image ${image}`);
    }
    // Changing the configured reference must not exec into a box for the old image.
    const suffix = createHash("sha256").update(image).digest("hex").slice(0, 12);
    return { image, box: `${harness.id}-${suffix}`, argv: [...harness.launch, ...args.slice(1)] };
  }
  const base = ensureBaseImage();
  if (harness?.recipe) {
    return { image: ensureHarnessImage(harness.recipe, base), box: harness.id, argv: [...harness.launch, ...args.slice(1)] };
  }
  // Includes tools the user installed in a custom base image or the shared home.
  return { image: base, box: "base", argv: args };
}
