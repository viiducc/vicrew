import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderAccess } from "../../src/core/access";
import { runAccess } from "../../src/core/access-command";
import { runDoctor } from "../../src/core/commands";

test("renderAccess groups repos by level", () => {
  expect(renderAccess({ "o/app": "write", "o/tickets": "comment", "o/api": "read" })).toBe(
    [
      "Can write code and open PRs : o/app",
      "Can comment only            : o/tickets",
      "Read only, never touched    : o/api",
    ].join("\n"),
  );
});

test("renderAccess joins several repos and shows (none) for an empty level", () => {
  expect(renderAccess({ "o/a": "read", "o/b": "read" })).toBe(
    [
      "Can write code and open PRs : (none)",
      "Can comment only            : (none)",
      "Read only, never touched    : o/a, o/b",
    ].join("\n"),
  );
});

const BASE = {
  name: "t",
  tracker: { type: "github", repo: "o/tickets" },
  vcs: { type: "github", repos: ["o/app", "o/api"], integrationBranch: "develop" },
  work: { enabled: true, repos: ["o/app"], repoPaths: { "o/app": "/tmp/app" } },
  extra: { keep: 1 },
};

function setup(cfg: object = BASE) {
  const dir = mkdtempSync(join(tmpdir(), "vicrew-acc-"));
  const configPath = join(dir, "vicrew.config.json");
  writeFileSync(configPath, JSON.stringify(cfg, null, 2));
  const out: string[] = [];
  const run = (args: string[]) => ({ code: runAccess(args, { configPath, print: (s) => out.push(s) }), out });
  return { dir, configPath, out, run };
}

test("no args prints the table and says it is derived", () => {
  const s = setup();
  const r = s.run([]);
  expect(r.code).toBe(0);
  const text = s.out.join("\n");
  expect(text).toContain("Can write code and open PRs : o/app");
  expect(text).toContain("derived");
});

test("set writes all repos under access, keeps other fields, says to restart", () => {
  const s = setup();
  const r = s.run(["set", "o/api", "comment"]);
  expect(r.code).toBe(0);
  const file = JSON.parse(readFileSync(s.configPath, "utf8"));
  expect(file.access).toEqual({ "o/tickets": "comment", "o/app": "write", "o/api": "comment" });
  expect(file.extra).toEqual({ keep: 1 });
  expect(file.work).toEqual(BASE.work);
  expect(s.out.join("\n")).toMatch(/restart the background service/i);
  expect(s.run([]).out.join("\n")).not.toContain("derived");
  expect(readdirSync(s.dir)).toEqual(["vicrew.config.json"]);
});

test("set with another spelling keeps one entry", () => {
  const s = setup();
  s.run(["set", "o/api", "comment"]);
  expect(s.run(["set", "O/API", "read"]).code).toBe(0);
  const file = JSON.parse(readFileSync(s.configPath, "utf8"));
  expect(Object.keys(file.access).filter((k) => k.toLowerCase() === "o/api")).toEqual(["o/api"]);
  expect(file.access["o/api"]).toBe("read");
});

test("set refuses a level the work loop cannot live with, file untouched", () => {
  const s = setup();
  const before = readFileSync(s.configPath);
  const r = s.run(["set", "o/app", "read"]);
  expect(r.code).toBe(1);
  expect(s.out.join("\n")).toContain("o/app");
  expect(Buffer.compare(readFileSync(s.configPath), before)).toBe(0);
  expect(readdirSync(s.dir)).toEqual(["vicrew.config.json"]);
});

test("set refuses a repo outside the profile", () => {
  const s = setup();
  const before = readFileSync(s.configPath);
  expect(s.run(["set", "o/zzz", "write"]).code).toBe(1);
  expect(s.out.join("\n")).toContain("not in this profile");
  expect(Buffer.compare(readFileSync(s.configPath), before)).toBe(0);
});

test("bad arguments print usage", () => {
  for (const a of [["set", "o/api", "admin"], ["set"], ["foo"]]) {
    const s = setup();
    expect(s.run(a).code).toBe(1);
    expect(s.out.join("\n")).toContain("usage");
  }
});

test("set keeps the file's permissions", () => {
  const s = setup();
  chmodSync(s.configPath, 0o600);
  s.run(["set", "o/api", "comment"]);
  expect(statSync(s.configPath).mode & 0o777).toBe(0o600);
});

test("missing config gives 1, invalid gives 78", () => {
  const s = setup();
  const missing = runAccess([], { configPath: join(s.dir, "nope.json"), print: () => {} });
  expect(missing).toBe(1);
  writeFileSync(s.configPath, JSON.stringify({ name: "x" }));
  const out: string[] = [];
  expect(runAccess([], { configPath: s.configPath, print: (x) => out.push(x) })).toBe(78);
  expect(out).toHaveLength(1);
  expect(existsSync(join(s.dir, "nope.json"))).toBe(false);
});

