import { expect, test } from "bun:test";
import type { SocketLike } from "../../src/adapters/notify/discord/gateway";
import { checkDiscord, pairDiscord } from "../../src/init/discord-setup";

const tick = () => Bun.sleep(1);

test("pairing takes the person and chat that sent exactly the code", async () => {
  let ws: SocketLike | undefined;
  const got = pairDiscord({
    token: "T",
    code: "123456",
    net: {
      connect: () => {
        ws = { send: () => {}, close: () => {}, onmessage: null, onclose: null, onerror: null };
        return ws;
      },
    },
  });
  const say = async (d: object) => {
    ws?.onmessage?.({ data: JSON.stringify({ op: 0, s: 1, t: "MESSAGE_CREATE", d }) });
    await tick();
  };
  await tick();
  const m = { id: "m", type: 0, channel_id: "77", author: { id: "9" }, content: " 123456 " };
  await say({ ...m, content: "654321", author: { id: "1" } });
  await say({ ...m, guild_id: "5", author: { id: "2" } });
  await say({ ...m, author: { id: "3", bot: true } });
  await say(m);
  expect(await got).toEqual({ ownerId: "9", channelId: "77" });
});

test("pairing gives up after a while", async () => {
  const net = {
    connect: (): SocketLike => ({
      send: () => {},
      close: () => {},
      onmessage: null,
      onclose: null,
      onerror: null,
    }),
  };
  expect(await pairDiscord({ token: "T", code: "1", net, timeoutMs: 10 })).toBeUndefined();
});

test("a token is checked and gives the invite link; an error does not show it", async () => {
  const answer = (body: string, status = 200) =>
    (async () => new Response(body, { status })) as unknown as typeof fetch;
  expect(await checkDiscord("T0KEN", answer('{"id":"42"}'))).toEqual({
    ok: true,
    invite: "https://discord.com/oauth2/authorize?client_id=42&scope=bot&permissions=0",
  });
  const bad = await checkDiscord("T0KEN", answer('{"message":"401 T0KEN"}', 401));
  expect(bad.ok).toBe(false);
  expect(JSON.stringify(bad)).not.toContain("T0KEN");
  const elsewhere = await checkDiscord(
    "T0KEN",
    answer('{"id":"42","interactions_endpoint_url":"https://x"}'),
  );
  expect(elsewhere).toMatchObject({ ok: false, error: expect.stringContaining("Interactions Endpoint URL") });
});
