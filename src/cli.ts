#!/usr/bin/env bun
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { runReviewTick } from "./adapters/review/reviewer";
import { renderCiWorkflow } from "./adapters/scan/ci";
import { formatScan, runScan } from "./adapters/scan/run";
import { formatSuggestions, suggestCi } from "./adapters/scan/suggest";
import { chooseVisual } from "./adapters/visual/choose";
import { installOffice } from "./adapters/visual/office";
import { runAccess } from "./core/access-command";
import { runChannel } from "./core/channel-command";
import { serialWrites } from "./core/chat/actions";
import { Cards } from "./core/chat/cards";
import { listen } from "./core/chat/listen";
import { runDoctor, runReport } from "./core/commands";
import { compose } from "./core/compose";
import { composeChat, composeEvents, composeReview, composeWork } from "./core/compose-work";
import { CHANNEL_SECRETS, eventRepos, loadProfile, loadSecrets, type Profile } from "./core/config";
import { acquireLock, releaseLock, runDaemon, runningPid } from "./core/daemon";
import { forgetUnwatched, runEventsTick } from "./core/events/tick";
import { generateReport } from "./core/generate";
import { Knowledge } from "./core/knowledge";
import { runExport, runImport } from "./core/move";
import { isValidProfileName, profileDir } from "./core/paths";
import { runReminders } from "./core/reminders";
import { Store } from "./core/state";
import { plain } from "./core/style";
import { SAMPLES, TEMPLATE_NAMES } from "./core/templates";
import { runWorkTick } from "./core/work";
import { realDiscord } from "./init/discord-setup";
import { installService, removeService, type ServiceOpts } from "./init/service";
import { runSetup } from "./init/setup";
import { runWizard } from "./init/wizard";
import { realZalo } from "./init/zalo-setup";
import { bunRunner } from "./util/exec";

const USAGE =
  "usage: vicrew <setup|doctor|access|channel|run|report|work|review|events|reminders|status|scan|service|export|import|templates|office install> [--profile <name>] [--dry-run]";

function officeInstall() {
  const home = homedir();
  return installOffice({
    runner: bunRunner,
    home,
    appHome: process.env.HERDR_APP_HOME ?? join(home, ".config", "herdr-app"),
    vendorDir: join(home, ".vicrew", "vendor"),
    fs: {
      exists: existsSync,
      mkdirp: (p) => void mkdirSync(p, { recursive: true }),
      copy: (from, to) => cpSync(from, to, { recursive: true }),
    },
  });
}

const missingSecrets = (p: Profile, secrets: Record<string, string>): string[] =>
  p.notify.channels.flatMap((x) => CHANNEL_SECRETS[x]).filter((k) => !secrets[k]);

const serviceOpts = (profile: string): ServiceOpts => ({
  profile,
  bunPath: process.execPath,
  cliPath: join(import.meta.dir, "cli.ts"),
  home: homedir(),
  logDir: join(profileDir(profile), "logs"),
  runner: bunRunner,
  running: () => runningPid(profileDir(profile)),
  which: (c) => Bun.which(c),
  missing: () => {
    const at = (f: string) => join(profileDir(profile), f);
    const secrets = existsSync(at("secrets.env")) ? loadSecrets(at("secrets.env")) : {};
    return missingSecrets(loadProfile(at("vicrew.config.json")), secrets);
  },
  ...(process.env.VICREW_HOME ? { vicrewHome: resolve(process.env.VICREW_HOME) } : {}),
});

/** Questions on the terminal. EOF on stdin (closed pipe, Ctrl-D) counts as an empty answer instead of hanging. */
function terminal() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let closed = false;
  const waiting: ((v: string) => void)[] = [];
  rl.once("close", () => {
    closed = true;
    for (const w of waiting.splice(0)) w("");
  });
  const ask = (q: string) =>
    new Promise<string>((resolve) => {
      if (closed) return resolve("");
      waiting.push(resolve);
      rl.question(q).then(resolve, () => resolve(""));
    });
  return { ask, say: (s: string) => console.log(s), close: () => rl.close() };
}

