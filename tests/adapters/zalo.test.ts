import { expect, test } from "bun:test";
import { splitMessage, ZaloNotifier } from "../../src/adapters/notify/zalo";
import { bold, styled } from "../../src/core/style";

test("splitMessage keeps parts <=2000, splits on newline, preserves order and content", () => {
  const lines = Array.from({ length: 120 }, (_, i) => `line ${i} ${"x".repeat(40)}`);
  const text = lines.join("\n");
  const parts = splitMessage(text);
  expect(parts.length).toBeGreaterThan(1);
  for (const p of parts) {
    expect(p.length).toBeLessThanOrEqual(2000);
    expect(p.length).toBeGreaterThan(0);
  }
  expect(parts.join("\n")).toBe(text);
});

test("splitMessage hard-splits a single 5000-char line", () => {
  const parts = splitMessage("a".repeat(5000));
  expect(parts.map((p) => p.length)).toEqual([2000, 2000, 1000]);
});

test("counts characters not bytes (Vietnamese + emoji)", () => {
  const s = "Hôm qua đã làm xong ✅".repeat(90); // 2k+ chars, many multi-byte
  for (const p of splitMessage(s)) expect([...p].length).toBeLessThanOrEqual(2000);
  const emoji = "😀".repeat(2500);
  for (const p of splitMessage(emoji)) expect([...p].length).toBeLessThanOrEqual(2000);
  expect(splitMessage(emoji).join("")).toBe(emoji);
});

test("send posts {chat_id,text} to /bot<token>/sendMessage per part", async () => {
  const calls: { url: string; body: unknown }[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  const n = new ZaloNotifier({ token: "T0KEN", chatId: "42", fetch: fake });
  const r = await n.send(`${"a".repeat(2000)}\nb`);
  expect(r.ok).toBe(true);
  expect(calls).toHaveLength(2);
  expect(calls[0]?.url).toBe("https://bot-api.zaloplatforms.com/botT0KEN/sendMessage");
  expect(calls[0]?.body).toEqual({ chat_id: "42", text: "a".repeat(2000) });
  expect(calls[1]?.body).toEqual({ chat_id: "42", text: "b" });
});

test("send returns ok:false without leaking the token, and never throws", async () => {
  const boom = (async () => {
    throw new Error("connect to https://bot-api.zaloplatforms.com/botSECRET/sendMessage failed");
  }) as unknown as typeof fetch;
  const r1 = await new ZaloNotifier({ token: "SECRET", chatId: "1", fetch: boom }).send("hi");
  expect(r1.ok).toBe(false);
  expect(r1.error).not.toContain("SECRET");
  const http = (async () => new Response("bad SECRET", { status: 500 })) as unknown as typeof fetch;
  const r2 = await new ZaloNotifier({ token: "SECRET", chatId: "1", fetch: http }).send("hi");
  expect(r2.ok).toBe(false);
  expect(r2.error).not.toContain("SECRET");
});

test("splitMessage preserves blank lines (leading, middle, trailing)", () => {
  const text = "\nfirst\n\nsecond\n";
  expect(splitMessage(text).join("\n")).toBe(text);
});

test("send never posts an empty part", async () => {
  const bodies: string[] = [];
  const fake = (async (_u: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)).text);
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  const n = new ZaloNotifier({ token: "t", chatId: "1", fetch: fake });
  expect((await n.send("\n\n")).ok).toBe(true);
  expect(bodies).toEqual([]);
});

test("parts are measured in UTF-16 units (conservative for emoji)", () => {
  for (const p of splitMessage("😀".repeat(2500))) expect(p.length).toBeLessThanOrEqual(2000);
});

test("HTTP 200 with ok:false in the JSON body is a failure", async () => {
  const f = (async () =>
    new Response(JSON.stringify({ ok: false, description: "chat not found", error_code: 400 }), {
      status: 200,
    })) as unknown as typeof fetch;
  const r = await new ZaloNotifier({ token: "TKN-12345", chatId: "1", fetch: f }).send("hi");
  expect(r.ok).toBe(false);
  expect(r.error).toContain("chat not found");
});

