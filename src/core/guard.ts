export type GuardOpts = {
  integrationBranch: string;
  botPrefix?: string;
  currentBranch?: string;
  claimLabel?: string;
  doneLabel?: string;
  extraDeny?: string[];
};
export type Verdict = { allow: true } | { allow: false; rule: string; reason: string };

const deny = (rule: string, reason: string): Verdict => ({ allow: false, rule, reason });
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

/** Quote-aware split of a shell line into simple commands (on ; && || | newline). */
function splitSegments(line: string): string[] {
  const segs: string[] = [];
  let cur = "";
  let q: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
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

export function tokenize(s: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3] ?? "");
  return out;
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
    const dst = refName(r);
    if (!dst.startsWith(bot))
      return deny("protected-branch", `pushes may only target ${bot}* branches, not "${dst}"`);
  }
  return ALLOW;
}

const GH_VALUE_FLAGS = new Set([
  "-X",
  "--method",
  "-H",
  "--header",
  "-f",
  "-F",
  "--field",
  "--raw-field",
  "--jq",
  "-q",
  "--template",
  "-t",
  "--input",
  "--hostname",
  "--cache",
]);
const GH_BODY_FLAGS = new Set(["-f", "-F", "--field", "--raw-field", "--input"]);

/** Method and path of a `gh api` call; `args` follow `gh api`. Handles separate, `=` and attached short flags. */
export function parseGhApi(args: string[]): { method: string; path: string } {
  let method = "";
  let path = "";
  let hasBody = false;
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
    } else if (a.startsWith("-") && a.length > 2 && GH_VALUE_FLAGS.has(a.slice(0, 2))) {
      name = a.slice(0, 2);
      val = a.slice(2);
    }
    if (GH_VALUE_FLAGS.has(name)) {
      if (val === undefined) val = args[++i] ?? "";
      if (name === "-X" || name === "--method") method = val.toUpperCase();
      else if (GH_BODY_FLAGS.has(name)) hasBody = true;
    } else if (!a.startsWith("-") && !path) path = a;
  }
  path = path
    .replace(/^https:\/\/api\.github\.com\//, "")
    .replace(/^\//, "")
    .replace(/[?#].*$/, "");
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
  if (grp === "api") return checkGhApi([sub, ...rest].filter(Boolean));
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
  return deny("gh-write", `gh ${grp} ${sub} is not allowed`);
}

const WRAPPERS = new Set(["env", "nohup", "time", "nice", "command", "exec", "xargs", "sudo", "timeout"]);
const SHELLS = new Set(["sh", "bash", "zsh"]);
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
const baseName = (t: string | undefined) => (t ?? "").split("/").pop() ?? "";
const isEnvAssign = (t: string) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(t);

/** Innermost simple commands of one argv: wrappers and `sh -c` are removed. */
function unwrap(argv: string[]): string[][] {
  const bin = baseName(argv[0]);
  if (SHELLS.has(bin)) {
    const ci = argv.findIndex((t, i) => i > 0 && /^-[A-Za-z]*c[A-Za-z]*$/.test(t));
    if (ci > 0) return simpleCommands(argv[ci + 1] ?? "");
  }
  if (WRAPPERS.has(bin)) {
    const rest = argv.slice(1);
    const k = rest.findIndex((t) => {
      const b = baseName(t);
      return WRAPPERS.has(b) || SHELLS.has(b) || KNOWN_PROGRAMS.has(b);
    });
    const inner = k >= 0 ? rest.slice(k) : rest.filter((t) => !isEnvAssign(t));
    if (inner.length) return unwrap(inner);
  }
  return [argv];
}

/** Splits a shell line (or argv) into simple commands, seeing through wrappers and `sh -c`. */
export function simpleCommands(cmd: string | string[]): string[][] {
  const segments = Array.isArray(cmd) ? [cmd] : splitSegments(cmd).map(tokenize);
  return segments.flatMap((argv) => (argv.length ? unwrap(argv) : []));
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
    // skip git's global options to find the real subcommand
    let i = 1;
    while (i < argv.length && (argv[i] as string).startsWith("-"))
      i += ["-C", "-c", "--git-dir", "--work-tree", "--namespace"].includes(argv[i] as string) ? 2 : 1;
    if (argv[i] === "push") return checkPush(argv.slice(i + 1), o);
  }
  if (bin === "gh") return checkGh(argv.slice(1), o);
  return ALLOW;
}

/** Decides whether the crew may run a command. Accepts an argv array or a shell line. */
export function checkCommand(cmd: string | string[], o: GuardOpts): Verdict {
  const segments = Array.isArray(cmd) ? [cmd] : splitSegments(cmd).map(tokenize);
  for (const argv of segments) {
    // profile and global-config rules see the original arguments, then every innermost command
    const r = checkRules(argv, o);
    if (!r.allow) return r;
    for (const inner of unwrap(argv)) {
      const v = checkRules(inner, o);
      if (!v.allow) return v;
      const w = checkSimple(inner, o);
      if (!w.allow) return w;
    }
  }
  return ALLOW;
}
