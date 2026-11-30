// `paseo-ensemble`: how an agent or a person drives the plugin from any shell, with no Paseo client of its own. It sends
// one command over the plugin's local socket (server/client-socket.ts); this module runs it with the plugin's own
// functions, so a session started here is the same as one started from the team editor or the side panel.
//
// A team runs in its workspace: a team file names it, and a preset gets a new workspace (or one named with
// --workspace). Members keep their permission prompts unless --unattended says the caller lets them work without asking.
import type { ShimRequest, ShimResponse } from "./client-wire";
import { isPromptLanguage, isTeamMode, TEAM_MODES, type TeamMode } from "../shared/modes";
import type { Preset } from "../shared/presets";
import type { Team } from "../shared/team";

export const CLIENT_BIN = "paseo-ensemble";

/** A project with its team files, as the plugin lists them. */
export interface ClientProject {
  id: string;
  name: string;
  root: string;
  teams: { file: string; title: string; mode: string; orchestrator: { provider: string; model: string }; roles: number; candidates: number }[];
  errors: string[];
}

/** A lead as `sessions` and `wait` see it. */
export interface ClientLead {
  id: string;
  title: string;
  workspace: string;
  status: string;
  archived: boolean;
  /** Prompts waiting for a person: the lead's own and its members'. */
  permissions: { agentId: string; title: string; text: string }[];
}

/** What the plugin can do for `paseo-ensemble`: its own functions, bound to its Paseo connection. */
export interface ClientOps {
  projects(): Promise<ClientProject[]>;
  presets(): Promise<Preset[]>;
  teamOf(projectId: string, file: string): Promise<Team | null>;
  applyTeam(input: { projectId: string; team: Team; request: string; mode?: TeamMode; unattended: boolean; locale: string }): Promise<{ ok: true; leadId: string; workspace: string } | { ok: false; errors: string[] }>;
  startPreset(input: { projectId: string; presetId: string; workspaceTitle: string; request: string; mode?: TeamMode; unattended: boolean; locale: string }): Promise<{ ok: true; leadId: string; workspace: string } | { ok: false; errors: string[] }>;
  leads(): Promise<ClientLead[]>;
  lead(id: string): Promise<ClientLead | null>;
  session(leadId: string): Promise<{ mode: string | null; locked: string | null; unattended: boolean; team: { working: number; attention: number; uncollected: number }; pendingBrief: { title: string; goal: string; roles: string[]; tasks: number } | null; run: { id: string; title: string; mode: string; status: string; round: number; rounds: number; members: { title: string; role: string; state: string }[] } | null }>;
  detail(leadId: string): Promise<unknown>;
  lastReply(leadId: string): Promise<string | null>;
  send(leadId: string, text: string): Promise<void>;
  setMode(leadId: string, mode: TeamMode): Promise<{ ok: boolean; errors?: string[] }>;
  archive(leadId: string): Promise<void>;
}

export interface ClientDeps {
  ops: ClientOps;
  sleep?(ms: number): Promise<void>;
  now?(): number;
}

type Args = { words: string[]; flags: Record<string, string | true> };

/** Flags that take a value: `--team web`. The rest (`--wait`, `--all`, `--unattended`) are switches. */
const VALUED: ReadonlySet<string> = new Set(["team", "preset", "mode", "language", "workspace", "timeout"]);

/** The command line after the command: `--name value`, `--name=value`, `--flag`, and the rest as words. */
export function parseArgs(input: unknown): Args {
  const raw = input as { args?: unknown } | null;
  const list: string[] = Array.isArray(raw?.args) ? raw.args.filter((item): item is string => typeof item === "string") : [];
  const words: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index]!;
    if (item === "--") {
      words.push(...list.slice(index + 1));
      break;
    }
    const match = item.match(/^--([a-z][a-z-]*)(?:=(.*))?$/);
    if (!match) {
      words.push(item);
      continue;
    }
    const [, name, value] = match;
    const next = list[index + 1];
    if (value !== undefined) flags[name!] = value;
    else if (next !== undefined && !next.startsWith("--") && (VALUED.has(name!) || (name === "wait" && /^\d+$/.test(next)))) flags[name!] = list[++index]!;
    else flags[name!] = true;
  }
  return { words, flags };
}

