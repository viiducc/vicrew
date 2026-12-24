import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { ChannelName } from "../adapters/notify/types";
import { askDiscord, type DiscordSetup } from "../init/discord-setup";
import type { WizardIO } from "../init/wizard";
import { loadProfile, loadSecrets, ProfileSchema } from "./config";

const USAGE = "usage: vicrew channel <list | add discord | remove <zalo|discord>> [--profile <name>]";
/** The channels that can receive buttons and text. */
const RECEIVES: ChannelName[] = ["discord"];

function replaceFile(path: string, text: string, mode: number): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode });
  renameSync(tmp, path);
}

/** Sets values in a KEY=VALUE file, keeping every other line. */
function setSecrets(text: string, values: Record<string, string>): string {
  const kept = text
    .split("\n")
    .filter((l) => !Object.keys(values).some((k) => l.trim().startsWith(`${k}=`)))
    .join("\n")
    .trimEnd();
  const added = Object.entries(values).map(([k, v]) => `${k}=${v}`);
  return `${[...(kept ? [kept] : []), ...added].join("\n")}\n`;
}

/** `vicrew channel`: adds or removes a chat of an existing profile without redoing its setup. */
export async function runChannel(
  words: string[],
  d: { configPath: string; secretsPath: string; io: WizardIO; discord: DiscordSetup },
): Promise<number> {
  const { say } = d.io;
  const [sub = "list", name] = words;
  const known = name === "zalo" || name === "discord";
  if (!(sub === "list" || (sub === "add" && name === "discord") || (sub === "remove" && known))) {
    say(USAGE);
    return 1;
  }
  if (!existsSync(d.configPath)) {
    say(`No profile at ${d.configPath}. Run \`vicrew setup\` first.`);
    return 1;
  }
  let have: ChannelName[];
  try {
    have = loadProfile(d.configPath).notify.channels;
  } catch (e) {
    say(e instanceof Error ? e.message : String(e));
    return 78;
  }
  if (sub === "list") {
    say(`Channels: ${have.join(", ")}`);
    return 0;
  }
  const raw = JSON.parse(readFileSync(d.configPath, "utf8")) as Record<string, object | undefined>;
  const save = (channels: ChannelName[], chatOn: boolean) => {
    const { type: _, ...notify } = (raw.notify ?? {}) as { type?: string };
    const next = {
      ...raw,
      notify: { ...notify, channels },
      chat: { ...raw.chat, enabled: chatOn },
    };
    ProfileSchema.parse(next);
    copyFileSync(d.configPath, `${d.configPath}.bak`);
    replaceFile(d.configPath, `${JSON.stringify(next, null, 2)}\n`, 0o600);
    say(
      `Saved (the old config is in ${d.configPath}.bak). Restart the background service for it to take effect.`,
    );
  };
  const chatOn = (raw.chat as { enabled?: boolean } | undefined)?.enabled === true;

  if (sub === "remove") {
    const left = have.filter((c) => c !== name);
    if (left.length === have.length || left.length === 0) {
      say(left.length ? `${name} is not a channel of this profile.` : "The last channel cannot be removed.");
      return 1;
    }
    save(left, chatOn && left.some((c) => RECEIVES.includes(c)));
    return 0;
  }
  const secrets = existsSync(d.secretsPath) ? readFileSync(d.secretsPath, "utf8") : "";
  const token = secrets ? loadSecrets(d.secretsPath).DISCORD_BOT_TOKEN : undefined;
  const got = await askDiscord(d.io, d.discord, token);
  if (!got) {
    say("Nothing was changed.");
    return 1;
  }
  replaceFile(d.secretsPath, setSecrets(secrets, got.secrets), 0o600);
  save(have.includes("discord") ? have : [...have, "discord"], got.act);
  return 0;
}
