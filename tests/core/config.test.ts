import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveAccess } from "../../src/core/access";
import { eventDailyCap, eventRepos, loadProfile, loadSecrets, ProfileSchema } from "../../src/core/config";
import { profileDir } from "../../src/core/paths";

const tmp = () => mkdtempSync(join(tmpdir(), "vicrew-"));
const minimal = {
  name: "demo",
  tracker: { type: "github", repo: "o/r" },
  vcs: { type: "github", repos: ["o/r"], integrationBranch: "develop" },
};

test("defaults applied", () => {
  const p = join(tmp(), "c.json");
  writeFileSync(p, JSON.stringify(minimal));
  const c = loadProfile(p);
  expect(c.timezone).toBe("Asia/Ho_Chi_Minh");
  expect(c.report.time).toBe("07:00");
  expect(c.notify.dailyCap).toBe(20);
  expect(c.language).toBe("vi");
});

test("rejects bad time", () => {
  const p = join(tmp(), "c.json");
  writeFileSync(p, JSON.stringify({ ...minimal, report: { time: "7am" } }));
  expect(() => loadProfile(p)).toThrow(/report\.time/);
});

test("loadSecrets parses KEY=VALUE, ignores comments/blank, strips quotes", () => {
  const p = join(tmp(), "secrets.env");
  writeFileSync(p, "# c\n\nA=1\nB=\"two words\"\nC='x'\n");
  expect(loadSecrets(p)).toEqual({ A: "1", B: "two words", C: "x" });
});

test("profileDir honours VICREW_HOME", () => {
  expect(profileDir("demo", { VICREW_HOME: "/x/y" })).toBe("/x/y/demo");
});

test("rejects an invalid IANA timezone (doctor must not call it valid)", () => {
  for (const tz of ["GMT+7", "Asia/Hanoi_X", "nope"]) {
    const p = join(tmp(), "c.json");
    writeFileSync(p, JSON.stringify({ ...minimal, timezone: tz }));
    expect(() => loadProfile(p)).toThrow(/timezone/);
  }
});

test("isValidProfileName allows simple names only", async () => {
  const { isValidProfileName } = await import("../../src/core/paths");
  for (const ok of ["default", "shop", "my-proj_2"]) expect(isValidProfileName(ok)).toBe(true);
  for (const bad of ["", ".", "..", "../x", "a/b", "-x", "a b"]) expect(isValidProfileName(bad)).toBe(false);
});

test("security section defaults to off with high fail threshold and validates tools", () => {
  const p = join(tmp(), "c.json");
  writeFileSync(p, JSON.stringify(minimal));
  const c = loadProfile(p);
  expect(c.security).toEqual({ mode: "off", tools: [], failOn: "high" });
  const q = join(tmp(), "d.json");
  writeFileSync(q, JSON.stringify({ ...minimal, security: { mode: "both", tools: ["trivy", "bogus"] } }));
  expect(() => loadProfile(q)).toThrow(/security/);
});

test("automation must be scoped explicitly: enabling without repos, or naming unknown repos, is refused", () => {
  const base = { ...minimal, vcs: { type: "github", repos: ["o/a", "o/b"], integrationBranch: "develop" } };
  const bad = (extra: Record<string, unknown>, re: RegExp) => {
    const p = join(tmp(), "s.json");
    writeFileSync(p, JSON.stringify({ ...base, ...extra }));
    expect(() => loadProfile(p)).toThrow(re);
  };
  bad({ reviewer: { enabled: true } }, /reviewer\.repos/);
  bad({ reviewer: { enabled: true, repos: ["o/zzz"] } }, /reviewer\.repos/);
  bad({ reviewer: { enabled: true, repos: ["o/a"], autoMerge: "squash" } }, /autoMergeRepos/);
  bad(
    { reviewer: { enabled: true, repos: ["o/a"], autoMerge: "squash", autoMergeRepos: ["o/b"] } },
    /autoMergeRepos/,
  );
  bad({ work: { enabled: true } }, /work\.repos/);
  bad({ work: { enabled: true, repos: ["o/a"] } }, /repoPaths/);
  const ok = join(tmp(), "ok.json");
  writeFileSync(
    ok,
    JSON.stringify({
      ...base,
      reviewer: { enabled: true, repos: ["o/a"] },
      work: { enabled: true, repos: ["o/a"], repoPaths: { "o/a": "/x" } },
    }),
  );
  const c = loadProfile(ok);
  expect(c.reviewer.only).toBe("crew");
  expect(c.reviewer.maxPerTick).toBe(3);
  expect(c.reviewer.maxPerDay).toBe(20);
  expect(c.work.maxJobsPerDay).toBe(3);
});

