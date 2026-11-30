import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleClient, parseArgs, type ClientLead, type ClientOps, type ClientProject } from "../server/client";
import { installClientCommand, refreshClientCommand } from "../server/client-install";
import { serveClient } from "../server/client-socket";
import { clientSocketPath, paseoHome } from "../server/client-wire";
import { CLI_SOURCE } from "../shared/client-cli";
import type { Preset } from "../shared/presets";

const preset = (id: string, name: string, mode = "auto"): Preset => ({ id, name, description: "", mode: mode as Preset["mode"], orchestrator: { provider: "claude", model: "haiku" }, candidates: [{ name: "fast", provider: "codex", model: "gpt-5.5", notes: "" }], updatedAt: "" });

const project: ClientProject = {
  id: "prj_1",
  name: "app",
  root: "/code/app",
  teams: [
    { file: ".agents/teams/web.json", title: "web", mode: "team", orchestrator: { provider: "claude", model: "opus" }, roles: 2, candidates: 0 },
    { file: ".agents/teams/docs.json", title: "docs", mode: "delegation", orchestrator: { provider: "claude", model: "haiku" }, roles: 1, candidates: 0 },
  ],
  errors: [],
};

const lead = (over: Partial<ClientLead> = {}): ClientLead => ({ id: "agent-abc123", title: "Orchestrator", workspace: "web", status: "running", archived: false, permissions: [], ...over });

function harness(options: { projects?: ClientProject[]; leads?: ClientLead[]; statuses?: string[]; brief?: boolean; permissions?: ClientLead["permissions"]; teams?: { working: number; attention: number; uncollected: number }[] } = {}) {
  const calls: { op: string; input: unknown }[] = [];
  const sent: string[] = [];
  let clock = 0;
  let polls = 0;
  let sessions = 0;
  const statuses = options.statuses ?? ["idle"];
  const leads = options.leads ?? [lead()];
  const ops: ClientOps = {
    projects: async () => options.projects ?? [project],
    presets: async () => [preset("p-1", "Fast pair"), preset("p-2", "Fast review", "delegation"), preset("p-3", "web")],
    teamOf: async (_projectId, file) => ({ version: 1, goal: "", mode: "team", orchestrator: { workspace: file.includes("docs") ? "docs" : "web", provider: "claude", model: "opus" }, roles: [], candidates: [] }) as never,
    applyTeam: async (input) => (calls.push({ op: "applyTeam", input }), { ok: true, leadId: "agent-new", workspace: (input.team as { orchestrator: { workspace: string } }).orchestrator.workspace }),
    startPreset: async (input) => (calls.push({ op: "startPreset", input }), { ok: true, leadId: "agent-new", workspace: input.workspaceTitle || "task-1" }),
    leads: async () => leads,
    lead: async (id) => {
      const found = leads.find((entry) => entry.id === id) ?? lead({ id });
      return { ...found, status: statuses[Math.min(polls++, statuses.length - 1)]!, permissions: options.permissions ?? found.permissions };
    },
    session: async () => ({ mode: "team", locked: null, unattended: false, team: options.teams ? options.teams[Math.min(sessions++, options.teams.length - 1)]! : { working: 0, attention: 0, uncollected: 0 }, pendingBrief: options.brief ? { title: "Dark mode", goal: "A toggle", roles: ["ui"], tasks: 2 } : null, run: null }),
    detail: async () => ({ run: { id: "R1", title: "Dark mode", mode: "team", status: "active", round: 1, rounds: 2, reason: "", brief: { goal: "A toggle", acceptance: ["Persists"] }, tasks: [{ id: "T1", title: "Toggle", state: "done", role: "ui", ownerTitle: "ui", result: "Added it" }], members: [{ title: "ui", role: "ui", state: "done", result: "Added it", provider: "claude", model: "sonnet" }], batches: [] } }),
    lastReply: async () => "All done.",
    send: async (_id, text) => {
      sent.push(text);
    },
    setMode: async () => ({ ok: true }),
    archive: async (id) => {
      calls.push({ op: "archive", input: id });
    },
  };
  const deps = { ops, sleep: async (ms: number) => void (clock += ms), now: () => clock };
  const run = (command: string, ...args: string[]) => handleClient({ command, input: { args } }, deps, { realpath: (path) => path, home: "/home/me" });
  return { run, calls, sent };
}

describe("paseo-ensemble's arguments", () => {
  it("takes values only for flags that have them", () => {
    expect(parseArgs({ args: ["~/app", "--preset", "Fast pair", "--unattended", "--wait", "Fix", "it"] })).toEqual({ words: ["~/app", "Fix", "it"], flags: { preset: "Fast pair", unattended: true, wait: true } });
    expect(parseArgs({ args: ["--wait", "90", "x"] }).flags).toEqual({ wait: "90" });
  });
});

