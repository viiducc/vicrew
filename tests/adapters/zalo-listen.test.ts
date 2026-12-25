import { expect, test } from "bun:test";
import { ChatRefused } from "../../src/adapters/notify/refused";
import type { ChatInput } from "../../src/adapters/notify/types";
import { ZaloNotifier } from "../../src/adapters/notify/zalo";

const update = (id: string, text?: string, over: object = {}, event = "message.text.received") => ({
  event_name: event,
  message: {
    message_id: id,
    date: 1_750_000_000_000,
    from: { id: "me", is_bot: false },
    chat: { id: "me", chat_type: "PRIVATE" },
    ...(text === undefined ? {} : { text }),
    ...over,
  },
});
type Step = unknown | Error | ((signal: AbortSignal) => Promise<Response>);
const quiet = { ok: false, error_code: 408, description: "Request timeout" };

/** Plays the answers to getUpdates one by one, then stops the listener. */
function rig(steps: Step[], o: { seen?: string[]; tick?: number; onInput?: () => Promise<void> } = {}) {
  const got: ChatInput[] = [];
  const logs: string[] = [];
  const waits: number[] = [];
  const bodies: unknown[] = [];
  const stop = new AbortController();
  let seen = o.seen ?? [];
  let clock = 0;
  const fake = (async (url: string, init: RequestInit) => {
    expect(url).toEndWith("/botT0KEN/getUpdates");
    bodies.push(JSON.parse(String(init.body)));
    if (!steps.length) {
      stop.abort();
      throw new Error("aborted");
    }
    clock += o.tick ?? 30_000;
    const s = steps.shift();
    if (s instanceof Error) throw s;
    if (typeof s === "function") return s(init.signal);
    return s instanceof Response ? s : new Response(JSON.stringify(s));
  }) as unknown as typeof fetch;
  const z = new ZaloNotifier({
    token: "T0KEN",
    chatId: "me",
    fetch: fake,
    log: (m) => void logs.push(m),
    sleep: async (ms) => void waits.push(ms),
    now: () => clock,
    seen: {
      get: () => seen,
      set: (x) => {
        seen = x;
      },
    },
  });
  const run = () =>
    z.start(
      {
        form: () => undefined,
        onInput: async (i) => {
          got.push(i);
          await o.onInput?.();
        },
      },
      stop.signal,
    );
  return { run, got, logs, waits, bodies, stop, seen: () => seen };
}
const texts = (xs: ChatInput[]) => xs.map((i) => (i.kind === "text" ? i.text : i.kind));

test("one update and a list of updates are both read, with the time they were sent", async () => {
  const r = rig([
    { ok: true, result: update("1", "hi") },
    { ok: true, result: [update("2", "two"), update("3", "three")] },
  ]);
  await r.run();
  expect(r.got[0]).toEqual({ kind: "text", text: "hi", messageRef: "1", at: 1_750_000_000_000 });
  expect(texts(r.got)).toEqual(["hi", "two", "three"]);
  expect(r.bodies[0]).toEqual({ timeout: "30" });
  expect(r.waits).toEqual([]);
});

test("only the owner's private chat is heard, and what others wrote is not logged", async () => {
  const r = rig([
    { ok: true, result: update("1", "secret-1", { chat: { id: "other", chat_type: "PRIVATE" } }) },
    { ok: true, result: update("2", "secret-2", { chat: { id: "me", chat_type: "GROUP" } }) },
    { ok: true, result: update("3", "secret-3", { from: { id: "me", is_bot: true } }) },
  ]);
  await r.run();
  expect(r.got).toEqual([]);
  expect(r.logs).toHaveLength(3);
  expect(r.logs.join()).not.toContain("secret");
});

test("a sticker, or a message Zalo keeps to itself, arrives as empty text", async () => {
  const r = rig([
    { ok: true, result: update("1", undefined, { sticker: "x" }, "message.sticker.received") },
    { ok: true, result: update("2", undefined, {}, "message.unsupported.received") },
  ]);
  await r.run();
  expect(texts(r.got)).toEqual(["", ""]);
});