async function setupCommand(): Promise<number> {
  const io = terminal();
  let dir = "";
  try {
    const r = await runSetup(io, {
      wizard: async () => {
        const w = await runWizard(io, {
          env: process.env,
          zalo: realZalo,
          discord: realDiscord,
          installService: async (name) => {
            const res = await installService(serviceOpts(name));
            if (!res.ok) io.say(`Could not start the background service: ${res.error}`);
            if (res.note) io.say(res.note);
          },
        });
        if (w.dir) dir = w.dir;
        return w;
      },
      doctor: () =>
        runDoctor({
          configPath: join(dir, "vicrew.config.json"),
          secretsPath: join(dir, "secrets.env"),
          dir,
          runner: bunRunner,
          fetch,
        }),
      herdrPresent: () => existsSync(process.env.HERDR_APP_HOME ?? join(homedir(), ".config", "herdr-app")),
      office: officeInstall,
    });
    return r.ok ? 0 : 1;
  } finally {
    io.close();
  }
}

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  const flag = (n: string) => rest.includes(`--${n}`);
  const opt = (n: string) => {
    const i = rest.indexOf(`--${n}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  /** Whether an option that needs a value came without one. */
  const bare = (n: string) => flag(n) && (opt(n) ?? "--").startsWith("--");
  const name = opt("profile") ?? process.env.VICREW_PROFILE ?? "default";
  if (!isValidProfileName(name)) {
    console.error(`vicrew: invalid profile name "${name}" (use letters, digits, - or _).`);
    return 1;
  }
  const dir = profileDir(name);
  const configPath = join(dir, "vicrew.config.json");
  const secretsPath = join(dir, "secrets.env");

  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(USAGE);
    return cmd ? 0 : 1;
  }

  if (cmd === "office") {
    if (rest[0] !== "install") {
      console.error("usage: vicrew office install");
      return 1;
    }
    const r = await officeInstall();
    console.log(r.message);
    return r.ok ? 0 : 1;
  }

  if (cmd === "templates") {
    const lang = opt("lang") === "en" ? "en" : "vi";
    const only = rest.find((a) => !a.startsWith("--") && (TEMPLATE_NAMES as readonly string[]).includes(a));
    for (const n of only ? [only as (typeof TEMPLATE_NAMES)[number]] : TEMPLATE_NAMES)
      console.log(`── ${n} ──\n${plain(SAMPLES[n](lang))}\n`);
    return 0;
  }

  if (cmd === "setup") return setupCommand();

  if (cmd === "scan") {
    if (!existsSync(configPath)) {
      console.error(`No profile at ${configPath}. Run \`vicrew setup\` first.`);
      return 1;
    }
    let profile: ReturnType<typeof loadProfile>;
    try {
      profile = loadProfile(configPath);
    } catch (e) {
      console.error(
        `vicrew: config error in ${configPath}: ${(e instanceof Error ? e.message : String(e)).split("\n").join(" | ")}`,
      );
      return 78;
    }
    const sec = profile.security;
    const target = resolve(opt("dir") ?? ".");
    if (sec.mode === "off" || sec.tools.length === 0) {
      console.error(
        `Security scanning is off for profile "${name}". Run \`vicrew setup --profile ${name}\` to choose tools, or set "security" in ${configPath}.`,
      );
      return 0;
    }
    if (flag("ci-suggest")) {
      if (sec.mode !== "ci" && sec.mode !== "both") {
        console.error(`Profile security mode is "${sec.mode}"; set it to ci or both to get CI suggestions.`);
        return 0;
      }
      console.log(formatSuggestions(await suggestCi({ runner: bunRunner, repos: profile.vcs.repos }), name));
      return 0;
    }
    if (flag("ci-init")) {
      const file = join(target, ".github", "workflows", "vicrew-security.yml");
      if (existsSync(file)) {
        console.error(`${file} already exists; not overwriting.`);
        return 1;
      }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, renderCiWorkflow(sec.tools, sec.failOn));
      console.log(`Wrote ${file}. Review it, then commit it yourself.`);
      return 0;
    }
    if (sec.mode === "ci") {
      console.error(
        "Profile security mode is ci-only; run with --ci-init to create the workflow, or change the mode to local/both.",
      );
      return 0;
    }
    const summary = await runScan({ runner: bunRunner, dir: target, tools: sec.tools, failOn: sec.failOn });
    console.log(formatScan(summary));
    return summary.ok ? 0 : 1;
  }

  if (cmd === "access" || cmd === "channel") {
    const words: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--profile") i++;
      else if (!(rest[i] as string).startsWith("--")) words.push(rest[i] as string);
    }
    if (cmd === "access") return runAccess(words, { configPath, print: console.log });
    const io = terminal();
    try {
      return await runChannel(words, { configPath, secretsPath, io, zalo: realZalo, discord: realDiscord });
    } finally {
      io.close();
    }
  }

  if (cmd === "service") {
    const [sub] = rest;
    if (sub !== "install" && sub !== "remove") {
      console.error("usage: vicrew service <install|remove> [--profile <name>]");
      return 1;
    }
    if (sub === "install" && !existsSync(configPath)) {
      console.error(`No profile at ${configPath}. Run \`vicrew setup\` first.`);
      return 1;
    }
    let r: Awaited<ReturnType<typeof installService>>;
    try {
      r = await (sub === "install" ? installService : removeService)(serviceOpts(name));
    } catch (e) {
      r = { ok: false, error: e instanceof Error ? e.message : String(e) }; // such as an invalid config
    }
    if (!r.ok) console.error(`vicrew: ${r.error}`);
    else
      console.log(sub === "install" ? `Running in the background. Logs: ${join(dir, "logs")}` : "Stopped.");
    if (r.note) console.log(r.note);
    return r.ok ? 0 : 1;
  }

  if (cmd === "export") {
    if (bare("out") || bare("profile")) {
      console.error("usage: vicrew export [--out <file>] [--with-secrets] [--profile <name>]");
      return 1;
    }
    const day = new Date().toISOString().slice(0, 10);
    return runExport({
      dir,
      name,
      out: opt("out") ?? `vicrew-${name}-${day}.json.gz`,
      withSecrets: flag("with-secrets"),
      home: homedir(),
      now: Date.now,
      say: console.log,
    });
  }

  if (cmd === "import") {
    const file = rest.find((a, i) => !a.startsWith("--") && rest[i - 1] !== "--profile");
    if (!file || bare("profile")) {
      console.error("usage: vicrew import <file> [--profile <name>]");
      return 1;
    }
    const as = opt("profile");
    const io = terminal();
    try {
      return await runImport({
        file,
        ...(as ? { as } : {}),
        dirOf: (n) => profileDir(n),
        io,
        runner: bunRunner,
        home: homedir(),
      });
    } finally {
      io.close();
    }
  }

  if (cmd === "doctor") {
    const r = await runDoctor({ configPath, secretsPath, dir, runner: bunRunner, fetch });
    console.log(r.lines.join("\n"));
    return r.ok ? 0 : 1;
  }

  if (["report", "run", "status", "work", "review", "events", "reminders"].includes(cmd)) {
    if (!existsSync(configPath)) {
      console.error(`No profile at ${configPath}. Run \`vicrew setup\` first.`);
      return 1;
    }
    let profile: ReturnType<typeof loadProfile>;
    try {
      profile = loadProfile(configPath);
    } catch (e) {
      console.error(
        `vicrew: config error in ${configPath}: ${(e instanceof Error ? e.message : String(e)).split("\n").join(" | ")}\nRun \`vicrew doctor --profile ${name}\` for details.`,
      );
      return 78;
    }
    const secrets = existsSync(secretsPath) ? loadSecrets(secretsPath) : {};
    if (cmd === "run") {
      const missing = missingSecrets(profile, secrets);
      if (missing.length) {
        console.error(
          `vicrew: missing secrets in ${secretsPath}: ${missing.join(", ")}\nRun \`vicrew setup --profile ${name}\` or \`vicrew doctor --profile ${name}\`.`,
        );
        return 78;
      }
    }
    if (cmd === "events" && !profile.events.enabled) {
      console.error(
        `Events are off for profile "${name}". Set "events": { "enabled": true } in ${configPath}.`,
      );
      return 0;
    }
    if (cmd === "events" && !acquireLock(dir)) {
      console.error("the vicrew daemon is already running for this profile and checks by itself");
      return 1; // two at once could send a message twice
    }
    const c = compose(profile, secrets, dir);
    if (cmd === "events") {
      try {
        await runEventsTick({ ...composeEvents(profile, c, console.log), settleMs: 0 });
      } finally {
        releaseLock(dir);
      }
      console.log(
        `Checked ${eventRepos(profile).join(", ")}. The first check of a repo only marks the start.`,
      );
      return 0;
    }
    if (cmd === "review") {
      if (!profile.reviewer.enabled) {
        console.error(
          `Reviewer is off for profile "${name}". Set "reviewer": { "enabled": true } in ${configPath}.`,
        );
        return 0;
      }
      const visual = chooseVisual({ isTTY: Boolean(process.stdout.isTTY), env: process.env });
      await runReviewTick(composeReview(profile, c, visual, console.log));
      return 0;
    }
    if (cmd === "work") {
      if (!profile.work.enabled) {
        console.error(
          `Work loop is off for profile "${name}". Set "work": { "enabled": true, "repoPaths": {...} } in ${configPath}.`,
        );
        return 0;
      }
      const visual = chooseVisual({ isTTY: Boolean(process.stdout.isTTY), env: process.env });
      await runWorkTick(composeWork(profile, c, dir, visual, console.log));
      return 0;
    }

    if (cmd === "reminders") {
      // what a first look would tell now; nothing is sent or remembered
      let told = false;
      await runReminders({
        profile: { ...profile, reminders: { ...profile.reminders, time: "00:00" } },
        store: new Store(":memory:"),
        runner: bunRunner,
        notifier: {
          send: async (t) => {
            console.log(`${told ? "\n---\n\n" : ""}${plain(t)}`);
            told = true;
            return { ok: true };
          },
        },
        now: Date.now,
        log: console.error,
      });
      if (!told) console.log("Nothing to remind of.");
      return 0;
    }
    if (cmd === "status") {
      console.log(`profile: ${profile.name}\nlast report: ${c.store.getKv("lastReportDate") ?? "never"}`);
      return 0;
    }
    if (cmd === "report") {
      const r = await runReport({ profile, ...c }, { dryRun: flag("dry-run"), print: console.log });
      if (r.error) console.error(`send failed: ${r.error}`);
      return r.error ? 1 : 0;
    }
    if (!acquireLock(dir)) {
      console.error("another vicrew daemon is already running for this profile");
      return 1;
    }
    const release = () => releaseLock(dir);
    process.once("exit", release);
    for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => process.exit(0));
    forgetUnwatched(c.store, profile.events.enabled ? eventRepos(profile) : []);
    const cards = new Cards(c.store, Date.now);
    cards.prune(); // here and daily, because with events off nothing else erases old texts
    new Knowledge(join(dir, "knowledge")).reindex(); // files changed by hand while it was stopped count
    const runner = serialWrites(bunRunner); // shared, so jobs side by side never write to GitHub at once
    await runDaemon({
      profile,
      store: c.store,
      dir,
      visual: chooseVisual({ isTTY: Boolean(process.stdout.isTTY), env: process.env }),
      ...(profile.work.enabled
        ? {
            work: () =>
              runWorkTick(
                composeWork(
                  profile,
                  c,
                  dir,
                  chooseVisual({ isTTY: Boolean(process.stdout.isTTY), env: process.env }),
                  console.log,
                  runner,
                ),
              ),
            workEveryTicks: Math.max(1, Math.round(profile.work.pollSeconds / 60)),
          }
        : {}),
      ...(profile.reviewer.enabled
        ? {
            review: () =>
              runReviewTick(
                composeReview(
                  profile,
                  c,
                  chooseVisual({ isTTY: Boolean(process.stdout.isTTY), env: process.env }),
                  console.log,
                  runner,
                ),
              ),
            reviewEveryTicks: Math.max(1, Math.round(profile.reviewer.pollSeconds / 60)),
          }
        : {}),
      ...(profile.events.enabled
        ? {
            events: () => runEventsTick(composeEvents(profile, c, console.log)),
            eventsEveryTicks: Math.max(1, Math.round(profile.events.pollSeconds / 60)),
          }
        : {}),
      ...(profile.reminders.enabled
        ? {
            reminders: () =>
              runReminders({ profile, ...c, runner: bunRunner, now: Date.now, log: console.log }),
            remindersEveryTicks: Math.max(1, Math.round(profile.reminders.pollSeconds / 60)),
          }
        : {}),
      ...(profile.chat.enabled
        ? {
            chat: (signal) =>
              listen(
                composeChat(profile, c, dir, () => loadProfile(configPath), console.log, runner),
                signal,
              ),
          }
        : {}),
      sendReport: async () => {
        cards.prune();
        const text = await generateReport({ profile, ...c }, Date.now());
        const r = await c.notifier.send(text);
        if (!r.ok) throw new Error(r.error ?? "send failed");
      },
    });
    return 0;
  }

  console.error(`unknown or not-yet-available command: ${cmd}\n${USAGE}`);
  return 1;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
