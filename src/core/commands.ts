import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DiscordRest } from "../adapters/notify/discord/rest";
import type { Notifier } from "../adapters/notify/types";
import { webhookUrl } from "../init/zalo-setup";
import type { Runner } from "../util/exec";
import { checkAccess, renderAccess, resolveAccess } from "./access";
import { DERIVED_NOTE } from "./access-command";
import { CHANNEL_SECRETS, eventRepos, loadProfile, loadSecrets, type Profile } from "./config";
import { type GenerateDeps, generateReport } from "./generate";
import { checkCommand, redactUrls, tokenize } from "./guard";
import { isAccepted } from "./knowledge";
import { MAX_MEMORY, Memory } from "./memory";
import { Store } from "./state";
import { plain } from "./style";
import { workGuardOpts } from "./work";

export async function runReport(
  deps: GenerateDeps & { notifier: Notifier },
  o: { dryRun: boolean; print: (s: string) => void; now?: number },
): Promise<{ sent: boolean; error?: string }> {
  const text = await generateReport(deps, o.now ?? Date.now());
  o.print(plain(text));
  if (o.dryRun) return { sent: false };
  const r = await deps.notifier.send(text);
  return r.ok ? { sent: true } : { sent: false, ...(r.error ? { error: r.error } : {}) };
}

export type DoctorDeps = {
  configPath: string;
  secretsPath: string;
  dir: string;
  runner: Runner;
  fetch: typeof fetch;
};

