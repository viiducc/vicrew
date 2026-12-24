import { parseGhApi } from "./guard";

export type AccessLevel = "read" | "comment" | "write";
export type AccessTable = Record<string, AccessLevel>;

const ORDER: AccessLevel[] = ["read", "comment", "write"];

export function atLeast(have: AccessLevel, need: AccessLevel): boolean {
  return ORDER.indexOf(have) >= ORDER.indexOf(need);
}

const PART = "[A-Za-z0-9_.-]+";
const BARE = new RegExp(`^(${PART})/(${PART})$`);
const WEB = new RegExp(`^(?:https?://)?(?:www\\.)?([^/@:\\s]+)/(${PART})/(${PART})(?:[/?#].*)?$`, "i");
const SSH_URL = new RegExp(`^ssh://(?:[^@/\\s]+@)?([^/@:\\s]+)(?::\\d+)?/(${PART})/(${PART})/?$`, "i");
const SCP = new RegExp(`^[^@/\\s]+@([^:/\\s]+):/?(${PART})/(${PART})/?$`);

/** GitHub when the host is github.com; an SSH alias without a dot also counts. */
const isGithub = (host: string, alias: boolean) =>
  host.toLowerCase() === "github.com" || (alias && !host.includes("."));

/** Lower-case `owner/name` from a name, a GitHub URL or an SSH remote; undefined for anything else. */
export function normalizeRepo(s: string): string | undefined {
  const t = s.trim();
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

export function levelOf(table: AccessTable, repo: string): AccessLevel {
  const want = normalizeRepo(repo) ?? repo.toLowerCase();
  for (const [k, v] of Object.entries(table)) if ((normalizeRepo(k) ?? k.toLowerCase()) === want) return v;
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

function ghLevel(grp: string, sub: string, rest: string[]): AccessLevel {
  if (grp === "api") {
    const { method, path } = parseGhApi([sub, ...rest].filter(Boolean));
    if (method === "GET") return "read";
    return method === "POST" && COMMENT_PATH.test(path) ? "comment" : "write";
  }
  if (grp === "search") return "read";
  if (READ_SUBS[grp]?.includes(sub)) return "read";
  if (COMMENT_SUBS[grp]?.includes(sub)) return "comment";
  return "write";
}

/** Repos a `gh` call names: --repo/-R values, plus GitHub URLs among its non-text arguments. */
function ghRepos(args: string[]): string[] {
  const repos = new Set<string>();
  let explicit = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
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
    if (REPO_FLAGS.includes(name)) {
      explicit = true;
      const repo = normalizeRepo(val ?? args[++i] ?? "");
      if (!repo) return []; // a --repo we cannot read means the target is unknown
      repos.add(repo);
    } else if (TEXT_FLAGS.has(name)) {
      if (val === undefined) i++; // the value is free text: never a target
    } else if (/^(?:https?:\/\/|git@|ssh:\/\/|github\.com\/)/i.test(a)) {
      const repo = normalizeRepo(a);
      if (repo) repos.add(repo);
    }
  }
  return explicit ? [...repos] : []; // a URL alone does not name the repo: --repo is required
}

/** What a `gh ...` argv needs: the level it writes at and the repos it names ([] = unknown target). */
export function ghNeed(argv: string[]): { level: AccessLevel; repos: string[] } {
  const [, grp = "", sub = "", ...rest] = argv;
  const level = ghLevel(grp, sub, rest);
  if (grp === "api") {
    const { path } = parseGhApi([sub, ...rest].filter(Boolean));
    const m = path.match(/^repos\/([^/]+)\/([^/]+)/);
    const repo = m ? normalizeRepo(`${m[1]}/${m[2]}`) : undefined;
    return { level, repos: repo ? [repo] : [] };
  }
  return { level, repos: ghRepos(argv.slice(1)) };
}
