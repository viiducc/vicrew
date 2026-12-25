import { expect, test } from "bun:test";
import { ProfileSchema } from "../../src/core/config";
import { runReminders } from "../../src/core/reminders";
import { Store } from "../../src/core/state";
import { plain } from "../../src/core/style";
import type { Runner } from "../../src/util/exec";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 11, 25, 3); // 10:00 in the profile's timezone
const ago = (ms: number) => new Date(T0 - ms).toISOString();

const profile = ProfileSchema.parse({
  name: "t",
  language: "en",
  tracker: { type: "github", repo: "acme/tickets", claimLabel: "doing" },
  vcs: { type: "github", repos: ["acme/app", "acme/api"], integrationBranch: "develop" },
  reminders: { enabled: true },
});
type Row = Record<string, unknown>;
const pr = (number: number, idle: number, over: Row = {}): Row => ({
  number,
  title: `pr ${number}`,
  url: `https://x/${number}`,
  isDraft: false,
  updatedAt: ago(idle),
  headRefOid: "aaaaaaaaaa",
  statusCheckRollup: [],
  ...over,
});
const ticket = (number: number, age: number, over: Row = {}): Row => ({
  number,
  title: `ticket ${number}`,
  url: `https://t/${number}`,
  createdAt: ago(age),
  assignees: [],
  labels: [{ name: "P1" }],
  ...over,
});
const failing = [{ __typename: "CheckRun", name: "tests", conclusion: "FAILURE" }];

function rig() {
  const st = {
    now: T0,
    app: [] as Row[],
    api: [] as Row[],
    tickets: [] as Row[],
    down: [] as string[],
    sendOk: true,
    profile,
  };
  const store = new Store(":memory:");
  const sent: string[] = [];
  const logs: string[] = [];
  const cmds: string[][] = [];
  const runner: Runner = async (cmd) => {
    cmds.push(cmd);
    const repo = cmd[4] ?? "";
    if (st.down.includes(repo)) return { code: 1, stdout: "", stderr: "offline" };
    const rows = repo === "acme/app" ? st.app : repo === "acme/api" ? st.api : st.tickets;
    return { code: 0, stdout: JSON.stringify(rows), stderr: "" };
  };
  const run = () =>
    runReminders({
      profile: st.profile,
      store,
      runner,
      notifier: {
        send: async (t) => {
          if (!st.sendOk) return { ok: false, error: "cap" };
          sent.push(plain(t));
          return { ok: true };
        },
      },
      now: () => st.now,
      log: (m) => void logs.push(m),
    });
  return { st, store, sent, logs, cmds, run };
}

test("a quiet day sends nothing, only reads, and asks no model", async () => {
  const r = rig();
  r.st.app = [pr(1, HOUR)];
  r.st.tickets = [ticket(5, HOUR)];
  await r.run();
  expect(r.sent).toEqual([]);
  expect(r.cmds.every((c) => c[0] === "gh" && c[2] === "list")).toBe(true);
});

test("idle PRs and urgent tickets come in one message a day, and again after three days", async () => {
  const r = rig();
  r.st.app = [pr(1, 3 * DAY)];
  r.st.tickets = [ticket(5, 30 * HOUR)];
  r.st.now = T0 - 2 * HOUR; // 08:00, before the set time
  await r.run();
  expect(r.sent).toEqual([]);
  r.st.now = T0;
  await r.run();
  await r.run();
  expect(r.sent).toHaveLength(1);
  expect(r.sent[0]).toContain("app #1 pr 1 · 3 days");
  expect(r.sent[0]).toContain("tickets #5 ticket 5 · 30 hours");
  expect(r.sent[0]).not.toContain("https://");
  r.st.app.push(pr(2, 4 * DAY)); // the day's message is out: this waits
  await r.run();
  expect(r.sent).toHaveLength(1);
  r.st.now = T0 + DAY;
  await r.run();
  expect(r.sent[1]).toContain("#2");
  expect(r.sent[1]).not.toContain("#1 ");
  r.st.now = T0 + 3 * DAY - 10 * 60_000; // checks do not fall on the same minute each day
  await r.run();
  expect(r.sent[2]).toContain("#1 ");
  expect(r.sent[2]).toContain("#5 ");
});

test("drafts and claimed or assigned tickets are left out", async () => {
  const r = rig();
  r.st.app = [pr(1, 9 * DAY, { isDraft: true, statusCheckRollup: failing })];
  r.st.tickets = [
    ticket(5, 9 * DAY, { assignees: [{ login: "lan" }] }),
    ticket(6, 9 * DAY, { labels: [{ name: "P1" }, { name: "doing" }] }),
  ];
  await r.run();
  expect(r.sent).toEqual([]);
});

