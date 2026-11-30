// What passes between `paseo-ensemble` and the plugin: one JSON line each way over the plugin's local socket.
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

/** A command from `paseo-ensemble`. */
export interface ShimRequest {
  command: string;
  /** `{ args: [...] }`: the command line after the command. */
  input: unknown;
  cwd?: string;
}

export interface ShimResponse {
  text: string;
  isError: boolean;
  /** The same answer as JSON, for `--json`. */
  data?: unknown;
}

/** The Paseo home a daemon runs with: $PASEO_HOME, else ~/.paseo. */
export function paseoHome(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  return env.PASEO_HOME?.trim() || join(home, ".paseo");
}

/** Where the plugin of the daemon at `paseoHomeDir` listens; short, since socket paths are capped near 104 bytes. */
export function clientSocketPath(paseoHomeDir: string, home = homedir()): string {
  return join(home, ".paseo-ensemble", `${createHash("sha256").update(paseoHomeDir).digest("hex").slice(0, 12)}.sock`);
}
