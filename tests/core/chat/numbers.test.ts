import { expect, test } from "bun:test";
import type { Card, Channel, ChannelName } from "../../../src/adapters/notify/types";
import type { ChatDeps } from "../../../src/core/chat/actions";
import { withAnswers } from "../../../src/core/chat/answer";
import { type ActionKind, Cards } from "../../../src/core/chat/cards";
import { parseNumber, withNumbers } from "../../../src/core/chat/numbers";
import { type Profile, ProfileSchema } from "../../../src/core/config";
import { takeRequests } from "../../../src/core/requests";
import { Store } from "../../../src/core/state";
import type { Runner } from "../../../src/util/exec";

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 13, 3);
const profileWith = (over: object = {}): Profile =>
  ProfileSchema.parse({
    name: "t",
    language: "en",
    tracker: { type: "github", repo: "acme/shop-tickets" },
    vcs: { type: "github", repos: ["acme/shop-app"], integrationBranch: "develop" },
    access: { "acme/shop-tickets": "comment", "acme/shop-app": "write" },
    work: { enabled: true, repos: ["acme/shop-app"], repoPaths: { "acme/shop-app": "/x" } },
    chat: { enabled: true },
    ...over,
  });

function rig() {
  const store = new Store(":memory:");
  const st = { now: T0, profile: () => profileWith(), post: { code: 0, stderr: "" } };
  const cards = new Cards(store, () => st.now);
  const cmds: string[][] = [];
  const told: Card[] = [];
  const asked: string[] = [];
  const learned: string[] = [];
  const runner: Runner = async (cmd) => {
    cmds.push(cmd);
    return cmd[2] === "comment"
      ? { ...st.post, stdout: "" }
      : { code: 0, stdout: cmd[1] === "api" ? "[]" : '{"title":"t","state":"OPEN","body":"b"}', stderr: "" };
  };
  const chat = (name: ChannelName, numbered: boolean): Channel => ({
    name,
    ...(numbered ? { numbered: true as const } : {}),
    split: (t) => [t],
    send: async (t) => {
      told.push({ text: t, buttons: [] });
      return { ok: true };
    },
    sendCard: async (c) => {
      told.push(c);
      return { ok: true, messageRef: `sent${told.length}` };
    },
  });
  /** A fresh one is what a restarted daemon has. */
  const start = (): ChatDeps =>
    withNumbers(
      withAnswers({
        profile: () => st.profile(),
        lang: "en",
        store,
        cards,
        channels: [chat("zalo", true), chat("discord", false)],
        runner,
        now: () => st.now,
        log: () => {},
        ask: async (p) => {
          asked.push(p.split("OWNER'S QUESTION: ").at(-1) ?? "");
          return "An answer.";
        },
        notes: () => [],
        memory: () => "",
        ticket: async () => undefined,
        overview: async () => "",
        learn: (_, lesson) => void learned.push(lesson),
      }),
    );
  let d = start();
  const card = (number: number, kinds: ActionKind[] = ["take", "reply", "ignore"]) => {
    const x = cards.create(
      { repo: "acme/shop-tickets", number, isPr: false, text: "card", url: "https://x/1", events: [] },
      kinds,
    );
    cards.sentAs(x.card.id, "zalo", `c${number}`);
    return x;
  };
  let n = 0;
  const say = (text: string, at?: number, channel: ChannelName = "zalo") =>
    d.text?.({
      kind: "text",
      channel,
      text,
      messageRef: `o${++n}`,
      ...(at === undefined ? {} : { at }),
    }) as Promise<void>;
  const bodies = () =>
    cmds.filter((c) => c[2] === "comment").map((c) => `${c[3]} ${c[6]?.slice(7).split("\n\n<!--")[0]}`);
  const restart = () => {
    d = start();
  };
  return {
    st,
    store,
    cards,
    cmds,
    told,
    asked,
    learned,
    card,
    say,
    bodies,
    restart,
    last: () => told.at(-1),
  };
}

