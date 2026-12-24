import type { Runner } from "../util/exec";
import type { Profile } from "./config";
import {
  baseName,
  directCommand,
  flagName,
  GuardDenied,
  gitSubcommand,
  indirectPush,
  parseGhApi,
  redactUrls,
  simpleCommands,
} from "./guard";

export type AccessLevel = "read" | "comment" | "write";
export type AccessTable = Record<string, AccessLevel>;

const ORDER: AccessLevel[] = ["read", "comment", "write"];

export function atLeast(have: AccessLevel, need: AccessLevel): boolean {
  return ORDER.indexOf(have) >= ORDER.indexOf(need);
}

const PART = "[A-Za-z0-9_.-]+";
const BARE = new RegExp(`^(${PART})/(${PART})$`);
const WEB = new RegExp(
  `^(?:https?://(?:[^/@\\s?#]*@)?)?(?:www\\.)?([^/@:\\s]+)/(${PART})/(${PART})(?:[/?#].*)?$`,
  "i",
);
const SSH_URL = new RegExp(`^ssh://(?:[^@/\\s]+@)?([^/@:\\s]+)(?::\\d+)?/(${PART})/(${PART})/?$`, "i");
// the user is optional; without one, a single letter is a Windows drive, not a host
const SCP = new RegExp(`^(?:[^@:/\\s]+@|(?![A-Za-z]:))([^@:/\\s]+):/?(${PART})/(${PART})/?$`);
const HTTPS_PORT = /^(https:\/\/(?:[^/@\s?#]*@)?[^/@:\s?#]+):443(?=\/)/i;

/** GitHub when the host is github.com; over SSH also ssh.github.com, `github.com-<alias>` or a dotless alias. */
const isGithub = (host: string, ssh: boolean) => {
  const h = host.toLowerCase();
  return (
    h === "github.com" ||
    (ssh && (h === "ssh.github.com" || /^github\.com-[a-z0-9_-]+$/.test(h) || !h.includes(".")))
  );
};

/** Lower-case `owner/name` from a name, a GitHub URL or an SSH remote; undefined for anything else. */
export function normalizeRepo(s: string): string | undefined {
  const t = s.trim().replace(HTTPS_PORT, "$1");
  let owner: string | undefined;
  let name: string | undefined;
  const bare = t.match(BARE);
  const ssh = t.match(SSH_URL) ?? t.match(SCP);
  const web = t.match(WEB);
  if (bare) [, owner, name] = bare;
  else if (ssh) {
    if (isGithub(ssh[1] as string, true)) [, , owner, name] = ssh;
  } else if (web) {
    if (isGithub(web[1] as string, false)) [, , owner, name] = web;
  }
  name = name?.replace(/\.git$/i, "");
  if (!owner || !name || [owner, name].some((x) => /^\.+$/.test(x))) return undefined;
  return `${owner}/${name}`.toLowerCase();
}

/** The case-free key two spellings of one repo share. */
export const repoKey = (r: string) => normalizeRepo(r) ?? r.toLowerCase();

export function levelOf(table: AccessTable, repo: string): AccessLevel {
  const want = repoKey(repo);
  for (const [k, v] of Object.entries(table)) if (repoKey(k) === want) return v;
  return "read";
}

const READ_SUBS: Record<string, string[]> = {
  pr: ["view", "list", "diff", "checks", "status", "checkout"],
  issue: ["view", "list", "status"],
  run: ["list", "view"],
  repo: ["view", "clone"],
  auth: ["status"],
};
const COMMENT_SUBS: Record<string, string[]> = {
  pr: ["comment", "review"],
  issue: ["comment", "edit"],
};
const COMMENT_PATH = /^repos\/[^/]+\/[^/]+\/(issues|pulls)\/\d+\/comments$/;
const TEXT_FLAGS = new Set([
  "--body",
  "-b",
  "--body-file",
  "-F",
  "--title",
  "-t",
  "--base",
  "-B",
  "--head",
  "-H",
  "--label",
  "-l",
  "--add-label",
  "--remove-label",
]);
const REPO_FLAGS = ["--repo", "-R"];

function ghLevel(grp: string, sub: string): AccessLevel {
  if (grp === "search") return "read";
  if (READ_SUBS[grp]?.includes(sub)) return "read";
  if (COMMENT_SUBS[grp]?.includes(sub)) return "comment";
  return "write";
}

// flags known to take no value; a --repo right after any other flag may be that flag's value
const BOOL_FLAGS = new Set([
  "--approve",
  "--request-changes",
  "--squash",
  "--merge",
  "--rebase",
  "--auto",
  "--admin",
  "--delete-branch",
  "--draft",
  "--fill",
  "--web",
  "--yes",
  "--watch",
  "--edit-last",
  "--create-if-none",
  "--no-maintainer-edit",
  "--help",
]);
// short flags are never assumed boolean: -r, -a, -m and -c take values in some subcommands
const isBoolFlag = (a: string) => BOOL_FLAGS.has(a);

/** Repos a `gh` call names: --repo/-R values, plus GitHub URLs among its non-text arguments. */
function ghRepos(args: string[]): string[] {
  const repos = new Set<string>();
  let explicit = false;
  let pending = false; // the previous token was a flag that may still be waiting for its value
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const wasPending = pending;
    pending = false;
    let name = a;
    let val: string | undefined;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) {
        name = a.slice(0, eq);
        val = a.slice(eq + 1);
      }
    } else if (a.length > 2 && a.startsWith("-") && (TEXT_FLAGS.has(a.slice(0, 2)) || a.startsWith("-R"))) {
      name = a.slice(0, 2);
      val = a.slice(2);
    }
    if (
      a.startsWith("-") &&
      !a.startsWith("--") &&
      a.length > 2 &&
      a.indexOf("R") > 1 &&
      !TEXT_FLAGS.has(a.slice(0, 2))
    )
      return []; // -dR o/x
    if (REPO_FLAGS.includes(name)) {
      if (wasPending) return []; // it may be the value of the flag before it, not a target
      explicit = true;
      const repo = normalizeRepo(val ?? args[++i] ?? "");
      if (!repo) return []; // a --repo we cannot read means the target is unknown
      repos.add(repo);
    } else if (TEXT_FLAGS.has(name)) {
      if (val === undefined) {
        if (wasPending) return []; // we cannot tell whether this flag is the earlier flag's value
        i++; // the value is free text: never a target
      }
    } else if (a.startsWith("-") && !a.includes("=") && !isBoolFlag(a)) {
      pending = true;
    } else if (/^(?:https?:\/\/|git@|ssh:\/\/|github\.com\/)/i.test(a)) {
      const repo = normalizeRepo(a);
      if (repo) repos.add(repo);
    }
  }
  return explicit ? [...repos] : []; // a URL alone does not name the repo: --repo is required
}

