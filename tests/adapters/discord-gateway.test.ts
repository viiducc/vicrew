import { expect, test } from "bun:test";
import { DiscordChannel } from "../../src/adapters/notify/discord/channel";
import { runGateway, type SocketLike } from "../../src/adapters/notify/discord/gateway";
import { DiscordRest } from "../../src/adapters/notify/discord/rest";
import type { ChatHandlers, ChatInput } from "../../src/adapters/notify/types";

type Fake = SocketLike & { url: string; sent: { op: number; d: unknown }[]; closed?: number };
const tick = () => Bun.sleep(0);

/** Sockets the test speaks for, and timers it fires itself. */
function net() {
  const sockets: Fake[] = [];
  const timers: { ms: number; fire: () => void }[] = [];
  return {
    sockets,
    timers,
    connect: (url: string): SocketLike => {
      const s: Fake = {
        url,
        sent: [],
        send: (x) => void s.sent.push(JSON.parse(x)),
        close: (code) => {
          s.closed = code ?? 1000;
        },
        onmessage: null,
        onclose: null,
        onerror: null,
      };
      sockets.push(s);
      return s;
    },
    sleep: (ms: number) => new Promise<void>((fire) => timers.push({ ms, fire })),
    async fire(ms: number) {
      const i = timers.findIndex((t) => t.ms === ms);
      if (i < 0) throw new Error(`no timer of ${ms} ms among ${timers.map((t) => t.ms)}`);
      timers.splice(i, 1)[0]?.fire();
      await tick();
    },
    async say(m: object, at = sockets.length - 1) {
      sockets[at]?.onmessage?.({ data: JSON.stringify(m) });
      await tick();
    },
    async drop(code: number) {
      sockets.at(-1)?.onclose?.({ code });
      await tick();
    },
  };
}
const HELLO = { op: 10, d: { heartbeat_interval: 1000 } };
const READY = { op: 0, s: 1, t: "READY", d: { session_id: "S", resume_gateway_url: "wss://resume.example" } };

function gateway() {
  const n = net();
  const stop = new AbortController();
  const events: string[] = [];
  const done = runGateway({
    token: "T0KEN",
    intents: 4096,
    signal: stop.signal,
    log: () => {},
    onEvent: (t) => events.push(t),
    connect: n.connect,
    sleep: n.sleep,
    random: () => 0.5,
  });
  done.catch(() => {});
  return { ...n, stop, events, done };
}

test("identifies after Hello and keeps the heartbeat, with the last sequence number", async () => {
  const g = gateway();
  expect(g.sockets[0]?.url).toBe("wss://gateway.discord.gg/?v=10&encoding=json");
  await g.say(HELLO);
  expect(g.sockets[0]?.sent[0]).toMatchObject({ op: 2, d: { token: "T0KEN", intents: 4096 } });
  await g.say(READY);
  await g.say({ op: 0, s: 5, t: "MESSAGE_CREATE", d: {} });
  await g.fire(500);
  expect(g.sockets[0]?.sent[1]).toEqual({ op: 1, d: 5 });
  await g.say({ op: 11 });
  await g.fire(1000);
  expect(g.sockets[0]?.sent).toHaveLength(3);
  await g.say({ op: 1 });
  expect(g.sockets[0]?.sent).toHaveLength(4);
  expect(g.events).toEqual(["MESSAGE_CREATE"]);
});

test("a silent connection is closed and resumed", async () => {
  const g = gateway();
  await g.say(HELLO);
  await g.say(READY);
  await g.fire(500);
  await g.fire(1000); // no answer to the first heartbeat
  expect(g.sockets[0]?.closed).toBe(4000);
  await g.fire(1000);
  expect(g.sockets[1]?.url).toBe("wss://resume.example/?v=10&encoding=json");
  await g.say(HELLO);
  expect(g.sockets[1]?.sent[0]).toEqual({ op: 6, d: { token: "T0KEN", session_id: "S", seq: 1 } });
});

test("a connection that never says Hello is given up", async () => {
  const g = gateway();
  await g.fire(30_000);
  expect(g.sockets[0]?.closed).toBe(4000);
  await g.fire(1000);
  expect(g.sockets).toHaveLength(2);
});

test("resumes when asked to reconnect, starts over when the session is invalid", async () => {
  const g = gateway();
  await g.say(HELLO);
  await g.say(READY);
  await g.say({ op: 7 });
  await g.fire(1000);
  await g.say(HELLO);
  expect(g.sockets[1]?.sent[0]?.op).toBe(6);
  await g.say({ op: 9, d: false });
  await g.fire(3000);
  expect(g.sockets[2]?.url).toStartWith("wss://gateway.discord.gg");
  await g.say(HELLO);
  expect(g.sockets[2]?.sent[0]?.op).toBe(2);
});

test("waits longer after each failed try, and starts again from one second once connected", async () => {
  const g = gateway();
  for (const ms of [1000, 2000, 4000, 8000, 16_000, 32_000, 64_000, 120_000, 120_000]) {
    await g.drop(1006);
    await g.fire(ms);
  }
  await g.say(HELLO);
  await g.say(READY);
  await g.drop(1006);
  await g.fire(1000);
  expect(g.sockets).toHaveLength(11);
});

test("a refused token ends it, an abort ends it quietly", async () => {
  const g = gateway();
  await g.drop(4004);
  expect(g.done).rejects.toThrow("discord refused the bot token");
  expect(g.sockets).toHaveLength(1);
  const h = gateway();
  h.stop.abort();
  await h.done;
  expect(h.sockets[0]?.closed).toBe(1000);
});

