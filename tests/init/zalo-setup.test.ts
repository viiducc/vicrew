import { expect, test } from "bun:test";
import { getMe, waitForChatId } from "../../src/init/zalo-setup";

const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

test("getMe ok:true on a valid token, ok:false with redacted error otherwise", async () => {
  const good = (async () => json({ ok: true, result: { id: "1" } })) as unknown as typeof fetch;
  expect((await getMe("TKN", good)).ok).toBe(true);
  const bad = (async () =>
    json({ ok: false, description: "Unauthorized TKN", error_code: 401 })) as unknown as typeof fetch;
  const r = await getMe("TKN", bad);
  expect(r.ok).toBe(false);
  expect(r.error).not.toContain("TKN");
});

test("waitForChatId deletes the webhook, then returns the chat id of the first message", async () => {
  const urls: string[] = [];
  let polls = 0;
  const f = (async (url: string) => {
    urls.push(url.replace(/bot[^/]+/, "bot<t>"));
    if (url.endsWith("/getUpdates")) {
      polls++;
      return polls < 2
        ? json({ ok: false, error_code: 408, description: "timeout" })
        : json({
            ok: true,
            result: {
              event_name: "message.text.received",
              message: { chat: { id: "abc123", chat_type: "PRIVATE" }, text: "hi" },
            },
          });
    }
    return json({ ok: true });
  }) as unknown as typeof fetch;
  const id = await waitForChatId("T", { fetch: f, timeoutMs: 5000, sleep: async () => {} });
  expect(id).toBe("abc123");
  expect(urls[0]).toContain("/deleteWebhook");
});

test("waitForChatId gives up after the timeout and returns undefined", async () => {
  let now = 0;
  const f = (async () => json({ ok: false, error_code: 408 })) as unknown as typeof fetch;
  const id = await waitForChatId("T", {
    fetch: f,
    timeoutMs: 100,
    sleep: async () => {
      now += 60;
    },
    now: () => now,
  });
  expect(id).toBeUndefined();
});
