import { expect, test } from "bun:test";
import { renderCiWorkflow } from "../../src/adapters/scan/ci";
import { parseGitleaks, parseMobsfscan, parseSemgrep, parseTrivy } from "../../src/adapters/scan/parse";
import { formatScan, INSTALL_HINT, runScan } from "../../src/adapters/scan/run";
import type { Runner } from "../../src/util/exec";

const SECRET = "AKIAIOSFODNN7EXAMPLE-super-secret";

test("gitleaks: findings become high-severity and never carry the secret value", () => {
  const out = parseGitleaks(
    JSON.stringify([
      {
        RuleID: "aws-access-key",
        Description: "AWS key",
        File: "src/a.ts",
        StartLine: 7,
        Secret: SECRET,
        Match: `key=${SECRET}`,
      },
    ]),
  );
  expect(out).toEqual([
    {
      tool: "gitleaks",
      severity: "high",
      rule: "aws-access-key",
      file: "src/a.ts",
      line: 7,
      message: "AWS key",
    },
  ]);
  expect(JSON.stringify(out)).not.toContain(SECRET);
});

test("gitleaks: empty/null report means no findings", () => {
  expect(parseGitleaks("[]")).toEqual([]);
  expect(parseGitleaks("null")).toEqual([]);
});

test("trivy: vulnerabilities, secrets and misconfigurations map severities", () => {
  const out = parseTrivy(
    JSON.stringify({
      Results: [
        {
          Target: "package.json",
          Vulnerabilities: [
            {
              VulnerabilityID: "CVE-1",
              PkgName: "lodash",
              InstalledVersion: "1.0",
              Severity: "CRITICAL",
              Title: "proto pollution",
            },
          ],
          Secrets: [{ RuleID: "k", Title: "a key", Severity: "HIGH", StartLine: 3 }],
          Misconfigurations: [
            { ID: "DS002", Title: "root user", Severity: "MEDIUM" },
            { ID: "X", Title: "odd", Severity: "UNKNOWN" },
          ],
        },
      ],
    }),
  );
  expect(out.map((f) => [f.rule, f.severity])).toEqual([
    ["CVE-1", "critical"],
    ["k", "high"],
    ["DS002", "medium"],
    ["X", "info"],
  ]);
  expect(out[0]).toMatchObject({
    tool: "trivy",
    file: "package.json",
    message: "lodash 1.0: proto pollution",
  });
});

test("semgrep: ERROR/WARNING/INFO map to high/medium/low", () => {
  const out = parseSemgrep(
    JSON.stringify({
      results: [
        { check_id: "r1", path: "a.ts", start: { line: 1 }, extra: { message: "m1", severity: "ERROR" } },
        { check_id: "r2", path: "b.ts", start: { line: 2 }, extra: { message: "m2", severity: "WARNING" } },
        { check_id: "r3", path: "c.ts", start: { line: 3 }, extra: { message: "m3", severity: "INFO" } },
      ],
    }),
  );
  expect(out.map((f) => f.severity)).toEqual(["high", "medium", "low"]);
  expect(out[0]).toMatchObject({ tool: "semgrep", rule: "r1", file: "a.ts", line: 1, message: "m1" });
});

test("mobsfscan: results map by rule id with severity and first matching line", () => {
  const out = parseMobsfscan(
    JSON.stringify({
      results: {
        android_logging: {
          files: [{ file_path: "A.java", match_lines: [12, 14] }],
          metadata: { description: "Logging sensitive data", severity: "WARNING" },
        },
      },
    }),
  );
  expect(out).toEqual([
    {
      tool: "mobsfscan",
      severity: "medium",
      rule: "android_logging",
      file: "A.java",
      line: 12,
      message: "Logging sensitive data",
    },
  ]);
});

test("parsers throw on non-JSON so a broken tool is never read as 'clean'", () => {
  for (const p of [parseGitleaks, parseTrivy, parseSemgrep, parseMobsfscan])
    expect(() => p("Traceback (most recent call last)")).toThrow();
});

function fakeRunner(table: Record<string, { code: number; stdout?: string; stderr?: string }>): Runner {
  return async (cmd) => {
    const r = table[cmd[0] + (cmd[1] === "--version" ? " --version" : "")];
    return r
      ? { code: r.code, stdout: r.stdout ?? "", stderr: r.stderr ?? "" }
      : { code: 127, stdout: "", stderr: "not found" };
  };
}