const text = (value: string | true | undefined): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const ok = (lines: (string | null | false | undefined)[], data: unknown): ShimResponse => ({ isError: false, text: lines.filter((line): line is string => typeof line === "string").join("\n"), data });
const fail = (message: string): ShimResponse => ({ isError: true, text: message, data: { error: message } });

export const CLIENT_HELP = `${CLIENT_BIN}: run tasks with an Ensemble agent team in Paseo, from any shell.

  ${CLIENT_BIN} projects                          Paseo's projects and their team files
  ${CLIENT_BIN} presets                           The preset teams: lead, candidates, mode
  ${CLIENT_BIN} start <path> [options] <request>  Start a team session on the request; prints the lead's id
      --preset <name|id>          a preset team (from \`presets\`), in a new workspace of the project
      --workspace <title>         the new workspace's title, for --preset (default: from the request)
      --team <name|file>          a team file of the project (name or .agents/teams/… path); it runs in its own
                                  workspace. Default: the project's only team
      --mode auto|team|delegation|none   this session's mode (default: the team's)
      --language zh|en            the agents' language when the team has none
      --unattended                let members work without asking (full access). Off by default: members ask
                                  before running commands or changing files, and \`wait\` shows those prompts
      --wait [seconds]            then wait as \`wait\` does
  ${CLIENT_BIN} sessions [--all]                  Team sessions (leads) and their state
  ${CLIENT_BIN} status <lead>                     A session: mode, run, members, pending brief, the lead's last reply
  ${CLIENT_BIN} wait <lead> [--timeout seconds]   Wait until the lead stops working (default 540 s): it replied,
                                                  a brief waits for confirmation, or an agent waits for a permission
  ${CLIENT_BIN} say <lead> <message>              Send the lead a message, as the person it works for
  ${CLIENT_BIN} confirm <lead>                    Confirm the brief and task plan waiting in team mode
  ${CLIENT_BIN} mode <lead> <auto|team|delegation|none>   Switch the session's mode (until auto has chosen)
  ${CLIENT_BIN} report <lead>                     The run: brief, tasks, members and their results
  ${CLIENT_BIN} end <lead>                        End the session: archive the lead (members and files stay)

  Add --json to any command for JSON; --home <dir> picks another Paseo home than $PASEO_HOME or ~/.paseo.
  <path> is a project folder Paseo knows (or a folder inside it); <lead> is the id \`start\` printed (a prefix is
  enough). Permission prompts are answered with \`paseo permit\`.

A typical run, for an agent driving it:
  ${CLIENT_BIN} start ~/code/app --team web "Add a dark mode toggle to the settings page" --wait
  # team mode: the lead first asks questions and records a brief; answer with \`say\`, confirm with \`confirm\`
  ${CLIENT_BIN} wait <lead>        # until the lead reports
  ${CLIENT_BIN} report <lead>      # what each member did`;

/** The lead an id (or a unique part of one) names. */
function pickLead(leads: ClientLead[], given: string | undefined): ClientLead | string {
  const open = leads.filter((lead) => !lead.archived);
  if (!given) return open.length === 1 ? open[0]! : "Name the session: its lead id, from `paseo-ensemble sessions`.";
  const exact = leads.find((lead) => lead.id === given);
  if (exact) return exact;
  const matches = leads.filter((lead) => lead.id.startsWith(given) || lead.id.includes(given));
  if (matches.length === 1) return matches[0]!;
  return matches.length ? `"${given}" matches ${matches.length} sessions: ${matches.map((lead) => lead.id).join(", ")}.` : `No session "${given}". \`paseo-ensemble sessions\` lists them.`;
}

