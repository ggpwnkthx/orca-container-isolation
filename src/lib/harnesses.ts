import { readFileSync } from "node:fs";
import { join } from "node:path";
import catalog from "../assets/harnesses.json";
import { CONFIG_FILE_DIR } from "./config.ts";
import { die } from "./output.ts";

// The matching build stages in HarnessContainerfile. All launch metadata
// comes from the same Orca catalog, including for these recipes.
export const BUILTIN_RECIPES = ["claude", "codex", "pi"] as const;
export type Recipe = (typeof BUILTIN_RECIPES)[number];

type Definition = (typeof catalog.harnesses)[number];
export const catalogTag = catalog.tag;
export const catalogCommit = catalog.commit;

function configuredImage(id: string): string | undefined {
  const path = join(CONFIG_FILE_DIR, "harnesses.d", `${id}.json`);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    die(`could not read ${path}: ${(err as Error).message}`);
  }
  let image: unknown;
  try {
    image = JSON.parse(text)?.image;
  } catch (err) {
    die(`invalid JSON in ${path}: ${(err as Error).message}`);
  }
  // The reference is one engine argument. The engine validates its syntax.
  if (typeof image !== "string" || !image || image.startsWith("-") || /[\s\x00-\x1f\x7f]/u.test(image)) {
    die(`${path} needs an "image" field containing a container image reference`);
  }
  return image;
}

function withImage(entry: Definition) {
  const image = configuredImage(entry.id);
  const recipe = image ? undefined : BUILTIN_RECIPES.find(id => id === entry.id);
  return { ...entry, image, recipe };
}

export function listHarnesses() {
  return catalog.harnesses.map(withImage);
}

/** Match the Orca ID. Detection aliases can also be general-purpose tools like acli. */
export function findHarness(command: string | undefined) {
  const entry = catalog.harnesses.find(harness => harness.id === command);
  return entry && withImage(entry);
}
