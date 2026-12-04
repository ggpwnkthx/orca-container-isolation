// Run at release time. The installed program only reads the bundled JSON.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const tag = process.argv[2];
if (!tag || !/^v\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(tag) || process.argv.length !== 3) {
  throw new Error("Usage: bun run sync:harnesses <orca-release-tag>");
}

interface OrcaConfig {
  detectCmd: string;
  detectRequiredCommands?: string[];
}

// The renderer entries also import icons and translations. Only their literal
// homepage URLs belong in our catalog, so read those fields without loading the UI.
function homepages(dir: string): Map<string, string> {
  const urls = new Map<string, string>();
  for (const file of readdirSync(dir).filter(name => /^agent-catalog-entries.*\.ts$/.test(name))) {
    const source = ts.createSourceFile(file, readFileSync(join(dir, file), "utf8"), ts.ScriptTarget.Latest);
    function visit(node: ts.Node): void {
      if (ts.isObjectLiteralExpression(node)) {
        const fields = new Map<string, string>();
        for (const prop of node.properties) {
          if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && ts.isStringLiteral(prop.initializer)) {
            fields.set(prop.name.text, prop.initializer.text);
          }
        }
        const id = fields.get("id");
        const url = fields.get("homepageUrl");
        if (id && url) urls.set(id, url);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return urls;
}

const checkout = mkdtempSync(join(tmpdir(), "orca-catalog-"));
const output = join(import.meta.dir, "..", "src", "assets", "harnesses.json");
const temporary = `${output}.${process.pid}.tmp`;
try {
  const shared = "src/shared/agent-launch/catalog";
  const renderer = "src/renderer/src/lib/agent-catalog";
  execFileSync("git", ["-c", "advice.detachedHead=false", "clone", "--quiet", "--depth=1", "--filter=blob:none", "--sparse",
    "--branch", tag, "https://github.com/stablyai/orca.git", checkout]);
  execFileSync("git", ["-C", checkout, "sparse-checkout", "set", shared, renderer, "src/shared/cli", "src/shared/app-lifecycle"]);
  const commit = execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const moduleUrl = (file: string) => pathToFileURL(join(checkout, shared, file)).href;
  const { TUI_AGENT_CONFIG, getTuiAgentDetectCommands, getTuiAgentLaunchCommand } =
    await import(moduleUrl("tui-agent-config.ts"));
  const { TUI_AGENT_DISPLAY_NAMES } = await import(moduleUrl("tui-agent-display-names.ts"));
  const urls = homepages(join(checkout, renderer));
  const ids = Object.keys(TUI_AGENT_CONFIG).sort();
  if (!ids.length) throw new Error("Orca's terminal harness catalog is empty");
  const harnesses = ids.map(id => {
    const config: OrcaConfig = TUI_AGENT_CONFIG[id];
    const launch: string = getTuiAgentLaunchCommand(config, "linux");
    const name: string = TUI_AGENT_DISPLAY_NAMES[id];
    const homepage = urls.get(id);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || !name || !homepage) {
      throw new Error(`Incomplete upstream harness entry: ${id}`);
    }
    // Boxes pass argv directly. Catch new shell syntax during sync so it
    // cannot silently change the meaning of a command at launch time.
    if (!/^[\w./+-]+(?: [\w./+-]+)*$/.test(launch)) {
      throw new Error(`Review the Linux launch command for ${id}: ${launch}`);
    }
    const detect: string[] = getTuiAgentDetectCommands(config);
    return { id, name, launch: launch.split(" "), detect, requires: config.detectRequiredCommands ?? [], homepage };
  });
  writeFileSync(temporary, JSON.stringify({ tag, commit, harnesses }, null, 2) + "\n");
  renameSync(temporary, output);
  console.log(`Bundled ${harnesses.length} harnesses from Orca ${tag} (${commit}).`);
} finally {
  rmSync(temporary, { force: true });
  rmSync(checkout, { recursive: true, force: true });
}
