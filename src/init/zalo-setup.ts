import { randomInt } from "node:crypto";
import { ZaloNotifier } from "../adapters/notify/zalo";
import type { WizardIO } from "./wizard";

export type ZaloSetup = {
  getMe(token: string): Promise<{ ok: boolean; error?: string }>;
  /** The private chat that sent exactly this code. */
  waitForChatId(token: string, code: string): Promise<string | undefined>;
  send(secrets: Record<string, string>, text: string): Promise<{ ok: boolean; error?: string }>;
};

const STEPS = `Step 2 — create your Zalo bot (about 2 minutes)
  1. Open the Zalo app and search for the Official Account "Zalo Bot Manager".
  2. In that chat, choose "Tạo bot" (Create bot). This opens the mini app Zalo Bot Creator.
  3. Name the bot (the name must start with "Bot", e.g. "Bot MyCrew") and fill the required fields.
  4. Press "Tạo Bot". Zalo then sends you a message with the Bot Token (looks like 12345689:abc-xyz).
  Note: the free Basic plan allows 3,000 messages per month. vicrew caps its plain messages at 20 per day.`;

const BASE = "https://bot-api.zaloplatforms.com";

type ApiReply = { ok?: boolean; description?: string; error_code?: number; result?: unknown };

async function call(token: string, method: string, f: typeof fetch, body: unknown = {}): Promise<ApiReply> {
  const res = await f(`${BASE}/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  return (await res.json().catch(() => ({}))) as ApiReply;
}

const redact = (s: string, token: string) => (token ? s.split(token).join("<token>") : s);

export async function getMe(
  token: string,
  f: typeof fetch = fetch,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const r = await call(token, "getMe", f);
    return r.ok
      ? { ok: true }
      : { ok: false, error: redact(r.description ?? `error ${r.error_code ?? "?"}`, token) };
  } catch (e) {
    return { ok: false, error: redact(e instanceof Error ? e.message : String(e), token) };
  }
}

/** The address Zalo sends messages to instead of handing them to vicrew. Undefined when none is set or Zalo cannot say. */
export async function webhookUrl(token: string, f: typeof fetch = fetch): Promise<string | undefined> {
  try {
    const r = await call(token, "getWebhookInfo", f);
    return (r.result as { url?: string } | undefined)?.url || undefined;
  } catch {
    return undefined;
  }
}

/** Whoever sends the code, from a private chat, is the owner. */
function chatIdOf(result: unknown, code: string): string | undefined {
  type Item = { message?: { text?: string; chat?: { id?: string; chat_type?: string } } } | undefined;
  for (const it of [result].flat() as Item[]) {
    const m = it?.message;
    if (m?.chat?.id && m.chat.chat_type === "PRIVATE" && m.text?.trim() === code) return m.chat.id;
  }
  return undefined;
}

export async function waitForChatId(
  token: string,
  code: string,
  o: {
    fetch?: typeof fetch;
    timeoutMs?: number;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
  } = {},
): Promise<string | undefined> {
  const f = o.fetch ?? fetch;
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = o.timeoutMs ?? 120_000;
  try {
    await call(token, "deleteWebhook", f); // getUpdates and webhook are mutually exclusive
  } catch {
    /* ignore: getUpdates below reports the real problem */
  }
  const start = now();
  while (now() - start < timeoutMs) {
    try {
      const r = await call(token, "getUpdates", f, { timeout: "5" });
      if (r.ok) {
        const id = chatIdOf(r.result, code);
        if (id) return id;
      }
    } catch {
      /* transient: retry */
    }
    await sleep(1000);
  }
  return undefined;
}

export const realZalo: ZaloSetup = {
  getMe: (token) => getMe(token),
  waitForChatId: (token, code) => waitForChatId(token, code, { timeoutMs: 5 * 60_000 }),
  send: (s, text) =>
    new ZaloNotifier({ token: s.ZALO_BOT_TOKEN ?? "", chatId: s.ZALO_CHAT_ID ?? "" }).send(text),
};

/** The questions of connecting Zalo. Undefined when it did not work out; nothing is written here. */
export async function askZalo(
  io: WizardIO,
  d: ZaloSetup,
  known?: string,
): Promise<{ secrets: Record<string, string>; act: boolean } | undefined> {
  let token = known ?? "";
  if (token)
    io.say(
      "Using the ZALO_BOT_TOKEN already in secrets.env.\nIf vicrew is running and listens to this bot, stop it first: the two would take each other's messages.",
    );
  else {
    io.say(STEPS);
    token = (await io.ask("\nPaste the Bot Token: ")).trim();
    if (!token) return void io.say("No token given.");
  }
  const me = await d.getMe(token);
  if (!me.ok) return void io.say(`Zalo rejected this token (${me.error ?? "unknown error"}).`);
  const code = String(randomInt(1_000_000)).padStart(6, "0");
  io.say(
    `Token accepted.\n\nStep 3 — now open your bot in Zalo and send it this code: ${code}\nWaiting up to 5 minutes...`,
  );
  let chatId = await d.waitForChatId(token, code);
  if (!chatId) {
    chatId = (
      await io.ask("The code did not arrive. Paste the chat id manually (or press Enter to stop): ")
    ).trim();
    if (!chatId) return void io.say("No chat id.");
  }
  const secrets = { ZALO_BOT_TOKEN: token, ZALO_CHAT_ID: chatId };
  const test = await d.send(secrets, "✅ vicrew is connected to this chat.");
  if (!test.ok) return void io.say(`The test message failed: ${test.error ?? "unknown error"}.`);
  io.say(
    "Connected. Only that chat will be heard.\nWith the chat on, a number you send can post your replies to GitHub, start tickets and ask for fixes, within the access you gave each repo. Your questions go to Claude.",
  );
  const act = /^(y|yes|c|có)$/i.test((await io.ask("Act and reply from Zalo? [y/N]: ")).trim());
  return { secrets, act };
}