export async function runDoctor(d: DoctorDeps): Promise<{ ok: boolean; lines: string[] }> {
  const lines: string[] = [];
  let ok = true;
  const pass = (m: string) => lines.push(`✓ ${m}`);
  const fail = (m: string) => {
    ok = false;
    lines.push(`✗ ${m}`);
  };

  let profile: Profile | undefined;
  if (!existsSync(d.configPath)) fail(`config not found at ${d.configPath} — run \`vicrew setup\``);
  else {
    try {
      profile = loadProfile(d.configPath);
      pass("config valid");
    } catch (e) {
      fail(`config invalid — ${e instanceof Error ? e.message.split("\n").join(" | ") : String(e)}`);
    }
  }

  const channels = profile?.notify.channels ?? ["zalo"];
  if (!existsSync(d.secretsPath)) {
    fail(`secrets file not found at ${d.secretsPath} — run \`vicrew setup\``);
  } else {
    const secrets = loadSecrets(d.secretsPath);
    for (const k of channels.flatMap((c) => CHANNEL_SECRETS[c])) {
      if (secrets[k]) pass(`secret ${k} present`);
      else fail(`secret ${k} missing in ${d.secretsPath} — run \`vicrew setup\``);
    }
  }

  const gh = await d.runner(["gh", "auth", "status"]);
  if (gh.code === 0) pass("gh authenticated");
  else fail("gh not authenticated — run `gh auth login`");

  if (profile) {
    const table = resolveAccess(profile);
    lines.push(renderAccess(table));
    if (!profile.access) lines.push(DERIVED_NOTE);
    if (profile.events.enabled) lines.push(`events: ${eventRepos(profile).join(", ")}`);
    const { reminders } = profile;
    if (reminders.enabled)
      lines.push(`reminders: ${(reminders.repos ?? profile.vcs.repos).join(", ")} at ${reminders.time}`);
    const used = new Memory(d.dir).size();
    const notes = join(d.dir, "knowledge");
    const files = existsSync(notes)
      ? readdirSync(notes, { withFileTypes: true }).filter((f) => f.isFile() && f.name.endsWith(".md"))
      : [];
    const n = files.filter((f) => isAccepted(readFileSync(join(notes, f.name), "utf8"))).length;
    const old = files.length - n;
    const unused = old ? ` (${old} file${old === 1 ? "" : "s"} not used: no \`accepted: true\`)` : "";
    lines.push(`memory: ${used}/${MAX_MEMORY} characters, ${n} lesson${n === 1 ? "" : "s"}${unused}`);
    if (used > MAX_MEMORY)
      fail(`MEMORY.md is too long: only its first ${MAX_MEMORY} characters are used — remove some lines`);
    const w = profile.work;
    const ownVerdicts =
      profile.reviewer.enabled && (w.review.marker ?? profile.reviewer.marker) === profile.reviewer.marker;
    if (w.enabled && w.review.authors.length === 0 && !ownVerdicts)
      lines.push(
        "! The work loop ignores review comments from anyone but vicrew's own account; list other reviewers in work.review.authors.",
      );
    // judged exactly as the work loop will judge them, but never run
    const { runs, compare } = profile.verify;
    const cwd = w.repoPaths[w.repos[0] ?? ""];
    for (const [from, command] of [
      ...w.checks.map((c) => ["work.checks", c]),
      ...runs.map((r) => [`verify run "${r.name}"`, r.command]),
      ...(compare
        ? [
            ["verify.compare.reference", compare.reference],
            ["verify.compare.actual", compare.actual],
          ]
        : []),
    ] as [string, string][]) {
      const argv = tokenize(command);
      const rules = checkCommand(argv, workGuardOpts(profile));
      const v = rules.allow
        ? await checkAccess(argv, { table, runner: d.runner, ...(cwd ? { cwd } : {}) })
        : rules;
      if (!v.allow) fail(`${from}: ${redactUrls(command)} would be refused: ${v.reason}`);
    }
    if (gh.code === 0)
      for (const repo of Object.keys(table)) {
        const r = await d.runner(["gh", "repo", "view", repo, "--json", "nameWithOwner"]);
        if (r.code === 0) pass(`repo ${repo} reachable`);
        else fail(`repo ${repo} not reachable with gh — check the name and your access`);
      }
  }

  if (channels.includes("discord") && existsSync(d.secretsPath)) {
    const s = loadSecrets(d.secretsPath);
    if (s.DISCORD_BOT_TOKEN && s.DISCORD_CHANNEL_ID) {
      const rest = new DiscordRest({ token: s.DISCORD_BOT_TOKEN, fetch: d.fetch });
      const me = await rest.call("GET", "/users/@me");
      if (!me.ok) fail(`Discord bot token not accepted: ${me.error}`);
      else {
        pass("Discord bot token works");
        const chat = await rest.call("GET", `/channels/${s.DISCORD_CHANNEL_ID}`);
        if (chat.ok) pass("Discord chat reachable");
        else
          fail(`Discord chat not reachable: ${chat.error} — pair again with \`vicrew channel add discord\``);
        const app = await rest.call("GET", "/applications/@me");
        if (
          (app.data as { interactions_endpoint_url?: string | null } | undefined)?.interactions_endpoint_url
        )
          fail(
            "Discord buttons will not reach vicrew: clear the Interactions Endpoint URL in the Discord Developer Portal",
          );
      }
    }
  }

  if (channels.includes("zalo")) {
    try {
      await d.fetch("https://bot-api.zaloplatforms.com/", { signal: AbortSignal.timeout(8000) });
      pass("Zalo API reachable");
    } catch {
      fail("Zalo API not reachable — check your network");
    }
    const token = existsSync(d.secretsPath) ? loadSecrets(d.secretsPath).ZALO_BOT_TOKEN : undefined;
    if (profile?.chat.enabled && token && (await webhookUrl(token, d.fetch)))
      fail(
        "Numbers sent in Zalo will not reach vicrew: this bot has a webhook set. `vicrew channel add zalo` removes it",
      );
  }

  if (!existsSync(d.dir)) {
    fail(`profile directory missing (${d.dir}) — run \`vicrew setup\``);
  } else {
    try {
      const s = new Store(join(d.dir, "state.db"));
      s.setKv("doctor", "1");
      s.close();
      pass("state store writable");
    } catch (e) {
      fail(`state store not writable in ${d.dir}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { ok, lines };
}
