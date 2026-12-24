import { randomInt } from "node:crypto";
import { DiscordChannel } from "../adapters/notify/discord/channel";
import { type GatewayNet, runGateway } from "../adapters/notify/discord/gateway";
import { DiscordRest } from "../adapters/notify/discord/rest";
import type { WizardIO } from "./wizard";

export type DiscordSetup = {
  check(token: string): Promise<{ ok: true; invite: string } | { ok: false; error: string }>;
  pair(token: string, code: string): Promise<{ ownerId: string; channelId: string } | undefined>;
  send(secrets: Record<string, string>, text: string): Promise<{ ok: boolean; error?: string }>;
};

const PAIR_MS = 5 * 60_000;

const STEPS = `Create your Discord bot (about 3 minutes)
  1. Open https://discord.com/developers/applications and choose "New Application".
  2. On the "Bot" page choose "Reset Token" and copy the token. No privileged intents are needed.
  3. Leave "Interactions Endpoint URL" on the "General Information" page empty.
  4. Have a Discord server of your own that the bot can join; a private, empty one is best.
  To keep the token off this screen, stop here, put DISCORD_BOT_TOKEN=... in secrets.env and run this again.`;

export async function checkDiscord(
  token: string,
  f: typeof fetch = fetch,
): ReturnType<DiscordSetup["check"]> {
  const r = await new DiscordRest({ token, fetch: f }).call("GET", "/applications/@me");
  if (!r.ok) return { ok: false, error: r.error ?? "unknown error" };
  const app = r.data as { id?: string; interactions_endpoint_url?: string | null };
  if (app.interactions_endpoint_url)
    return {
      ok: false,
      error: "buttons would not reach vicrew: clear the Interactions Endpoint URL of the application first",
    };
  return {
    ok: true,
    invite: `https://discord.com/oauth2/authorize?client_id=${app.id}&scope=bot&permissions=0`,
  };
}

/** Waits for a direct message that is exactly the code: whoever sends it, from there, is the owner. */
export async function pairDiscord(o: {
  token: string;
  code: string;
  timeoutMs?: number;
  net?: GatewayNet;
}): Promise<{ ownerId: string; channelId: string } | undefined> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), o.timeoutMs ?? PAIR_MS);
  let found: { ownerId: string; channelId: string } | undefined;
  try {
    await runGateway({
      ...o.net,
      token: o.token,
      intents: 1 << 12,
      signal: stop.signal,
      log: () => {},
      onEvent: (type, data) => {
        const m = data as {
          guild_id?: string;
          channel_id: string;
          author?: { id: string; bot?: boolean };
          content?: string;
        };
        if (type !== "MESSAGE_CREATE" || m.guild_id || !m.author || m.author.bot) return;
        if (found || m.content?.trim() !== o.code) return;
        found = { ownerId: m.author.id, channelId: m.channel_id };
        stop.abort();
      },
    });
  } finally {
    clearTimeout(timer);
  }
  return found;
}

export const realDiscord: DiscordSetup = {
  check: (token) => checkDiscord(token),
  pair: (token, code) => pairDiscord({ token, code }),
  send: (s, text) =>
    new DiscordChannel({
      rest: new DiscordRest({ token: s.DISCORD_BOT_TOKEN ?? "" }),
      channelId: s.DISCORD_CHANNEL_ID ?? "",
      ownerId: s.DISCORD_OWNER_ID ?? "",
      log: () => {},
    }).send(text),
};

/** The questions of connecting Discord. Undefined when it did not work out; nothing is written here. */
export async function askDiscord(
  io: WizardIO,
  d: DiscordSetup,
  known?: string,
): Promise<{ secrets: Record<string, string>; act: boolean } | undefined> {
  let token = known ?? "";
  if (token) io.say("Using the DISCORD_BOT_TOKEN already in secrets.env.");
  else {
    io.say(STEPS);
    token = (await io.ask("\nPaste the Discord bot token: ")).trim();
    if (!token) return void io.say("No token given.");
  }
  const app = await d.check(token);
  if (!app.ok) return void io.say(`Discord does not accept this bot: ${app.error}.`);
  const code = String(randomInt(1_000_000)).padStart(6, "0");
  io.say(
    `Token accepted.\n\n1. Invite the bot to your own server: ${app.invite}\n2. Click the bot in the member list and send it this code as a direct message: ${code}\nWaiting up to 5 minutes...`,
  );
  let pair: Awaited<ReturnType<DiscordSetup["pair"]>>;
  try {
    pair = await d.pair(token, code);
  } catch (e) {
    return void io.say(`Could not listen to Discord: ${e instanceof Error ? e.message : String(e)}.`);
  }
  if (!pair) return void io.say("The code did not arrive.");
  const secrets = {
    DISCORD_BOT_TOKEN: token,
    DISCORD_OWNER_ID: pair.ownerId,
    DISCORD_CHANNEL_ID: pair.channelId,
  };
  const test = await d.send(secrets, "✅ vicrew is connected to this chat.");
  if (!test.ok) return void io.say(`The test message failed: ${test.error ?? "unknown error"}.`);
  io.say(
    "Connected. Only you, in that chat, will be heard.\nWith the chat on, buttons can post your replies to GitHub, start tickets and ask for fixes, within the access you gave each repo. Your questions go to Claude.",
  );
  const act = /^(y|yes|c|có)$/i.test((await io.ask("Act and reply from Discord? [y/N]: ")).trim());
  return { secrets, act };
}
