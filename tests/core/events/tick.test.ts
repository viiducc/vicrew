import { expect, test } from "bun:test";
import { checkAccess, resolveAccess } from "../../../src/core/access";
import { ProfileSchema } from "../../../src/core/config";
import { runEventsTick } from "../../../src/core/events/tick";
import { Store } from "../../../src/core/state";
import type { Runner } from "../../../src/util/exec";

const profile = ProfileSchema.parse({
  name: "t",
  language: "en",
  tracker: { type: "github", repo: "o/tickets" },
  vcs: { type: "github", repos: ["o/app", "o/api"], integrationBranch: "develop" },
  access: { "o/app": "write", "o/tickets": "comment", "o/api": "read" },
  events: { enabled: true, ignoreAuthors: ["noisy"] },
});
const T0 = Date.UTC(2026, 11, 13, 3, 0, 0);

function rig() {
  const store = new Store(":memory:");
  const st = { now: T0, loginDown: false };
  const cmds: string[][] = [];
  const sent: string[] = [];
  const logs: string[] = [];
  const comments: Record<string, unknown>[] = [];
  const runner: Runner = async (cmd) => {
    cmds.push(cmd);
    const path = cmd[2] ?? "";
    if (path === "user")
      return st.loginDown
        ? { code: 1, stdout: "", stderr: "gh: offline" }
        : { code: 0, stdout: "crew\n", stderr: "" };
    const rows = path.startsWith("repos/o/api/issues/comments?") ? comments : [];
    return { code: 0, stdout: JSON.stringify(path.includes("?") ? rows : { title: "t" }), stderr: "" };
  };
  const say = (login: string, body: string) => {
    const t = new Date(st.now).toISOString();
    comments.push({
      id: comments.length + 1,
      html_url: `https://github.com/o/api/pull/9#issuecomment-${comments.length + 1}`,
      issue_url: "https://api.github.com/repos/o/api/issues/9",
      user: { login, type: "User" },
      body,
      created_at: t,
      updated_at: t,
    });
  };
  const tick = (settleMs?: number) =>
    runEventsTick({
      profile,
      store,
      runner,
      channel: {
        send: async (t) => {
          sent.push(t);
          return { ok: true };
        },
      },
      summarizer: { summarize: async (t) => ({ text: t.map((x) => x.body).join(" / "), excerpt: false }) },
      now: () => st.now,
      log: (m) => logs.push(m),
      ...(settleMs === undefined ? {} : { settleMs }),
    });
  return { st, cmds, sent, logs, say, tick };
}

test("a comment on a read-only repo is told in chat, and nothing is written to GitHub", async () => {
  const r = rig();
  await r.tick();
  r.st.now += 60_000;
  r.say("lan", "please check");
  r.say("crew", "my own words");
  r.say("noisy", "spam");
  await r.tick();
  expect(r.sent).toEqual([]);
  r.st.now += 120_000;
  await r.tick();
  expect(r.sent).toEqual([
    "💬 api#9 · lan commented\nplease check\nhttps://github.com/o/api/pull/9#issuecomment-1",
  ]);
  const readOnly = Object.fromEntries(Object.keys(resolveAccess(profile)).map((k) => [k, "read" as const]));
  const none: Runner = async () => ({ code: 1, stdout: "", stderr: "" });
  for (const c of r.cmds) expect((await checkAccess(c, { table: readOnly, runner: none })).allow).toBe(true);
});

test("when the login cannot be read nothing is lost: the events arrive on a later tick", async () => {
  const r = rig();
  await r.tick(0);
  r.st.now += 60_000;
  r.say("lan", "hello");
  r.st.loginDown = true;
  await r.tick(0);
  expect(r.sent).toEqual([]);
  expect(r.logs.join("\n")).toContain("offline");
  r.st.loginDown = false;
  r.st.now += 3600_000;
  await r.tick(0);
  expect(r.sent).toHaveLength(1);
});
