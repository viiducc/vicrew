import { expect, test } from "bun:test";
import { Store } from "../../src/core/state";
import { checkWake, collectSignals, fingerprint } from "../../src/core/watch";
import type { Runner } from "../../src/util/exec";

const sig = (over: Partial<Parameters<typeof fingerprint>[0]> = {}) => ({
  tickets: [
    { id: 1, updatedAt: "t1" },
    { id: 2, updatedAt: "t2" },
  ],
  prs: [{ repo: "o/a", number: 5, state: "OPEN", updatedAt: "p1", head: "abc" }],
  ...over,
});

test("fingerprint ignores order and changes on any ticket or MR activity", () => {
  const a = fingerprint(sig());
  expect(
    fingerprint(
      sig({
        tickets: [
          { id: 2, updatedAt: "t2" },
          { id: 1, updatedAt: "t1" },
        ],
      }),
    ),
  ).toBe(a);
  expect(
    fingerprint(
      sig({
        tickets: [
          { id: 1, updatedAt: "t1" },
          { id: 2, updatedAt: "t9" },
        ],
      }),
    ),
  ).not.toBe(a); // new comment
  expect(fingerprint(sig({ tickets: [...sig().tickets, { id: 3, updatedAt: "t3" }] }))).not.toBe(a); // new ticket
  expect(
    fingerprint(sig({ prs: [{ repo: "o/a", number: 5, state: "MERGED", updatedAt: "p1", head: "abc" }] })),
  ).not.toBe(a);
  expect(
    fingerprint(sig({ prs: [{ repo: "o/a", number: 5, state: "OPEN", updatedAt: "p2", head: "abc" }] })),
  ).not.toBe(a); // review comment
});

test("checkWake: first look wakes, identical later looks stay asleep, a change wakes once", () => {
  const store = new Store(":memory:");
  expect(checkWake(store, sig()).wake).toBe(true);
  expect(checkWake(store, sig()).wake).toBe(false);
  expect(checkWake(store, sig({ tickets: [] })).wake).toBe(true);
  expect(checkWake(store, sig({ tickets: [] })).wake).toBe(false);
});

test("collectSignals uses only cheap read-only gh list calls", async () => {
  const seen: string[][] = [];
  const runner: Runner = async (cmd) => {
    seen.push(cmd);
    const isIssue = cmd[1] === "issue";
    return {
      code: 0,
      stdout: JSON.stringify(
        isIssue
          ? [{ number: 1, updatedAt: "t" }]
          : [{ number: 2, state: "OPEN", updatedAt: "p", headRefOid: "h" }],
      ),
      stderr: "",
    };
  };
  const s = await collectSignals(runner, { trackerRepo: "o/t", repos: ["o/a", "o/b"] });
  expect(s.tickets).toEqual([{ id: 1, updatedAt: "t" }]);
  expect(s.prs).toHaveLength(2);
  expect(seen.every((c) => c[0] === "gh" && ["list"].includes(c[2] as string))).toBe(true);
  expect(seen.some((c) => c.includes("--state") && c.includes("all"))).toBe(true);
});

test("collectSignals throws on gh failure so a failed poll never counts as 'nothing changed'", async () => {
  const runner: Runner = async () => ({ code: 1, stdout: "", stderr: "boom" });
  await expect(collectSignals(runner, { trackerRepo: "o/t", repos: ["o/a"] })).rejects.toThrow();
});
