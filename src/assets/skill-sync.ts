/**
 * The assets the box needs: the agent image's Containerfile, the script
 * that links the host's skills into a running box, and the wrapper the
 * browser is started through.
 *
 * All of them are embedded at build time, so the shipped binary is
 * self-contained: there is nothing else to install.
 */

import containerfileText from "../../container/Containerfile" with { type: "text" };
import harnessText from "../../container/HarnessContainerfile" with { type: "text" };
import skillSyncText from "../../container/skill-sync.sh" with { type: "text" };
import chromiumText from "../../container/chromium.sh" with { type: "text" };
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

/**
 * The script that links the host's skills into the box.
 *
 * It runs inside the box, where the host's skill folders are mounted: it
 * always sees them as they are now, so a skill installed on the host turns
 * up in a box that is already running.
 */
export function skillSyncScript(): string {
  // A bash heredoc's body ends without a trailing newline (the newline
  // before the terminator is the terminator). Match that exactly, so the
  // script the box runs is byte for byte the one the bash version ran.
  const body = skillSyncText.replace(/\n$/, "");
  return body.replace(
    /@SKILL_DIRS@/g,
    [".agents/skills", ".claude/skills", ".codex/skills", ".pi/agent/skills"].join(" "),
  );
}
