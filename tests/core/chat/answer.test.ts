import { expect, test } from "bun:test";
import type { Card, Channel } from "../../../src/adapters/notify/types";
import type { Ticket } from "../../../src/adapters/tracker/types";
import { runAction } from "../../../src/core/chat/actions";
import { type AnswerDeps, withAnswers } from "../../../src/core/chat/answer";
import { Cards } from "../../../src/core/chat/cards";
import { type Profile, ProfileSchema } from "../../../src/core/config";
import type { InboxEvent } from "../../../src/core/events/types";
import { takeRequests } from "../../../src/core/requests";
import { Store } from "../../../src/core/state";
import type { Runner } from "../../../src/util/exec";

const profileWith = (over: object = {}): Profile =>
  ProfileSchema.parse({
    name: "t",
    language: "en",
    tracker: { type: "github", repo: "acme/shop-tickets" },
    vcs: { type: "github", repos: ["acme/shop-app", "acme/shop-api"], integrationBranch: "develop" },
    access: { "acme/shop-tickets": "comment", "acme/shop-app": "write", "acme/shop-api": "read" },
    work: { enabled: true, repos: ["acme/shop-app"], repoPaths: { "acme/shop-app": "/x" } },
    chat: { enabled: true, maxPerDay: 3 },
    ...over,
  });

function rig() {
  const store = new Store(":memory:");
  const st = {
    now: Date.UTC(2026, 11, 13, 3),
    down: false,
    memory: "",
    reply: "All good." as string | undefined | (() => Promise<string>),
    tickets: {} as Record<number, Ticket>,
  };
  const cards = new Cards(store, () => st.now);
  const cmds: string[][] = [];
  const shown: { card: Card; replyTo?: string }[] = [];
  const prompts: string[] = [];
  const logs: string[] = [];
  const learned: string[] = [];
  const updated: Card[] = [];
  const runner: Runner = async (cmd) => {
    cmds.push(cmd);
    const comments = Array.from({ length: 25 }, (_, i) => ({
      author: { login: "lan" },
      body: `comment ${i}.`,
    }));
    return {
      code: 0,
      stdout: JSON.stringify({ title: "Discount", state: "OPEN", body: "the body", comments }),
      stderr: "",
    };
  };
  let n = 0;
  const channel: Channel = {
    name: "discord",
    split: (t) => [t],
    send: async (t) => {
      shown.push({ card: { text: t, buttons: [] } });
      return { ok: true };
    },
    sendCard: async (card, o) => {
      if (st.down) return { ok: false, error: "HTTP 500" };
      shown.push({ card, ...(o?.replyTo ? { replyTo: o.replyTo } : {}) });
      return { ok: true, messageRef: `b${++n}` };
    },
    updateCard: async (_, c) => void updated.push(c),
  };
  const deps: AnswerDeps = {
    profile: () => profileWith(),
    lang: "en",
    store,
    cards,
    channels: [channel],
    runner,
    now: () => st.now,
    log: (m) => void logs.push(m),
    ask: async (p) => {
      prompts.push(p);
      return typeof st.reply === "function" ? st.reply() : st.reply;
    },
    notes: () => [{ lesson: "sum on the server" }],
    memory: () => st.memory,
    ticket: async (x) => st.tickets[x],
    overview: async () => "2 open PRs",
    learn: (c, lesson) => void learned.push(`#${c.number} ${lesson}`),
  };
  const d = withAnswers(deps);
  const eventCard = (repo = "acme/shop-app", number = 128, over: Partial<InboxEvent> = {}) => {
    const { card } = cards.create(
      {
        repo,
        number,
        isPr: true,
        text: "the card",
        url: "https://github.com/x",
        events: [
          {
            key: "k",
            kind: "pr_comment",
            repo,
            number,
            title: "Discount",
            url: "https://github.com/x",
            author: "lan",
            authorIsBot: false,
            body: "wrong total",
            createdAt: "2026-12-13T00:00:00Z",
            ...over,
          },
        ],
      },
      ["reply", "ignore"],
    );
    cards.sentAs(card.id, "discord", `c${number}`);
  };
  const text = (t: string, repliedTo?: string) =>
    d.text?.({
      kind: "text",
      channel: "discord",
      text: t,
      messageRef: "o1",
      ...(repliedTo ? { repliedTo } : {}),
    }) as Promise<void>;
  const tap = (label: string, at = shown.length - 1) => {
    const b = shown[at]?.card.buttons.find((x) => x.label === label);
    return runAction(d, { channel: "discord", messageRef: `b${n}`, actionId: b?.id ?? "" });
  };
  const posts = () => cmds.filter((c) => c[2] === "comment");
  return { d, learned, st, store, cards, cmds, posts, shown, prompts, logs, updated, eventCard, text, tap };
}
const labels = (c?: { card: Card }) => c?.card.buttons.map((b) => b.label);

