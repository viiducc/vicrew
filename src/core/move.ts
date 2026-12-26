import { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { z } from "zod";
import type { WizardIO } from "../init/wizard";
import type { Runner } from "../util/exec";
import { CHANNEL_SECRETS, loadSecrets, type Profile, parseProfile } from "./config";
import { redactUrls } from "./guard";
import { isValidProfileName } from "./paths";
import { requestTake } from "./requests";
import { Store } from "./state";
import { readJob, skipTicket, worktreeOf } from "./work";

const CONFIG = "vicrew.config.json";
const STATE = "state.db";
const SECRETS = "secrets.env";
const MEMORY = "MEMORY.md";
/** The only names a copy may hold, so an import never writes anywhere else. */
const NAME = /^(?:vicrew\.config\.json|state\.db|secrets\.env|MEMORY\.md|knowledge\/[^/\\\0]+\.md)$/;

const Copy = z.object({
  vicrew: z.literal(1),
  name: z.string().refine(isValidProfileName),
  home: z.string(),
  createdAt: z.string(),
  files: z.record(z.string().regex(NAME), z.string()),
});

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The database as it is at one moment, also while the daemon writes to it. */
function snapshot(path: string): Buffer {
  const tmp = mkdtempSync(join(tmpdir(), "vicrew-export-"));
  try {
    const db = new Database(path);
    try {
      db.run("PRAGMA busy_timeout = 5000");
      db.query("VACUUM INTO ?").run(join(tmp, STATE));
    } finally {
      db.close();
    }
    return readFileSync(join(tmp, STATE));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** `vicrew export`: one file with the config, the state, the memory and the lessons. Tokens only when asked. */
export function runExport(d: {
  dir: string;
  name: string;
  out: string;
  withSecrets: boolean;
  home: string;
  now: () => number;
  say: (s: string) => void;
}): number {
  const has = (f: string) => existsSync(join(d.dir, f));
  if (!has(CONFIG)) {
    d.say(`No profile at ${join(d.dir, CONFIG)}. Run \`vicrew setup\` first.`);
    return 1;
  }
  try {
    const files: Record<string, string> = {};
    const add = (f: string) => {
      files[f] = readFileSync(join(d.dir, f)).toString("base64");
    };
    add(CONFIG);
    if (has(MEMORY)) add(MEMORY);
    if (has("knowledge"))
      for (const f of readdirSync(join(d.dir, "knowledge"), { withFileTypes: true }))
        if (f.isFile() && NAME.test(`knowledge/${f.name}`)) add(`knowledge/${f.name}`);
    if (d.withSecrets && has(SECRETS)) add(SECRETS);
    if (has(STATE)) files[STATE] = snapshot(join(d.dir, STATE)).toString("base64");
    const copy: z.infer<typeof Copy> = {
      vicrew: 1,
      name: d.name,
      home: d.home,
      createdAt: new Date(d.now()).toISOString(),
      files,
    };
    // `wx`: an older copy is never written over
    writeFileSync(d.out, gzipSync(JSON.stringify(copy)), { mode: 0o600, flag: "wx" });
  } catch (e) {
    d.say(
      (e as NodeJS.ErrnoException).code === "EEXIST"
        ? `${d.out} already exists; not overwriting.`
        : `Not exported: ${message(e)}`,
    );
    return 1;
  }
  d.say(`Wrote ${resolve(d.out)}.`);
  d.say(
    d.withSecrets
      ? "It holds your bot tokens, unencrypted. Copy it only over a safe way such as scp, and delete it afterwards."
      : "It holds no bot tokens, but it does hold your settings, your memory and recent chat texts. Keep it private.",
  );
  d.say("On the other machine: vicrew import <this file>");
  return 0;
}

export type ImportDeps = {
  file: string;
  /** Another name than the one in the copy. */
  as?: string;
  dirOf: (name: string) => string;
  io: WizardIO;
  runner: Runner;
  home: string;
};

/** `vicrew import`: puts a copy back as a new profile. Nothing starts by itself, and no profile is replaced. */
export async function runImport(d: ImportDeps): Promise<number> {
  const { say } = d.io;
  let copy: z.infer<typeof Copy>;
  try {
    copy = Copy.parse(JSON.parse(gunzipSync(readFileSync(d.file)).toString("utf8")));
  } catch (e) {
    say(
      (e as NodeJS.ErrnoException).code === "ENOENT"
        ? `There is no file ${d.file}.`
        : `${d.file} is not a copy made by \`vicrew export\`, or it is damaged.`,
    );
    return 1;
  }
  const name = d.as ?? copy.name;
  const dir = d.dirOf(name);
  if (existsSync(dir) && readdirSync(dir).length) {
    say(`${dir} already exists and is not touched. Use another name with --profile, or move it away.`);
    return 1;
  }
  let tmp: string | undefined;
  let profile: Profile;
  let config: string;
  try {
    config = Buffer.from(copy.files[CONFIG] ?? "", "base64").toString("utf8");
    parseProfile(config, CONFIG);
    config = await askPaths(config, d);
    profile = parseProfile(config, CONFIG);
    // written only after the last question, so stopping at one leaves no tokens behind
    mkdirSync(dirname(dir), { recursive: true });
    tmp = mkdtempSync(`${dir}.import-`);
    for (const [f, data] of Object.entries(copy.files)) {
      const to = join(tmp, f);
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, f === CONFIG ? config : Buffer.from(data, "base64"), { mode: 0o600 });
    }
    if (existsSync(join(tmp, STATE))) {
      const store = new Store(join(tmp, STATE));
      try {
        const r = store.db.query("PRAGMA integrity_check").get() as { integrity_check?: string } | null;
        if (r?.integrity_check !== "ok") throw new Error("the state in this copy is damaged");
      } finally {
        store.close();
      }
    }
    renameSync(tmp, dir);
  } catch (e) {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    say(`Not imported: ${message(e)}`);
    return 1;
  }

  say(`\nImported profile "${name}" into ${dir} (copy of ${copy.createdAt}).`);
  if (copy.home !== d.home && config.includes(copy.home))
    say(
      `The config still names folders under ${copy.home}, the old home. Correct them in ${join(dir, CONFIG)}.`,
    );
  const secrets = existsSync(join(dir, SECRETS)) ? loadSecrets(join(dir, SECRETS)) : {};
  // last, because it adds a worktree to a real checkout
  if (existsSync(join(dir, STATE))) {
    const store = new Store(join(dir, STATE));
    try {
      await moveJob(store, profile, d);
    } catch (e) {
      store.setKv("work:job", "");
      say(`The ticket that was in progress could not be taken along: ${message(e)}`);
    } finally {
      store.close();
    }
  }
  const steps = [
    "On the old machine, stop vicrew first (vicrew service remove). Two at once would split your messages.",
    "Log in here: gh auth login, then claude",
    ...profile.notify.channels
      .filter((c) => CHANNEL_SECRETS[c].some((k) => !secrets[k]))
      .map((c) => `Give the ${c} token again: vicrew channel add ${c} --profile ${name}`),
    `Check: vicrew doctor --profile ${name}`,
    `Start: vicrew service install --profile ${name}`,
  ];
  say(`\nLeft to do:\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`);
  return 0;
}

/** The config with the checkouts of this machine. */
async function askPaths(config: string, d: ImportDeps): Promise<string> {
  const raw = JSON.parse(config) as {
    work?: { enabled?: boolean; repos?: string[]; repoPaths?: Record<string, string> };
  };
  const paths = raw.work?.repoPaths;
  if (!paths || !Object.keys(paths).length) return config;
  const isCheckout = (p: string) => existsSync(join(p, ".git"));
  for (const [repo, old] of Object.entries(paths)) {
    for (;;) {
      const offer = isCheckout(old) ? old : "";
      const said = await d.io.ask(`Folder of ${repo} on this machine [${offer || "skip"}]: `);
      const path = said.trim().replace(/^~(?=\/|$)/, d.home) || offer;
      if (!path) {
        delete paths[repo];
        d.io.say(`Skipped ${repo}. Its folder can be set later in work.repoPaths.`);
        break;
      }
      if (isCheckout(resolve(path))) {
        paths[repo] = resolve(path);
        break;
      }
      d.io.say(`${path} is not a git checkout. Clone ${repo} first, or press Enter to skip.`);
    }
  }
  // it needs the folder of each of its repos; dropping a repo instead would send its tickets to another one
  if (raw.work?.enabled && raw.work.repos?.some((r) => !paths[r])) {
    raw.work.enabled = false;
    d.io.say(
      "The work loop is off until each repo in work.repos has its folder: then set work.enabled again.",
    );
  }
  return `${JSON.stringify(raw, null, 2)}\n`;
}

/** Pushed work goes on from its branch. Work that was never pushed stayed behind and starts again. */
async function moveJob(store: Store, profile: Profile, d: ImportDeps): Promise<void> {
  const j = readJob(store);
  if (!j) return;
  const { say } = d.io;
  const repoPath = profile.work.repoPaths[j.repo];
  if (j.phase === "implementing") {
    store.setKv("work:job", "");
    // it keeps its claim label, so only being asked for brings it back
    skipTicket(store, j.id);
    requestTake(store, Number(j.id));
    say(`Ticket #${j.id} was in progress and not pushed: it starts again.`);
    return;
  }
  const worktree = repoPath ? worktreeOf(repoPath, j.id) : "";
  const branch = `refs/remotes/origin/${j.branch}`;
  let why = repoPath ? "" : `${j.repo} has no folder here`;
  if (repoPath)
    for (const words of [
      ["fetch", "origin", `+refs/heads/${j.branch}:${branch}`],
      // `-b`, not `-B`: a local branch with this name may hold work that is nowhere else
      ["worktree", "add", "-b", j.branch, worktree, branch],
    ]) {
      const r = await d.runner(["git", "-C", repoPath, ...words], { timeoutMs: 120_000 });
      if (r.code === 0) continue;
      why = redactUrls(r.stderr).trim().split("\n").pop() || `git ${words[0]} failed`;
      break;
    }
  if (!why) {
    store.setKv("work:job", JSON.stringify({ ...j, worktree, unpushed: false }));
    say(`Ticket #${j.id} goes on from its branch ${j.branch}.`);
    return;
  }
  store.setKv("work:job", "");
  skipTicket(store, j.id);
  say(`Ticket #${j.id} cannot go on here (${why}). Its PR is left to you: ${j.prUrl ?? j.branch}`);
}
