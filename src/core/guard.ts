export type GuardOpts = {
  integrationBranch: string;
  botPrefix?: string;
  currentBranch?: string;
  claimLabel?: string;
  doneLabel?: string;
  extraDeny?: string[];
};
export type Verdict = { allow: true } | { allow: false; rule: string; reason: string };

/** Hides the user and password of every URL in a text, so it may be logged or sent. */
export const redactUrls = (s: string) => s.replace(/:\/\/\S*@/g, "://***@");
/** The name of a flag without its value (`--x=secret` and `-xsecret` lose the secret). */
export const flagName = (a: string) => (a.startsWith("--") ? (a.split("=")[0] as string) : a.slice(0, 2));

const deny = (rule: string, reason: string): Verdict => ({ allow: false, rule, reason: redactUrls(reason) });

/** A command vicrew's own rules refused. It would be refused again, so callers hand over instead of retrying. */
export class GuardDenied extends Error {
  constructor(
    readonly rule: string,
    readonly reason: string,
  ) {
    super(`guard blocked (${rule}): ${reason}`);
    this.name = "GuardDenied";
  }
}
const ALLOW: Verdict = { allow: true };
const READ_ONLY = new Set([
  "cat",
  "less",
  "more",
  "head",
  "tail",
  "grep",
  "rg",
  "wc",
  "ls",
  "stat",
  "diff",
  "file",
]);

const GIT_VALUE_GLOBALS = ["-C", "-c", "--git-dir", "--work-tree", "--namespace"];
const GIT_JOINED_GLOBALS = ["--git-dir", "--work-tree", "--namespace"];
const GIT_BOOL_GLOBALS = new Set([
  "--no-pager",
  "--paginate",
  "-p",
  "-P",
  "--bare",
  "--no-replace-objects",
  "--literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
  "--no-optional-locks",
  "--no-lazy-fetch",
  "--no-advice",
  "--version",
  "--help",
  "-h",
]);

/**
 * Where git's subcommand is in an argv, and the global options before it. `known` is false when an
 * option is not on the known list: its value could hide the subcommand, so the caller must not trust `at`.
 */
export function gitSubcommand(argv: string[]): { at: number; globals: string[]; known: boolean } {
  let i = 1;
  let known = true;
  while (i < argv.length && (argv[i] as string).startsWith("-")) {
    const a = argv[i] as string;
    if (GIT_VALUE_GLOBALS.includes(a)) i += 2;
    else {
      if (!GIT_BOOL_GLOBALS.has(a) && !GIT_JOINED_GLOBALS.some((n) => a.startsWith(`${n}=`))) known = false;
      i++;
    }
  }
  return { at: i, globals: argv.slice(1, i), known };
}

/**
 * Why a git command other than `push` may still write to a remote; undefined when it does not.
 * `args` start at the subcommand.
 */
export function indirectPush([sub = "", ...args]: string[]): string | undefined {
  if (sub === "send-pack") return "git send-pack is not accepted";
  if ((sub === "subtree" || sub === "lfs") && args.includes("push")) return `git ${sub} push is not accepted`;
  const runs = sub === "rebase" || sub === "bisect" || (sub === "submodule" && args.includes("foreach"));
  if (runs && /(^|[^\w-])(gh|git\s(.*\s)?(push|send-pack))($|[^\w-])/is.test(args.join(" ")))
    return `git ${sub} may not run gh or git push`;
  return undefined;
}

/** The argv of a command that is exactly one simple `gh ...` or `git ...` call; undefined for anything else. */
export function directCommand(cmd: string | string[]): string[] | undefined {
  let argv: string[];
  if (Array.isArray(cmd)) argv = cmd;
  else {
    const segs = splitSegments(cmd);
    if (segs.length !== 1) return undefined;
    argv = tokenize((segs[0] as string).replace(TRAILING_REDIRECT, ""));
  }
  return argv[0] === "gh" || argv[0] === "git" ? argv : undefined;
}

/** Quote-aware split of a shell line into simple commands (on ; && || | newline). */
function splitSegments(line: string): string[] {
  const segs: string[] = [];
  let cur = "";
  let q: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (ch === "\\" && q !== "'" && i + 1 < line.length) {
      cur += ch + line[++i];
      continue;
    }
    if (q) {
      cur += ch;
      if (ch === q) q = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      q = ch;
      cur += ch;
    } else if (ch === ";" || ch === "\n" || ch === "|" || (ch === "&" && line[i + 1] === "&")) {
      if (ch === "&" || (ch === "|" && line[i + 1] === "|")) i++;
      segs.push(cur);
      cur = "";
    } else cur += ch;
  }
  segs.push(cur);
  return segs.map((s) => s.trim()).filter(Boolean);
}