/** The preset a name or id names: its id, its name (any case), else a name it alone starts with. */
function pickPreset(presets: Preset[], given: string): Preset | string {
  const key = given.trim().toLowerCase();
  const exact = presets.find((entry) => entry.id === given.trim()) ?? presets.find((entry) => entry.name.toLowerCase() === key);
  if (exact) return exact;
  const starts = presets.filter((entry) => entry.name.toLowerCase().startsWith(key));
  if (starts.length === 1) return starts[0]!;
  const names = presets.map((entry) => `"${entry.name}"`).join(", ") || "none yet (save one from the team editor)";
  return starts.length ? `"${given}" matches ${starts.length} presets: ${starts.map((entry) => `"${entry.name}"`).join(", ")}.` : `No preset "${given}". Presets: ${names}.`;
}

const normalized = (path: string) => path.replace(/\/+$/, "");
const expand = (path: string, home: string) => (path === "~" ? home : path.startsWith("~/") ? `${home}${path.slice(1)}` : path);

/** The project a path is in (its folder or a folder inside it), or names. */
function projectAt(projects: ClientProject[], given: string, realpath: (path: string) => string, home: string): ClientProject | null {
  const path = normalized(realpath(expand(given, home)));
  const inside = (root: string) => path === normalized(root) || path.startsWith(`${normalized(root)}/`);
  return projects.filter((project) => inside(project.root) || inside(realpath(project.root))).sort((a, b) => b.root.length - a.root.length)[0] ?? projects.find((project) => project.name === given) ?? null;
}

const presetLine = (preset: Preset) =>
  `${preset.name} (${preset.id}) · ${preset.mode} · lead ${preset.orchestrator.provider}/${preset.orchestrator.model} · candidates ${preset.candidates.map((candidate) => `${candidate.name} (${candidate.provider}/${candidate.model})`).join(", ")}${preset.description.trim() ? ` · ${preset.description.trim()}` : ""}`;