test.each([
  ["1", { n: 1 }],
  ["0", { n: 0 }],
  [" 1 A7 ", { n: 1, code: "A7" }],
  ["1a7", { n: 1, code: "A7" }],
  ["1 #B12", { n: 1, code: "B12" }],
  ["2 A7 two\nlines", { n: 2, code: "A7", rest: "two\nlines" }],
  ["10 orders are late", undefined],
  ["1 more thing", undefined],
  ["1 A7b", undefined],
  ["1 A07", undefined],
  ["A7", undefined],
  ["12", undefined],
  ["", undefined],
])("%j", (text, want) => {
  expect(parseNumber(text)).toEqual(want as ReturnType<typeof parseNumber>);
});

test("a number and a code run that action, and say so", async () => {
  const r = rig();
  r.card(51);
  r.card(52);
  await r.say("1 A1");
  expect(takeRequests(r.store)).toEqual([51]);
  expect(r.last()?.text).toContain("shop-tickets #51");
  await r.say("1 a1");
  expect(takeRequests(r.store)).toEqual([51]);
  expect(r.last()?.text).toContain("Taken"); // what became of it, not a second run
  expect(r.asked).toEqual([]);
});

test("an unknown code or number says so and runs nothing", async () => {
  const r = rig();
  r.card(51);
  await r.say("1 Z9");
  expect(r.last()?.text).toContain("Z9");
  await r.say("7 A1");
  expect(r.last()).toMatchObject({ code: "A1" });
  expect(r.last()?.buttons.map((b) => b.n)).toEqual([1, 2, 3]);
  await r.say("0 A1");
  expect(takeRequests(r.store)).toEqual([]);
  expect(r.cmds).toEqual([]);
});

test("a reply takes two messages or one", async () => {
  const r = rig();
  r.card(51);
  r.card(52);
  await r.say("2 A1");
  expect(r.last()?.text).toContain("shop-tickets #51");
  expect(r.last()?.text).toContain("10 minutes");
  expect(r.bodies()).toEqual([]);
  await r.say("  I will fix it\ntoday");
  expect(r.bodies()).toEqual(["51 I will fix it\ntoday"]);
  expect(r.last()?.text).toBe("✅ Replied on GitHub · shop-tickets #51");
  await r.say("2 A2 done");
  expect(r.bodies()).toHaveLength(2);
  expect(r.bodies()[1]).toBe("52 done");
  await r.say("thanks"); // nothing is awaited any more
  expect(r.bodies()).toHaveLength(2);
  expect(r.asked).toEqual(["thanks"]);
});

test("words after an action that takes none run nothing", async () => {
  const r = rig();
  r.card(51);
  await r.say("1 A1 quickly");
  expect(takeRequests(r.store)).toEqual([]);
  expect(r.last()?.text).toContain("1 A1");
});

test("a bare number means the only open card of the last 30 minutes", async () => {
  const r = rig();
  r.card(50);
  r.st.now += 31 * MIN;
  r.card(51);
  await r.say("1");
  expect(takeRequests(r.store)).toEqual([51]);
});

test("a bare number asks when several cards or none could be meant", async () => {
  const r = rig();
  await r.say("1");
  expect(r.last()?.text).toContain("No message is waiting");
  r.card(51);
  r.card(52);
  await r.say("1");
  expect(r.last()?.text).toContain("A1 · shop-tickets #51");
  expect(r.last()?.text).toContain("A2 · shop-tickets #52");
  r.st.now += 31 * MIN;
  await r.say("1");
  expect(r.last()?.text).toContain("A1 · shop-tickets #51"); // old ones can still be named
  for (let i = 0; i < 6; i++) r.card(60 + i);
  await r.say("1");
  expect(r.last()?.text.match(/shop-tickets/g)).toHaveLength(5);
  expect(takeRequests(r.store)).toEqual([]);
});

test("a number alone is never posted while a reply is awaited", async () => {
  const r = rig();
  r.card(51);
  await r.say("2 A1");
  r.card(52);
  await r.say("1");
  expect(r.last()?.text).toContain("shop-tickets #51");
  expect(r.bodies()).toEqual([]);
  expect(takeRequests(r.store)).toEqual([]);
  await r.say("the reply"); // still awaited
  expect(r.bodies()).toEqual(["51 the reply"]);
});