/** Shell-like words: quotes may join into a word (`--body="a b"` is one token); backslash escapes. */
export function tokenize(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  let has = false;
  let q: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i] as string;
    if (q) {
      if (ch === q) q = null;
      else if (q === '"' && ch === "\\" && i + 1 < s.length && '"\\$`'.includes(s[i + 1] as string))
        cur += s[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      q = ch;
      has = true;
    } else if (ch === "\\" && i + 1 < s.length) {
      cur += s[++i];
      has = true;
    } else if (/\s/.test(ch)) {
      if (has) out.push(cur);
      cur = "";
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (has) out.push(cur);
  return out;
}

const KEYWORDS = new Set([
  "if",
  "then",
  "else",
  "elif",
  "fi",
  "for",
  "while",
  "until",
  "do",
  "done",
  "case",
  "esac",
  "select",
  "function",
  "coproc",
]);
const isEnvAssign = (t: string) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(t);
/** Program name without its directory, in lower case: macOS runs `GH` as `gh`. */
export const baseName = (t: string | undefined) => ((t ?? "").split("/").pop() ?? "").toLowerCase();
const TRAILING_REDIRECT = /(?:\s+(?:2>&1|>\/dev\/null|2>\/dev\/null))+\s*$/;

/** Plain word characters, spaces and whole quoted strings only; `--flag="a b"` is the one joined-quote form. */
function isPlain(seg: string): boolean {
  let q: string | null = null;
  let word = "";
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i] as string;
    if (q) {
      if (ch === q) {
        q = null;
        if (i + 1 < seg.length && !/\s/.test(seg[i + 1] as string)) return false;
      } else if (q === '"' && (ch === "$" || ch === "`")) return false;
    } else if (ch === '"' || ch === "'") {
      if (word && !/^--?[\w-]+=$/.test(word)) return false;
      q = ch;
    } else if (/\s/.test(ch)) word = "";
    else if (/[\w./:=@%+,~-]/.test(ch)) word += ch;
    else return false;
  }
  return q === null;
}

/**
 * A line that mentions gh or git is judged only when it is plain: words, whole quoted strings and the
 * separators ; && || | newline, with 2>&1 / >/dev/null / 2>/dev/null only at the end of a command.
 * Anything else (substitution, subshell, background, other redirection, comment, backslash, keyword,
 * eval/source, a shell without -c, env -S, joined or open quotes) is unclear. A line that names neither
 * gh nor git keeps today's behaviour.
 */
