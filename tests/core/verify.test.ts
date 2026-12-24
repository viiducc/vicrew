import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AccessDenied } from "../../src/core/access";
import { GuardDenied } from "../../src/core/guard";
import { compareObservations, runVerify } from "../../src/core/verify";
import type { Runner } from "../../src/util/exec";

const tmp = () => mkdtempSync(join(tmpdir(), "vicrew-v-"));
const cfg = (over: Record<string, unknown> = {}) =>
  ({
    enabled: true,
    runs: [] as { name: string; command: string; timeoutSec: number }[],
    evidenceDir: "vicrew-evidence",
    ...over,
  }) as never;

test("compareObservations: reference keys must match; numbers allow tolerance; nested keys are flattened", () => {
  const ref = { total: 100, tax: { vat: 10 }, name: "Shop" };
  expect(
    compareObservations(
      ref,
      { total: 100, tax: { vat: 10 }, name: "Shop", extra: 1 },
      { tolerance: 0, relativeTolerance: 0 },
    ).ok,
  ).toBe(true);
  const bad = compareObservations(
    ref,
    { total: 101, tax: { vat: 10 }, name: "Shop " },
    { tolerance: 0, relativeTolerance: 0 },
  );
  expect(bad.ok).toBe(false);
  expect(bad.diffs).toEqual([{ key: "total", reference: 100, actual: 101 }]); // "Shop " equals "Shop" after trimming
  expect(compareObservations({ a: 100 }, { a: 100.4 }, { tolerance: 0.5, relativeTolerance: 0 }).ok).toBe(
    true,
  );
  expect(compareObservations({ a: 100 }, { a: 101 }, { tolerance: 0, relativeTolerance: 0.02 }).ok).toBe(
    true,
  );
  const missing = compareObservations({ a: 1, b: 2 }, { a: 1 }, { tolerance: 0, relativeTolerance: 0 });
  expect(missing.ok).toBe(false);
  expect(missing.diffs[0]).toMatchObject({ key: "b", actual: undefined });
});

test("no runs and no comparison means verification is off, never a pass", async () => {
  const r = await runVerify({
    run: async () => ({ code: 0, stdout: "", stderr: "" }),
    cwd: tmp(),
    cfg: cfg(),
  });
  expect(r.status).toBe("off");
});

test("every run executes in the worktree with a timeout; one failure fails the stage but the others still report", async () => {
  const calls: { cmd: string[]; cwd?: string; t?: number }[] = [];
  const run: Runner = async (cmd, o) => {
    calls.push({ cmd, ...(o?.cwd ? { cwd: o.cwd } : {}), ...(o?.timeoutMs ? { t: o.timeoutMs } : {}) });
    return cmd.some((c) => c.includes("bad"))
      ? { code: 1, stdout: "", stderr: "2 tests failed" }
      : { code: 0, stdout: "ok", stderr: "" };
  };
  const cwd = tmp();
  const r = await runVerify({
    run,
    cwd,
    cfg: cfg({
      runs: [
        { name: "ui", command: "bunx playwright test e2e", timeoutSec: 60 },
        { name: "bad", command: "node bad.js", timeoutSec: 30 },
        { name: "api", command: "node api.js", timeoutSec: 30 },
      ],
    }),
  });
  expect(r.status).toBe("fail");
  expect(r.checks.map((c) => [c.name, c.ok])).toEqual([
    ["ui", true],
    ["bad", false],
    ["api", true],
  ]);
  expect(r.checks[1]?.detail).toContain("2 tests failed");
  expect(calls.every((c) => c.cwd === cwd && c.t !== undefined)).toBe(true);
  expect(calls[0]?.cmd).toEqual(["bunx", "playwright", "test", "e2e"]);
  expect(r.text).toContain("bad");
});

