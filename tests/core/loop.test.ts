import { expect, test } from "bun:test";
import { decide } from "../../src/core/loop";

const o = { maxFixRounds: 3 };
const open = { state: "open" as const, mergeable: "MERGEABLE" as const, isDraft: false };

test("no MR yet: implement until tests pass, fix a failing scan, then open the MR", () => {
  expect(decide({ review: "none", fixRounds: 0, testsOk: false }, o)).toEqual({ do: "implement" });
  expect(decide({ review: "none", fixRounds: 0, testsOk: true, scan: "fail" }, o)).toEqual({
    do: "fix-security",
  });
  expect(decide({ review: "none", fixRounds: 0, testsOk: true, scan: "incomplete" }, o)).toEqual({
    do: "fix-security",
  });
  expect(decide({ review: "none", fixRounds: 0, testsOk: true, scan: "pass" }, o)).toEqual({ do: "open-mr" });
  expect(decide({ review: "none", fixRounds: 0, testsOk: true, scan: "off" }, o)).toEqual({ do: "open-mr" });
});

test("open MR: wait while the review is pending, none or passed", () => {
  for (const review of ["none", "pending", "pass"] as const)
    expect(decide({ pr: open, review, fixRounds: 0, testsOk: true }, o).do).toBe("wait");
});

test("blocked review or conflicts start a fix round; the fourth round escalates", () => {
  expect(decide({ pr: open, review: "blocked", fixRounds: 0, testsOk: true }, o)).toEqual({
    do: "fix",
    reason: "review",
    round: 1,
  });
  expect(
    decide({ pr: { ...open, mergeable: "CONFLICTING" }, review: "pass", fixRounds: 1, testsOk: true }, o),
  ).toEqual({ do: "fix", reason: "conflicts", round: 2 });
  const d = decide({ pr: open, review: "blocked", fixRounds: 3, testsOk: true }, o);
  expect(d.do).toBe("escalate");
});

test("needs-human and unknown verdicts escalate, never act", () => {
  expect(decide({ pr: open, review: "needs-human", fixRounds: 0, testsOk: true }, o)).toMatchObject({
    do: "escalate",
    kind: "needs-human",
  });
  expect(decide({ pr: open, review: "unknown", fixRounds: 0, testsOk: true }, o)).toMatchObject({
    do: "escalate",
  });
});

test("merged completes the ticket; closed without merge escalates", () => {
  expect(
    decide({ pr: { ...open, state: "merged" }, review: "pass", fixRounds: 0, testsOk: true }, o),
  ).toEqual({ do: "complete" });
  expect(
    decide({ pr: { ...open, state: "closed" }, review: "none", fixRounds: 0, testsOk: true }, o),
  ).toMatchObject({ do: "escalate" });
});

test("a failed verification (UI/QA evidence) sends the worker back before any MR is opened", () => {
  expect(decide({ review: "none", fixRounds: 0, testsOk: true, scan: "pass", verify: "fail" }, o)).toEqual({
    do: "fix-verification",
  });
  expect(decide({ review: "none", fixRounds: 0, testsOk: true, scan: "pass", verify: "pass" }, o)).toEqual({
    do: "open-mr",
  });
  expect(decide({ review: "none", fixRounds: 0, testsOk: true, scan: "pass", verify: "off" }, o)).toEqual({
    do: "open-mr",
  });
});
