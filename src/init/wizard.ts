import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChannelName, Notifier } from "../adapters/notify/types";
import { type Severity, TOOLS, type Tool } from "../adapters/scan/parse";
import { INSTALL_HINT } from "../adapters/scan/run";
import { type AccessLevel, type AccessTable, atLeast, levelOf, renderAccess, repoKey } from "../core/access";
import { isValidTime, isValidTimezone, ProfileSchema } from "../core/config";
import { isValidProfileName, profileDir } from "../core/paths";

import { askDiscord, type DiscordSetup } from "./discord-setup";

export type WizardIO = { ask(q: string): Promise<string>; say(s: string): void };
export type WizardDeps = {
  env: Record<string, string | undefined>;
  zalo: {
    getMe(token: string): Promise<{ ok: boolean; error?: string }>;
    waitForChatId(token: string): Promise<string | undefined>;
  };
  discord: DiscordSetup;
  makeNotifier(token: string, chatId: string): Notifier;
  installLaunchd(profile: string): Promise<void>;
  now?: () => number;
};

const integrationBranchLabel = (b: string) => b;
const yes = (s: string) => /^(y|yes|c|có)$/i.test(s.trim());
const yesDefault = (s: string) => s.trim() === "" || yes(s);

const SCOPE_GUIDE = `Step 6 — what may run automatically (nothing is on unless you say so)
  Automation can touch real repos, MRs and tickets, so you choose its reach explicitly:
    - the AUTOMATIC REVIEWER comments a verdict on MRs (pass or block merge) and can approve passing ones
    - the WORK LOOP picks tickets, writes code on bot/* branches and opens MRs
    - AUTO-MERGE (separate, optional) squash-merges MRs the reviewer approved
  For each one you will name the repos, and what it may act on. The crew never merges its own MRs.`;
const MAX_TRIES = 3;

const ACCESS_GUIDE = `What may vicrew do in each repo? Your GitHub account may reach all of them; this is the limit vicrew keeps.
  read     look only, for context (default)
  comment  read, plus comments, reviews and its own labels
  write    comment, plus bot/* branches and PRs`;
const LEVELS: string[] = ["read", "comment", "write"];

const ZALO_STEPS = `Step 2 — create your Zalo bot (about 2 minutes)
  1. Open the Zalo app and search for the Official Account "Zalo Bot Manager".
  2. In that chat, choose "Tạo bot" (Create bot). This opens the mini app Zalo Bot Creator.
  3. Name the bot (the name must start with "Bot", e.g. "Bot MyCrew") and fill the required fields.
  4. Press "Tạo Bot". Zalo then sends you a message with the Bot Token (looks like 12345689:abc-xyz).
  Note: the free Basic plan allows 3,000 messages per month; vicrew caps itself at 20 per day.`;

const SECURITY_GUIDE = `Step 5 — security scanning for merge requests (optional)
  Before the crew opens an MR it can scan for security problems. Pick where:
    off    no scanning (default)
    local  scan on your machine before the MR is opened
    ci     add a GitHub Actions workflow so every MR is scanned
    both   local scan and CI
  Tools (all free, you choose which):
    gitleaks   leaked secrets and keys        ${INSTALL_HINT.gitleaks}
    trivy      vulnerable dependencies, secrets, Docker/IaC misconfig   ${INSTALL_HINT.trivy}
    semgrep    static code analysis           ${INSTALL_HINT.semgrep}
    mobsfscan  Android/iOS app code           ${INSTALL_HINT.mobsfscan}
  A tool that is not installed makes a local scan "incomplete" — never a pass.`;