export async function handleClient(request: ShimRequest, deps: ClientDeps, env: { realpath(path: string): string; home: string } = { realpath: (path) => path, home: process.env.HOME ?? "" }): Promise<ShimResponse> {
  const { ops } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  const command = request.command.trim().toLowerCase();
  const { words, flags } = parseArgs(request.input);
  const lead = async (given: string | undefined) => pickLead(await ops.leads(), given);

  const statusLines = async (found: ClientLead, reply: string | null) => {
    const info = await ops.session(found.id);
    const run = info.run;
    return {
      info,
      lines: [
        `${found.id}  ${found.title} · ${info.mode ?? "?"}${info.locked ? " (locked)" : ""} · ${found.archived ? "ended" : found.status} · workspace ${found.workspace}${info.unattended ? " · members work without asking" : ""}`,
        run ? `  run ${run.id}: ${run.title} · ${run.mode} · ${run.status} · round ${run.round}/${run.rounds}${info.team.working ? ` · ${info.team.working} member${info.team.working === 1 ? "" : "s"} working` : ""}` : "  no run yet",
        run?.members.length ? `  members: ${run.members.map((member) => `${member.title} (${member.state})`).join("; ")}` : null,
        info.pendingBrief ? `  a brief waits for confirmation: ${info.pendingBrief.title}: ${info.pendingBrief.goal} (${info.pendingBrief.tasks} tasks; roles ${info.pendingBrief.roles.join(", ") || "-"})` : null,
        ...found.permissions.map((prompt) => `  waiting for a permission: ${prompt.title} (${prompt.agentId}): ${prompt.text} — answer with \`paseo permit\``),
        reply ? `\nThe lead's last reply:\n${reply}` : null,
      ],
    };
  };

  /** Waits until the lead stops working: it replied, a brief waits, an agent waits for a permission; or the time runs out. */
  const waitFor = async (leadId: string, seconds: number): Promise<ShimResponse> => {
    const deadline = now() + seconds * 1000;
    const started = now();
    let sawWork = false;
    let idleSince: number | null = null;
    for (;;) {
      const found = await ops.lead(leadId);
      if (!found) return fail(`The session ${leadId} is gone.`);
      const leadWorking = found.status === "running" || found.status === "initializing";
      const info = !leadWorking ? await ops.session(leadId) : null;
      // The lead doesn't wait for its members: it ends its turn while they work and is woken when they report. So the
      // session is still busy while a member works, and while results wait for the lead's next turn.
      const membersWorking = !!info && info.team.working + info.team.attention > 0;
      const working = leadWorking || membersWorking;
      if (working) {
        sawWork = true;
        idleSince = null;
      } else if (idleSince === null) idleSince = now();
      const idleFor = idleSince === null ? 0 : now() - idleSince;
      // Results the lead hasn't collected: give it time to start its integration turn.
      const settle = info && info.team.uncollected > 0 ? 90_000 : 4000;
      const outcome =
        found.archived ? "ended"
        : found.permissions.length ? "permission"
        : found.status === "error" ? "error"
        : !working && info?.pendingBrief ? "brief"
        // An agent shows idle while it starts: idle counts once it worked, or after a while without working.
        : !working && ((sawWork && idleFor >= settle) || (!sawWork && now() - started >= 30_000 && idleFor >= settle)) ? "replied"
        : now() >= deadline ? "timeout"
        : null;
      if (outcome) {
        const reply = await ops.lastReply(leadId).catch(() => null);
        const head = {
          ended: "The session has ended.",
          permission: "An agent waits for a permission: answer it with `paseo permit`, then wait again.",
          error: "The lead stopped on an error.",
          brief: "The lead recorded a brief and waits for confirmation: `confirm` it, or `say` what to change.",
          replied: "The lead finished its turn.",
          timeout: `Still working after ${seconds} s (the lead or its members): wait again.`,
        }[outcome];
        const status = await statusLines(found, reply);
        return ok([head, "", ...status.lines], { outcome, lead: found, session: status.info, lastReply: reply });
      }
      await sleep(2000);
    }
  };

  switch (command) {
    case "":
    case "help":
    case "--help":
    case "-h":
      return ok([CLIENT_HELP], { help: CLIENT_HELP });

    case "projects": {
      const projects = await ops.projects();
      const lines: string[] = [];
      for (const project of projects) {
        lines.push(`${project.name}  ${project.root}`);
        for (const team of project.teams) lines.push(`  team ${team.title} (${team.file}) · ${team.mode} · lead ${team.orchestrator.provider}/${team.orchestrator.model} · ${team.roles} roles · ${team.candidates} candidates`);
        if (!project.teams.length) lines.push("  no team file yet");
        for (const error of project.errors) lines.push(`  problem: ${error}`);
      }
      return ok(lines.length ? lines : ["Paseo has no projects yet."], { projects });
    }

    case "presets": {
      const presets = await ops.presets();
      return ok(presets.length ? presets.map(presetLine) : ["No presets yet. Save a team as a preset from the team editor."], { presets });
    }

    case "sessions": {
      const leads = await ops.leads();
      const shown = flags.all ? leads : leads.filter((entry) => !entry.archived);
      return ok(shown.length ? shown.map((entry) => `${entry.id}  ${entry.title} · ${entry.archived ? "ended" : entry.status} · workspace ${entry.workspace}${entry.permissions.length ? ` · ${entry.permissions.length} waiting for a permission` : ""}`) : ["No team sessions. Start one with `paseo-ensemble start <path> <request>`."], { sessions: shown });
    }

    case "start": {
      const [where, ...rest] = words;
      const requestText = rest.join(" ").trim();
      if (!where || !requestText) return fail(`Usage: ${CLIENT_BIN} start <project path> [--team <name> | --preset <name>] [--mode <mode>] <request>`);
      const projects = await ops.projects();
      const project = projectAt(projects, where, env.realpath, env.home);
      if (!project) return fail(`Paseo has no project at ${where}. Add the folder to Paseo first; \`paseo-ensemble projects\` lists them.`);
      const mode = text(flags.mode);
      if (mode && !isTeamMode(mode)) return fail(`--mode takes ${TEAM_MODES.join(", ")}.`);
      const language = text(flags.language);
      if (language && !isPromptLanguage(language)) return fail("--language takes zh or en.");
      const locale = language === "zh" ? "zh-CN" : "en";
      const unattended = flags.unattended === true;
      const presetWanted = text(flags.preset);
      if (flags.preset !== undefined && !presetWanted) return fail("--preset takes a preset's name or id (`paseo-ensemble presets` lists them).");
      if (presetWanted && flags.team !== undefined) return fail("Give --team or --preset, not both.");
      let started: { ok: true; leadId: string; workspace: string } | { ok: false; errors: string[] };
      let label: string;
      if (presetWanted || (!flags.team && !project.teams.length)) {
        const presets = await ops.presets();
        if (!presetWanted) return fail(`${project.name} has no team file: give a preset with --preset (${presets.map((entry) => entry.name).join(", ") || "none yet"}).`);
        const picked = pickPreset(presets, presetWanted);
        if (typeof picked === "string") return fail(picked);
        label = `the preset ${picked.name}`;
        started = await ops.startPreset({ projectId: project.id, presetId: picked.id, workspaceTitle: text(flags.workspace) ?? "", request: requestText, ...(mode ? { mode: mode as TeamMode } : {}), unattended, locale });
      } else {
        const wanted = text(flags.team) ?? (project.teams.length === 1 ? project.teams[0]!.file : undefined);
        if (!wanted) return fail(`${project.name} has ${project.teams.length} teams: name one with --team (${project.teams.map((team) => team.title).join(", ")}), or a preset with --preset.`);
        const key = wanted.toLowerCase();
        const file = project.teams.find((team) => team.file === wanted || team.title.toLowerCase() === key || team.file.toLowerCase().endsWith(`/${key}.json`));
        if (!file) return fail(`No team "${wanted}" in ${project.name}. Teams: ${project.teams.map((team) => team.title).join(", ") || "none"}. A preset goes with --preset.`);
        if (text(flags.workspace)) return fail(`--workspace goes with --preset: the team ${file.title} runs in its own workspace.`);
        const team = await ops.teamOf(project.id, file.file);
        if (!team) return fail(`The team file ${file.file} could not be read.`);
        label = `the team ${file.title}`;
        started = await ops.applyTeam({ projectId: project.id, team, request: requestText, ...(mode ? { mode: mode as TeamMode } : {}), unattended, locale });
      }
      if (!started.ok) return fail(`Could not start ${label}:\n${started.errors.map((error) => `- ${error}`).join("\n")}`);
      const head = [`Started ${label} in ${project.name}, workspace ${started.workspace}${unattended ? " (members work without asking)" : ""}.`, `Lead: ${started.leadId}`];
      if (flags.wait) {
        const waited = await waitFor(started.leadId, Number(text(flags.wait) ?? 540) || 540);
        return { ...waited, text: [...head, "", waited.text].join("\n"), data: { started: { leadId: started.leadId, workspace: started.workspace }, ...(waited.data as object) } };
      }
      return ok([...head, `Next: \`${CLIENT_BIN} wait ${started.leadId}\``], { started: { leadId: started.leadId, workspace: started.workspace } });
    }

    case "status": {
      const found = await lead(words[0]);
      if (typeof found === "string") return fail(found);
      const reply = await ops.lastReply(found.id).catch(() => null);
      const status = await statusLines(found, reply);
      return ok(status.lines, { lead: found, session: status.info, lastReply: reply });
    }

    case "wait": {
      const found = await lead(words[0]);
      if (typeof found === "string") return fail(found);
      const seconds = Math.min(Math.max(Number(text(flags.timeout) ?? 540) || 540, 5), 3600);
      return waitFor(found.id, seconds);
    }

    case "say": {
      const [given, ...rest] = words;
      const message = rest.join(" ").trim();
      const found = await lead(given);
      if (typeof found === "string") return fail(found);
      if (!message) return fail(`Usage: ${CLIENT_BIN} say <lead> <message>`);
      if (found.archived) return fail("That session has ended.");
      await ops.send(found.id, message);
      return ok([`Sent to ${found.id}. \`${CLIENT_BIN} wait ${found.id}\` waits for its answer.`], { sent: true });
    }

    case "confirm": {
      const found = await lead(words[0]);
      if (typeof found === "string") return fail(found);
      const info = await ops.session(found.id);
      if (!info.pendingBrief) return fail("No brief waits for confirmation in that session.");
      // The lead starts the team only on the person's own words after the brief; this is them.
      await ops.send(found.id, "Confirmed: go ahead with this brief and task plan.");
      return ok([`Confirmed "${info.pendingBrief.title}". The lead starts the team now.`], { confirmed: info.pendingBrief.title });
    }

    case "mode": {
      const [given, mode] = words;
      const found = await lead(given);
      if (typeof found === "string") return fail(found);
      if (!mode || !isTeamMode(mode)) return fail(`Usage: ${CLIENT_BIN} mode <lead> <${TEAM_MODES.join("|")}>`);
      const result = await ops.setMode(found.id, mode);
      return result.ok ? ok([`The session runs in ${mode} mode now.`], result) : fail(result.errors?.join("; ") ?? "The mode could not be changed.");
    }

    case "report": {
      const found = await lead(words[0]);
      if (typeof found === "string") return fail(found);
      const detail = (await ops.detail(found.id)) as { run: null | { id: string; title: string; mode: string; status: string; round: number; rounds: number; reason: string; brief: { goal: string; acceptance: string[] } | null; tasks: { id: string; title: string; state: string; role: string | null; ownerTitle: string | null; result: string }[]; members: { title: string; role: string; state: string; result: string | null; provider?: string | null; model?: string | null }[]; batches: { round: number; summary: string }[] } };
      const run = detail?.run;
      if (!run) return fail("That session has no run yet.");
      const lines = [`Run ${run.id}: ${run.title} · ${run.mode} · ${run.status} · round ${run.round}/${run.rounds}`];
      if (run.reason) lines.push(`Why this mode: ${run.reason}`);
      if (run.brief) lines.push(`Brief: ${run.brief.goal}`, ...run.brief.acceptance.map((item) => `  ✓ ${item}`));
      const summary = [...run.batches].reverse().find((batch) => batch.summary);
      if (summary) lines.push(`Summary (batch ${summary.round}): ${summary.summary}`);
      if (run.tasks.length) {
        lines.push("Tasks:");
        for (const task of run.tasks) lines.push(`  ${task.id} [${task.state}] ${task.title}${task.ownerTitle ? ` — ${task.ownerTitle}` : task.role ? ` (${task.role})` : ""}${task.result ? `: ${task.result}` : ""}`);
      }
      lines.push("Members:");
      for (const member of run.members) lines.push(`  ${member.title} (${member.role}${member.provider ? `, ${member.provider}${member.model ? `/${member.model}` : ""}` : ""}) ${member.state}${member.result ? `\n    ${member.result.replace(/\n/g, "\n    ")}` : ""}`);
      return ok(lines, detail);
    }

    case "end": {
      const found = await lead(words[0]);
      if (typeof found === "string") return fail(found);
      if (found.archived) return fail("That session has already ended.");
      await ops.archive(found.id);
      return ok([`Ended the session ${found.id}: its lead is archived. Its members, team file and workspace stay in Paseo.`], { ended: true });
    }

    default:
      return fail(`Unknown command "${request.command}".\n\n${CLIENT_HELP}`);
  }
}
