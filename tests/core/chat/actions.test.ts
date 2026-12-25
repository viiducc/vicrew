import { expect, test } from "bun:test";
import type { Card, Channel } from "../../../src/adapters/notify/types";
import {
  type ChatDeps,
  formFor,
  recoverActions,
  replyMarker,
  runAction,
  serialWrites,
} from "../../../src/core/chat/actions";
import { type ActionKind, Cards, type StoredAction } from "../../../src/core/chat/cards";
import { type Profile, ProfileSchema } from "../../../src/core/config";
import type { InboxEvent } from "../../../src/core/events/types";
import { fixRequest, takeRequests } from "../../../src/core/requests";
import { Store } from "../../../src/core/state";
import type { Job } from "../../../src/core/work";
import type { Runner } from "../../../src/util/exec";

const profileWith = (over: object = {}): Profile =>
  ProfileSchema.parse({
    name: "t",
    language: "en",
    tracker: { type: "github", repo: "acme/shop-tickets" },
    vcs: { type: "github", repos: ["acme/shop-app"], integrationBranch: "develop" },
    access: { "acme/shop-tickets": "comment", "acme/shop-app": "write" },
    work: { enabled: true, repos: ["acme/shop-app"], repoPaths: { "acme/shop-app": "/x" }, maxJobsPerDay: 2 },
    chat: { enabled: true },
    ...over,
  });
const T0 = Date.UTC(2026, 11, 13, 3, 0, 0);
const job: Job = {
  id: "51",
  title: "t",
  url: "u",
  repo: "acme/shop-app",
  branch: "bot/51-t",
  worktree: "/x",
  scan: "off",
  fixRounds: 0,
  attempts: 1,
  secFixes: 0,
  phase: "awaiting-review",
  prNumber: 128,
};
const event = (body: string): InboxEvent => ({
  key: body,
  kind: "pr_comment",
  repo: "acme/shop-app",
  number: 128,
  title: "t",
  url: "https://x/1",
  author: "lan",
  authorIsBot: false,
  body,
  createdAt: "2026-12-13T00:00:00Z",
});

function rig() {
  const store = new Store(":memory:");
  const st = { now: T0, profile: () => profileWith(), post: { code: 0, stderr: "" }, found: "[]", lookup: 0 };
  const cards = new Cards(store, () => st.now);
  const cmds: string[][] = [];
  const updates: Card[] = [];
  const said: string[] = [];
  const logs: string[] = [];
  const learned: [number, string][] = [];
  const runner: Runner = async (cmd) => {
    cmds.push(cmd);
    if (cmd[1] === "api") return { code: st.lookup, stdout: st.found, stderr: "" };
    await Bun.sleep(1);
    return { ...st.post, stdout: "" };
  };
  const channel: Channel = {
    name: "discord",
    split: (t) => [t],
    send: async (t) => {
      said.push(t);
      return { ok: true };
    },
    sendCard: async () => ({ ok: true }),
    updateCard: async (_, c) => void updates.push(c),
  };
  const d: ChatDeps = {
    profile: () => st.profile(),
    lang: "en",
    store,
    cards,
    channels: [channel],
    runner,
    now: () => st.now,
    log: (m) => void logs.push(m),
    learn: (card, lesson) => void learned.push([card.number, lesson]),
  };
  const make = (
    kinds: ActionKind[],
    over: { isPr?: boolean; repo?: string; number?: number; events?: InboxEvent[] } = {},
  ) => {
    const { actions } = cards.create(
      {
        repo: "acme/shop-app",
        number: 128,
        isPr: true,
        text: "card",
        url: "https://x/1",
        events: [event("old <!-- hidden --> words"), event("new words")],
        ...over,
      },
      kinds,
    );
    return (k: ActionKind) => actions.find((a) => a.kind === k) as StoredAction;
  };
  const act = (a: { id: string }, text?: string) =>
    runAction(d, {
      channel: "discord",
      messageRef: `m-${cards.action(a.id)?.cardId}`,
      actionId: a.id,
      ...(text === undefined ? {} : { text }),
    });
  const posts = () => cmds.filter((c) => c[2] === "comment");
  const last = () => [updates.at(-1)?.text, updates.at(-1)?.foot].join("\n\n");
  return { d, st, store, cards, cmds, posts, updates, last, said, logs, learned, make, act };
}

