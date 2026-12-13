import type { Runner } from "../../util/exec";
import {
  type Finding,
  parseGitleaks,
  parseMobsfscan,
  parseSemgrep,
  parseTrivy,
  SEVERITIES,
  type Severity,
  type Tool,
} from "./parse";

export const INSTALL_HINT: Record<Tool, string> = {
  gitleaks: "brew install gitleaks",
  trivy: "brew install trivy",
  semgrep: "brew install semgrep   (or: pipx install semgrep)",
  mobsfscan: "pipx install mobsfscan",
};

export type ToolResult = {
  tool: Tool;
  status: "ok" | "missing" | "error";
  findings: Finding[];
  error?: string;
};
export type ScanSummary = {
  results: ToolResult[];
  findings: Finding[];
  blocking: Finding[];
  incomplete: boolean;
  ok: boolean;
};

const SCAN_TIMEOUT_MS = 600_000;

function command(tool: Tool, dir: string): string[] {
  switch (tool) {
    case "gitleaks":
      return [
        "gitleaks",
        "detect",
        "--no-git",
        "--source",
        dir,
        "--redact",
        "--no-banner",
        "--exit-code",
        "0",
        "--report-format",
        "json",
        "--report-path",
        "/dev/stdout",
      ];
    case "trivy":
      return ["trivy", "fs", "--format", "json", "--quiet", "--scanners", "vuln,secret,misconfig", dir];
    case "semgrep":
      return ["semgrep", "scan", "--config", "auto", "--json", "--quiet", dir];
    case "mobsfscan":
      return ["mobsfscan", "--json", dir];
  }
}

const PARSERS: Record<Tool, (out: string) => Finding[]> = {
  gitleaks: parseGitleaks,
  trivy: parseTrivy,
  semgrep: parseSemgrep,
  mobsfscan: parseMobsfscan,
};

const rank = (s: Severity) => SEVERITIES.indexOf(s);

/** A tool that is missing or crashed makes the scan incomplete: it is never reported as a pass. */
export async function runScan(o: {
  runner: Runner;
  dir: string;
  tools: readonly Tool[];
  failOn: Severity;
}): Promise<ScanSummary> {
  const results: ToolResult[] = [];
  for (const tool of o.tools) {
    const v = await o.runner([tool, "--version"], { timeoutMs: 30_000 });
    if (v.code !== 0) {
      results.push({ tool, status: "missing", findings: [] });
      continue;
    }
    const r = await o.runner(command(tool, o.dir), { timeoutMs: SCAN_TIMEOUT_MS });
    try {
      results.push({ tool, status: "ok", findings: PARSERS[tool](r.stdout) });
    } catch {
      results.push({
        tool,
        status: "error",
        findings: [],
        error: (r.stderr.trim() || `exit ${r.code}, unreadable output`).slice(0, 300),
      });
    }
  }
  const findings = results.flatMap((r) => r.findings);
  const blocking = findings.filter((f) => rank(f.severity) >= rank(o.failOn));
  const incomplete = results.some((r) => r.status !== "ok");
  return { results, findings, blocking, incomplete, ok: !incomplete && blocking.length === 0 };
}

export function formatScan(s: ScanSummary): string {
  const out = [
    `Security scan: ${s.ok ? "PASS" : "NOT CLEAN"} — ${s.findings.length} findings, ${s.blocking.length} blocking`,
  ];
  for (const r of s.results) {
    out.push(
      r.status === "ok"
        ? `  ${r.tool}: ok (${r.findings.length} findings)`
        : r.status === "missing"
          ? `  ${r.tool}: NOT INSTALLED — install with: ${INSTALL_HINT[r.tool]}`
          : `  ${r.tool}: FAILED — ${r.error ?? "unknown error"}`,
    );
  }
  if (s.incomplete) out.push("  The scan is incomplete; a missing or failed tool is not a pass.");
  const sorted = [...s.findings].sort((a, b) => rank(b.severity) - rank(a.severity));
  for (const f of sorted.slice(0, 10))
    out.push(
      `- [${f.severity}] ${f.tool} ${f.rule}${f.file ? ` ${f.file}${f.line ? `:${f.line}` : ""}` : ""} ${f.message}`.trim(),
    );
  if (sorted.length > 10) out.push(`  ...and ${sorted.length - 10} more (total ${sorted.length})`);
  return out.join("\n");
}
