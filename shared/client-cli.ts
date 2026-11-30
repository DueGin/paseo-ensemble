// `paseo-ensemble`, the command other agents and people run: a dependency-free Node script the plugin installs as
// ~/.paseo-ensemble/paseo-ensemble.mjs (with a launcher in ~/.local/bin). It finds the plugin's socket from the Paseo
// home (--home, $PASEO_HOME, ~/.paseo) exactly as server/client-wire.ts computes it, sends one command and prints the
// answer. Keep it plain JavaScript without backticks, since it is embedded in this string.
export const CLI_SOURCE = String.raw`#!/usr/bin/env node
// paseo-ensemble: run tasks with an Ensemble agent team in Paseo, from any shell. Installed by the Ensemble plugin.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
let json = false;
let home = "";
let socketPath = process.env.PASEO_ENSEMBLE_SOCKET || "";
const args = [];
for (let index = 0; index < argv.length; index += 1) {
  const item = argv[index];
  if (item === "--json") json = true;
  else if (item === "--home" && index + 1 < argv.length) home = argv[++index];
  else if (item.startsWith("--home=")) home = item.slice(7);
  else if (item === "--socket" && index + 1 < argv.length) socketPath = argv[++index];
  else args.push(item);
}
const command = args.shift() || "help";
const paseoHome = home || (process.env.PASEO_HOME || "").trim() || join(homedir(), ".paseo");
if (!socketPath) socketPath = join(homedir(), ".paseo-ensemble", createHash("sha256").update(paseoHome).digest("hex").slice(0, 12) + ".sock");

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve("");
    let text = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (text += chunk));
    process.stdin.on("end", () => resolve(text));
    process.stdin.on("error", () => resolve(text));
  });
}

function say(stream, value) {
  stream.write(value.endsWith("\n") ? value : value + "\n");
}

function fail(code, message) {
  say(process.stderr, json ? JSON.stringify({ ok: false, error: message }) : "paseo-ensemble: " + message);
  process.exit(code);
}

const dash = args.indexOf("-");
if (dash >= 0) args.splice(dash, 1, (await readStdin()).trim());
const valueOf = (flag) => {
  const at = args.indexOf(flag);
  return at >= 0 ? Number(args[at + 1]) : NaN;
};
const asked = Number.isFinite(valueOf("--timeout")) ? valueOf("--timeout") : valueOf("--wait");
const timeoutMs = ((Number.isFinite(asked) && asked > 0 ? asked : 540) + 120) * 1000;

if (!existsSync(socketPath)) fail(2, "the Ensemble plugin is not running in Paseo for " + paseoHome + " (start Paseo, enable the plugin, or pass --home).");
const socket = connect(socketPath);
let buffer = "";
let connected = false;
let settled = false;
socket.setEncoding("utf8");
socket.setTimeout(timeoutMs, () => {
  settled = true;
  socket.destroy();
  fail(3, "the plugin stopped answering during \"" + command + "\". Check with paseo-ensemble sessions before trying again.");
});
socket.on("connect", () => {
  connected = true;
  socket.write(JSON.stringify({ command, input: { args }, cwd: process.cwd() }) + "\n");
});
socket.on("data", (chunk) => {
  buffer += chunk;
  const end = buffer.indexOf("\n");
  if (end < 0 || settled) return;
  settled = true;
  socket.destroy();
  let answer;
  try {
    answer = JSON.parse(buffer.slice(0, end));
  } catch {
    fail(1, "the plugin sent an answer that is not JSON.");
  }
  if (json) say(process.stdout, JSON.stringify({ ok: !answer.isError, ...(answer.data && typeof answer.data === "object" ? answer.data : { text: answer.text }) }, null, 2));
  else say(answer.isError ? process.stderr : process.stdout, String(answer.text));
  process.exit(answer.isError ? 1 : 0);
});
socket.on("error", () => {
  if (settled) return;
  settled = true;
  fail(connected ? 3 : 2, connected ? "the plugin closed the connection during \"" + command + "\"." : "the Ensemble plugin is not running in Paseo for " + paseoHome + " (start Paseo, enable the plugin, or pass --home).");
});
socket.on("close", () => {
  if (settled) return;
  settled = true;
  fail(connected ? 3 : 2, "the plugin closed the connection before answering.");
});
`;

/** The launcher in ~/.local/bin: Node from the PATH, else the Node Paseo runs the plugin with. */
export function launcherScript(cli: string, fallbackNode: string): string {
  const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
  return [
    "#!/bin/sh",
    "# Installed by the Ensemble plugin for Paseo. See `paseo-ensemble help`.",
    `cli=${quote(cli)}`,
    `fallback=${quote(fallbackNode)}`,
    'if command -v node >/dev/null 2>&1; then exec node "$cli" "$@"; fi',
    'if [ -x "$fallback" ]; then ELECTRON_RUN_AS_NODE=1 exec "$fallback" "$cli" "$@"; fi',
    'echo "paseo-ensemble: no Node.js found to run the command." >&2',
    "exit 2",
    "",
  ].join("\n");
}
