/**
 * The assets the box needs: the agent image's Containerfile, the harness
 * images', and the wrappers the browser and bubblewrap are started through.
 *
 * All of them are embedded at build time, so the shipped binary is
 * self-contained: there is nothing else to install.
 */

import containerfileText from "../../container/Containerfile" with { type: "text" };
import harnessText from "../../container/HarnessContainerfile" with { type: "text" };
import chromiumText from "../../container/chromium.sh" with { type: "text" };
import boxBrowserText from "../../container/box-browser.cjs" with { type: "text" };
import bwrapText from "../../container/bwrap.sh" with { type: "text" };
import dropCapsText from "../../container/drop-caps.c" with { type: "text" };

/** The Containerfile the base agent image is built from. */
export function containerfile(): string {
  return containerfileText;
}

/**
 * The Containerfile the harness images are built from.
 *
 * It has one stage per agent: the base image, plus that one agent.
 */
export function harnessContainerfile(): string {
  return harnessText;
}

/**
 * The wrapper the browser in the image is started through.
 *
 * It is a separate file in the build context, because the Containerfile
 * copies it into the image.
 */
export function chromiumWrapper(): string {
  return chromiumText;
}

/**
 * The helper that opens the browser in the box signed in.
 *
 * A separate file in the build context, because the Containerfile copies
 * it into the image.
 */
export function boxBrowserHelper(): string {
  return boxBrowserText;
}

/**
 * The wrapper bubblewrap is started through.
 *
 * It is a separate file in the build context, because the Containerfile
 * copies it into the image.
 */
export function bubblewrapWrapper(): string {
  return bwrapText;
}

/**
 * The source of the helper that drops the capabilities.
 *
 * The Containerfile compiles it into the image: the box's user holds a
 * few capabilities, and bubblewrap refuses to start with them.
 */
export function dropCapsSource(): string {
  return dropCapsText;
}