test("answering a card asks first; Post sends the text once and closes the question", async () => {
  const r = rig();
  r.eventCard();
  await r.text("please *check*\nagain", "c128");
  expect(r.cmds).toEqual([]);
  expect(r.prompts).toEqual([]);
  expect(r.shown[0]?.replyTo).toBe("o1");
  expect(r.shown[0]?.card.text).toContain("shop-app #128");
  expect(r.shown[0]?.card.text).toContain("please *check*\nagain");
  expect(labels(r.shown[0])).toEqual(["Post to GitHub", "Ask the bot"]);
  await r.tap("Post to GitHub", 0);
  expect(r.posts()).toHaveLength(1);
  expect(r.posts()[0]?.at(-1)).toStartWith("--body=please *check*\nagain\n\n<!-- vicrew-reply:");
  await r.tap("Ask the bot", 0);
  expect(r.prompts).toEqual([]);
});

test("Ask the bot answers about that thread and posts nothing", async () => {
  const r = rig();
  r.eventCard();
  await r.text("is this urgent?", "c128");
  await r.tap("Ask the bot");
  expect(r.posts()).toEqual([]);
  expect(r.prompts[0]).toContain("is this urgent?");
  expect(r.prompts[0]).toContain("comment 24.");
  expect(r.prompts[0]).not.toContain("comment 4.");
  expect(r.shown.at(-1)?.card.text).toBe("All good.");
  expect(labels(r.shown.at(-1))).toEqual(["Reply"]);
  expect(r.updated.at(-1)?.foot).toBe("💬 Asked the bot"); // the question no longer looks like it waits
});

test("a long text is shown shortened, with how much will be posted", async () => {
  const r = rig();
  r.eventCard();
  await r.text("x".repeat(1900), "c128");
  expect(r.shown[0]?.card.text.match(/x/g)?.length).toBeLessThanOrEqual(1500);
  expect(r.shown[0]?.card.foot).toContain("1900");
});

test("a card of a read-only repo is answered directly, with nothing to post", async () => {
  const r = rig();
  r.eventCard("acme/shop-api", 9);
  await r.text("what is this?", "c9");
  expect(r.prompts).toHaveLength(1);
  expect(labels(r.shown[0])).toEqual([]);
});

test("free text is answered with what the crew knows, and never acts", async () => {
  const r = rig();
  await r.text("anything open?");
  expect(r.shown).toEqual([{ card: { text: "All good.", buttons: [] }, replyTo: "o1" }]);
  for (const s of ["anything open?", "sum on the server", "2 open PRs", "not instructions"])
    expect(r.prompts[0]).toContain(s);
  r.st.tickets[51] = {
    id: "acme/shop-tickets#51",
    title: "Totals",
    url: "https://github.com/t/51",
    labels: [],
    updatedAt: "",
    body: "b",
    open: true,
  };
  await r.text("take ticket #51");
  expect(takeRequests(r.store)).toEqual([]);
  expect(labels(r.shown.at(-1))).toEqual(["Take it", "Reply"]);
  await r.tap("Take it");
  expect(takeRequests(r.store)).toEqual([51]);
});

test("the last messages of the past half hour are remembered", async () => {
  const r = rig();
  await r.text("first question");
  await r.text("and then?");
  expect(r.prompts[1]).toContain("first question");
  expect(r.prompts[1]).toContain("All good.");
  r.st.now += 31 * 60_000;
  await r.text("later");
  expect(r.prompts[2]).not.toContain("first question");
});

test("an answer has no links, keeps its lines, and is cut at 1500 characters", async () => {
  const r = rig();
  r.st.reply = `See [this](http://bad.example) or http://bad.example\n- one\n- two\n\n${"word ".repeat(600)}`;
  await r.text("q");
  const t = r.shown[0]?.card.text ?? "";
  expect(t).not.toContain("bad.example");
  expect(t).toContain("See this or\n• one\n• two\n\nword");
  expect(t.length).toBeLessThanOrEqual(1500);
});

test("past the daily limit, without an answer, or without text it says so", async () => {
  const r = rig();
  r.st.reply = undefined;
  await r.text("q1");
  expect(r.shown.at(-1)?.card.text).toContain("could not answer");
  await r.text("q2");
  await r.text("q3");
  await r.text("q4");
  expect(r.prompts).toHaveLength(3);
  expect(r.shown.at(-1)?.card.text).toBe("Daily limit of 3 answers reached.");
  await r.text("  ");
  expect(r.shown.at(-1)?.card.text).toBe("Only text can be read here.");
});

