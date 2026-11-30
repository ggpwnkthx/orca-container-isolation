/**
 * Which command is this?
 *
 * The program is one command with subcommands. How it is called says
 * which one runs, and the rules are worth pinning down.
 */

import { describe, expect, test } from "bun:test";

import { resolveCommand } from "../src/lib/command.ts";

describe("the command", () => {
  test("a subcommand is that command", () => {
    expect(resolveCommand(["archive", "--all"], true)).toEqual({
      name: "archive",
      args: ["--all"],
    });
    expect(resolveCommand(["login"], true)).toEqual({ name: "login", args: [] });
  });

  test("the older command names are still understood", () => {
    // An Archive Script set up by an older version names the command.
    expect(resolveCommand(["orca-box-archive", "--all"], true)).toEqual({
      name: "archive",
      args: ["--all"],
    });
  });

  test("anything else is the name of an agent", () => {
    expect(resolveCommand(["claude", "--resume"], true)).toEqual({
      name: "run",
      args: ["claude", "--resume"],
    });
  });

  test("options without a command are the setup's", () => {
    // How a downloaded copy is set up, and how an older updater runs the
    // new version's setup.
    const args = ["--brief", "--no-launch", "--keep-boxes", "--no-build"];
    expect(resolveCommand(args, false)).toEqual({ name: "setup", args });
    expect(resolveCommand(args, true)).toEqual({ name: "setup", args });
  });

  test("no arguments set up a copy that isn't installed yet", () => {
    expect(resolveCommand([], false)).toEqual({ name: "setup", args: [] });
  });

  test("no arguments, once installed, ask for help", () => {
    expect(resolveCommand([], true)).toEqual({ name: "help", args: [] });
    expect(resolveCommand(["--help"], true)).toEqual({ name: "help", args: [] });
  });
});