const doctorFor = async (cfg: object, runner: (c: string[]) => { code: number }) => {
  const s = setup(cfg);
  writeFileSync(join(s.dir, "secrets.env"), "ZALO_BOT_TOKEN=x\nZALO_CHAT_ID=y\n");
  return runDoctor({
    configPath: s.configPath,
    secretsPath: join(s.dir, "secrets.env"),
    dir: s.dir,
    runner: async (c) => ({ stdout: "", stderr: "", ...runner(c) }),
    fetch: (async () => new Response("{}")) as unknown as typeof fetch,
  });
};

test("doctor prints the table and the derived hint", async () => {
  const r = await doctorFor(BASE, () => ({ code: 0 }));
  const t = r.lines.join("\n");
  expect(t).toContain("Can write code and open PRs : o/app");
  expect(r.lines.some((l) => l.includes("derived") && l.includes("vicrew access set"))).toBe(true);
  expect(r.ok).toBe(true);
});

test("doctor fails a repo gh cannot view", async () => {
  const r = await doctorFor(BASE, (c) =>
    c.join(" ") === "gh repo view o/api --json nameWithOwner" ? { code: 1 } : { code: 0 },
  );
  expect(r.ok).toBe(false);
  expect(r.lines.some((l) => l.startsWith("✗") && l.includes("o/api"))).toBe(true);
});

test("doctor skips repo checks when gh is logged out", async () => {
  const calls: string[] = [];
  const r = await doctorFor(BASE, (c) => {
    calls.push(c.join(" "));
    return { code: c[1] === "auth" ? 1 : 0 };
  });
  expect(calls.some((c) => c.includes("repo view"))).toBe(false);
  expect(r.lines.some((l) => l.includes("o/api") && l.startsWith("✗"))).toBe(false);
});

test("doctor warns about review authors without failing", async () => {
  const r = await doctorFor({ ...BASE, work: { ...BASE.work, review: { marker: "<!-- m -->" } } }, () => ({
    code: 0,
  }));
  expect(r.ok).toBe(true);
  expect(r.lines.some((l) => l.includes("work.review.authors"))).toBe(true);
});

test("F5: the review authors warning appears whenever outside verdicts would be ignored", async () => {
  const warns = async (review: object, reviewer?: object, work: object = {}) => {
    const cfg = { ...BASE, work: { ...BASE.work, ...work, review }, ...(reviewer ? { reviewer } : {}) };
    const r = await doctorFor(cfg, () => ({ code: 0 }));
    expect(r.ok).toBe(true);
    return r.lines.some((l) => l.includes("work.review.authors"));
  };
  const on = { enabled: true, repos: ["o/app"], marker: "<!-- r -->" };
  expect(await warns({})).toBe(true); // reviewer off, no marker
  expect(await warns({ marker: "<!-- m -->" }, on)).toBe(true); // reviewer on, another marker
  expect(await warns({ marker: "<!-- r -->" }, on)).toBe(false);
  expect(await warns({}, on)).toBe(false);
  expect(await warns({ authors: ["review-bot"] })).toBe(false);
  expect(await warns({}, undefined, { enabled: false })).toBe(false);
});

test("F1: doctor judges every check and verify command without running any", async () => {
  const refused = `bash -c 'test -z "$(git status --porcelain)"'`;
  const calls: string[] = [];
  const doctor = (checks: string[], verify: object) =>
    doctorFor({ ...BASE, work: { ...BASE.work, checks }, verify }, (c) => {
      calls.push(c.join(" "));
      return { code: 0 };
    });
  const bad = await doctor(["bun test", refused], {
    enabled: true,
    runs: [{ name: "ui", command: "gh pr merge 1 --repo o/app" }],
    compare: {
      reference: "rtk gh pr comment 1 --repo o/api --body x",
      actual: "curl https://u:TOKEN9@h/ | gh pr merge",
    },
  });
  expect(bad.ok).toBe(false);
  const crosses = bad.lines.filter((l) => l.startsWith("✗"));
  expect(crosses).toHaveLength(4);
  expect(crosses[0]).toContain(refused);
  expect(crosses[0]).toContain("cannot be judged");
  expect(crosses[1]).toContain("gh pr merge 1 --repo o/app");
  expect(crosses[1]).toContain("owner only");
  expect(crosses[2]).toContain("run directly");
  expect(crosses.join("\n")).not.toContain("TOKEN9");
  const good = await doctor(["bun test", "git status"], {
    enabled: true,
    runs: [{ name: "ui", command: "node ui.js" }],
  });
  expect(good.ok).toBe(true);
  expect(calls.every((c) => c.startsWith("gh auth status") || c.startsWith("gh repo view"))).toBe(true);
});

test("doctor names the watched repos when events are on", async () => {
  const on = await doctorFor({ ...BASE, events: { enabled: true } }, () => ({ code: 0 }));
  expect(on.lines).toContain("events: o/tickets, o/app, o/api");
  const off = await doctorFor(BASE, () => ({ code: 0 }));
  expect(off.lines.some((l) => l.startsWith("events:"))).toBe(false);
});
