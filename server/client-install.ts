// Installs `paseo-ensemble` for this user: the script under ~/.paseo-ensemble and a launcher in ~/.local/bin, which runs
// Node from the PATH, else the Node Paseo runs the plugin with. The script is refreshed whenever the plugin starts, so
// an update reaches a command installed earlier.
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CLI_SOURCE, launcherScript } from "../shared/client-cli";

export const cliScriptPath = (home = homedir()) => join(home, ".paseo-ensemble", "paseo-ensemble.mjs");
export const launcherPath = (home = homedir()) => join(home, ".local", "bin", "paseo-ensemble");

function writeExecutable(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { mode: 0o755 });
  chmodSync(path, 0o755);
}

/** Writes the script and the launcher; returns their paths. */
export function installClientCommand(options: { home?: string; node?: string } = {}): { command: string; script: string; onPath: boolean } {
  const home = options.home ?? homedir();
  const script = cliScriptPath(home);
  const command = launcherPath(home);
  mkdirSync(dirname(script), { recursive: true, mode: 0o700 });
  writeExecutable(script, CLI_SOURCE);
  writeExecutable(command, launcherScript(script, options.node ?? process.execPath));
  const onPath = (process.env.PATH ?? "").split(":").includes(dirname(command));
  return { command, script, onPath };
}

/** Refreshes an installed script to this plugin version's; does nothing when the command was never installed. */
export function refreshClientCommand(home = homedir()): void {
  const script = cliScriptPath(home);
  if (existsSync(script)) writeExecutable(script, CLI_SOURCE);
}
