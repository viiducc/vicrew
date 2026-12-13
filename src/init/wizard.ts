import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Notifier } from "../adapters/notify/types";
import { profileDir } from "../core/paths";

export type WizardIO = { ask(q: string): Promise<string>; say(s: string): void };
export type WizardDeps = {
  env: Record<string, string | undefined>;
  zalo: {
    getMe(token: string): Promise<{ ok: boolean; error?: string }>;
    waitForChatId(token: string): Promise<string | undefined>;
  };
  makeNotifier(token: string, chatId: string): Notifier;
  installLaunchd(profile: string): Promise<void>;
};

const yes = (s: string) => /^(y|yes|c|có)$/i.test(s.trim());

const ZALO_STEPS = `Step 1 — create your Zalo bot (about 2 minutes)
  1. Open the Zalo app and search for the Official Account "Zalo Bot Manager".
  2. In that chat, choose "Tạo bot" (Create bot). This opens the mini app Zalo Bot Creator.
  3. Name the bot (the name must start with "Bot", e.g. "Bot MyCrew") and fill the required fields.
  4. Press "Tạo Bot". Zalo then sends you a message with the Bot Token (looks like 12345689:abc-xyz).
  Note: the free Basic plan allows 3,000 messages per month; vicrew caps itself at 20 per day.`;

export async function runWizard(io: WizardIO, deps: WizardDeps): Promise<{ ok: boolean; dir?: string }> {
  io.say("vicrew setup\n");
  io.say(ZALO_STEPS);

  const token = (await io.ask("\nPaste the Bot Token: ")).trim();
  if (!token) {
    io.say("No token given. Nothing was written.");
    return { ok: false };
  }
  const me = await deps.zalo.getMe(token);
  if (!me.ok) {
    io.say(`Zalo rejected this token (${me.error ?? "unknown error"}). Nothing was written.`);
    return { ok: false };
  }
  io.say(
    'Token accepted.\n\nStep 2 — now open your new bot in Zalo and send it any message (e.g. "hi"). Waiting...',
  );
  let chatId = await deps.zalo.waitForChatId(token);
  if (!chatId) {
    chatId = (
      await io.ask("Could not detect your chat. Paste the chat id manually (or press Enter to stop): ")
    ).trim();
    if (!chatId) {
      io.say("No chat id. Nothing was written.");
      return { ok: false };
    }
  }
  io.say("Chat detected.\n\nStep 3 — project details");

  const name = ((await io.ask("Profile name [default]: ")).trim() || "default").replace(
    /[^a-zA-Z0-9_.-]/g,
    "-",
  );
  const dir = profileDir(name, deps.env);
  const secretsPath = join(dir, "secrets.env");
  const configPath = join(dir, "vicrew.config.json");

  if (existsSync(secretsPath)) {
    const over = await io.ask(`${secretsPath} already exists. Overwrite it? [y/N]: `);
    if (!yes(over)) {
      io.say("Keeping the existing profile. Nothing was changed.");
      return { ok: true, dir };
    }
  }

  const trackerRepo = (await io.ask("Tracker repo (owner/name, where tickets live): ")).trim();
  const repos = (await io.ask("Code repos, comma separated (owner/name): "))
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const branch = (await io.ask("Integration branch [develop]: ")).trim() || "develop";
  const time = (await io.ask("Daily report time HH:MM [07:00]: ")).trim() || "07:00";
  const tz = (await io.ask("Timezone [Asia/Ho_Chi_Minh]: ")).trim() || "Asia/Ho_Chi_Minh";
  const language = (await io.ask("Report language vi/en [vi]: ")).trim() || "vi";
  if (!trackerRepo || repos.length === 0) {
    io.say("Tracker repo and at least one code repo are required. Nothing was written.");
    return { ok: false };
  }

  const test = await deps
    .makeNotifier(token, chatId)
    .send(`vicrew setup OK (profile ${name}). Daily report at ${time}.`);
  if (!test.ok) {
    io.say(`Test message failed (${test.error ?? "unknown"}). Nothing was written.`);
    return { ok: false };
  }
  io.say("Test message sent — check Zalo.");

  mkdirSync(dir, { recursive: true });
  writeFileSync(secretsPath, `ZALO_BOT_TOKEN=${token}\nZALO_CHAT_ID=${chatId}\n`, { mode: 0o600 });
  chmodSync(secretsPath, 0o600);
  const config = {
    name,
    timezone: tz,
    language,
    report: { time },
    notify: { type: "zalo", dailyCap: 20 },
    tracker: { type: "github", repo: trackerRepo },
    vcs: { type: "github", repos, integrationBranch: branch },
  };
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  io.say(`Wrote ${configPath} and ${secretsPath} (mode 600).`);

  if (yes(await io.ask("Install the background service (launchd) so vicrew runs by itself? [y/N]: "))) {
    await deps.installLaunchd(name);
    io.say("Background service installed.");
  } else {
    io.say(`Skipped. Start it later with: vicrew run --profile ${name}`);
  }
  return { ok: true, dir };
}