test("a reply is posted as written, once, and the card says so", async () => {
  const r = rig();
  const a = r.make(["fix", "reply", "ignore"]);
  await r.act(a("reply"), '-1 on "this"\n\n`x` $(y)');
  expect(r.cmds).toEqual([
    [
      "gh",
      "pr",
      "comment",
      "128",
      "--repo",
      "acme/shop-app",
      `--body=-1 on "this"\n\n\`x\` $(y)\n\n${replyMarker(a("reply").id)}`,
    ],
  ]);
  expect(replyMarker("x")).toMatch(/^<!-- vicrew-reply:[0-9a-f]{12} -->$/);
  expect(r.last()).toContain("✅");
  expect(r.updates.at(-1)?.buttons.map((b) => b.label)).toEqual(["Fix", "Ignore"]);
  await r.act(a("reply"), '-1 on "this"\n\n`x` $(y)'); // a second tap
  expect(r.said.at(-1)).toBe("✅ Replied on GitHub");
  await r.act(a("reply"), "again");
  expect(r.posts()).toHaveLength(1);
  expect(r.said.at(-1)).toContain("Not posted");
});

test("on an issue it is an issue comment; two taps at once post one", async () => {
  const r = rig();
  const a = r.make(["reply"], { isPr: false, repo: "acme/shop-tickets", number: 51 });
  await Promise.all([r.act(a("reply"), "hi"), r.act(a("reply"), "hi")]);
  expect(r.posts().map((c) => c.slice(0, 6))).toEqual([
    ["gh", "issue", "comment", "51", "--repo", "acme/shop-tickets"],
  ]);
});

test("when posting fails the text is kept for the next try, which looks for the first one", async () => {
  const r = rig();
  const a = r.make(["reply", "ignore"]);
  expect(formFor(r.d, a("reply").id)).toEqual({ title: "Reply to shop-app #128", label: "Your comment" });
  expect(formFor(r.d, a("ignore").id)).toBeUndefined();
  r.st.post = { code: 1, stderr: "HTTP 502\nmore" };
  await r.act(a("reply"), "a long text");
  expect(r.last()).toContain("HTTP 502");
  expect(r.updates.at(-1)?.buttons.map((b) => b.label)).toEqual(["Reply", "Ignore"]);
  expect(formFor(r.d, a("reply").id)?.value).toBe("a long text");
  // it had arrived after all
  r.st.post = { code: 0, stderr: "" };
  r.st.found = JSON.stringify([{ body: `a long text\n\n${replyMarker(a("reply").id)}` }]);
  await r.act(a("reply"), "a long text");
  expect(r.posts()).toHaveLength(1);
  expect(r.last()).toContain("✅");
});

test("if GitHub cannot say whether the first try arrived, nothing is posted", async () => {
  const r = rig();
  const a = r.make(["reply"]);
  r.st.post = { code: 1, stderr: "timeout" };
  await r.act(a("reply"), "x");
  r.st.lookup = 1;
  await r.act(a("reply"), "x");
  expect(r.posts()).toHaveLength(1);
  expect(r.last()).toContain("check GitHub");
  expect(r.updates.at(-1)?.buttons).toHaveLength(1);
});

test("after a restart a half-done reply is looked up, never repeated by itself", async () => {
  const r = rig();
  const [a, b] = [r.make(["reply"]), r.make(["reply"])];
  r.cards.begin(a("reply").id, "one");
  r.cards.begin(b("reply").id, "two");
  r.st.found = JSON.stringify([{ body: `one\n\n${replyMarker(a("reply").id)}` }]);
  await recoverActions(r.d);
  expect(r.posts()).toEqual([]);
  expect(r.cards.action(a("reply").id)?.state).toBe("done");
  expect(r.cards.action(b("reply").id)).toMatchObject({ state: "open", text: "two" });
});

