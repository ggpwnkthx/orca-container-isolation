/**
 * The skills: one folder of the user's, shared with every box.
 *
 * Each harness looks for skills in a folder of its own under the home
 * folder -- Claude Code in ~/.claude/skills, Codex in ~/.codex/skills, pi
 * in ~/.pi/agent/skills, and the shared ~/.agents/skills. Instead of
 * mounting four host folders and linking their contents into the box, the
 * box is given the one folder, ~/.agents/skills, at all four paths.
 *
 * A bind mount is live, so a skill installed while a box runs shows up in
 * it without a restart, and a skill an agent installs inside a box lands in
 * the user's home folder rather than in the box's volume. Nothing has to be
 * linked or swept.
 *
 * Read-write by default: installing a skill from inside a box is the point,
 * and the agents in a box are the user's own. ORCA_BOX_SKILLS=ro keeps the
 * box from changing the folder, and ORCA_BOX_SKILLS=0 shares nothing, so a
 * box has only the skills its own home volume holds.
 */

import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setting } from "./config.ts";
import { mountOpt } from "./engine.ts";
import { warn } from "./output.ts";

/** The one folder the skills live in, on the host. */
export const SKILLS_DIR = join(homedir(), ".agents", "skills");

/** Where each harness looks for skills, under the box's home folder. */
export const SKILL_DIRS = [".agents/skills", ".claude/skills", ".codex/skills", ".pi/agent/skills"];

/** Does a box get the host's skills at all? */
export function skillsShared(): boolean {
  return setting("ORCA_BOX_SKILLS") !== "0";
}

/** May a box change the host's skills? */
export function skillsWritable(): boolean {
  return setting("ORCA_BOX_SKILLS") !== "ro";
}

/**
 * The engine's arguments that give a box the host's skills.
 *
 * The same folder at every path a harness reads, so there is one set of
 * skills in a box whatever agent runs in it. Nothing when the skills are
 * turned off, or when the folder cannot be made -- a mount whose source is
 * missing would have the engine make it, as root, on the host.
 */
export function skillMounts(): string[] {
  if (!skillsShared()) return [];
  try {
    mkdirSync(SKILLS_DIR, { recursive: true });
  } catch {
    warn(`${SKILLS_DIR} could not be made, so this box gets no skills from the host.`);
    return [];
  }
  const opt = mountOpt(skillsWritable() ? "rw" : "ro");
  return SKILL_DIRS.flatMap((dir) => ["-v", `${SKILLS_DIR}:/home/node/${dir}${opt}`]);
}