function isUnclear(line: string): boolean {
  const bare = line.replace(/\\\n/g, "").replace(/["'\\]/g, "");
  if (!/(^|[^A-Za-z0-9_-])(gh|git)($|[^A-Za-z0-9_-])/i.test(bare)) return false;
  if (line.includes("\\")) return true;
  for (const seg of splitSegments(line)) {
    const body = seg.replace(TRAILING_REDIRECT, "");
    if (!isPlain(body)) return true;
    const toks = tokenize(body);
    const first = toks.find((t) => !isEnvAssign(t));
    if (first !== undefined && KEYWORDS.has(first)) return true;
    // `.` counts only in command position (or behind a wrapper); -S only when the segment runs env
    const at = toks.findIndex((t) => !isEnvAssign(t));
    const head = at >= 0 ? baseName(toks[at]) : "";
    const cmdToks = at < 0 ? [] : WRAPPERS.has(head) ? toks.slice(at) : [toks[at] as string];
    if (cmdToks.some((t) => baseName(t) === ".")) return true;
    if (toks.some((t) => ["eval", "source", "builtin"].includes(baseName(t)))) return true;
    if (cmdToks.some((t) => baseName(t) === "env") && toks.some((t) => /^-[A-Za-z]*S[A-Za-z]*$/.test(t)))
      return true;
    if (toks.some((t) => t.startsWith("--split-string"))) return true;
    const runsShell = toks.some((t) => SHELLS.has(baseName(t)));
    if (runsShell && !toks.some((t) => /^-[A-Za-z]*c[A-Za-z]*$/.test(t))) return true;
  }
  return false;
}

const refName = (spec: string) =>
  spec
    .replace(/^\+/, "")
    .split(":")
    .pop()
    ?.replace(/^refs\/heads\//, "") ?? "";

function checkPush(args: string[], o: GuardOpts): Verdict {
  const bot = o.botPrefix ?? "bot/";
  if (args.some((a) => ["--all", "--mirror", "--tags", "--prune"].includes(a)))
    return deny("push-scope", "pushing all refs, mirrors or tags is not allowed");
  const pos = args.filter((a) => !a.startsWith("-"));
  const refs = pos.slice(1);
  if (refs.length === 0 || (refs.length === 1 && refs[0] === "HEAD")) {
    if (o.currentBranch?.startsWith(bot)) return ALLOW;
    return deny("push-needs-bot-branch", `name a ${bot}* branch explicitly (current branch is not one)`);
  }
  for (const r of refs) {
    const dst = refName(redactUrls(r)); // redact first: refName would cut the scheme off
    if (!dst.startsWith(bot))
      return deny("protected-branch", `pushes may only target ${bot}* branches, not "${dst}"`);
  }
  return ALLOW;
}

const API_SHORT_VALUE = "XHfFpqt";
const API_LONG_VALUE = new Set([
  "--method",
  "--header",
  "--field",
  "--raw-field",
  "--preview",
  "--jq",
  "--template",
  "--input",
  "--hostname",
  "--cache",
]);
const API_LONG_BOOL = new Set(["--include", "--paginate", "--slurp", "--silent", "--verbose"]);
const API_BODY = new Set(["f", "F", "--field", "--raw-field", "--input"]);

/**
 * Method and path of a `gh api` call; `args` follow `gh api`. Short flags are read letter by letter.
 * An unrecognised flag or a second path gives method "?" (treat as a write); a path that cannot be trusted
 * (`.`/`..`/percent-encoded segment, or a host other than github.com) is "".
 */
export function parseGhApi(args: string[]): { method: string; path: string } {
  let method = "";
  let path = "";
  let hasBody = false;
  let badHost = false;
  const apply = (name: string, val: string) => {
    if (name === "X" || name === "--method") method = val.toUpperCase();
    else if (API_BODY.has(name)) hasBody = true;
    else if (name === "--hostname" && val.toLowerCase() !== "github.com") badHost = true;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq > 0 ? a.slice(0, eq) : a;
      if (API_LONG_VALUE.has(name)) apply(name, eq > 0 ? a.slice(eq + 1) : (args[++i] ?? ""));
      else if (!API_LONG_BOOL.has(a)) return { method: "?", path: "" };
    } else if (a.startsWith("-") && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        const c = a[j] as string;
        if (c === "i") continue;
        if (!API_SHORT_VALUE.includes(c)) return { method: "?", path: "" };
        apply(c, a.slice(j + 1) || (args[++i] ?? ""));
        break;
      }
    } else if (path) return { method: "?", path: "" };
    else path = a;
  }
  path = path
    .replace(/^https:\/\/api\.github\.com\//, "")
    .replace(/^\//, "")
    .replace(/[?#].*$/, "");
  if (badHost || path.split("/").some((seg) => seg === "." || seg === ".." || seg.includes("%"))) path = "";
  return { method: method || (hasBody ? "POST" : "GET"), path };
}

function checkGhApi(args: string[]): Verdict {
  const { method: m, path } = parseGhApi(args);
  if (/\/merge$/.test(path) && m !== "GET") return deny("no-merge", "merging is done by the owner only");
  if (m === "GET") return ALLOW;
  if (m === "POST" && /^repos\/[^/]+\/[^/]+\/(issues|pulls)\/\d+\/comments$/.test(path)) return ALLOW;
  return deny("gh-write", `gh api ${m} ${path} is not allowed (only comments may be written)`);
}

function checkGh(args: string[], o: GuardOpts): Verdict {
  const [grp, sub = "", ...rest] = args;
  const flagVal = (names: string[]): string | undefined => {
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i] as string;
      if (names.includes(a)) return rest[i + 1];
      const eq = names.find((n) => a.startsWith(`${n}=`));
      if (eq) return a.slice(eq.length + 1);
    }
    return undefined;
  };
  if (grp === "release") return deny("no-deploy", "releasing is done by the owner only");
  if (grp === "workflow") return deny("no-deploy", "running workflows may deploy; owner only");
  if (grp === "api") return checkGhApi(args.slice(1));
  if (grp === "pr") {
    if (sub === "merge") return deny("no-merge", "merging is done by the owner only");
    if (["view", "list", "diff", "checks", "status", "comment", "checkout"].includes(sub)) return ALLOW;
    if (sub === "create") {
      return flagVal(["--base", "-B"]) === o.integrationBranch
        ? ALLOW
        : deny("mr-base", `MRs must target ${o.integrationBranch} (pass --base ${o.integrationBranch})`);
    }
    if (sub === "edit" && !flagVal(["--base", "-B"])) return ALLOW;
  }
  if (grp === "issue") {
    if (["view", "list", "comment", "status"].includes(sub)) return ALLOW;
    if (sub === "edit") {
      const labels = [flagVal(["--add-label"]), flagVal(["--remove-label"])].filter(Boolean) as string[];
      const allowed = [o.claimLabel, o.doneLabel].filter(Boolean);
      const onlyLabels = rest.every(
        (a) =>
          !a.startsWith("-") ||
          a.startsWith("--add-label") ||
          a.startsWith("--remove-label") ||
          a === "--repo" ||
          a === "-R" ||
          a.startsWith("--repo="),
      );
      if (labels.length && onlyLabels && labels.every((l) => l.split(",").every((x) => allowed.includes(x))))
        return ALLOW;
    }
  }
  if (grp === "auth" && sub === "status") return ALLOW;
  if (grp === "repo" && ["view", "clone"].includes(sub)) return ALLOW;
  if (grp === "run" && ["list", "view"].includes(sub)) return ALLOW;
  if (grp === "search") return ALLOW;
  const shown = [grp, ...(grp?.startsWith("-") ? [] : [sub])].map((a) =>
    a?.startsWith("-") ? flagName(a) : a,
  );
  return deny("gh-write", `gh ${shown.join(" ")} is not allowed`);
}

const WRAPPERS = new Set(["env", "nohup", "time", "nice", "command", "exec", "xargs", "sudo", "timeout"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash", "csh", "tcsh", "fish"]);
const KNOWN_PROGRAMS = new Set([
  "git",
  "gh",
  "eas",
  "vercel",
  "terraform",
  "kubectl",
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "firebase",
  "fastlane",
  "serverless",
  "sls",
]);
const dropAssigns = (argv: string[]) => {
  let i = 0;
  while (i < argv.length && isEnvAssign(argv[i] as string)) i++;
  return argv.slice(i);
};

const GH_GROUPS = new Set(
  "pr issue api repo release workflow run label secret variable gist project auth search ruleset cache".split(
    " ",
  ),
);
const GIT_WRITERS = new Set(["push", "send-pack", "subtree", "lfs", "submodule", "rebase", "bisect"]);

/** Whether the words after some other program look like a gh, git or `sh -c` command it would run. */
function startsCommand(argv: string[]): boolean {
  if (isEnvAssign(argv[0] as string)) return false;
  const bin = baseName(argv[0]);
  if (bin === "gh") {
    let i = 1; // gh accepts -R before the group
    while (/^(-R|--repo(=|$))/.test(argv[i] ?? "")) i += argv[i] === "-R" || argv[i] === "--repo" ? 2 : 1;
    return GH_GROUPS.has(argv[i] ?? "");
  }
  if (SHELLS.has(bin)) return argv.some((t) => /^-[A-Za-z]*c[A-Za-z]*$/.test(t));
  if (bin !== "git") return false;
  const g = gitSubcommand(argv);
  return (
    GIT_WRITERS.has(argv[g.at] ?? "") || (!g.known && argv.some((t) => t === "push" || t === "send-pack"))
  );
}

/** Innermost simple commands of one argv; undefined when a script inside cannot be judged. */
function unwrap(argv0: string[]): string[][] | undefined {
  const argv = dropAssigns(argv0);
  if (!argv.length) return [];
  const bin = baseName(argv[0]);
  if (SHELLS.has(bin)) {
    const ci = argv.findIndex((t, i) => i > 0 && /^-[A-Za-z]*c[A-Za-z]*$/.test(t));
    if (ci > 0) {
      // every later word is judged as a script: stricter, never looser
      const out: string[][] = [];
      for (const t of argv.slice(ci + 1)) {
        const r = simpleCommands(t);
        if (!r) return undefined;
        out.push(...r);
      }
      return out;
    }
  }
  if (WRAPPERS.has(bin)) {
    const rest = argv.slice(1);
    if (bin === "command" && ["-v", "-V"].includes(rest[0] ?? "")) return [argv];
    const head = rest.findIndex((t) => !isEnvAssign(t));
    if (head >= 0 && READ_ONLY.has(baseName(rest[head]))) return [rest.slice(head)];
    // every later gh, git, shell or deploy tool starts a candidate command; all of them are judged
    const starts: number[] = [];
    rest.forEach((t, i) => {
      const b = baseName(t);
      if (!isEnvAssign(t) && (SHELLS.has(b) || KNOWN_PROGRAMS.has(b))) starts.push(i);
    });
    if (starts.length) {
      const out: string[][] = [];
      for (const i of starts) {
        const r = unwrap(rest.slice(i));
        if (!r) return undefined;
        out.push(...r);
      }
      return out;
    }
    const inner = rest.filter((t) => !isEnvAssign(t));
    return inner.length ? unwrap(inner) : [argv];
  }
  const out = [argv];
  // the arguments of a direct gh or git command are its own text; any other program may be a launcher
  if (bin === "gh" || bin === "git") return out;
  for (let i = 1; i < argv.length; i++) {
    if (!startsCommand(argv.slice(i))) continue;
    const r = unwrap(argv.slice(i));
    if (!r) return undefined;
    out.push(...r);
  }
  return out;
}

function segmentsOf(cmd: string | string[]): string[][] | undefined {
  if (Array.isArray(cmd)) return [cmd];
  return isUnclear(cmd) ? undefined : splitSegments(cmd).map(tokenize);
}

/**
 * Splits a shell line (or argv) into the innermost simple commands, seeing through wrappers and `sh -c`.
 * Returns undefined when the line cannot be judged plainly (see isUnclear): the caller must refuse it.
 * An argv array is never re-tokenized; only the script argument of a shell is parsed.
 */
export function simpleCommands(cmd: string | string[]): string[][] | undefined {
  const segments = segmentsOf(cmd);
  if (!segments) return undefined;
  const out: string[][] = [];
  for (const argv of segments) {
    const r = unwrap(argv);
    if (!r) return undefined;
    out.push(...r);
  }
  return out;
}

function checkRules(argv: string[], o: GuardOpts): Verdict {
  const joined = argv.join(" ");
  for (const re of o.extraDeny ?? [])
    if (new RegExp(re).test(joined)) return deny("profile-rule", `blocked by profile rule /${re}/`);
  const bin = baseName(argv[0]);
  if (
    argv.some((t) => /\.claude\/CLAUDE\.md$/.test(t)) &&
    (!READ_ONLY.has(bin) || argv.some((t) => t === ">" || t === ">>"))
  ) {
    return deny("global-config", "the owner's global CLAUDE.md is never edited by the crew");
  }
  return ALLOW;
}

function checkSimple(argv: string[], o: GuardOpts): Verdict {
  const bin = baseName(argv[0]);
  const sub = argv[1] ?? "";
  const deployish =
    (bin === "eas" && ["submit", "update"].includes(sub)) ||
    (bin === "vercel" && argv.includes("--prod")) ||
    (bin === "terraform" && ["apply", "destroy"].includes(sub)) ||
    (bin === "kubectl" && ["apply", "delete", "rollout", "replace"].includes(sub)) ||
    (["npm", "pnpm", "yarn", "bun"].includes(bin) && ["publish", "deploy"].includes(sub)) ||
    (["firebase", "fastlane", "serverless", "sls"].includes(bin) && sub === "deploy") ||
    (bin === "fastlane" && ["release", "pilot", "deliver", "supply"].includes(sub));
  if (deployish) return deny("no-deploy", "deploying and publishing is done by the owner only");

  if (bin === "git") {
    const g = gitSubcommand(argv);
    if (!g.known) return deny("unclear-command", "a git global option here cannot be judged");
    const indirect = indirectPush(argv.slice(g.at));
    if (indirect) return deny("indirect-push", indirect);
    if (argv[g.at] === "push") return checkPush(argv.slice(g.at + 1), o);
  }
  if (bin === "gh") return checkGh(argv.slice(1), o);
  return ALLOW;
}

/** Decides whether the crew may run a command. Accepts an argv array or a shell line. */
export function checkCommand(cmd: string | string[], o: GuardOpts): Verdict {
  const unclear = deny(
    "unclear-command",
    "this command line cannot be judged plainly; run one plain command at a time",
  );
  const segments = segmentsOf(cmd);
  if (!segments) return unclear;
  for (const argv of segments) {
    // profile and global-config rules see the original arguments, then every innermost command
    const r = checkRules(argv, o);
    if (!r.allow) return r;
    const inners = unwrap(argv);
    if (!inners) return unclear;
    for (const inner of inners) {
      const v = checkRules(inner, o);
      if (!v.allow) return v;
      const w = checkSimple(inner, o);
      if (!w.allow) return w;
    }
  }
  return ALLOW;
}

/** Records a refused command as a `guard_denied` event, without URL credentials. */
export function recordDenied(
  store: { addEvent: (e: { ts: number; kind: string; detail: string }) => unknown },
  now: () => number,
  rule: string,
  cmd: string[],
): void {
  store.addEvent({
    ts: now(),
    kind: "guard_denied",
    detail: `${rule}: ${redactUrls(cmd.join(" ")).slice(0, 200)}`,
  });
}