test("access is checked against the profile as it is now", async () => {
  const r = rig();
  const a = r.make(["reply", "ignore"]);
  r.st.profile = () =>
    profileWith({
      access: { "acme/shop-tickets": "comment", "acme/shop-app": "read" },
      work: { enabled: false },
    });
  await r.act(a("reply"), "secret plan");
  expect(r.posts()).toEqual([]);
  expect(r.last()).toContain("may not write to acme/shop-app");
  const denied = r.store.eventsBetween(0, T0 + 1).filter((e) => e.kind === "guard_denied");
  expect(denied).toHaveLength(1);
  expect(JSON.stringify(denied) + r.logs.join()).not.toContain("secret plan");
  expect(formFor(r.d, a("reply").id)?.value).toBe("secret plan"); // allowed again later, it can still go out
  r.st.profile = () => profileWith();
  await r.act(a("reply"), "secret plan");
  expect(r.posts()).toHaveLength(1);
});

test("a profile that cannot be read stops everything", async () => {
  const r = rig();
  const a = r.make(["take", "reply"]);
  r.st.profile = () => {
    throw new Error("Invalid profile");
  };
  await r.act(a("reply"), "x");
  await r.act(a("take"));
  expect(r.cmds).toEqual([]);
  expect(takeRequests(r.store)).toEqual([]);
  expect(r.last()).toContain("vicrew doctor");
});

test("ignore closes the card and touches nothing", async () => {
  const r = rig();
  const a = r.make(["fix", "reply", "ignore"]);
  await r.act(a("ignore"));
  expect(r.cmds).toEqual([]);
  expect(r.updates.at(-1)?.buttons).toEqual([]);
  await r.act(a("reply"), "late");
  expect(r.posts()).toEqual([]);
});

test("take asks the work loop and says when it will start", async () => {
  const r = rig();
  const t = { isPr: false, repo: "acme/shop-tickets", number: 51 };
  await r.act(r.make(["take"], t)("take"));
  expect(takeRequests(r.store)).toEqual([51]);
  expect(r.last()).toContain("within a few minutes");
  r.store.setKv("work:job", JSON.stringify(job));
  await r.act(r.make(["take"], { ...t, number: 52 })("take"));
  expect(r.last()).toContain("after ticket #51");
  r.store.setKv("work:job", "");
  r.store.setKv("work:day:2026-12-13", "2");
  await r.act(r.make(["take"], { ...t, number: 53 })("take"));
  expect(r.last()).toContain("tomorrow");
  expect(takeRequests(r.store)).toEqual([51, 52, 53]);
  r.st.profile = () => profileWith({ work: { enabled: false } });
  await r.act(r.make(["take"], { ...t, number: 54 })("take"));
  expect(takeRequests(r.store)).toHaveLength(3);
});

test("fix hands over the visible words of the comments, if the job still stands", async () => {
  const r = rig();
  r.store.setKv("work:job", JSON.stringify(job));
  await r.act(r.make(["fix"])("fix"));
  const f = fixRequest(r.store);
  expect(f).toMatchObject({ repo: "acme/shop-app", number: 128 });
  expect(f?.feedback).toContain("new words");
  expect(f?.feedback.indexOf("new words")).toBeLessThan(f?.feedback.indexOf("old") ?? 0);
  expect(f?.feedback).not.toContain("hidden");
  const s = rig();
  s.store.setKv("work:job", JSON.stringify({ ...job, fixRounds: 3 }));
  await s.act(s.make(["fix"])("fix"));
  expect(fixRequest(s.store)).toBeUndefined();
  expect(s.last()).toContain("no longer");
});

test("an old or made-up button does nothing and says so", async () => {
  const r = rig();
  const a = r.make(["reply"]);
  r.st.now += 7 * 24 * 3600_000 + 1;
  await r.act(a("reply"), "x");
  await r.act({ id: "made-up" });
  expect(r.cmds).toEqual([]);
  expect(r.said).toEqual(["This action has expired.", "This action has expired."]);
});

