// A team member whose turn ends before its work does (it waits for another member or a background task), reading a
// task in full, and task dependencies by position or id. Same rules as the Orca plugin's shared state machine.
import { describe, expect, it } from "vitest";
import {
  addTasks, claimTask, completeTask, createRun, dispatchPlan, finishMember, MAX_REMINDERS, nextStep, owingMembers, runFinished, stalledTasks,
  startRound, taskBoardText, taskDetail, taskOf, updateMember, updateTasks, upsertMember, wakeMembers, type Run,
} from "../shared/collab";

const T = "2026-11-12T00:00:00.000Z";

function team(planApproval = false): Run {
  let run = createRun({ id: "R1", leadAgentId: "lead", workspaceId: "w", mode: "team", title: "t", planApproval, now: T });
  run = upsertMember(run, { role: "api", agentId: "a", title: "api#1", task: "" }, T);
  run = upsertMember(run, { role: "ui", agentId: "u", title: "ui#1", task: "" }, T);
  return addTasks(run, [
    { title: "Schema", role: "api", files: ["src/api/schema.ts"] },
    { title: "Endpoint", role: "api", after: ["1"] },
    { title: "Page", role: "ui", after: ["2"] },
    { title: "Docs" },
  ], "lead", T).run;
}

const idle = (run: Run, ...ids: string[]) => ids.reduce((state, id) => updateMember(state, id, { state: "done" }, T), run);

describe("a member whose turn ends before its work does", () => {
  // Both members idle except `a`, which holds T1: the round is otherwise over (T4, for anyone, is dropped).
  const holding = () => {
    let run = claimTask(updateTasks(team(), [{ id: "T4", state: "dropped" }], T).run, "a", "T1", T).run;
    run = idle(run, "u");
    return finishMember(run, "a", "completed", "Waiting for my background build.", T);
  };

  it("keeps its task and files, posts nothing as done, and is reminded instead", () => {
    const run = holding();
    expect(taskOf(run, "T1")).toMatchObject({ state: "doing", owner: "a" });
    expect(run.claims.map((claim) => claim.path)).toEqual(["src/api/schema.ts"]);
    expect(run.posts.filter((post) => post.agentId === "a")).toEqual([]);
    expect(run.members.find((member) => member.agentId === "a")).toMatchObject({ state: "done", result: "Waiting for my background build.", collected: false });
    expect(owingMembers(run)).toEqual(["a"]);
    expect(nextStep(run)).toEqual({ kind: "remind", agentIds: ["a"] });
    expect(runFinished({ ...run, round: 2 })).toBe(false);
  });

  it("is reminded MAX_REMINDERS times, then the task stays with it and the lead decides", () => {
    let run = holding();
    for (let reminder = 1; reminder <= MAX_REMINDERS; reminder += 1) {
      run = updateMember(run, "a", { state: "working", reminders: reminder }, T);
      run = finishMember(run, "a", "completed", "Still waiting.", T);
      expect(taskOf(run, "T1")).toMatchObject({ state: "doing", owner: "a" });
    }
    expect(owingMembers(run)).toEqual([]);
    expect(stalledTasks(run).map((task) => task.id)).toEqual(["T1"]);
    // No review round while T1 is open: the lead hears about it instead.
    expect(nextStep(run)).toEqual({ kind: "notify-lead" });
    // A message from the lead puts it back to work with fresh reminders; finishing the task ends the hold.
    run = wakeMembers(run, ["a"], T);
    expect(run.members.find((member) => member.agentId === "a")).toMatchObject({ state: "working", reminders: 0 });
    run = completeTask(run, "a", "T1", "Built and checked.", T).run;
    run = finishMember(run, "a", "completed", "T1 done.", T);
    expect(stalledTasks(run)).toEqual([]);
    expect(run.posts.at(-1)).toMatchObject({ author: "api", kind: "update" });
  });

  it("doesn't hand a task the lead took off its stalled owner straight back to that owner", () => {
    let run = holding();
    run = updateMember(run, "a", { reminders: MAX_REMINDERS }, T);
    run = updateTasks(run, [{ id: "T1", state: "todo" }], T).run;
    expect(taskOf(run, "T1")).toMatchObject({ state: "todo", owner: null, returnedBy: "a" });
    expect(dispatchPlan(run)).toEqual([]);
    // Given to another role, anyone of it may take it.
    run = updateTasks(run, [{ id: "T1", role: "ui" }], T).run;
    expect(taskOf(run, "T1")?.returnedBy).toBeNull();
    expect(dispatchPlan(run)).toEqual([{ taskId: "T1", agentId: "u" }]);
  });

  it("still gives its tasks back when it failed or was stopped", () => {
    const run = finishMember(claimTask(team(), "a", "T1", T).run, "a", "canceled", "", T);
    expect(taskOf(run, "T1")).toMatchObject({ state: "todo", owner: null, returnedBy: "a" });
  });

  it("posts an idle member's reply as an update while a task for its role waits, and as done once none does", () => {
    // ui's only task (T3) waits for T2: ui has nothing to do yet, which is not "done".
    let run = finishMember(team(), "u", "completed", "Waiting for the api.", T);
    expect(run.posts.at(-1)).toMatchObject({ author: "ui", kind: "update", text: "Waiting for the api." });
    run = { ...run, tasks: run.tasks.map((task) => (task.id === "T3" ? { ...task, state: "done" as const } : task)) };
    run = finishMember(updateMember(run, "u", { state: "working" }, T), "u", "completed", "Page done.", T);
    expect(run.posts.at(-1)).toMatchObject({ author: "ui", kind: "done", text: "Page done." });
    expect(run.members.find((member) => member.agentId === "u")?.doneRound).toBe(run.round);
  });

  it("gets a round's prompt that missed it once its own turn ends, and the round waits for it", () => {
    let run = idle({ ...team(), tasks: [] }, "a", "u");
    run = startRound(run, T);
    run = updateMember(run, "a", { roundOwed: run.round }, T);
    run = idle(run, "u");
    run = finishMember(run, "a", "completed", "Background job done.", T);
    expect(run.members.find((member) => member.agentId === "a")).toMatchObject({ state: "done", roundOwed: 2 });
    expect(run.posts.filter((post) => post.agentId === "a")).toEqual([]);
    expect(nextStep(run)).toEqual({ kind: "remind", agentIds: ["a"] });
    // A new round clears what an old one owed.
    expect(startRound(run, T).members.every((member) => member.roundOwed === 0)).toBe(true);
  });

  it("doesn't start the review round while a task is still open", () => {
    let run = idle(team(), "a", "u");
    run = { ...run, tasks: run.tasks.map((task) => (task.id === "T4" ? task : { ...task, state: "done" as const })) };
    run = updateTasks(run, [{ id: "T4", role: "designer" }], T).run;
    expect(dispatchPlan(run)).toEqual([]);
    expect(nextStep(run)).toEqual({ kind: "notify-lead" });
    run = updateTasks(run, [{ id: "T4", state: "dropped" }], T).run;
    expect(nextStep(run)).toEqual({ kind: "next-round", round: 2 });
  });
});

