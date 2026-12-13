import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProfile, loadSecrets } from "../../src/core/config";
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
