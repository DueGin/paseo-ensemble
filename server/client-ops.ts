// The operations `paseo-ensemble` runs, bound to the plugin's Paseo connection: the plugin's own functions for teams and
// sessions, and Paseo's agents for sending, archiving and reading replies.
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { agentJob } from "../shared/cleanup";
import { conversationFrom } from "../shared/collab";
import type { TeamMode } from "../shared/modes";
import type { Preset } from "../shared/presets";
import type { ClientLead, ClientOps, ClientProject } from "./client";
import { sessionDetail, sessionInfo, setSessionMode } from "./collab";
import { allProjects, projectTeams, type PaseoApi } from "./common";
import { applyTeam, startFromPreset } from "./team";

type AgentRow = {
  id: string;
  title?: string | null;
  workspaceId?: string | null;
  status: string;
  archivedAt?: string | null;
  labels: Record<string, string>;
  metadata?: Record<string, unknown> | null;
  parentAgentId?: string | null;
  pendingPermissions?: readonly { title?: string; description?: string; name?: string; kind?: string }[] | null;
};

const PARENT_LABEL = "paseo.parent-agent-id";

export function clientOps(paseo: PaseoApi, readPresets: () => Promise<readonly Preset[]>): ClientOps {
  const ctx = { paseo } as PluginHandlerContext;
  const agents = async () => (await paseo.agents.list()).entries.map((entry) => entry.agent as unknown as AgentRow);
  const titles = async () => new Map((await paseo.workspaces.list()).entries.map((entry) => [entry.id, entry.title?.trim() || entry.name]));
  const promptText = (prompt: { title?: string; description?: string; name?: string; kind?: string }) => prompt.title?.trim() || prompt.description?.trim() || prompt.name || prompt.kind || "a permission";

  /** A lead as the command sees it: with its own prompts and those of its members. */
  const leadView = (lead: AgentRow, all: AgentRow[], workspaces: Map<string, string>): ClientLead => {
    const members = all.filter((agent) => agentJob(agent) === "member" && (agent.parentAgentId ?? agent.labels[PARENT_LABEL]) === lead.id && !agent.archivedAt);
    const permissions = [lead, ...members].flatMap((agent) => (agent.pendingPermissions ?? []).map((prompt) => ({ agentId: agent.id, title: agent.title?.trim() || agent.id, text: promptText(prompt) })));
    return { id: lead.id, title: lead.title?.trim() || "Lead", workspace: (lead.workspaceId && workspaces.get(lead.workspaceId)) || lead.workspaceId || "?", status: lead.status, archived: !!lead.archivedAt, permissions };
  };

  const workspaceTitle = async (workspaceId: string) => (await titles()).get(workspaceId) ?? workspaceId;

  return {
    async projects(): Promise<ClientProject[]> {
      return Promise.all((await allProjects(paseo)).map(async (project) => {
        const { teams, errors } = await projectTeams(project);
        return {
          id: project.id,
          name: project.name,
          root: project.root,
          teams: teams.map(({ file, team }) => ({ file, title: team.orchestrator.workspace, mode: team.mode, orchestrator: { provider: team.orchestrator.provider, model: team.orchestrator.model }, roles: team.roles.length, candidates: team.candidates.length })),
          errors,
        };
      }));
    },
    presets: async () => [...(await readPresets())],
    async teamOf(projectId, file) {
      const project = (await allProjects(paseo)).find((entry) => entry.id === projectId);
      if (!project) return null;
      return (await projectTeams(project)).teams.find((entry) => entry.file === file)?.team ?? null;
    },
    async applyTeam({ projectId, team, request, mode, unattended, locale }) {
      const result = await applyTeam({ projectId, team, request, locale, unattended }, ctx);
      if (!result.ok) return result;
      if (mode) await setSessionMode({ agentId: result.orchestratorAgentId, mode }, ctx).catch(() => undefined);
      return { ok: true, leadId: result.orchestratorAgentId, workspace: await workspaceTitle(result.workspaces[0]!.id) };
    },
    async startPreset({ projectId, presetId, workspaceTitle: title, request, mode, unattended, locale }) {
      const result = await startFromPreset({ projectId, presetId, workspace: { title }, request, ...(mode ? { mode } : {}), locale, unattended }, ctx, await readPresets());
      if (!result.ok) return result;
      return { ok: true, leadId: result.orchestratorAgentId, workspace: await workspaceTitle(result.workspaceId) };
    },
    async leads() {
      const [all, workspaces] = await Promise.all([agents(), titles()]);
      return all.filter((agent) => agentJob(agent) === "orchestrator").map((lead) => leadView(lead, all, workspaces));
    },
    async lead(id) {
      const [all, workspaces] = await Promise.all([agents(), titles()]);
      const lead = all.find((agent) => agent.id === id) ?? ((await paseo.agents.ref(id).refresh().catch(() => null))?.agent as unknown as AgentRow | undefined);
      return lead ? leadView(lead, all, workspaces) : null;
    },
    async session(leadId) {
      const [info, detail] = await Promise.all([sessionInfo({ agentId: leadId }, ctx), sessionDetail({ agentId: leadId }, ctx).catch(() => null)]);
      const members = detail?.run?.status === "active" ? detail.run.members.filter((member) => !member.retired) : [];
      return {
        mode: info.effective,
        locked: info.locked,
        unattended: info.unattended,
        team: {
          working: members.filter((member) => member.state === "working").length,
          attention: members.filter((member) => member.state === "attention").length,
          uncollected: members.filter((member) => !member.collected && member.state !== "working" && member.state !== "attention").length,
        },
        pendingBrief: info.pendingBrief ? { title: info.pendingBrief.title, goal: info.pendingBrief.goal, roles: info.pendingBrief.roles, tasks: info.pendingBrief.tasks } : null,
        run: info.run ? { id: info.run.id, title: info.run.title, mode: info.run.mode, status: info.run.status, round: info.run.round, rounds: info.run.rounds, members: info.run.members.map((member) => ({ title: member.title, role: member.role, state: member.state })) } : null,
      };
    },
    detail: (leadId) => sessionDetail({ agentId: leadId }, ctx),
    async lastReply(leadId) {
      const page = await paseo.agents.ref(leadId).timeline.refetch({ direction: "tail", limit: 40 });
      return conversationFrom(page.entries).filter((message) => message.role === "assistant").at(-1)?.text ?? null;
    },
    async send(leadId, text) {
      await paseo.agents.ref(leadId).send(text);
    },
    async setMode(leadId, mode: TeamMode) {
      const result = await setSessionMode({ agentId: leadId, mode }, ctx);
      return result.ok ? { ok: true } : { ok: false, errors: result.errors };
    },
    async archive(leadId) {
      await paseo.agents.ref(leadId).archive();
    },
  };
}
