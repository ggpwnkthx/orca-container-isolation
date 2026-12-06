/**
 * The skills: one folder of the user's, shared with every box.
 *
 * Each harness looks for skills in a folder of its own under the home
 * folder -- Claude Code in ~/.claude/skills, Codex in ~/.codex/skills, pi
 * in ~/.pi/agent/skills, and the shared ~/.agents/skills. The box is
 * given the one folder, ~/.agents/skills, mounted once at ~/.agents/skills,
 * and the other three places are links in the box's home to that mount.
 *
 * One mount, not four. A harness that reads two of those places -- pi
 * reads both ~/.pi/agent/skills and ~/.agents/skills -- finds every skill
 * twice when the same folder is mounted at both, and says so: "name
 * collision", one warning per skill, and half of them skipped. Links are
 * not: an agent resolves a path through a link to the file it names, so
 * both places are one file, and the skill is found once.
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
import { type HomeLink, mountOpt } from "./engine.ts";
import { warn } from "./output.ts";

/** The one folder the skills live in, on the host. */
export const SKILLS_DIR = join(homedir(), ".agents", "skills");

/** Where each harness looks for skills, under the box's home folder. */
export const SKILL_DIRS = [".agents/skills", ".claude/skills", ".codex/skills", ".pi/agent/skills"];

/** Where the box mounts the host's folder: the shared place, the first of those. */
export const SKILLS_MOUNT_DIR = ".agents/skills";

/**
 * The other places, as links to the mount.
 *
 * Relative, so they hold wherever the home folder is mounted, and so they
 * keep holding if the home folder is looked at without the skills in it.
 */
export const SKILL_LINKS: HomeLink[] = [
  { dir: ".claude/skills", target: "../.agents/skills" },
  { dir: ".codex/skills", target: "../.agents/skills" },
  { dir: ".pi/agent/skills", target: "../../.agents/skills" },
];

/** Does a box get the host's skills at all? */
export function skillsShared(): boolean {
  return setting("ORCA_BOX_SKILLS") !== "0";
}

/** May a box change the host's skills? */
export function skillsWritable(): boolean {
  return setting("ORCA_BOX_SKILLS") !== "ro";
}

/** The folder to make in the home volume for the mount to land on. */
export function skillHomeDirs(): string[] {
  return skillsShared() ? [SKILLS_MOUNT_DIR] : [];
}

/** The links to make in the home volume, so every harness sees the mount. */
export function skillHomeLinks(): HomeLink[] {
  return skillsShared() ? SKILL_LINKS : [];
}

/**
 * The engine's arguments that give a box the host's skills.
 *
 * One mount, at ~/.agents/skills; the places the other harnesses read are
 * links to it (SKILL_LINKS, made by prepareHome). Nothing when the skills
 * are turned off, or when the folder cannot be made -- a mount whose source
 * is missing would have the engine make it, as root, on the host.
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
  return ["-v", `${SKILLS_DIR}:/home/node/${SKILLS_MOUNT_DIR}${opt}`];
}
