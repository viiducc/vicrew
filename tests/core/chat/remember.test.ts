import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Channel } from "../../../src/adapters/notify/types";
import type { ChatDeps } from "../../../src/core/chat/actions";
import { Cards } from "../../../src/core/chat/cards";
import { withNumbers } from "../../../src/core/chat/numbers";
import { parseMemory, withMemory } from "../../../src/core/chat/remember";
import { ProfileSchema } from "../../../src/core/config";
import { Memory } from "../../../src/core/memory";
import { Store } from "../../../src/core/state";

test.each([
  ["nhớ: trả lời lịch sự", { do: "add", text: "trả lời lịch sự" }],
  ["NHO : dùng bun", { do: "add", text: "dùng bun" }],
  ["Nhớ: xem https://example.com".normalize("NFD"), { do: "add", text: "xem https://example.com" }],
  ["remember: use bun", { do: "add", text: "use bun" }],
  ["quen m3", { do: "remove", id: "M3" }],
  ["Quên  M12", { do: "remove", id: "M12" }],
  ["forget M3", { do: "remove", id: "M3" }],
  ["bộ nhớ", { do: "list" }],
  [" Memory ", { do: "list" }],
])("%s is a command", (text, want) => {
  expect(parseMemory(text)).toEqual(want as ReturnType<typeof parseMemory>);
});

test.each(["nhớ gọi khách nhé", "remember to call", "quên mất rồi", "quên M3 đi", "bộ nhớ máy đầy", "nhớ:"])(
  "%s is not a command",
  (text) => {
    expect(parseMemory(text)).toBeUndefined();
  },
);

function rig(lang: "vi" | "en" = "en") {
  const store = new Store(":memory:");
  const now = Date.UTC(2026, 11, 25);
  const cards = new Cards(store, () => now);
  const sent: string[] = [];
  const cmds: string[][] = [];
  const asked: string[] = [];
  const channel: Channel = {
    name: "zalo",
    numbered: true,
    split: (t) => [t],
    send: async (t) => {
      sent.push(t);
      return { ok: true };
    },
    sendCard: async (c) => {
      sent.push(c.text);
      return { ok: true, messageRef: `z${sent.length}` };
    },
  };
  const deps: ChatDeps = {
    profile: () =>
      ProfileSchema.parse({
        name: "t",
        tracker: { type: "github", repo: "acme/tickets" },
        vcs: { type: "github", repos: ["acme/app"], integrationBranch: "develop" },
        access: { "acme/tickets": "comment" },
        chat: { enabled: true },
      }),
    lang,
    store,
    cards,
    channels: [channel],
    runner: async (c) => {
      cmds.push(c);
      return { code: 0, stdout: "", stderr: "" };
    },
    now: () => now,
    log: () => {},
    text: async (i) => void asked.push(i.text),
  };
  const memory = new Memory(mkdtempSync(join(tmpdir(), "vicrew-r-")));
  const d = withMemory(withNumbers(deps), memory);
  const say = (text: string) => d.text?.({ kind: "text", channel: "zalo", text, messageRef: "o" });
  const card = () => {
    const c = cards.create(
      { repo: "acme/tickets", number: 5, isPr: false, text: "t", url: "u", events: [] },
      ["reply", "ignore"],
    ).card;
    cards.sentAs(c.id, "zalo", "c5");
    return c.code;
  };
  return { say, sent, cmds, asked, memory, card };
}

test("the answer says what was stored and its id, and no model is asked", async () => {
  const r = rig();
  await r.say("remember: use bun");
  expect(r.sent[0]).toContain("M1");
  expect(r.sent[0]).toContain("use bun");
  await r.say("memory");
  expect(r.sent[1]).toContain("M1 · use bun");
  expect(r.sent[1]).toContain("/2200");
  await r.say("forget M1");
  expect(r.sent[2]).toContain("use bun");
  await r.say("forget M1");
  expect(r.sent[3]).toContain("no M1");
  await r.say("memory");
  expect(r.sent[4]).toContain("remember: ");
  expect(r.asked).toEqual([]);
  expect(r.memory.list()).toEqual([]);
});

test("a refusal says why; a full memory shows what could go", async () => {
  const r = rig("vi");
  await r.say(`nhớ: ${"x".repeat(301)}`);
  expect(r.sent.at(-1)).toContain("300");
  await r.say(`nhớ: ghp_${"a".repeat(36)}`);
  expect(r.sent.at(-1)).not.toContain("ghp_");
  for (let i = 0; i < 8; i++) await r.say(`nhớ: ${i} ${"y".repeat(290)}`);
  expect(r.sent.at(-1)).toContain("quên M1");
  expect(r.sent.at(-1)).toContain("M2 · 1 yyy");
  expect(r.sent.at(-1)?.length).toBeLessThan(2000);
});

test("a command during an awaited reply is stored, not posted, and the reply is still awaited", async () => {
  const r = rig();
  await r.say(`1 ${r.card()}`);
  await r.say("remember: use bun");
  expect(r.cmds).toEqual([]);
  expect(r.memory.list()).toHaveLength(1);
  await r.say("the reply");
  expect(r.cmds).toHaveLength(1);
  expect(r.cmds[0]?.at(-1)).toStartWith("--body=the reply");
});

test("anything else is passed on", async () => {
  const r = rig();
  await r.say("remember to call");
  expect(r.asked).toEqual(["remember to call"]);
});

test.each([
  "forget M1.",
  "quên M1 đi",
  "quên M1, M2",
  "quen m 1",
  "nhớ:",
  "ghi nhớ: khách A nợ 5 triệu",
  "nhớ - khách A",
  "bộ nhớ?",
  "please remember: x",
])("%s is not posted while a reply is awaited", async (near) => {
  const r = rig();
  await r.say(`1 ${r.card()}`);
  await r.say(near);
  expect(r.cmds).toEqual([]);
  expect(r.asked).toEqual([]);
  expect(r.sent.at(-1)).toContain("Nothing was posted");
  expect(r.sent.at(-1)).not.toContain(near); // no hint that would post it
  await r.say("the reply");
  expect(r.cmds).toHaveLength(1);
});

test.each([
  "nhớ gọi khách nhé",
  "remember to call them",
  "quên mất, để mai",
  "Fixed. Note: memory use is lower",
])("%s is an ordinary reply", async (reply) => {
  const r = rig();
  await r.say(`1 ${r.card()}`);
  await r.say(reply);
  expect(r.cmds).toHaveLength(1);
});

test("an answer about the memory says when a reply is still awaited", async () => {
  const r = rig();
  await r.say("remember: one");
  expect(r.sent.at(-1)).not.toContain("awaited");
  await r.say(`1 ${r.card()}`);
  await r.say("remember: two");
  expect(r.sent.at(-1)).toContain("tickets #5 is still awaited");
  await r.say("0");
  await r.say("memory");
  expect(r.sent.at(-1)).not.toContain("awaited");
});