export async function runWizard(io: WizardIO, deps: WizardDeps): Promise<{ ok: boolean; dir?: string }> {
  io.say("vicrew setup\n");

  /** Ask until `valid` accepts the answer (blank takes `def` when given); gives up after a few tries. */
  const askValid = async (
    q: string,
    def: string | undefined,
    valid: (v: string) => boolean,
    hint: string,
  ) => {
    for (let i = 0; i < MAX_TRIES; i++) {
      const v = ((await io.ask(q)).trim() || def) ?? "";
      if (v && valid(v)) return v;
      io.say(`  ${hint}`);
    }
    return undefined;
  };

  const name = await askValid(
    "Step 1 — profile name [default]: ",
    "default",
    isValidProfileName,
    "Use letters, digits, - or _ (start with a letter or digit).",
  );
  if (!name) {
    io.say("No valid profile name. Nothing was written.");
    return { ok: false };
  }
  const dir = profileDir(name, deps.env);
  const secretsPath = join(dir, "secrets.env");
  const configPath = join(dir, "vicrew.config.json");

  if (existsSync(secretsPath) && existsSync(configPath)) {
    const redo = await io.ask(`Profile "${name}" is already set up in ${dir}. Redo it from scratch? [y/N]: `);
    if (!yes(redo)) {
      io.say("Keeping the existing profile.");
      return { ok: true, dir };
    }
  }

  const chatNames = (v: string) => [
    ...new Set(
      v
        .split(",")
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  const chats = await askValid(
    "Which chats? zalo, discord (comma separated for both) [zalo]: ",
    "zalo",
    (v) => chatNames(v).length > 0 && chatNames(v).every((x) => x === "zalo" || x === "discord"),
    "Type zalo, discord, or both with a comma.",
  );
  if (!chats) {
    io.say("No valid chat. Nothing was written.");
    return { ok: false };
  }
  const channels = chatNames(chats) as ChannelName[];
  const secrets: Record<string, string> = {};
  if (channels.includes("zalo")) {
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
      'Token accepted.\n\nStep 3 — now open your new bot in Zalo and send it any message (e.g. "hi"). Waiting...',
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
    io.say("Chat detected.");
    secrets.ZALO_BOT_TOKEN = token;
    secrets.ZALO_CHAT_ID = chatId;
  }
  let act = false;
  if (channels.includes("discord")) {
    const got = await askDiscord(io, deps.discord);
    if (!got) {
      io.say("Discord was not connected. Nothing was written.");
      return { ok: false };
    }
    Object.assign(secrets, got.secrets);
    act = got.act;
  }
  io.say("\nStep 4 — project details");

  const nonEmpty = (v: string) => v.length > 0;
  const trackerRepo = await askValid(
    "Tracker repo (owner/name, where tickets live): ",
    undefined,
    nonEmpty,
    "This is required.",
  );
  const reposRaw = await askValid(
    "Code repos, comma separated (owner/name): ",
    undefined,
    (v) => v.split(",").some((s) => s.trim()),
    "At least one repo is required.",
  );
  const branch = await askValid("Integration branch [develop]: ", "develop", nonEmpty, "This is required.");
  const time = await askValid(
    "Daily report time HH:MM [07:00]: ",
    "07:00",
    isValidTime,
    "Use 24h HH:MM, for example 07:00.",
  );
  const tz = await askValid(
    "Timezone [Asia/Ho_Chi_Minh]: ",
    "Asia/Ho_Chi_Minh",
    isValidTimezone,
    "Use an IANA name, for example Asia/Ho_Chi_Minh.",
  );
  const language = await askValid(
    "Report language vi/en [vi]: ",
    "vi",
    (v) => v === "vi" || v === "en",
    "Type vi or en.",
  );
  if (!trackerRepo || !reposRaw || !branch || !time || !tz || !language) {
    io.say(
      "Some answers were still invalid after several tries. Nothing was written; run `vicrew setup` again.",
    );
    return { ok: false };
  }
  const repos = reposRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  // each repo once: the tracker first, then the code repos
  const accessRepos: string[] = [];
  for (const r of [trackerRepo, ...repos])
    if (!accessRepos.some((x) => repoKey(x) === repoKey(r))) accessRepos.push(r);
  let access: AccessTable | undefined;
  io.say(ACCESS_GUIDE);
  for (let round = 0; round < MAX_TRIES && !access; round++) {
    const table: AccessTable = {};
    for (const r of accessRepos) {
      const lvl = await askValid(
        `  ${r} read/comment/write [read]: `,
        "read",
        (v) => LEVELS.includes(v),
        "Type read, comment or write.",
      );
      if (!lvl) {
        io.say(
          "Access answers were invalid after several tries. Nothing was written; run `vicrew setup` again.",
        );
        return { ok: false };
      }
      table[r] = lvl as AccessLevel;
    }
    io.say(renderAccess(table));
    if (yesDefault(await io.ask("Is this right? [Y/n]: "))) access = table;
  }
  if (!access) {
    io.say("Access was not confirmed. Nothing was written; run `vicrew setup` again.");
    return { ok: false };
  }
  const reviewable = repos.filter((r) => atLeast(levelOf(access, r), "comment"));
  const writable = repos.filter((r) => atLeast(levelOf(access, r), "write"));
  const trackerOk = atLeast(levelOf(access, trackerRepo), "comment");
  if (!reviewable.length)
    io.say(
      "No code repo is above read, so the reviewer and the work loop are not offered. Raise a repo with `vicrew access set`.",
    );

  const launchdAnswer = await io.ask(
    "Install the background service (launchd) so vicrew runs by itself? [y/N]: ",
  );

  io.say(SECURITY_GUIDE);
  const mode = await askValid(
    "Scan mode off/local/ci/both [off]: ",
    "off",
    (v) => ["off", "local", "ci", "both"].includes(v),
    "Type off, local, ci or both.",
  );
  if (!mode) {
    io.say(
      "Security answers were invalid after several tries. Nothing was written; run `vicrew setup` again.",
    );
    return { ok: false };
  }
  let secTools: Tool[] = [];
  let failOn: Severity = "high";
  if (mode !== "off") {
    const list = await askValid(
      `Tools, comma separated [${TOOLS.join(",")}]: `,
      TOOLS.join(","),
      (v) =>
        v
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean)
          .every((t) => (TOOLS as readonly string[]).includes(t)),
      `Choose from: ${TOOLS.join(", ")}.`,
    );
    secTools = (list ?? "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean) as Tool[];
    const sev = await askValid(
      "Block the MR at severity critical/high/medium/low [high]: ",
      "high",
      (v) => ["critical", "high", "medium", "low"].includes(v),
      "Type critical, high, medium or low.",
    );
    failOn = (sev ?? "high") as Severity;
  }

  const codeRepos = reviewable;
  const askRepos = async (q: string, from: string[]): Promise<string[] | undefined> => {
    const answer = await askValid(
      q,
      undefined,
      (v) =>
        v.trim().toLowerCase() === "all" ||
        (v
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean).length > 0 &&
          v
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean)
            .every((x) => from.includes(x))),
      `Choose from: ${from.join(", ")} (or type all).`,
    );
    if (!answer) return undefined;
    if (answer.trim().toLowerCase() === "all") {
      io.say(`  Heads up: this applies to ALL ${from.length} repos: ${from.join(", ")}`);
      return [...from];
    }
    return answer
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  };

  io.say(SCOPE_GUIDE);
  let reviewer: Record<string, unknown> | undefined;
  let work: Record<string, unknown> | undefined;
  let verifyCfg: Record<string, unknown> | undefined;
  const summary: string[] = [];

  if (reviewable.length && yes(await io.ask("Enable the automatic MR reviewer? [y/N]: "))) {
    const rRepos = await askRepos(
      `Review MRs in which repos? (${codeRepos.join(", ")}; comma separated, or type all): `,
      codeRepos,
    );
    const only = rRepos
      ? await askValid(
          "Which MRs? crew = only the crew's own bot/* branches, all = every open MR [crew]: ",
          "crew",
          (v) => v === "crew" || v === "all",
          "Type crew or all.",
        )
      : undefined;
    const fresh = yesDefault(
      await io.ask("Ignore MRs that already exist and review only MRs opened from now on? [Y/n]: "),
    );
    const blockOn = await askValid(
      "Block merge at severity critical/high/medium/low [medium]: ",
      "medium",
      (v) => ["critical", "high", "medium", "low"].includes(v),
      "Type critical, high, medium or low.",
    );
    const approve = yesDefault(await io.ask("Also approve MRs that pass? [Y/n]: "));
    let autoMergeRepos: string[] = [];
    const mergeable = (rRepos ?? []).filter((r) => writable.includes(r));
    if (rRepos && !mergeable.length)
      io.say("  Auto-merge is not offered: it needs write access to a reviewed repo.");
    if (rRepos && mergeable.length && yes(await io.ask("Auto-merge (squash) MRs that pass? [y/N]: "))) {
      const am = await askRepos(
        `Auto-merge in which repos? (${mergeable.join(", ")}, or type all): `,
        mergeable,
      );
      if (am && (await io.ask(`Type "merge" to confirm auto-merge in ${am.join(", ")}: `)).trim() === "merge")
        autoMergeRepos = am;
      else io.say("  Auto-merge NOT enabled.");
    }
    if (rRepos && only && blockOn) {
      reviewer = {
        enabled: true,
        repos: rRepos,
        only,
        ...(fresh ? { since: new Date((deps.now ?? Date.now)()).toISOString() } : {}),
        blockOn,
        approve,
        autoMerge: autoMergeRepos.length ? "squash" : "off",
        autoMergeRepos,
      };
      summary.push(
        `Reviewer: ${only === "crew" ? "the crew's own bot/* MRs" : "every open MR"} in ${rRepos.join(", ")}${fresh ? ", opened from now on only" : ", including MRs that already exist"}. Posts a verdict (pass, or block at ${blockOn}+)${approve ? " and approves passing MRs" : ""}.`,
        autoMergeRepos.length
          ? `Auto-merge: squash approved MRs into ${integrationBranchLabel(branch)} in ${autoMergeRepos.join(", ")} only.`
          : "It will NOT merge anything.",
      );
    }
  }

  if (!trackerOk) io.say("The work loop is not offered: the tracker needs comment access.");
  if (!writable.length) io.say("The work loop is not offered: no code repo has write access.");
  if (
    trackerOk &&
    writable.length &&
    yes(
      await io.ask("Enable the autonomous work loop (it picks tickets, writes code and opens MRs)? [y/N]: "),
    )
  ) {
    const wRepos = await askRepos(`Work in which repos? (${writable.join(", ")}, or type all): `, writable);
    const label = wRepos
      ? await askValid(
          "Only pick tickets with this label [crew-ok] (type any to allow every open ticket): ",
          "crew-ok",
          (v) => v.length > 0,
          "This is required.",
        )
      : undefined;
    const paths: Record<string, string> = {};
    for (const r of wRepos ?? []) {
      const path = await askValid(
        `Local checkout path for ${r}: `,
        undefined,
        (v) => v.length > 0,
        "This is required.",
      );
      if (path) paths[r] = path;
    }
    const check = (
      await io.ask("Command that must pass before an MR is opened, e.g. bun test (blank for none): ")
    ).trim();
    const maxJobs = await askValid(
      "Max tickets started per day [3]: ",
      "3",
      (v) => /^[1-9]\d*$/.test(v),
      "Type a positive number.",
    );
    const authors = (
      await io.ask(
        "Logins of outside review bots to trust, comma separated (blank = only vicrew's own account): ",
      )
    )
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    io.say(
      "QA / verification: before opening an MR the crew can run your UI or end-to-end tests (for example Playwright), keep the screenshots and reports as evidence, and compare results with a reference product. A failing run blocks the MR and sends the work back.",
    );
    const qaCmd = (
      await io.ask("Verification command, e.g. npx playwright test e2e (blank for none): ")
    ).trim();
    let compareCfg: { reference: string; actual: string } | undefined;
    if (yes(await io.ask("Compare results with a reference product? [y/N]: "))) {
      io.say(
        "  Give two commands that each print the same JSON (for example numbers read from the reference app and from yours).",
      );
      const reference = (await io.ask("Command that prints the reference values as JSON: ")).trim();
      const actual = (await io.ask("Command that prints our values as JSON: ")).trim();
      if (reference && actual) compareCfg = { reference, actual };
    }
    if (qaCmd || compareCfg) {
      verifyCfg = {
        enabled: true,
        runs: qaCmd ? [{ name: "qa", command: qaCmd, timeoutSec: 900 }] : [],
        evidenceDir: "vicrew-evidence",
        ...(compareCfg ? { compare: compareCfg } : {}),
      };
    }
    if (wRepos && label && maxJobs && Object.keys(paths).length === wRepos.length) {
      work = {
        enabled: true,
        repos: wRepos,
        ...(label === "any" ? {} : { onlyLabel: label }),
        repoPaths: paths,
        checks: check ? [check] : [],
        maxJobsPerDay: Number(maxJobs),
        ...(authors.length ? { review: { authors } } : {}),
      };
      summary.push(
        `Work loop: ${label === "any" ? "EVERY open ticket (P1 first)" : `tickets labelled "${label}"`}, in ${wRepos.join(", ")}, at most ${maxJobs} per day, one at a time. Opens MRs only; never merges.`,
      );
      if (verifyCfg)
        summary.push(
          "QA: the verification must pass (evidence is kept under ~/.vicrew/<profile>/evidence) before an MR is opened.",
        );
    }
  }

  if (summary.length) {
    io.say(`\nThis is what will run automatically:\n${summary.map((l) => `  - ${l}`).join("\n")}`);
    if (!yes(await io.ask("Apply this? [y/N]: "))) {
      reviewer = undefined;
      work = undefined;
      verifyCfg = undefined;
      io.say("Automation left off. You can turn it on later by running vicrew setup again.");
    }
  }

  let events: { enabled: true; repos?: string[] } | undefined;
  if (yes(await io.ask("Tell you in chat about new tickets, comments and reviews? [y/N]: "))) {
    io.say(
      `  Short messages, at most ${channels.includes("zalo") ? 30 : 100} a day besides the usual ones, then one digest an hour. The text of comments goes to Claude for the summary.`,
    );
    const split = (v: string) =>
      v
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
    const find = (x: string) => accessRepos.find((r) => repoKey(r) === repoKey(x));
    const answer = await askValid(
      `Watch which repos? (${accessRepos.join(", ")}; blank = all): `,
      "all",
      (v) => v === "all" || (split(v).length > 0 && split(v).every(find)),
      `Choose from: ${accessRepos.join(", ")}.`,
    );
    if (!answer) io.say("  Events NOT enabled.");
    else
      events = {
        enabled: true,
        ...(answer === "all" ? {} : { repos: split(answer).map((x) => find(x) as string) }),
      };
  }

  const config = {
    name,
    timezone: tz,
    language,
    report: { time },
    notify: { channels, dailyCap: 20 },
    ...(act ? { chat: { enabled: true } } : {}),
    tracker: { type: "github", repo: trackerRepo },
    vcs: { type: "github", repos, integrationBranch: branch },
    access,
    security: { mode, tools: secTools, failOn },
    ...(reviewer ? { reviewer } : {}),
    ...(work ? { work } : {}),
    ...(work && verifyCfg ? { verify: verifyCfg } : {}),
    ...(events ? { events } : {}),
  };
  const check = ProfileSchema.safeParse(config);
  if (!check.success) {
    io.say(
      `The answers do not form a valid profile (${check.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}). Nothing was written; run \`vicrew setup\` again.`,
    );
    return { ok: false };
  }

  const hello = `vicrew setup OK (profile ${name}). Daily report at ${time}.`;
  for (const c of channels) {
    const test =
      c === "zalo"
        ? await deps.makeNotifier(secrets.ZALO_BOT_TOKEN ?? "", secrets.ZALO_CHAT_ID ?? "").send(hello)
        : await deps.discord.send(secrets, hello);
    if (!test.ok) {
      io.say(`Test message failed on ${c} (${test.error ?? "unknown"}). Nothing was written.`);
      return { ok: false };
    }
  }
  io.say(`Test message sent — check ${channels.join(" and ")}.`);

  mkdirSync(dir, { recursive: true });
  writeFileSync(
    secretsPath,
    Object.entries(secrets)
      .map(([k, v]) => `${k}=${v}\n`)
      .join(""),
    { mode: 0o600 },
  );
  chmodSync(secretsPath, 0o600);
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  io.say(`Wrote ${configPath} and ${secretsPath} (mode 600).`);

  if (mode === "ci" || mode === "both")
    io.say(`Add the CI workflow to a code repo with: vicrew scan --ci-init --dir <repo> --profile ${name}`);
  if (yes(launchdAnswer)) {
    await deps.installLaunchd(name);
    io.say("Background service requested (see any error above).");
  } else {
    io.say(`Skipped. Start it later with: vicrew run --profile ${name}`);
  }
  return { ok: true, dir };
}