test("0 cancels, and another number and code take its place", async () => {
  const r = rig();
  r.card(51);
  r.card(52);
  await r.say("0");
  expect(r.last()?.text).toContain("Nothing to cancel");
  await r.say("2 A1");
  await r.say("0");
  expect(r.last()?.text).toContain("nothing was posted");
  await r.say("not a reply");
  await r.say("2 A1");
  await r.say("1 A2");
  expect(takeRequests(r.store)).toEqual([52]);
  await r.say("not a reply either");
  expect(r.bodies()).toEqual([]);
  expect(r.asked).toEqual(["not a reply", "not a reply either"]);
});

test("a picture leaves the awaited reply alone", async () => {
  const r = rig();
  r.card(51);
  await r.say("2 A1");
  await r.say("");
  expect(r.last()?.text).toContain("Only text");
  await r.say("words");
  expect(r.bodies()).toEqual(["51 words"]);
});

test("messages that arrive late are judged by when they were sent", async () => {
  const r = rig();
  r.card(51);
  r.card(52);
  r.st.now += 180 * MIN;
  await r.say("2 A1", T0 + MIN);
  await r.say("in time", T0 + 2 * MIN);
  expect(r.bodies()).toEqual(["51 in time"]);
  await r.say("2 A2", T0 + 3 * MIN);
  await r.say("too late", T0 + 14 * MIN);
  expect(r.bodies()).toHaveLength(1);
  expect(r.last()?.text).toContain("too late");
  expect(r.last()?.buttons.map((b) => b.label)).toEqual(["Post to GitHub", "Ask the bot"]);
  await r.say(`1 ${r.last()?.code}`, T0 + 15 * MIN);
  expect(r.bodies()[1]).toBe("52 too late");
});

test("long after the wait a text is a question again; one sent before it never was a reply", async () => {
  const r = rig();
  r.card(51);
  await r.say("2 A1", T0 + 5 * MIN);
  await r.say("sent earlier", T0 + 4 * MIN);
  await r.say("much later", T0 + 80 * MIN);
  expect(r.bodies()).toEqual([]);
  expect(r.asked).toEqual(["sent earlier", "much later"]);
});

test("two messages handed over together are taken in order", async () => {
  const r = rig();
  r.card(51);
  await Promise.all([r.say("2 A1"), r.say("the reply")]);
  expect(r.bodies()).toEqual(["51 the reply"]);
});

test("a restart keeps the wait", async () => {
  const r = rig();
  r.card(51);
  await r.say("2 A1");
  r.restart();
  await r.say("the reply");
  expect(r.bodies()).toEqual(["51 the reply"]);
});

test("after a failed post the same number sends the kept text, and new words replace it", async () => {
  const r = rig();
  r.card(51);
  r.st.post = { code: 1, stderr: "HTTP 502" };
  await r.say("2 A1 first words");
  expect(r.last()?.text).toContain("HTTP 502");
  r.st.post = { code: 0, stderr: "" };
  await r.say("2 A1");
  expect(r.bodies()).toEqual(["51 first words", "51 first words"]);
  const s = rig();
  s.card(51);
  s.st.post = { code: 1, stderr: "HTTP 502" };
  await s.say("2 A1 first words");
  s.st.post = { code: 0, stderr: "" };
  await s.say("2 A1 better words");
  expect(s.bodies()[1]).toBe("51 better words");
});

test("a repo turned read-only in between gets nothing", async () => {
  const r = rig();
  r.card(51);
  await r.say("2 A1");
  r.st.profile = () =>
    profileWith({
      access: { "acme/shop-tickets": "read", "acme/shop-app": "write" },
      work: { enabled: false },
    });
  await r.say("the reply");
  expect(r.bodies()).toEqual([]);
  expect(r.last()?.text).toContain("may not write to acme/shop-tickets");
});

test("a chat with buttons is left as it is", async () => {
  const r = rig();
  r.card(51);
  await r.say("1 A1", undefined, "discord");
  expect(takeRequests(r.store)).toEqual([]);
  expect(r.asked).toEqual(["1 A1"]);
});