function chat(form: ChatHandlers["form"] = () => undefined, onInput?: (i: ChatInput) => Promise<void>) {
  const n = net();
  const log: string[] = [];
  const order: { path?: string; body?: Record<string, unknown>; input?: ChatInput }[] = [];
  const rest = new DiscordRest({
    token: "T0KEN",
    fetch: (async (u: string, init: RequestInit) => {
      order.push({ path: u.replace("https://discord.com/api/v10", ""), body: JSON.parse(String(init.body)) });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch,
  });
  const ch = new DiscordChannel({
    rest,
    channelId: "77",
    ownerId: "9",
    log: (m) => log.push(m),
    gateway: { connect: n.connect, sleep: n.sleep },
  });
  const stop = new AbortController();
  void ch.start(
    {
      form,
      onInput: async (i) => {
        order.push({ input: i });
        await onInput?.(i);
      },
    },
    stop.signal,
  );
  const event = async (t: string, d: object) => {
    await n.say({ op: 0, s: 2, t, d });
    await Bun.sleep(1);
  };
  return { ...n, log, order, event };
}
const tap = { id: "i1", token: "tk", type: 3, channel_id: "77", user: { id: "9" }, message: { id: "m1" } };
const dm = { id: "m5", type: 0, channel_id: "77", author: { id: "9" }, content: "hello" };

test("a tap is acknowledged before it is handled", async () => {
  const c = chat();
  await c.event("INTERACTION_CREATE", { ...tap, data: { custom_id: "a1" } });
  expect(c.order).toEqual([
    { path: "/interactions/i1/tk/callback", body: { type: 6 } },
    { input: { kind: "button", actionId: "a1", messageRef: "m1" } },
  ]);
});

test("a button that needs text opens a text box; submitting it is the input", async () => {
  const c = chat(() => ({ title: "Reply to #128", label: "Text", value: "draft" }));
  await c.event("INTERACTION_CREATE", { ...tap, data: { custom_id: "a1" } });
  expect(c.order).toHaveLength(1);
  expect(c.order[0]?.body).toMatchObject({
    type: 9,
    data: {
      custom_id: "a1",
      title: "Reply to #128",
      components: [
        {
          type: 18,
          label: "Text",
          component: {
            type: 4,
            custom_id: "text",
            style: 2,
            required: true,
            max_length: 4000,
            value: "draft",
          },
        },
      ],
    },
  });
  await c.event("INTERACTION_CREATE", {
    ...tap,
    type: 5,
    data: {
      custom_id: "a1",
      components: [{ type: 18, component: { type: 4, custom_id: "text", value: "my\ntext" } }],
    },
  });
  expect(c.order.slice(1)).toEqual([
    { path: "/interactions/i1/tk/callback", body: { type: 6 } },
    { input: { kind: "form", actionId: "a1", messageRef: "m1", text: "my\ntext" } },
  ]);
});

test("a text and a native reply arrive as text", async () => {
  const c = chat();
  await c.event("MESSAGE_CREATE", dm);
  await c.event("MESSAGE_CREATE", {
    ...dm,
    type: 19,
    message_reference: { message_id: "m1" },
    referenced_message: { content: "the card" },
  });
  expect(c.order.map((o) => o.input)).toEqual([
    { kind: "text", text: "hello", messageRef: "m5" },
    { kind: "text", text: "hello", messageRef: "m5", repliedTo: "m1", repliedText: "the card" },
  ]);
});

test("nobody else is answered, and what they wrote is not logged", async () => {
  const c = chat();
  await c.event("INTERACTION_CREATE", { ...tap, user: { id: "666" }, data: { custom_id: "a1" } });
  await c.event("INTERACTION_CREATE", { ...tap, channel_id: "78", data: { custom_id: "a1" } });
  await c.event("MESSAGE_CREATE", { ...dm, author: { id: "666" }, content: "secret words" });
  await c.event("MESSAGE_CREATE", { ...dm, guild_id: "1", content: "secret words" });
  expect(c.order).toEqual([]);
  expect(c.log).toHaveLength(4);
  expect(c.log.join()).not.toContain("secret");
  await c.event("MESSAGE_CREATE", { ...dm, author: { id: "5", bot: true } }); // its own messages come back
  await c.event("MESSAGE_CREATE", { ...dm, type: 6 }); // "pinned a message"
  expect(c.log).toHaveLength(4);
  expect(c.order).toEqual([]);
});

test("a slow or failing input does not hold back the next one", async () => {
  let n = 0;
  const c = chat(undefined, () => (n++ ? Promise.reject(new Error("boom")) : new Promise(() => {})));
  await c.event("MESSAGE_CREATE", dm);
  await c.event("MESSAGE_CREATE", dm);
  await c.event("INTERACTION_CREATE", { ...tap, data: { custom_id: "a1" } });
  expect(c.order.filter((o) => o.input)).toHaveLength(3);
  expect(c.log.join()).toContain("boom");
});

test("a resume address that stays dead is given up for the main one", async () => {
  const g = gateway();
  await g.say(HELLO);
  await g.say(READY);
  for (const ms of [1000, 2000, 4000]) {
    await g.drop(1006);
    await g.fire(ms);
  }
  expect(g.sockets[2]?.url).toStartWith("wss://resume.example");
  expect(g.sockets[3]?.url).toStartWith("wss://gateway.discord.gg");
  await g.say(HELLO);
  expect(g.sockets[3]?.sent[0]?.op).toBe(2);
});