test("many old items make one message of eight lines, both kinds shown, the oldest first", async () => {
  const r = rig();
  r.st.tickets = Array.from({ length: 33 }, (_, i) => ticket(100 + i, (i + 2) * DAY));
  r.st.app = Array.from({ length: 6 }, (_, i) => pr(1 + i, (i + 3) * DAY));
  await r.run();
  await r.run();
  expect(r.sent).toHaveLength(1);
  expect(r.sent[0]?.match(/#\d+/g)).toHaveLength(8);
  expect(r.sent[0]).toContain("tickets #132");
  expect(r.sent[0]).toContain("app #6");
  expect(r.sent[0]).toContain("33");
  expect(r.sent[0]).toContain("more");
});

test("failing checks are told at any hour, once per commit", async () => {
  const r = rig();
  r.st.now = T0 - 5 * HOUR;
  r.st.app = [pr(1, HOUR, { statusCheckRollup: failing })];
  await r.run();
  await r.run();
  expect(r.sent).toHaveLength(1);
  expect(r.sent[0]).toContain("app #1");
  expect(r.sent[0]).toContain("tests");
  expect(r.sent[0]).toContain("https://x/1");
  r.st.app = [pr(1, HOUR)];
  await r.run();
  r.st.app = [pr(1, HOUR, { statusCheckRollup: failing, headRefOid: "bbbbbbbbbb" })];
  await r.run();
  expect(r.sent).toHaveLength(2);
  expect(r.sent[1]).not.toBe(r.sent[0]); // the notifier drops a text it sent within a day
});

test("a repo that cannot be read is logged and does not hide the others or repeat itself", async () => {
  const r = rig();
  r.st.api = [pr(9, HOUR, { statusCheckRollup: failing })];
  r.st.app = [pr(1, HOUR, { statusCheckRollup: failing })];
  await r.run();
  expect(r.sent).toHaveLength(1);
  r.st.down = ["acme/api"];
  r.st.app = [pr(1, HOUR, { statusCheckRollup: failing, headRefOid: "cccccccccc" })];
  await r.run();
  expect(r.sent).toHaveLength(2);
  expect(r.logs.join()).toContain("acme/api");
  r.st.down = [];
  await r.run();
  expect(r.sent).toHaveLength(2); // #9 was told before the outage
});

test("with everything unreadable the day's message is tried again", async () => {
  const r = rig();
  r.st.app = [pr(1, 9 * DAY)];
  r.st.down = ["acme/app", "acme/api", "acme/tickets"];
  await r.run();
  r.st.down = [];
  await r.run();
  expect(r.sent).toHaveLength(1);
});

test("what could not be sent is tried again", async () => {
  const r = rig();
  r.st.app = [pr(1, 9 * DAY, { statusCheckRollup: failing })];
  r.st.sendOk = false;
  await r.run();
  expect(r.logs.join()).toContain("cap");
  r.st.sendOk = true;
  await r.run();
  expect(r.sent).toHaveLength(2); // the checks and the day's message
});

test("only the chosen repos are watched", async () => {
  const r = rig();
  r.st.profile = ProfileSchema.parse({ ...profile, reminders: { enabled: true, repos: ["acme/app"] } });
  r.st.api = [pr(9, 9 * DAY)];
  await r.run();
  expect(r.sent).toEqual([]);
  expect(r.cmds.some((c) => c.includes("acme/api"))).toBe(false);
});

test("a time just before midnight is not skipped", async () => {
  const r = rig();
  r.st.profile = ProfileSchema.parse({ ...profile, reminders: { enabled: true, time: "23:59" } });
  r.st.app = [pr(1, 9 * DAY)];
  for (let i = 0; i < 6 * 24 * 2; i++) {
    r.st.now = T0 + i * 10 * 60_000; // never lands on 23:59
    await r.run();
  }
  expect(r.sent).toHaveLength(1);
});

test("turned on before the set time, it waits for it", async () => {
  const r = rig();
  r.st.app = [pr(1, 9 * DAY)];
  r.st.now = T0 - 2 * HOUR;
  await r.run();
  await r.run();
  expect(r.sent).toEqual([]);
});

test("failing PRs past the eighth are named at the next check", async () => {
  const r = rig();
  r.st.app = Array.from({ length: 12 }, (_, i) => pr(i + 1, HOUR, { statusCheckRollup: failing }));
  await r.run();
  await r.run();
  await r.run();
  expect(r.sent).toHaveLength(2);
  for (let i = 1; i <= 12; i++) expect(`${r.sent.join("\n")}\n`).toContain(`https://x/${i}\n`);
});

test("what did not fit in the day's message is named the next day", async () => {
  const r = rig();
  r.st.tickets = Array.from({ length: 11 }, (_, i) => ticket(i + 1, (30 - i) * DAY));
  await r.run();
  expect(r.sent[0]).toContain("#8 ");
  expect(r.sent[0]).not.toContain("#9 ");
  expect(r.sent[0]).toContain("…and 3 more");
  r.st.now += DAY;
  await r.run();
  expect(r.sent).toHaveLength(2);
  for (const n of [9, 10, 11]) expect(r.sent[1]).toContain(`#${n} `);
  expect(r.sent[1]).not.toContain("#8 ");
});

test("an urgent ticket the crew gave up on is named although it keeps the claim label", async () => {
  const r = rig();
  const doing = { labels: [{ name: "P1" }, { name: "doing" }] };
  r.st.tickets = [
    ticket(5, 2 * DAY, doing),
    ticket(6, 2 * DAY, doing),
    ticket(7, 2 * DAY, { ...doing, assignees: [{ login: "ann" }] }),
  ];
  r.store.setKv("work:skip", JSON.stringify(["5", "7"]));
  await r.run();
  expect(r.sent).toHaveLength(1);
  expect(r.sent[0]).toContain("#5 ");
  expect(r.sent[0]).not.toContain("#6 ");
  expect(r.sent[0]).not.toContain("#7 ");
});
