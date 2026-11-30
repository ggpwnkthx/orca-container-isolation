/**
 * The folder of the commands on the PATH.
 *
 * On Windows the commands are only found by name if their folder is on
 * the PATH, so setup adds it to the user's own PATH (nothing needs
 * administrator rights) and the uninstaller takes it out again.
 */

import { isWindows } from "./platform.ts";
import { findCommand } from "./which.ts";

/** A PATH entry as it is compared: no quotes, no trailing slash, and on Windows any case. */
function normal(entry: string, windows: boolean): string {
  const bare = entry.trim().replace(/^"(.*)"$/, "$1").replace(/[\\/]+$/, "");
  return windows ? bare.toLowerCase() : bare;
}

/**
 * Is the folder on this PATH?
 *
 * Windows separates the entries with ";" (every entry has a ":" after its
 * drive letter) and does not care about case or a trailing backslash.
 */
export function onPath(dir: string, path: string, windows = isWindows()): boolean {
  const want = normal(dir, windows);
  return path
    .split(windows ? ";" : ":")
    .some((entry) => entry.trim() !== "" && normal(entry, windows) === want);
}

/** The PATH of this process. Windows spells it Path. */
export function processPath(): string {
  return process.env.PATH ?? process.env.Path ?? "";
}

/**
 * The PowerShell script that adds the folder to the user's PATH, or
 * removes it. It prints what it did: added, present, removed or absent.
 *
 * The folder comes in the environment (ORCA_BOX_PATH_DIR), not in the
 * script, so no character in it (a ' in a user name) can break the script.
 *
 * The PATH is read from the registry as it is stored. The obvious
 * [Environment]::GetEnvironmentVariable('Path','User') expands entries
 * such as %USERPROFILE%\AppData\Local\Microsoft\WindowsApps, and writing
 * that back would store them expanded, for good. The value keeps its kind
 * (usually REG_EXPAND_SZ); a user without a PATH of their own gets one.
 *
 * Writing the registry does not tell running programs (Explorer, and so
 * new terminals) that the environment changed. Setting a variable through
 * .NET does: so a throwaway one is set and removed afterwards, which
 * avoids compiling the Windows call for it.
 */
export function userPathScript(action: "add" | "remove"): string {
  return `$ErrorActionPreference = 'Stop'
$d = $env:ORCA_BOX_PATH_DIR.TrimEnd('\\')
$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
$has = $k.GetValueNames() -contains 'Path'
$p = if ($has) { [string]$k.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) } else { '' }
$kind = if ($has) { $k.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
function Same($e) { [Environment]::ExpandEnvironmentVariables($e.Trim().Trim('"')).TrimEnd('\\') -eq $d }
$parts = @($p.Split(';') | Where-Object { $_ -ne '' })
$mine = @($parts | Where-Object { Same $_ })
${
  action === "add"
    ? `if ($mine.Count -gt 0) { 'present'; exit 0 }
$new = if ($p.Trim(';')) { $p.TrimEnd(';') + ';' + $d } else { $d }
$k.SetValue('Path', $new, $kind)
$said = 'added'`
    : `if ($mine.Count -eq 0) { 'absent'; exit 0 }
$new = @($parts | Where-Object { -not (Same $_) }) -join ';'
if ($new) { $k.SetValue('Path', $new, $kind) } else { $k.DeleteValue('Path') }
$said = 'removed'`
}
$k.Close()
[Environment]::SetEnvironmentVariable('ORCA_BOX_PATH_REFRESH', '1', 'User')
[Environment]::SetEnvironmentVariable('ORCA_BOX_PATH_REFRESH', $null, 'User')
$said
`;
}

/**
 * Add the folder to the user's PATH on Windows, or remove it.
 *
 * Returns what the script did, or "failed" when PowerShell is missing or
 * the script went wrong.
 */
export function changeUserPath(
  action: "add" | "remove",
  dir: string,
): "added" | "present" | "removed" | "absent" | "failed" {
  const powershell = findCommand("powershell");
  if (!powershell) return "failed";
  // -EncodedCommand takes the script as UTF-16 in base64, so it reaches
  // PowerShell exactly as written, whatever the quoting on the way.
  const encoded = Buffer.from(userPathScript(action), "utf16le").toString("base64");
  try {
    const proc = Bun.spawnSync(
      [powershell, "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
      {
        stdout: "pipe",
        stderr: "ignore",
        stdin: "ignore",
        env: { ...process.env, ORCA_BOX_PATH_DIR: dir },
      },
    );
    if (proc.exitCode !== 0) return "failed";
    // Only the last line: PowerShell may print other things first.
    const said = new TextDecoder().decode(proc.stdout).trim().split(/\r?\n/).pop()?.trim();
    return said === "added" || said === "present" || said === "removed" || said === "absent"
      ? said
      : "failed";
  } catch {
    return "failed";
  }
}
