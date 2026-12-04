/**
 * Which command is this?
 *
 * The program is one command, orca-box, with subcommands: `orca-box
 * archive`, `orca-box login` and so on. Anything else is the name of an
 * agent to run in the box.
 */

/** Older installs created an orca-box-<command> launcher for each of these. */
export const LEGACY_COMMANDS = [
  "setup",
  "update",
  "archive",
  "login",
  "configure-orca",
  "install-orca",
] as const;

const COMMANDS = [...LEGACY_COMMANDS, "harnesses"] as const;

export type CommandName = (typeof COMMANDS)[number] | "run" | "help";

export interface Command {
  name: CommandName;
  /** Its arguments, without the subcommand itself. */
  args: string[];
}

/**
 * Work out which command to run.
 *
 * A subcommand names itself; the older names (orca-box-archive, ...) are
 * still understood, so an Archive Script set up by an older version keeps
 * working. Options with no subcommand are the setup's: that is how a
 * freshly downloaded copy, and an older version's updater, run it. With
 * no arguments at all, a copy that isn't installed yet sets itself up and
 * an installed one says how to use it.
 */
export function resolveCommand(args: string[], installed: boolean): Command {
  const first = (args[0] ?? "").replace(/^orca-box-/, "");
  if ((COMMANDS as readonly string[]).includes(first)) {
    return { name: first as CommandName, args: args.slice(1) };
  }
  if (first === "-h" || first === "--help") return { name: "help", args: [] };
  if (first && !first.startsWith("-")) return { name: "run", args };
  if (first || !installed) return { name: "setup", args };
  return { name: "help", args: [] };
}