test("a message with a link carries its words in the caption, a photo stays empty", async () => {
  const link = {
    link_url: "https://example.com",
    title: "Example Domain",
    description: "",
    thumbnail_url: "",
  };
  const r = rig([
    {
      ok: true,
      result: update(
        "1",
        undefined,
        { ...link, caption: "see https://example.com" },
        "message.link.received",
      ),
    },
    { ok: true, result: update("2", undefined, { ...link, caption: "" }, "message.link.received") },
    { ok: true, result: update("3", undefined, { caption: "look at this" }, "message.image.received") },
  ]);
  await r.run();
  expect(texts(r.got)).toEqual(["see https://example.com", "https://example.com", ""]);
});

test("a message is handled once, also after a restart, and old ids are forgotten", async () => {
  const again = { ok: true, result: update("7", "x") };
  const r = rig([again, again]);
  await r.run();
  expect(r.got).toHaveLength(1);
  const s = rig([again], { seen: r.seen() });
  await s.run();
  expect(s.got).toEqual([]);
  const many = rig([{ ok: true, result: Array.from({ length: 250 }, (_, i) => update(`n${i}`, "x")) }]);
  await many.run();
  expect(many.seen()).toHaveLength(200);
  expect(many.seen().at(-1)).toBe("n249");
});

test("a quiet poll is followed by the next one, without a word in the log", async () => {
  const timeout = Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });
  const r = rig([quiet, new Response(JSON.stringify(quiet), { status: 408 }), { ok: true }, timeout]);
  await r.run();
  expect(r.bodies).toHaveLength(5);
  expect(r.logs).toEqual([]);
  expect(r.waits).toEqual([]);
});

test("a server that answers at once with nothing new is not hammered", async () => {
  const old = { ok: true, result: update("1", "x") };
  const r = rig([quiet, old, old], { tick: 10 });
  await r.run();
  expect(r.waits).toEqual([1000, 1000]); // the first `old` was new
});

test("errors wait longer each time and never show the token; a good poll starts over", async () => {
  const bad = new Error("connect https://bot-api.zaloplatforms.com/botT0KEN/getUpdates failed");
  const r = rig([
    ...Array.from({ length: 6 }, () => bad),
    quiet,
    new Response("oops T0KEN", { status: 500 }),
    { ok: false, error_code: 409, description: "webhook is set" },
  ]);
  await r.run();
  expect(r.waits.map((w) => w / 1000)).toEqual([5, 10, 20, 40, 80, 120, 5, 10]);
  expect(r.logs.join()).not.toContain("T0KEN");
  expect(r.logs.join()).toContain("webhook is set");
});

test("a refused token ends listening", async () => {
  await expect(rig([{ ok: false, error_code: 401 }]).run()).rejects.toBeInstanceOf(ChatRefused);
  await expect(rig([new Response("{}", { status: 401 })]).run()).rejects.toBeInstanceOf(ChatRefused);
});

test("a slow or failing answer does not hold up the next poll", async () => {
  const slow = rig(
    [
      { ok: true, result: update("1", "a") },
      { ok: true, result: update("2", "b") },
    ],
    {
      onInput: () => new Promise(() => {}),
    },
  );
  await slow.run();
  expect(slow.got).toHaveLength(2);
  const broken = rig([{ ok: true, result: update("1", "private words") }], {
    onInput: async () => {
      throw new Error("boom");
    },
  });
  await broken.run();
  expect(broken.logs).toEqual(["zalo: input not handled: boom"]);
});

test("stopping ends a poll that is still waiting", async () => {
  const r = rig([
    (signal: AbortSignal) =>
      new Promise((_, no) => signal.addEventListener("abort", () => no(new Error("aborted")))),
  ]);
  const done = r.run();
  await Bun.sleep(5);
  r.stop.abort();
  await done;
  expect(r.logs).toEqual([]);
});