test("runScan: reports missing tools as incomplete (never as a pass) and runs the installed ones", async () => {
  const runner = fakeRunner({
    "gitleaks --version": { code: 0 },
    gitleaks: { code: 0, stdout: "[]" },
    "trivy --version": { code: 127 },
  });
  const s = await runScan({ runner, dir: "/repo", tools: ["gitleaks", "trivy"], failOn: "high" });
  expect(s.results.map((r) => [r.tool, r.status])).toEqual([
    ["gitleaks", "ok"],
    ["trivy", "missing"],
  ]);
  expect(s.incomplete).toBe(true);
  expect(s.ok).toBe(false);
  expect(s.blocking).toEqual([]);
});

test("runScan: blocking is decided by failOn; ok only when complete and nothing blocks", async () => {
  const semgrepOut = JSON.stringify({
    results: [{ check_id: "r", path: "a", start: { line: 1 }, extra: { message: "m", severity: "WARNING" } }],
  });
  const runner = fakeRunner({ "semgrep --version": { code: 0 }, semgrep: { code: 0, stdout: semgrepOut } });
  const high = await runScan({ runner, dir: "/r", tools: ["semgrep"], failOn: "high" });
  expect(high.blocking).toEqual([]);
  expect(high.ok).toBe(true);
  const med = await runScan({ runner, dir: "/r", tools: ["semgrep"], failOn: "medium" });
  expect(med.blocking).toHaveLength(1);
  expect(med.ok).toBe(false);
});

test("runScan: unparsable output is an error (incomplete), not clean", async () => {
  const runner = fakeRunner({
    "semgrep --version": { code: 0 },
    semgrep: { code: 2, stdout: "boom", stderr: "crash" },
  });
  const s = await runScan({ runner, dir: "/r", tools: ["semgrep"], failOn: "high" });
  expect(s.results[0]?.status).toBe("error");
  expect(s.incomplete).toBe(true);
});

test("each tool runs with the documented command line and a timeout", async () => {
  const calls: { cmd: string[]; t?: number }[] = [];
  const runner: Runner = async (cmd, o) => {
    calls.push({ cmd, t: o?.timeoutMs });
    return { code: 0, stdout: cmd[1] === "--version" ? "" : "[]", stderr: "" };
  };
  await runScan({ runner, dir: "/r", tools: ["gitleaks", "trivy", "semgrep", "mobsfscan"], failOn: "high" });
  const scans = calls.filter((c) => c.cmd[1] !== "--version");
  expect(scans.map((c) => c.cmd[0])).toEqual(["gitleaks", "trivy", "semgrep", "mobsfscan"]);
  expect(scans[0]?.cmd).toContain("--no-git");
  expect(scans[1]?.cmd.slice(0, 2)).toEqual(["trivy", "fs"]);
  expect(scans[2]?.cmd).toContain("--json");
  expect(scans[3]?.cmd).toContain("--json");
  expect(scans.every((c) => (c.t ?? 0) >= 60_000)).toBe(true);
});

test("formatScan names each tool, shows install hints and caps the finding list", async () => {
  const many = JSON.stringify({
    results: Array.from({ length: 25 }, (_, i) => ({
      check_id: `r${i}`,
      path: "a",
      start: { line: i },
      extra: { message: "m", severity: "ERROR" },
    })),
  });
  const runner = fakeRunner({ "semgrep --version": { code: 0 }, semgrep: { code: 0, stdout: many } });
  const s = await runScan({ runner, dir: "/r", tools: ["semgrep", "trivy"], failOn: "high" });
  const text = formatScan(s);
  expect(text).toContain("semgrep");
  expect(text).toContain(INSTALL_HINT.trivy);
  expect(text.split("\n").filter((l) => l.startsWith("- ")).length).toBeLessThanOrEqual(10);
  expect(text).toContain("25");
});

test("CI workflow contains only the chosen tools, uses official images, no secrets", () => {
  const y = renderCiWorkflow(["gitleaks", "semgrep"], "high");
  expect(y).toContain("pull_request");
  expect(y).toContain("zricethezav/gitleaks");
  expect(y).toContain("semgrep/semgrep");
  expect(y).not.toContain("aquasec/trivy");
  expect(y).not.toContain("mobsfscan");
  expect(y).not.toMatch(/secrets\./);
  const all = renderCiWorkflow(["trivy", "mobsfscan"], "critical");
  expect(all).toContain("aquasec/trivy");
  expect(all).toContain("CRITICAL");
  expect(all).toContain("mobsfscan");
});