test.each(["12", "00", "0.", "1)", "A1 1", "A2", "1 A2.", "1, A2", "1 A 2", "1A02", "#A2"])(
  "%j is no reply: it is not posted, the wait goes on, and the way to post it is told",
  async (words) => {
    const r = rig();
    r.card(51);
    r.card(52);
    await r.say("2 A1");
    await r.say(words);
    expect(r.bodies()).toEqual([]);
    expect(takeRequests(r.store)).toEqual([]);
    expect(r.last()?.text).toContain(`2 A1 ${words}`);
    await r.say("the reply");
    expect(r.bodies()).toEqual(["51 the reply"]);
  },
);

test("a short reply without digits is still a reply", async () => {
  const r = rig();
  r.card(51);
  await r.say("2 A1");
  await r.say("👍");
  expect(r.bodies()).toEqual(["51 👍"]);
});

test("a text for a reply that is used up is offered, never called posted", async () => {
  const r = rig();
  const { actions } = r.card(51);
  await r.say("2 A1 first");
  await r.say("2 A1 second thought");
  expect(r.bodies()).toEqual(["51 first"]);
  expect(r.last()?.text).toContain("Post to shop-tickets #51?");
  expect(r.last()?.text).toContain("second thought");
  await r.say(`1 ${r.last()?.code}`);
  expect(r.bodies()).toEqual(["51 first", "51 second thought"]);
  // answered elsewhere while the text was typed
  const s = rig();
  const reply = s.card(51).actions[1]?.id as string;
  await s.say("2 A1");
  s.cards.finish(reply, "done", "✅ Replied on GitHub");
  await s.say("my words");
  expect(s.last()?.text).toContain("my words");
  expect(s.last()?.text).not.toContain("✅");
  expect(actions).toHaveLength(3);
});

test("a reply that starts like a pick of another card is asked about", async () => {
  const r = rig();
  r.card(51);
  r.card(52);
  await r.say("2 A1");
  await r.say("2 A2 paper size is wrong");
  await r.say("2 A4 paper size is wrong");
  expect(r.bodies()).toEqual([]);
  expect(r.last()?.text).toContain("shop-tickets #51");
  await r.say("the reply");
  expect(r.bodies()).toEqual(["51 the reply"]);
});

test("a code of a card that was never shown in this chat is unknown", async () => {
  const r = rig();
  r.cards.create(
    { repo: "acme/shop-tickets", number: 9, isPr: false, text: "Post?", url: "", events: [] },
    ["post", "ask"],
    "typed on Discord",
  );
  await r.say("1 A1");
  expect(r.bodies()).toEqual([]);
  expect(r.last()?.text).toContain("no message A1");
});

test("after a failed post the message says how to send the old or a new text", async () => {
  const r = rig();
  r.card(51);
  r.st.post = { code: 1, stderr: "HTTP 502" };
  await r.say("2 A1 first words");
  expect(r.last()?.text).toContain("2 A1 sends the same text again");
  expect(r.last()?.text).toContain("2 A1 <text>");
});

test("a lesson is saved by number, as proposed or in the owner's own words", async () => {
  const r = rig();
  const propose = (n: number) => {
    const x = r.cards.create(
      { repo: "acme/shop-tickets", number: n, isPr: false, text: "card", url: "u", events: [] },
      ["learn", "ignore"],
      `lesson ${n}`,
    );
    r.cards.sentAs(x.card.id, "zalo", `c${n}`);
  };
  propose(1);
  propose(2);
  await r.say("1 A1");
  await r.say(`1 A2 ${"x".repeat(301)}`);
  expect(r.last()?.text).toContain("300");
  await r.say("1 A2 my own\nwords");
  expect(r.learned).toEqual(["lesson 1", "my own words"]);
  await r.say("1 A2");
  expect(r.last()?.text).toContain("Lesson saved");
  await r.say("1 A2 better words");
  expect(r.learned).toHaveLength(2);
  expect(r.last()?.text).toContain("not saved");
});
