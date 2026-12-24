import { expect, test } from "bun:test";
import { DiscordChannel } from "../../src/adapters/notify/discord/channel";
import { toDiscord } from "../../src/adapters/notify/discord/render";
import { DiscordRest } from "../../src/adapters/notify/discord/rest";
import { bold } from "../../src/core/style";

type Call = { method: string; path: string; auth: string | null; body: Record<string, unknown> };
function rig(replies: (Response | Error)[] = []) {
  const calls: Call[] = [];
  const slept: number[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({
      method: init.method ?? "GET",
      path: url.replace("https://discord.com/api/v10", ""),
      auth: new Headers(init.headers).get("authorization"),
      body: init.body ? JSON.parse(String(init.body)) : {},
    });
    const r = replies.shift() ?? new Response(JSON.stringify({ id: `m${calls.length}` }));
    if (r instanceof Error) throw r;
    return r;
  }) as unknown as typeof fetch;
  const rest = new DiscordRest({ token: "T0KEN", fetch: f, sleep: async (ms) => void slept.push(ms) });
  return {
    calls,
    slept,
    rest,
    ch: new DiscordChannel({ rest, channelId: "77", ownerId: "9", log: () => {} }),
  };
}
const limited = (s: number) =>
  new Response(JSON.stringify({ message: "slow down", retry_after: s, global: false }), { status: 429 });

test("untrusted text cannot format, link or mention", () => {
  expect(toDiscord(`${bold("a*b")} [Open](http://bad.example) <@1> \`x\``)).toBe(
    "**a\\*b** \\[Open\\](http://bad.example) \\<@1> \\`x\\`",
  );
});

test("a link of our own keeps its underscores", () => {
  const url = "https://github.com/acme/shop_web/pull/1";
  expect(toDiscord(url)).toBe(url);
});

test("the start of a line cannot become a heading, quote or list", () => {
  expect(toDiscord(`# a\n- b\n> c\n1. d\n${bold("#5 e")}\n  -# f`)).toBe(
    "\\# a\n\\- b\n\\> c\n1\\. d\n**\\#5 e**\n  \\-# f",
  );
});

test("messages mention nobody and show no link previews", async () => {
  const { ch, calls } = rig();
  expect(await ch.send("hi")).toEqual({ ok: true });
  expect(calls).toEqual([
    {
      method: "POST",
      path: "/channels/77/messages",
      auth: "Bot T0KEN",
      body: { content: "hi", allowed_mentions: { parse: [] }, flags: 4 },
    },
  ]);
});

test("the length limit counts the escaped text", async () => {
  const { ch, calls } = rig();
  await ch.send("_".repeat(1500));
  const parts = calls.map((c) => String(c.body.content));
  expect(parts).toHaveLength(2);
  for (const p of parts) expect(p.length).toBeLessThanOrEqual(2000);
  expect(parts.join("")).toBe("\\_".repeat(1500));
  expect(ch.split("_".repeat(1500))).toHaveLength(2);
});

test("a card has its action buttons and a link button, and can answer a message", async () => {
  const { ch, calls } = rig();
  const card = { text: "hello", url: "https://x/1", buttons: [{ id: "a1", label: "Fix", n: 1 }] };
  expect(await ch.sendCard(card, { key: "k1", replyTo: "55" })).toEqual({ ok: true, messageRef: "m1" });
  expect(calls[0]?.body).toMatchObject({
    content: "hello",
    nonce: "k1",
    enforce_nonce: true,
    message_reference: { message_id: "55", fail_if_not_exists: false },
    components: [
      {
        type: 1,
        components: [
          { type: 2, style: 2, label: "Fix", custom_id: "a1" },
          { type: 2, style: 5, label: "GitHub", url: "https://x/1" },
        ],
      },
    ],
  });
});

test("updating a card replaces its text and buttons", async () => {
  const { ch, calls } = rig();
  await ch.updateCard("m9", { text: "done", url: "https://x/1", buttons: [] });
  await ch.updateCard("m9", { text: "done", buttons: [] });
  expect(calls[0]).toMatchObject({ method: "PATCH", path: "/channels/77/messages/m9" });
  expect(calls[0]?.body.components).toMatchObject([{ components: [{ style: 5 }] }]);
  expect(calls[1]?.body.components).toEqual([]);
});

test("a rate limit is waited out, up to three times and 30 seconds", async () => {
  const a = rig([limited(1.5)]);
  expect((await a.ch.send("x")).ok).toBe(true);
  expect(a.slept).toEqual([1500]);
  const b = rig([limited(1), limited(1), limited(1), limited(1)]);
  expect((await b.ch.send("x")).ok).toBe(false);
  expect(b.calls).toHaveLength(4);
  const c = rig([limited(31)]);
  expect((await c.ch.send("x")).ok).toBe(false);
  expect(c.slept).toEqual([]);
});

test("a network error is tried again only where a repeat cannot send twice", async () => {
  const a = rig([new Error("reset")]);
  expect((await a.ch.sendCard({ text: "x", buttons: [] }, { key: "k" })).ok).toBe(true);
  expect(a.calls.map((c) => c.body.nonce)).toEqual(["k", "k"]);
  const b = rig([new Error("reset")]);
  await b.rest.call("POST", "/channels/77/messages", { content: "x" });
  expect(b.calls).toHaveLength(1);
});

test("errors say what Discord answered and never contain the token", async () => {
  const a = rig([
    new Response('{"message":"Cannot send messages to this user T0KEN","code":50007}', { status: 403 }),
  ]);
  const r = await a.ch.send("x");
  expect(r.error).toBe("discord HTTP 403: Cannot send messages to this user <token> (50007)");
  const b = rig([new Error("bad T0KEN")]);
  expect((await b.ch.send("x")).error).not.toContain("T0KEN");
});

test("a card too long for one message loses the middle, never its headline or its last lines", async () => {
  const { ch, calls } = rig();
  await ch.updateCard("m9", {
    text: `${bold("Post to #128?")}\n\n${"*".repeat(1500)}`,
    foot: "✅ Replied on GitHub",
    buttons: [],
  });
  const c = String(calls[0]?.body.content);
  expect(c.length).toBeLessThanOrEqual(2000);
  expect(c.length).toBeGreaterThan(1900);
  expect(c).toStartWith("**Post to #128?**\n\n\\*");
  expect(c).toEndWith("…\n\n✅ Replied on GitHub");
});