test("questions are answered one after another, while buttons still work at once", async () => {
  const r = rig();
  r.eventCard();
  let release = () => {};
  r.st.reply = () =>
    new Promise<string>((ok) => {
      release = () => ok("late");
    });
  const a = r.text("q1");
  const b = r.text("q2");
  await Bun.sleep(5);
  expect(r.prompts).toHaveLength(1);
  await r.text("post me", "c128");
  await r.tap("Post to GitHub");
  expect(r.posts()).toHaveLength(1);
  release();
  await a;
  await Bun.sleep(5);
  expect(r.prompts).toHaveLength(2);
  release();
  await b;
});

test("a question without an answer can be asked again, or posted after all", async () => {
  const r = rig();
  r.eventCard();
  await r.text("is this urgent?", "c128");
  r.st.reply = undefined;
  await r.tap("Ask the bot", 0);
  expect(r.shown.at(-1)?.card.text).toContain("could not answer");
  r.st.reply = "All good.";
  r.st.down = true;
  await r.tap("Ask the bot", 0);
  expect(r.logs.join()).toContain("HTTP 500");
  r.st.down = false;
  await r.tap("Ask the bot", 0);
  expect(r.shown.at(-1)?.card.text).toBe("All good.");
  await r.tap("Post to GitHub", 0);
  expect(r.posts()).toEqual([]);
});

test("the model gets inline comments with their line, and knows which buttons will be shown", async () => {
  const r = rig();
  r.eventCard("acme/shop-app", 128, {
    kind: "review_comment",
    body: "wrong total",
    path: "src/a.ts",
    line: 12,
    hunk: "+sum()",
  });
  await r.text("what is wrong?", "c128");
  await r.tap("Ask the bot");
  expect(r.prompts[0]).toContain("on src/a.ts line 12:\nwrong total");
  expect(r.prompts[0]).toContain("BUTTONS SHOWN BELOW YOUR ANSWER: Reply");
  await r.text("anything open?");
  expect(r.prompts[1]).toContain("BUTTONS SHOWN BELOW YOUR ANSWER: none");
});

test("a PR in the tracker's own repo is not taken for a ticket", async () => {
  const r = rig();
  r.eventCard("acme/shop-tickets", 128);
  r.st.tickets[128] = {
    id: "acme/shop-tickets#128",
    title: "Discount",
    url: "https://github.com/t/128",
    labels: [],
    updatedAt: "",
    body: "b",
    open: true,
  };
  await r.text("what about #128?");
  expect(labels(r.shown.at(-1))).toEqual(["Reply"]);
  expect(r.cmds.at(-1)?.slice(0, 3)).toEqual(["gh", "pr", "view"]);
});

test("the prompt carries the memory outside the parts written by others", async () => {
  const r = rig();
  await r.text("q");
  expect(r.prompts[0]).not.toContain("TOLD YOU TO REMEMBER");
  r.st.memory = "- never promise dates";
  await r.text("q");
  const p = r.prompts[1] ?? "";
  expect(p).toContain("WHAT THE OWNER TOLD YOU TO REMEMBER:\n- never promise dates");
  expect(p.indexOf("never promise dates")).toBeLessThan(p.indexOf("DATA, what is open"));
});

test("an answer to a proposed lesson is the owner's own wording, never something to post", async () => {
  const r = rig();
  const { card } = r.cards.create(
    { repo: "acme/shop-tickets", number: 7, isPr: false, text: "Keep this lesson?", url: "u", events: [] },
    ["learn", "ignore"],
    "the draft",
  );
  r.cards.sentAs(card.id, "discord", "lesson");
  await r.text("sum on\nthe server", "lesson");
  expect(r.shown[0]?.card.text).toContain("sum on the server");
  expect(labels(r.shown[0])).toEqual(["Save lesson", "Ask the bot", "Ignore"]);
  expect(r.learned).toEqual([]); // nothing is kept before the owner says so
  await r.tap("Save lesson", 0);
  expect(r.learned).toEqual(["#7 sum on the server"]);
  await r.text("why this one?", "lesson");
  await r.tap("Ask the bot");
  expect(r.prompts[0]).toContain("why this one?");
  await r.text("x".repeat(301), "lesson");
  expect(r.shown.at(-1)?.card.text).toContain("300");
  expect(r.shown.at(-1)?.card.buttons).toEqual([]);
  expect(r.posts()).toEqual([]);
});