test("GitHub writes go one at a time while reads pass", async () => {
  const log: string[] = [];
  const free: (() => void)[] = [];
  const run = serialWrites(async (cmd) => {
    log.push(cmd.slice(0, 3).join(" "));
    if (cmd[2] === "comment" || cmd[1] === "push") await new Promise<void>((r) => free.push(r));
    return { code: 0, stdout: "", stderr: "" };
  });
  const a = run(["git", "push", "origin", "bot/1"]);
  const b = run(["gh", "pr", "comment", "1", "--repo", "o/r", "--body=x"]);
  await Bun.sleep(0);
  await run(["gh", "pr", "view", "1"]);
  expect(log).toEqual(["git push origin", "gh pr view"]);
  free.shift()?.();
  await a;
  await Bun.sleep(0);
  expect(log.at(-1)).toBe("gh pr comment");
  free.shift()?.();
  await b;
});

test("the owner's own words are not judged by the command rules", async () => {
  const r = rig();
  const a = r.make(["reply"]);
  r.st.profile = () =>
    profileWith({
      work: {
        enabled: true,
        repos: ["acme/shop-app"],
        repoPaths: { "acme/shop-app": "/x" },
        extraDeny: ["deploy"],
      },
    });
  await r.act(a("reply"), "please deploy it on Monday");
  expect(r.posts()).toHaveLength(1);
});

test("an empty text posts nothing and does not erase what was kept", async () => {
  const r = rig();
  const a = r.make(["reply"]);
  r.st.post = { code: 1, stderr: "HTTP 502" };
  await r.act(a("reply"), "a long text");
  await r.act(a("reply"), "  \n");
  expect(r.posts()).toHaveLength(1);
  expect(r.said.at(-1)).toContain("empty");
  expect(r.cards.action(a("reply").id)).toMatchObject({ state: "open", text: "a long text" });
  expect(r.cards.action(a("reply").id)?.result).toContain("HTTP 502");
});

test("taking the ticket the crew is on queues nothing", async () => {
  const r = rig();
  r.store.setKv("work:job", JSON.stringify(job));
  await r.act(r.make(["take"], { isPr: false, repo: "acme/shop-tickets", number: 51 })("take"));
  expect(takeRequests(r.store)).toEqual([]);
  expect(r.last()).toContain("Already");
});

test("a fix says which line each comment is about; without words there is nothing to fix", async () => {
  const r = rig();
  r.store.setKv("work:job", JSON.stringify(job));
  const events: InboxEvent[] = [
    { ...event("wrong"), kind: "review_comment", path: "src/a.ts", line: 12, hunk: "+sum()" },
  ];
  await r.act(r.make(["fix"], { events })("fix"));
  expect(fixRequest(r.store)?.feedback).toBe("lan, on src/a.ts line 12:\nwrong\nThe code there:\n+sum()");
  const s = rig();
  s.store.setKv("work:job", JSON.stringify(job));
  await s.act(s.make(["fix"], { events: [event("<!-- x -->")] })("fix"));
  expect(fixRequest(s.store)).toBeUndefined();
  expect(s.last()).toContain("nothing to fix");
});

/** The same rig with a second chat that has no buttons, like Zalo. */
function numbered() {
  const r = rig();
  const told: Card[] = [];
  r.d.channels.push({
    name: "zalo",
    numbered: true,
    split: (t) => [t],
    send: async (t) => {
      told.push({ text: t, buttons: [] });
      return { ok: true };
    },
    sendCard: async (c) => {
      told.push(c);
      return { ok: true, messageRef: `z${told.length}` };
    },
  });
  const pick = (a: { id: string }, text?: string) =>
    runAction(r.d, {
      channel: "zalo",
      messageRef: "",
      actionId: a.id,
      ...(text === undefined ? {} : { text }),
    });
  return { ...r, told, pick };
}

