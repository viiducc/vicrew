import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { runExport, runImport } from "../../src/core/move";
import { takeRequests } from "../../src/core/requests";
import { Store } from "../../src/core/state";
import { bunRunner } from "../../src/util/exec";

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "vicrew-move-")));
const sh = (cwd: string, ...cmd: string[]) => {
  const r = Bun.spawnSync(cmd, { cwd, stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return r.stdout.toString().trim();
};

/** An old home with a profile, and a new one to import into. */
function rig(work: Record<string, unknown> = {}) {
  const old = temp();
  const fresh = temp();
  const dir = join(old, "p");
  mkdirSync(join(dir, "knowledge"), { recursive: true });
  const config = {
    name: "p",
    language: "en",
    tracker: { type: "github", repo: "acme/tickets" },
    vcs: { type: "github", repos: ["acme/app"], integrationBranch: "develop" },
    notify: { channels: ["zalo"] },
    work,
  };
  writeFileSync(join(dir, "vicrew.config.json"), JSON.stringify(config));
  writeFileSync(join(dir, "secrets.env"), "ZALO_BOT_TOKEN=top-secret\nZALO_CHAT_ID=1\n");
  writeFileSync(join(dir, "MEMORY.md"), "- [M1] use bun\n");
  writeFileSync(join(dir, "knowledge", "a.md"), "lesson");
  writeFileSync(join(dir, "knowledge", ".index.sqlite"), "index");
  const store = new Store(join(dir, "state.db"));
  store.setKv("k", "v");
  const said: string[] = [];
  const answers: string[] = [];
  const file = join(old, "copy.json.gz");
  const say = (s: string) => void said.push(s);
  return {
    old,
    fresh,
    dir,
    store,
    said,
    answers,
    file,
    text: () => said.join("\n"),
    export: (withSecrets = false) =>
      runExport({ dir, name: "p", out: file, withSecrets, home: old, now: () => 0, say }),
    import: (as?: string) =>
      runImport({
        file,
        ...(as ? { as } : {}),
        dirOf: (n) => join(fresh, n),
        io: { say, ask: async () => answers.shift() ?? "" },
        runner: bunRunner,
        home: fresh,
      }),
  };
}

test("a profile moves with its state, memory and lessons, but without tokens", async () => {
  const r = rig();
  expect(r.export()).toBe(0); // the store is still open, as it is while the daemon runs
  expect(statSync(r.file).mode & 0o777).toBe(0o600);
  expect(gunzipSync(readFileSync(r.file)).toString()).not.toContain("secrets.env");
  expect(await r.import()).toBe(0);
  const to = join(r.fresh, "p");
  expect(readdirSync(to).sort()).toEqual(["MEMORY.md", "knowledge", "state.db", "vicrew.config.json"]);
  expect(readdirSync(join(to, "knowledge"))).toEqual(["a.md"]);
  expect(readFileSync(join(to, "MEMORY.md"), "utf8")).toBe("- [M1] use bun\n");
  expect(new Store(join(to, "state.db")).getKv("k")).toBe("v");
  expect(readdirSync(r.fresh)).toEqual(["p"]); // nothing temporary is left
  expect(r.text()).toContain("vicrew channel add zalo --profile p");
  expect(r.text()).toContain("stop vicrew first");
});

test("tokens move only when asked for, with a warning", async () => {
  const r = rig();
  r.export(true);
  expect(r.text()).toContain("unencrypted");
  expect(r.text()).not.toContain("top-secret");
  expect(await r.import("q")).toBe(0);
  const secrets = join(r.fresh, "q", "secrets.env");
  expect(readFileSync(secrets, "utf8")).toContain("top-secret");
  expect(statSync(secrets).mode & 0o777).toBe(0o600);
  expect(r.text()).not.toContain("channel add");
});

test("neither an older copy nor an existing profile is written over", async () => {
  const r = rig();
  r.export();
  const first = readFileSync(r.file);
  expect(r.export()).toBe(1);
  expect(readFileSync(r.file).equals(first)).toBe(true);
  mkdirSync(join(r.fresh, "p"));
  writeFileSync(join(r.fresh, "p", "mine"), "x");
  expect(await r.import()).toBe(1);
  expect(readdirSync(join(r.fresh, "p"))).toEqual(["mine"]);
});

test("a file that is no copy, or names a place outside the profile, is refused", async () => {
  const r = rig();
  expect(await r.import()).toBe(1);
  expect(r.text()).toContain("There is no file");
  writeFileSync(r.file, "hello");
  expect(await r.import()).toBe(1);
  r.export();
  for (const [name, files] of [
    ["p", { "../evil": "" }],
    ["p", { "knowledge/../../evil.md": "" }],
    ["../p", {}],
  ]) {
    writeFileSync(r.file, gzipSync(JSON.stringify({ vicrew: 1, name, home: "/", createdAt: "", files })));
    expect(await r.import()).toBe(1);
  }
  expect(readdirSync(r.fresh)).toEqual([]);
});

test("a copy with a broken config leaves nothing behind", async () => {
  const r = rig();
  writeFileSync(join(r.dir, "vicrew.config.json"), "{}");
  r.export();
  expect(await r.import()).toBe(1);
  expect(readdirSync(r.fresh)).toEqual([]);
});

const job = (over: Record<string, unknown>) =>
  JSON.stringify({
    id: "7",
    title: "t",
    url: "u",
    repo: "acme/app",
    branch: "bot/7-t",
    worktree: "/old/app-worktrees/7",
    scan: "off",
    fixRounds: 0,
    attempts: 0,
    secFixes: 0,
    phase: "awaiting-review",
    unpushed: true,
    ...over,
  });

test("the checkout is asked for, and a pushed job goes on in a new worktree", async () => {
  const r = rig({ repoPaths: { "acme/app": "/old/app" } });
  const origin = join(r.fresh, "origin");
  mkdirSync(origin);
  sh(origin, "git", "init", "-q", "-b", "develop");
  sh(origin, "git", "-c", "user.name=a", "-c", "user.email=a@b", "commit", "-q", "--allow-empty", "-m", "x");
  sh(origin, "git", "branch", "bot/7-t");
  sh(r.fresh, "git", "clone", "-q", "--single-branch", origin, "app");
  r.store.setKv("work:job", job({}));
  r.export();
  r.answers.push(join(r.fresh, "nowhere"), "~/app");
  expect(await r.import()).toBe(0);
  const to = join(r.fresh, "p");
  expect(JSON.parse(readFileSync(join(to, "vicrew.config.json"), "utf8")).work.repoPaths).toEqual({
    "acme/app": join(r.fresh, "app"),
  });
  const worktree = join(r.fresh, "app-worktrees", "7");
  expect(sh(worktree, "git", "branch", "--show-current")).toBe("bot/7-t");
  const moved = JSON.parse(new Store(join(to, "state.db")).getKv("work:job") ?? "{}");
  expect(moved).toMatchObject({ worktree, unpushed: false, phase: "awaiting-review" });
});

test("a job without its branch is handed over; one never pushed starts again", async () => {
  const a = rig({ repoPaths: { "acme/app": "/old/app" } });
  a.store.setKv("work:job", job({ prUrl: "https://x/pull/9" }));
  a.export();
  expect(await a.import()).toBe(0);
  expect(a.text()).toContain("acme/app has no folder here");
  expect(a.text()).toContain("https://x/pull/9");
  const left = new Store(join(a.fresh, "p", "state.db"));
  expect(left.getKv("work:job")).toBe("");
  expect(existsSync(join(a.fresh, "app-worktrees"))).toBe(false);

  const b = rig();
  b.store.setKv("work:job", job({ phase: "implementing" }));
  b.export();
  expect(await b.import()).toBe(0);
  const again = new Store(join(b.fresh, "p", "state.db"));
  expect(again.getKv("work:job")).toBe("");
  expect(takeRequests(again)).toEqual([7]);
  expect(JSON.parse(again.getKv("work:skip") ?? "")).toEqual(["7"]);
});

test("a local branch with the same name is not reset", async () => {
  const r = rig({ repoPaths: { "acme/app": "/old/app" } });
  const app = join(r.fresh, "app");
  mkdirSync(app);
  const commit = (m: string) =>
    sh(app, "git", "-c", "user.name=a", "-c", "user.email=a@b", "commit", "-q", "--allow-empty", "-m", m);
  sh(app, "git", "init", "-q", "-b", "develop");
  commit("x");
  sh(app, "git", "branch", "bot/7-t");
  sh(r.fresh, "git", "clone", "-q", "--bare", app, "origin");
  sh(app, "git", "remote", "add", "origin", join(r.fresh, "origin"));
  sh(app, "git", "checkout", "-q", "bot/7-t");
  commit("only here");
  sh(app, "git", "checkout", "-q", "develop");
  r.store.setKv("work:job", job({}));
  r.export();
  r.answers.push(app);
  expect(await r.import()).toBe(0);
  expect(sh(app, "git", "log", "-1", "--format=%s", "bot/7-t")).toBe("only here");
  expect(r.text()).toContain("already exists");
});
