import { expect, test } from "bun:test";
import { readOpenPrs, readUrgent } from "../../src/adapters/reminders/github";
import type { Runner } from "../../src/util/exec";

const answer = (rows: unknown, seen: string[][] = []): Runner => {
  return async (cmd) => {
    seen.push(cmd);
    return { code: 0, stdout: JSON.stringify(rows), stderr: "" };
  };
};
const pr = {
  number: 7,
  title: "T",
  url: "u",
  isDraft: false,
  updatedAt: "2026-12-20T00:00:00Z",
  headRefOid: "abc",
};

test("both kinds of checks are read; only finished failures count", async () => {
  const seen: string[][] = [];
  const statusCheckRollup = [
    { __typename: "CheckRun", name: "tests", conclusion: "FAILURE" },
    { __typename: "CheckRun", name: "slow", conclusion: "TIMED_OUT" },
    { __typename: "CheckRun", name: "tests", conclusion: "FAILURE" },
    { __typename: "CheckRun", name: "running", conclusion: "" },
    { __typename: "CheckRun", name: "skipped", conclusion: "SKIPPED" },
    { __typename: "CheckRun", name: "replaced", conclusion: "CANCELLED" },
    { __typename: "StatusContext", context: "deploy", state: "ERROR" },
    { __typename: "StatusContext", context: "lint", state: "PENDING" },
  ];
  const rows = [
    { ...pr, statusCheckRollup },
    { ...pr, number: 8, statusCheckRollup: [] },
    { ...pr, number: 9, statusCheckRollup: null },
  ];
  const got = await readOpenPrs(answer(rows, seen), "o/app");
  expect(got.map((p) => p.failing)).toEqual([["tests", "slow", "deploy"], [], []]);
  expect(got[0]).toMatchObject({ repo: "o/app", number: 7, head: "abc", isDraft: false });
  expect(seen[0]?.slice(0, 5)).toEqual(["gh", "pr", "list", "--repo", "o/app"]);
});

test("urgent tickets are the ones nobody has", async () => {
  const seen: string[][] = [];
  const t = {
    title: "T",
    url: "u",
    createdAt: "2026-12-20T00:00:00Z",
    assignees: [],
    labels: [{ name: "P1" }],
  };
  const rows = [
    { ...t, number: 1 },
    { ...t, number: 2, assignees: [{ login: "lan" }] },
    { ...t, number: 3, labels: [{ name: "P1" }, { name: "Doing" }] },
    { ...t, number: 4, labels: [{ name: "done" }] },
  ];
  const got = await readUrgent(answer(rows, seen), "o/tickets", "P1", {
    claimLabel: "doing",
    doneLabel: "done",
  });
  expect(got).toEqual([{ number: 1, title: "T", url: "u", createdAt: "2026-12-20T00:00:00Z" }]);
  expect(seen[0]?.join(" ")).toContain("--label P1");
});

test("a failed command throws, without credentials", async () => {
  const run: Runner = async () => ({ code: 1, stdout: "", stderr: "https://me:secret@github.com down" });
  for (const p of [readOpenPrs(run, "o/app"), readUrgent(run, "o/t", "P1", {})]) {
    const e = (await p.catch((x) => x)) as Error;
    expect(e.message).toContain("down");
    expect(e.message).not.toContain("secret");
  }
});

test("only the newest run of a check counts", async () => {
  const c = (conclusion: string, at: string, workflowName = "ci") => ({
    __typename: "CheckRun",
    name: "title",
    workflowName,
    conclusion,
    startedAt: `2026-12-25T0${at}:00:00Z`,
  });
  const rows = [
    { ...pr, statusCheckRollup: [c("SUCCESS", "2"), c("FAILURE", "1")] },
    { ...pr, statusCheckRollup: [c("FAILURE", "1"), c("", "2")] },
    { ...pr, statusCheckRollup: [c("SUCCESS", "1"), c("FAILURE", "2")] },
    { ...pr, statusCheckRollup: [c("FAILURE", "1"), c("SUCCESS", "2", "other")] },
  ];
  const got = await readOpenPrs(answer(rows), "o/app");
  expect(got.map((p) => p.failing)).toEqual([[], [], ["title"], ["title"]]);
});
