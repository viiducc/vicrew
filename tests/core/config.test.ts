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
  expect(profileDir("shop", { VICREW_HOME: "/x/y" })).toBe("/x/y/shop");
});
