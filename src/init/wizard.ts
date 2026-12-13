import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Notifier } from "../adapters/notify/types";
import { type Severity, TOOLS, type Tool } from "../adapters/scan/parse";
import { INSTALL_HINT } from "../adapters/scan/run";
import { isValidTime, isValidTimezone } from "../core/config";
import { isValidProfileName, profileDir } from "../core/paths";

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
const MAX_TRIES = 3;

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
  io.say("Chat detected.\n\nStep 4 — project details");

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
    security: { mode, tools: secTools, failOn },
  };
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