/** What a `gh ...` argv needs: the level it writes at and the repos it names ([] = unknown target). */
export function ghNeed(argv: string[]): { level: AccessLevel; repos: string[] } {
  const [, grp = "", sub = ""] = argv;
  if (grp === "api") {
    const { method, path } = parseGhApi(argv.slice(2));
    const level =
      method === "GET" ? "read" : method === "POST" && COMMENT_PATH.test(path) ? "comment" : "write";
    const m = path.match(/^repos\/([^/]+)\/([^/]+)/);
    const repo = m ? normalizeRepo(`${m[1]}/${m[2]}`) : undefined;
    return { level, repos: repo ? [repo] : [] };
  }
  return { level: ghLevel(grp, sub), repos: ghRepos(argv.slice(1)) };
}

export type AccessVerdict = { allow: true } | { allow: false; rule: "repo-access"; reason: string };

/** Thrown by `withAccess`; the message reads `guard blocked (repo-access): <reason>`. */
export class AccessDenied extends GuardDenied {
  constructor(reason: string) {
    super("repo-access", reason);
    this.name = "AccessDenied";
  }
}

const refuse = (reason: string): AccessVerdict => ({
  allow: false,
  rule: "repo-access",
  reason: redactUrls(reason),
});
const NO_SUBMODULES = "--no-recurse-submodules";
const PUSH_FLAGS = new Set([
  "-u",
  "--set-upstream",
  "-f",
  "--force",
  "--force-with-lease",
  "-q",
  "--quiet",
  "-v",
  "--verbose",
  "--porcelain",
  "--no-verify",
  NO_SUBMODULES,
]);
const REMOTE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

/** Judges every named repo against the table for the level a command needs. */
function judge(table: AccessTable, repos: string[], need: AccessLevel): AccessVerdict | undefined {
  for (const repo of new Set(repos)) {
    const have = levelOf(table, repo);
    if (!atLeast(have, need)) return refuse(`${repo} is "${have}"; this needs "${need}"`);
  }
  return undefined;
}

/**
 * The one accepted push: `git [-C dir]... push --no-recurse-submodules [known flags] <remote-name> [refspec...]`.
 * Without that flag the owner's git config could push submodules too. Reasons never hold a URL.
 */