test("verify section: off by default; enabling it needs at least one run or a comparison", () => {
  const p = join(tmp(), "v1.json");
  writeFileSync(p, JSON.stringify(minimal));
  expect(loadProfile(p).verify).toMatchObject({ enabled: false, runs: [], evidenceDir: "vicrew-evidence" });
  const bad = join(tmp(), "v2.json");
  writeFileSync(bad, JSON.stringify({ ...minimal, verify: { enabled: true } }));
  expect(() => loadProfile(bad)).toThrow(/verify/);
  const ok = join(tmp(), "v3.json");
  writeFileSync(
    ok,
    JSON.stringify({
      ...minimal,
      verify: {
        enabled: true,
        runs: [{ name: "ui", command: "npx playwright test" }],
        compare: { reference: "node ref.js", actual: "node act.js" },
      },
    }),
  );
  const v = loadProfile(ok).verify;
  expect(v.runs[0]?.timeoutSec).toBe(900);
  expect(v.compare?.tolerance).toBe(0);
});

const accessBase = {
  name: "demo",
  tracker: { type: "github", repo: "o/tickets" },
  vcs: { type: "github", repos: ["o/app", "o/api"], integrationBranch: "develop" },
};
const work = { enabled: true, repos: ["o/app"], repoPaths: { "o/app": "/c/app" } };

test("access: derived for old profiles, explicit when given", () => {
  const old = ProfileSchema.parse({
    ...accessBase,
    work,
    reviewer: { enabled: true, repos: ["o/app", "o/api"] },
  });
  expect(resolveAccess(old)).toEqual({ "o/app": "write", "o/api": "comment", "o/tickets": "comment" });
  const merge = ProfileSchema.parse({
    ...accessBase,
    reviewer: { enabled: true, repos: ["o/app", "o/api"], autoMerge: "squash", autoMergeRepos: ["o/api"] },
  });
  expect(resolveAccess(merge)["o/api"]).toBe("write");
  const explicit = ProfileSchema.parse({ ...accessBase, access: { "o/app": "write" } });
  expect(resolveAccess(explicit)).toEqual({ "o/app": "write", "o/api": "read", "o/tickets": "read" });
});

test("access: the owner's spelling is kept and repos match without case", () => {
  const p = ProfileSchema.parse({
    ...accessBase,
    vcs: { ...accessBase.vcs, repos: ["O/App", "o/api"] },
    access: { "o/app": "write" },
  });
  expect(resolveAccess(p)).toEqual({ "O/App": "write", "o/api": "read", "o/tickets": "read" });
});

test("access: contradictions, typos and unknown levels are refused", () => {
  const cases: [string, Record<string, unknown>, Record<string, unknown>, string][] = [
    ["work needs write", { "o/app": "comment", "o/tickets": "comment" }, { work }, "o/app"],
    ["work needs the tracker", { "o/app": "write" }, { work }, "o/tickets"],
    [
      "reviewer needs comment",
      { "o/app": "read" },
      { reviewer: { enabled: true, repos: ["o/app"] } },
      "o/app",
    ],
    [
      "auto-merge needs write",
      { "o/app": "comment" },
      { reviewer: { enabled: true, repos: ["o/app"], autoMerge: "squash", autoMergeRepos: ["o/app"] } },
      "o/app",
    ],
    ["typo", { "o/ap": "write" }, {}, "o/ap"],
    ["twice", { "o/app": "read", "O/App": "write" }, {}, "O/App"],
    ["level", { "o/app": "admin" }, {}, "access"],
  ];
  for (const [what, access, extra, names] of cases) {
    const r = ProfileSchema.safeParse({ ...accessBase, access, ...extra });
    if (r.success) throw new Error(`${what}: accepted`);
    const i = r.error.issues.find((x) => x.path[0] === "access");
    expect(i, what).toBeDefined();
    expect(`${i?.path.join(".")}: ${i?.message}`, what).toContain(names);
  }
});