test("evidence files are copied out of the worktree and a report.md is written", async () => {
  const cwd = tmp();
  mkdirSync(join(cwd, "vicrew-evidence", "shots"), { recursive: true });
  writeFileSync(join(cwd, "vicrew-evidence", "shots", "cart.png"), "png");
  writeFileSync(join(cwd, "vicrew-evidence", "notes.txt"), "n");
  const to = join(tmp(), "ev");
  const r = await runVerify({
    run: async () => ({ code: 0, stdout: "", stderr: "" }),
    cwd,
    cfg: cfg({ runs: [{ name: "ui", command: "node ui.js", timeoutSec: 30 }] }),
    evidenceTo: to,
  });
  expect(r.status).toBe("pass");
  expect(existsSync(join(to, "shots", "cart.png"))).toBe(true);
  expect(r.evidence.sort()).toEqual(["notes.txt", "shots/cart.png"]);
  const md = readFileSync(join(to, "report.md"), "utf8");
  expect(md).toContain("ui");
  expect(md).toContain("shots/cart.png");
});

function cmpRunner(ref: string, act: string, over: Partial<Record<"ref" | "act", number>> = {}): Runner {
  return async (cmd) =>
    cmd[1] === "ref.js"
      ? { code: over.ref ?? 0, stdout: ref, stderr: "" }
      : { code: over.act ?? 0, stdout: act, stderr: "" };
}
const cmpCfg = (extra: Record<string, unknown> = {}) =>
  cfg({
    compare: {
      reference: "node ref.js",
      actual: "node act.js",
      tolerance: 0,
      relativeTolerance: 0,
      timeoutSec: 60,
      ...extra,
    },
  });

test("comparison against the reference product: matching observations pass, a mismatch fails with the numbers", async () => {
  const ok = await runVerify({ run: cmpRunner('{"total":100}', '{"total":100}'), cwd: tmp(), cfg: cmpCfg() });
  expect(ok.status).toBe("pass");
  const bad = await runVerify({ run: cmpRunner('{"total":100}', '{"total":90}'), cwd: tmp(), cfg: cmpCfg() });
  expect(bad.status).toBe("fail");
  expect(bad.text).toContain("total");
  expect(bad.text).toContain("100");
  expect(bad.text).toContain("90");
  expect(bad.comparison?.ok).toBe(false);
});

test("comparison never passes silently: unreadable output or a crashing side fails", async () => {
  for (const r of [
    cmpRunner("not json", '{"a":1}'),
    cmpRunner('{"a":1}', "not json"),
    cmpRunner('{"a":1}', '{"a":1}', { ref: 1 }),
    cmpRunner("", ""),
  ]) {
    expect((await runVerify({ run: r, cwd: tmp(), cfg: cmpCfg() })).status).toBe("fail");
  }
});

test("JSON on the last line is accepted when the script logs before it", async () => {
  const r = await runVerify({
    run: cmpRunner('logging...\n{"a":1}\n', 'x\n{"a":1}'),
    cwd: tmp(),
    cfg: cmpCfg(),
  });
  expect(r.status).toBe("pass");
});

test("runVerify: a refused command is not turned into a failed comparison", async () => {
  const run: Runner = async () => {
    throw new AccessDenied('o/api is "read"; this needs "write"');
  };
  const compare = {
    reference: "node ref.js",
    actual: "node act.js",
    tolerance: 0,
    relativeTolerance: 0,
    timeoutSec: 5,
  };
  await expect(runVerify({ run, cwd: tmp(), cfg: cfg({ compare }) })).rejects.toBeInstanceOf(AccessDenied);
});

test("F1: a guard refusal in a run or a comparison is rethrown, not reported as a failure", async () => {
  const run: Runner = async () => {
    throw new GuardDenied("unclear-command", "x");
  };
  const runs = [{ name: "ui", command: "node ui.js", timeoutSec: 5 }];
  await expect(runVerify({ run, cwd: tmp(), cfg: cfg({ runs }) })).rejects.toBeInstanceOf(GuardDenied);
  await expect(runVerify({ run, cwd: tmp(), cfg: cmpCfg() })).rejects.toBeInstanceOf(GuardDenied);
});