async function checkPush(
  globals: string[],
  args: string[],
  o: { table: AccessTable; runner: Runner; cwd?: string },
): Promise<AccessVerdict> {
  for (let i = 0; i < globals.length; i += 2)
    if (globals[i] !== "-C") return refuse("git push may only use the -C global option");
  const positional: string[] = [];
  for (const a of args) {
    if (a.startsWith("-")) {
      if (!PUSH_FLAGS.has(a)) return refuse(`git push flag "${flagName(a)}" is not accepted`);
    } else positional.push(a);
  }
  if (!args.includes(NO_SUBMODULES)) return refuse(`git push needs ${NO_SUBMODULES}`);
  const remote = positional[0];
  if (!remote || !REMOTE_NAME.test(remote))
    return refuse("git push must name a configured remote, not a URL or path");
  const r = await o.runner(["git", ...globals, "remote", "get-url", "--push", "--all", remote], {
    cwd: o.cwd,
  });
  const urls = r.stdout.split("\n").filter((u) => u.trim());
  if (r.code !== 0 || urls.length === 0)
    return refuse(`the push URL of remote "${remote}" cannot be resolved`);
  const repos: string[] = [];
  for (const u of urls) {
    const repo = normalizeRepo(u);
    if (!repo) return refuse(`remote "${remote}" does not push to a GitHub repo this crew can judge`);
    repos.push(repo);
  }
  return judge(o.table, repos, "write") ?? { allow: true };
}

/** Decides whether a command (argv or shell line) may run, given the access level of each repo. */
export async function checkAccess(
  cmd: string | string[],
  o: { table: AccessTable; runner: Runner; cwd?: string },
): Promise<AccessVerdict> {
  const cmds = simpleCommands(cmd);
  if (!cmds) return refuse("this command line cannot be judged plainly; run one plain command at a time");
  const direct = directCommand(cmd);
  const notDirect = refuse("a GitHub write must be run directly, as one plain gh or git command");
  for (const argv of cmds) {
    const bin = baseName(argv[0]);
    if (bin === "gh") {
      const { level, repos } = ghNeed(argv);
      if (level === "read") continue;
      if (!direct) return notDirect;
      if (repos.length === 0) return refuse("a gh write must name its repo with --repo");
      const v = judge(o.table, repos, level);
      if (v) return v;
    } else if (bin === "git") {
      const g = gitSubcommand(argv);
      if (!g.known) return refuse("a git global option here cannot be judged");
      if (g.globals.some((x) => /^alias\./i.test(x))) return refuse("git aliases cannot be judged");
      const indirect = indirectPush(argv.slice(g.at));
      if (indirect) return refuse(indirect);
      if (argv[g.at] !== "push") continue;
      if (!direct) return notDirect;
      const v = await checkPush(g.globals, argv.slice(g.at + 1), o);
      if (!v.allow) return v;
    }
  }
  return { allow: true };
}

/** Wraps a runner so a command that breaks the repo levels never runs. */
export function withAccess(
  runner: Runner,
  o: { table: AccessTable; onDenied?: (cmd: string[], v: { rule: string; reason: string }) => void },
): Runner {
  return async (cmd, opts) => {
    const v = await checkAccess(cmd, { table: o.table, runner, cwd: opts?.cwd });
    if (!v.allow) {
      o.onDenied?.(cmd, v);
      throw new AccessDenied(v.reason);
    }
    return runner(cmd, opts);
  };
}

/** The level of every repo of a profile, keyed as the profile spells it: `access` when given, else derived from the roles. */
export function resolveAccess(
  p: Pick<Profile, "access" | "work" | "reviewer" | "tracker" | "vcs">,
): AccessTable {
  const derived = new Map<string, AccessLevel>();
  const raise = (repos: string[], level: AccessLevel) => {
    for (const r of repos) {
      const have = derived.get(repoKey(r)) ?? "read";
      if (!atLeast(have, level)) derived.set(repoKey(r), level);
    }
  };
  raise([p.tracker.repo, ...p.reviewer.repos], "comment");
  raise([...p.work.repos, ...p.reviewer.autoMergeRepos], "write");
  const out: AccessTable = {};
  for (const name of [p.tracker.repo, ...p.vcs.repos]) {
    if (Object.keys(out).some((k) => repoKey(k) === repoKey(name))) continue;
    out[name] = p.access ? levelOf(p.access, name) : (derived.get(repoKey(name)) ?? "read");
  }
  return out;
}

const LEVEL_LABELS: [AccessLevel, string][] = [
  ["write", "Can write code and open PRs"],
  ["comment", "Can comment only"],
  ["read", "Read only, never touched"],
];

/** One line per level, widest label first, repos joined with commas. */
export function renderAccess(table: AccessTable): string {
  const width = Math.max(...LEVEL_LABELS.map(([, l]) => l.length));
  return LEVEL_LABELS.map(([level, label]) => {
    const repos = Object.entries(table)
      .filter(([, v]) => v === level)
      .map(([k]) => k);
    return `${label.padEnd(width)} : ${repos.length ? repos.join(", ") : "(none)"}`;
  }).join("\n");
}