test("styles are sent as text_styles with offsets into the plain text of each part", async () => {
  const bodies: Record<string, unknown>[] = [];
  const fake = (async (_u: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  const n = new ZaloNotifier({ token: "t", chatId: "1", fetch: fake });
  await n.send(`🔴 ${styled("bad", "Lỗi")}\n${"a".repeat(1990)}\n${bold("Hết")} rồi`);
  expect(bodies[0]?.text).toStartWith("🔴 Lỗi\n");
  expect(bodies[0]?.text_styles).toEqual([{ start: 3, len: 3, st: ["b", "c_db342e"] }]);
  expect(bodies.at(-1)).toEqual({
    chat_id: "1",
    text: "Hết rồi",
    text_styles: [{ start: 0, len: 3, st: ["b"] }],
  });
});

test("a card is sent as its text and link: Zalo has no buttons", async () => {
  const bodies: { text: string }[] = [];
  const fake = (async (_: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response("{}");
  }) as unknown as typeof fetch;
  const n = new ZaloNotifier({ token: "t", chatId: "1", fetch: fake });
  await n.sendCard({ text: "a", url: "https://x/1", buttons: [{ id: "i", label: "Fix", n: 1 }] });
  expect(bodies.map((b) => b.text)).toEqual(["a\n\nhttps://x/1"]);
});

test("a card ends with what to type for each action; without a code it looks as before", async () => {
  const bodies: { text: string }[] = [];
  const fake = (async (_: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ ok: true, result: { message_id: `m${bodies.length}` } }));
  }) as unknown as typeof fetch;
  const buttons = [
    { id: "x", label: "Take it", n: 1 },
    { id: "y", label: "Reply", n: 2, words: "needed" as const },
    { id: "z", label: "Save lesson", n: 3, words: "optional" as const },
  ];
  const card = { text: "a", url: "https://x/1", code: "A7", buttons };
  const en = new ZaloNotifier({ token: "t", chatId: "1", lang: "en", fetch: fake });
  expect(await en.sendCard(card)).toEqual({ ok: true, messageRef: "m1" });
  await new ZaloNotifier({ token: "t", chatId: "1", fetch: fake }).sendCard(card);
  await en.sendCard({ ...card, code: undefined });
  await en.sendCard({ ...card, buttons: [] });
  expect(bodies.map((b) => b.text)).toEqual([
    "a\n\nhttps://x/1\n\nSend 1 A7 → Take it\nSend 2 A7 <text> → Reply\nSend 3 A7 → Save lesson (add words to change it)",
    "a\n\nhttps://x/1\n\nNhắn 1 A7 → Take it\nNhắn 2 A7 <nội dung> → Reply\nNhắn 3 A7 → Save lesson (thêm chữ phía sau để sửa lại lời)",
    "a\n\nhttps://x/1",
    "a\n\nhttps://x/1",
  ]);
  expect(await en.sendCard({ ...card, text: "b".repeat(2500) })).toMatchObject({ messageRef: "m7" }); // the last part
});

test("typing never fails loudly", async () => {
  const calls: string[] = [];
  const fake = (async (u: string, init: RequestInit) => {
    calls.push(`${u.split("/").at(-1)} ${init.body}`);
    throw new Error("offline");
  }) as unknown as typeof fetch;
  await new ZaloNotifier({ token: "t", chatId: "1", fetch: fake }).typing();
  expect(calls).toEqual(['sendChatAction {"chat_id":"1","action":"typing"}']);
});

test("a card that arrived without an id gets one, so it is known to be in this chat", async () => {
  const f = (async () => new Response("{}")) as unknown as typeof fetch;
  const z = new ZaloNotifier({ token: "t", chatId: "1", fetch: f });
  const [a, b] = [await z.sendCard({ text: "a", buttons: [] }), await z.sendCard({ text: "a", buttons: [] })];
  expect(a.messageRef).toBeTruthy();
  expect(a.messageRef).not.toBe(b.messageRef);
  expect(await z.send("a")).toEqual({ ok: true });
});