describe("reading a task in full", () => {
  it("keeps a member's whole result on the task, shows it shortened on the board, and in full on request", () => {
    const long = `Found ${"src/file.ts, ".repeat(40)}end.`;
    const run = completeTask(claimTask(team(), "a", "T1", T).run, "a", "T1", long, T).run;
    expect(taskOf(run, "T1")?.result).toBe(long.trim());
    const board = taskBoardText(run, "en", `team_board with task "T1"`);
    expect(board).toContain("…");
    expect(board).toContain(`Read one task in full: team_board with task "T1"`);
    expect(taskBoardText(run, "en")).not.toContain("Read one task in full");
    expect(taskBoardText(team(), "en", "x")).not.toContain("Read one task in full");
    const detail = taskDetail(run, taskOf(run, "T1")!, "en");
    expect(detail).toContain(long.trim());
    expect(detail.split("\n").slice(0, 2)).toEqual(["T1 [done] Schema", `Role: api · Owner: api#1 · files: src/api/schema.ts · Added by: lead · Updated: ${T}`]);
    expect(taskDetail(run, taskOf(run, "T3")!, "zh")).toContain("依赖：T2（等待中 T2）");
  });
});

describe("task dependencies by position or id", () => {
  it("takes positions and ids in a new list, and a bare number as that task's id when editing", () => {
    const added = addTasks(createRun({ id: "R", leadAgentId: "l", workspaceId: "w", mode: "team", title: "t", now: T }), [{ title: "A" }, { title: "B", after: [1] }, { title: "C", after: ["T2", "1"] }], "lead", T);
    expect(added.errors).toEqual([]);
    expect(added.added.map((task) => task.deps)).toEqual([[], ["T1"], ["T2", "T1"]]);
    const run = updateTasks(team(), [{ id: "T4", after: [2, "t3"] }], T);
    expect(run.errors).toEqual([]);
    expect(taskOf(run.run, "T4")?.deps).toEqual(["T2", "T3"]);
    expect(updateTasks(team(), [{ id: "T2", after: [3] }], T).errors[0]).toContain("can only wait for earlier tasks, not T3");
  });

  it("reads a bare number that is no earlier position in the list as a task id, and still refuses a later task", () => {
    // team() has T1..T4: one task added "after 2" waits for T2.
    const one = addTasks(team(), [{ title: "Tests", after: [2] }], "lead", T);
    expect(one.added[0]).toMatchObject({ id: "T5", deps: ["T2"] });
    // In a list, a position wins: the second new task waits for the first new one.
    const two = addTasks(team(), [{ title: "A" }, { title: "B", after: [1] }], "lead", T);
    expect(two.added.map((task) => task.deps)).toEqual([[], ["T5"]]);
    const later = addTasks(createRun({ id: "R", leadAgentId: "l", workspaceId: "w", mode: "team", title: "t", now: T }), [{ title: "A", after: [2] }, { title: "B" }], "lead", T);
    expect(later.errors[0]).toContain('"2" is not an earlier task (use a task id such as T2, or the position of an earlier task in this list, counted from 1)');
  });
});