test("where a card cannot change, the outcome is sent and names the ticket", async () => {
  const r = numbered();
  const a = r.make(["take", "reply", "ignore"]);
  await r.pick(a("reply"), "hi");
  expect(r.told).toEqual([{ text: "✅ Replied on GitHub · shop-app #128", buttons: [] }]);
  await r.pick(a("ignore"));
  expect(r.told.at(-1)?.text).toBe("Ignored · shop-app #128");
  expect(r.said).toEqual([]); // the other chat's card changed instead
});

test("a failed post says why and how to try again", async () => {
  const r = numbered();
  const a = r.make(["reply", "ignore"]);
  r.st.post = { code: 1, stderr: "HTTP 502" };
  await r.pick(a("reply"), "hi");
  const c = r.told[0];
  expect(c?.text).toContain("shop-app #128");
  expect(c?.text).toContain("HTTP 502");
  expect(c?.text).not.toContain("tap");
  expect(c).toMatchObject({ code: "A1" });
  expect(c?.buttons.map((b) => [b.n, b.label])).toEqual([
    [1, "Reply"],
    [2, "Ignore"],
  ]);
  expect(r.told).toHaveLength(1);
});

test("asking the bot brings its answer only", async () => {
  const r = numbered();
  let answers = true;
  r.d.answer = async () => answers;
  await r.pick(r.make(["post", "ask"])("ask"));
  answers = false; // it said why by itself
  await r.pick(r.make(["post", "ask"])("ask"));
  expect(r.told).toEqual([]);
});

test("what a stopped daemon left is told once in each chat that cannot change its card", async () => {
  const r = numbered();
  const a = r.make(["reply"]);
  const id = r.cards.action(a("reply").id)?.cardId as string;
  for (const ref of ["z8", "z9"]) r.cards.sentAs(id, "zalo", ref);
  r.cards.begin(a("reply").id, "one");
  await recoverActions(r.d);
  expect(r.told).toHaveLength(1);
  expect(r.told[0]?.text).toContain("stopped halfway");
  expect(r.told[0]?.code).toBe("A1");
  const only = numbered();
  const b = only.make(["reply"]);
  only.cards.sentAs(only.cards.action(b("reply").id)?.cardId as string, "discord", "d1");
  only.cards.begin(b("reply").id, "one");
  await recoverActions(only.d);
  expect(only.told).toEqual([]); // it was never shown there
});

test("Discord hears about an outcome through its card alone", async () => {
  const r = numbered();
  await r.act(r.make(["reply"])("reply"), "hi");
  expect(r.said).toEqual([]);
  expect(r.told).toEqual([]);
  expect(r.last()).toContain("✅");
});

test("when the first try had arrived, a new wording is not called posted", async () => {
  const r = rig();
  const a = r.make(["reply"]);
  r.st.post = { code: 1, stderr: "timeout" };
  await r.act(a("reply"), "old words");
  r.st.found = JSON.stringify([{ body: `old words\n\n${replyMarker(a("reply").id)}` }]);
  await r.act(a("reply"), "new words");
  expect(r.posts()).toHaveLength(1);
  expect(r.last()).toContain("the new one was not posted");
});

test("a lesson is stored once, only when saved, also for a repo that is read only", async () => {
  const r = rig();
  r.st.profile = () => profileWith({ access: { "acme/shop-tickets": "read" }, work: { enabled: false } });
  const make = () => {
    const { actions } = r.cards.create(
      { repo: "acme/shop-tickets", number: 51, isPr: false, text: "card", url: "u", events: [] },
      ["learn", "ignore"],
      "sum on the server",
    );
    return actions as [StoredAction, StoredAction];
  };
  const [save, ignore] = make();
  await r.act(save);
  await r.act(save);
  await r.act(ignore);
  expect(r.learned).toEqual([[51, "sum on the server"]]);
  expect(r.last()).toContain("Lesson saved");
  const [other, no] = make();
  await r.act(no);
  await r.act(other);
  expect(r.learned).toHaveLength(1);
  expect(r.cmds).toEqual([]);
});