describe("starting a session", () => {
  it("applies the named team file of the project, with the request, the mode and members asking first", async () => {
    const { run, calls } = harness();
    const answer = await run("start", "/code/app/src", "--team", "docs", "--mode", "delegation", "Write", "the", "docs");
    expect(answer.text).toContain("Started the team docs in app, workspace docs.");
    expect(calls).toEqual([{ op: "applyTeam", input: { projectId: "prj_1", team: expect.objectContaining({ orchestrator: expect.objectContaining({ workspace: "docs" }) }), request: "Write the docs", mode: "delegation", unattended: false, locale: "en" } }]);
  });

  it("starts a preset in a new workspace, by name, id or a unique start, and only lets members work unasked when told", async () => {
    const { run, calls } = harness();
    await run("start", "/code/app", "--preset", "fast p", "--workspace", "login-fix", "--unattended", "Fix it");
    await run("start", "/code/app", "--preset", "p-2", "--language", "zh", "Review");
    expect(calls).toEqual([
      { op: "startPreset", input: { projectId: "prj_1", presetId: "p-1", workspaceTitle: "login-fix", request: "Fix it", unattended: true, locale: "en" } },
      { op: "startPreset", input: { projectId: "prj_1", presetId: "p-2", workspaceTitle: "", request: "Review", unattended: false, locale: "zh-CN" } },
    ]);
  });

  it("asks which team, and refuses unknown places, teams, presets, both flags and --workspace with a team", async () => {
    const { run, calls } = harness();
    expect((await run("start", "/code/app", "Do it")).text).toContain("app has 2 teams: name one with --team (web, docs), or a preset with --preset.");
    expect((await run("start", "/elsewhere", "Do it")).text).toContain("Paseo has no project at /elsewhere");
    expect((await run("start", "/code/app", "--team", "nope", "Do it")).text).toContain('No team "nope"');
    expect((await run("start", "/code/app", "--preset", "fast", "Do it")).text).toContain('"fast" matches 2 presets');
    expect((await run("start", "/code/app", "--preset", "p-1", "--team", "web", "Do it")).text).toContain("not both");
    expect((await run("start", "/code/app", "--team", "web", "--workspace", "x", "Do it")).text).toContain("--workspace goes with --preset");
    expect((await run("start", "/code/app", "--team", "web", "--mode", "solo", "Do it")).isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it("finds a project from a path under ~", async () => {
    const { run, calls } = harness({ projects: [{ ...project, root: "/home/me/app" }] });
    await run("start", "~/app/src", "--team", "web", "Do it");
    expect(calls.map((call) => call.op)).toEqual(["applyTeam"]);
  });

  it("needs a preset for a project without team files", async () => {
    const { run } = harness({ projects: [{ ...project, teams: [] }] });
    expect((await run("start", "/code/app", "Do it")).text).toContain("app has no team file: give a preset with --preset (Fast pair, Fast review, web)");
  });
});

describe("waiting for the lead", () => {
  it("returns when the lead stopped after working, with its last reply", async () => {
    const { run } = harness({ statuses: ["running", "running", "idle"] });
    const answer = await run("wait", "agent-abc");
    expect((answer.data as { outcome: string }).outcome).toBe("replied");
    expect(answer.text).toContain("All done.");
  });

  it("stops for a brief, and for a permission any agent of the session waits for", async () => {
    const brief = harness({ statuses: ["idle"], brief: true });
    expect(((await brief.run("wait", "agent-abc123")).data as { outcome: string }).outcome).toBe("brief");
    const asking = harness({ permissions: [{ agentId: "agent-m1", title: "writer", text: "Run npm test" }] });
    const answer = await asking.run("wait", "agent-abc123");
    expect((answer.data as { outcome: string }).outcome).toBe("permission");
    expect(answer.text).toContain("waiting for a permission: writer (agent-m1): Run npm test");
  });

  it("keeps waiting while members work after the lead ended its turn, until the lead has their results", async () => {
    // The lead dispatches and goes idle; its members work; then the lead is woken and integrates.
    const { run } = harness({
      statuses: ["running", "idle", "idle", "idle", "running", "idle"],
      teams: [{ working: 2, attention: 0, uncollected: 0 }, { working: 1, attention: 0, uncollected: 1 }, { working: 0, attention: 0, uncollected: 2 }, { working: 0, attention: 0, uncollected: 0 }],
    });
    const answer = await run("wait", "agent-abc123");
    expect((answer.data as { outcome: string }).outcome).toBe("replied");
  });

  it("gives the lead time to collect results before calling a quiet session done", async () => {
    // Uncollected results the lead never picks up: done only after a minute and a half of quiet, not at once.
    const quiet = harness({ statuses: ["running", "idle"], teams: [{ working: 0, attention: 0, uncollected: 1 }] });
    expect(((await quiet.run("wait", "agent-abc123", "--timeout", "60")).data as { outcome: string }).outcome).toBe("timeout");
    expect(((await quiet.run("wait", "agent-abc123", "--timeout", "300")).data as { outcome: string }).outcome).toBe("replied");
  });

  it("gives up after the time asked", async () => {
    const { run } = harness({ statuses: ["running"] });
    expect(((await run("wait", "agent-abc123", "--timeout", "10")).data as { outcome: string }).outcome).toBe("timeout");
  });
});

describe("talking to a session", () => {
  it("sends the person's words, confirms a brief with words of its own, and ends by archiving the lead", async () => {
    const { run, sent, calls } = harness({ brief: true });
    expect((await run("say", "agent-ab", "Keep", "it", "simple")).isError).toBe(false);
    expect((await run("confirm")).text).toContain('Confirmed "Dark mode"');
    expect(sent).toEqual(["Keep it simple", "Confirmed: go ahead with this brief and task plan."]);
    expect((await run("end", "agent-abc123")).text).toContain("its lead is archived");
    expect(calls).toEqual([{ op: "archive", input: "agent-abc123" }]);
  });

  it("lists projects, presets and sessions, reports a run, and explains itself", async () => {
    const { run } = harness();
    expect((await run("projects")).text).toContain("team docs (.agents/teams/docs.json) · delegation · lead claude/haiku · 1 roles");
    expect((await run("presets")).text).toContain("Fast pair (p-1) · auto · lead claude/haiku · candidates fast (codex/gpt-5.5)");
    expect((await run("sessions")).text).toContain("agent-abc123  Orchestrator · running · workspace web");
    expect((await run("report", "agent-abc123")).text).toContain("T1 [done] Toggle — ui: Added it");
    expect((await run("help")).text).toContain("--unattended");
    expect((await run("nope")).isError).toBe(true);
  });
});

describe("the installed command and the socket", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "pe-home-"));
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  it("finds the socket of a Paseo home the way the plugin does", () => {
    expect(paseoHome({ PASEO_HOME: "/x/home" }, "/u")).toBe("/x/home");
    expect(paseoHome({}, "/u")).toBe("/u/.paseo");
    expect(clientSocketPath("/u/.paseo", "/u")).toMatch(/^\/u\/\.paseo-ensemble\/[0-9a-f]{12}\.sock$/);
    expect(clientSocketPath("/a", "/u")).not.toBe(clientSocketPath("/b", "/u"));
    // The script computes the same path (a copy of the formula).
    expect(CLI_SOURCE).toContain('join(homedir(), ".paseo-ensemble", createHash("sha256").update(paseoHome).digest("hex").slice(0, 12) + ".sock")');
    expect(CLI_SOURCE).not.toContain("`");
  });

  it("installs the script and a launcher, and refreshes only an installed script", () => {
    refreshClientCommand(home);
    expect(() => statSync(join(home, ".paseo-ensemble", "paseo-ensemble.mjs"))).toThrow();
    const installed = installClientCommand({ home, node: "/Apps/Paseo Helper" });
    expect(installed.command).toBe(join(home, ".local", "bin", "paseo-ensemble"));
    expect(statSync(installed.command).mode & 0o777).toBe(0o755);
    expect(readFileSync(installed.command, "utf8")).toContain("fallback='/Apps/Paseo Helper'");
    expect(readFileSync(installed.script, "utf8")).toBe(CLI_SOURCE);
  });

  it("runs a command end to end: script → socket (0600) → handler → printed answer", async () => {
    const paseoDir = join(home, "paseo");
    const socket = clientSocketPath(paseoDir, home);
    const seen: unknown[] = [];
    const stop = await serveClient(socket, async (request) => (seen.push(request), { isError: false, text: `ran ${request.command}`, data: { echo: request.input } }), () => undefined);
    try {
      expect(statSync(socket).mode & 0o777).toBe(0o600);
      const { script } = installClientCommand({ home, node: process.execPath });
      const run = (args: string[]) =>
        new Promise<{ code: number; out: string }>((resolve) => execFile(process.execPath, [script, ...args], { env: { HOME: home, PATH: process.env.PATH ?? "" } }, (error, stdout, stderr) => resolve({ code: error ? Number((error as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` })));
      expect(await run(["sessions", "--home", paseoDir])).toEqual({ code: 0, out: "ran sessions\n" });
      const json = await run(["start", "/code/app", "--preset", "x", "do it", "--home", paseoDir, "--json"]);
      expect(JSON.parse(json.out)).toEqual({ ok: true, echo: { args: ["/code/app", "--preset", "x", "do it"] } });
      // Another home: no plugin there.
      const missing = await run(["sessions", "--home", join(home, "other")]);
      expect(missing.code).toBe(2);
      expect(missing.out).toContain("not running in Paseo");
      expect(seen).toHaveLength(2);
    } finally {
      stop();
    }
  });

  it("leaves a socket another daemon answers on alone", async () => {
    const socket = clientSocketPath(join(home, "paseo"), home);
    const first = await serveClient(socket, async () => ({ isError: false, text: "first" }), () => undefined);
    const logs: string[] = [];
    const second = await serveClient(socket, async () => ({ isError: false, text: "second" }), (message) => logs.push(message));
    expect(logs.join(" ")).toContain("in use by another Paseo daemon");
    second();
    first();
    // A dead one is replaced.
    const stale = createServer();
    await new Promise<void>((resolve) => stale.listen(socket, resolve));
    await new Promise<void>((resolve) => stale.close(() => resolve()));
    const third = await serveClient(socket, async () => ({ isError: false, text: "third" }), () => undefined);
    third();
  });
});