test("access: a full explicit table loads with work, reviewer and auto-merge on; the tracker may be a work repo", () => {
  const p = ProfileSchema.parse({
    ...accessBase,
    work,
    reviewer: { enabled: true, repos: ["o/app"], autoMerge: "squash", autoMergeRepos: ["o/app"] },
    access: { "o/app": "write", "o/api": "read", "o/tickets": "comment" },
  });
  expect(resolveAccess(p)).toEqual({ "o/app": "write", "o/api": "read", "o/tickets": "comment" });
  const same = ProfileSchema.parse({
    ...accessBase,
    tracker: { type: "github", repo: "o/app" },
    work,
  });
  expect(resolveAccess(same)["o/app"]).toBe("write");
  const cased = ProfileSchema.parse({
    ...accessBase,
    tracker: { type: "github", repo: "O/APP" },
    work,
  });
  expect(Object.values(resolveAccess(cased)).filter((l) => l === "write")).toHaveLength(1);
  expect(resolveAccess(cased)["O/APP"]).toBe("write");
});

test("events: off by default, with every default filled in", () => {
  const want = {
    enabled: false,
    pollSeconds: 120,
    ignoreAuthors: [],
    summaryModel: "haiku",
  };
  expect(ProfileSchema.parse(minimal).events).toEqual(want);
  expect(ProfileSchema.parse({ ...minimal, events: { enabled: true } }).events).toEqual({
    ...want,
    enabled: true,
  });
  expect(ProfileSchema.safeParse({ ...minimal, events: { pollSeconds: 30 } }).success).toBe(false);
});

test("events: repos must belong to the profile, and default to the tracker and every code repo once", () => {
  const p = {
    name: "demo",
    tracker: { type: "github", repo: "o/ba" },
    vcs: { type: "github", repos: ["o/app", "o/api", "O/BA"], integrationBranch: "develop" },
  };
  expect(eventRepos(ProfileSchema.parse(p))).toEqual(["o/ba", "o/app", "o/api"]);
  expect(eventRepos(ProfileSchema.parse({ ...p, events: { repos: ["O/App"] } }))).toEqual(["O/App"]);
  const bad = ProfileSchema.safeParse({ ...p, events: { repos: ["o/typo"] } });
  expect(bad.error?.issues[0]?.path).toEqual(["events", "repos"]);
  expect(bad.error?.issues[0]?.message).toContain("o/typo");
});

test("the old notify.type and a missing notify both mean Zalo; a list picks the channels", () => {
  const channels = (notify?: unknown) =>
    ProfileSchema.parse({ ...minimal, ...(notify ? { notify } : {}) }).notify.channels;
  expect(channels()).toEqual(["zalo"]);
  expect(channels({ type: "zalo", dailyCap: 20 })).toEqual(["zalo"]);
  expect(channels({ channels: ["discord", "zalo"] })).toEqual(["discord", "zalo"]);
  for (const bad of [[], ["zalo", "zalo"], ["pager"]])
    expect(ProfileSchema.safeParse({ ...minimal, notify: { channels: bad } }).success).toBe(false);
});

test("the daily cap for events follows the channels unless it is set", () => {
  const cap = (channels: string[], events = {}) =>
    eventDailyCap(ProfileSchema.parse({ ...minimal, notify: { channels }, events }));
  expect(cap(["zalo", "discord"])).toBe(30);
  expect(cap(["discord"])).toBe(100);
  expect(cap(["discord"], { dailyCap: 7 })).toBe(7);
});

test("chat is off unless turned on", () => {
  expect(ProfileSchema.parse(minimal).chat).toEqual({ enabled: false, maxPerDay: 50, model: "sonnet" });
});

test("reminders: off by default, with every default filled in, and only for the profile's code repos", () => {
  const p = {
    name: "t",
    tracker: { type: "github", repo: "o/tickets" },
    vcs: { type: "github", repos: ["o/app"], integrationBranch: "develop" },
  };
  expect(ProfileSchema.parse(p).reminders).toEqual({
    enabled: false,
    time: "09:00",
    prIdleHours: 48,
    urgentLabel: "P1",
    urgentHours: 24,
    againDays: 3,
    pollSeconds: 600,
  });
  expect(ProfileSchema.parse({ ...p, reminders: { enabled: true } }).reminders.time).toBe("09:00");
  expect(ProfileSchema.safeParse({ ...p, reminders: { pollSeconds: 60 } }).success).toBe(false);
  expect(ProfileSchema.safeParse({ ...p, reminders: { repos: ["O/App"] } }).success).toBe(true);
  const bad = ProfileSchema.safeParse({ ...p, reminders: { repos: ["o/tickets"] } });
  expect(bad.error?.issues[0]?.path).toEqual(["reminders", "repos"]);
});
