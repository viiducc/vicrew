export type Severity = "critical" | "high" | "medium" | "low" | "info";
export type Tool = "gitleaks" | "trivy" | "semgrep" | "mobsfscan";
export const TOOLS: readonly Tool[] = ["gitleaks", "trivy", "semgrep", "mobsfscan"];
export const SEVERITIES: readonly Severity[] = ["info", "low", "medium", "high", "critical"];

export type Finding = {
  tool: Tool;
  severity: Severity;
  rule: string;
  file?: string;
  line?: number;
  message: string;
};

const trivySev = (s: string | undefined): Severity => {
  switch ((s ?? "").toUpperCase()) {
    case "CRITICAL":
      return "critical";
    case "HIGH":
      return "high";
    case "MEDIUM":
      return "medium";
    case "LOW":
      return "low";
    default:
      return "info";
  }
};
const lintSev = (s: string | undefined): Severity => {
  switch ((s ?? "").toUpperCase()) {
    case "ERROR":
      return "high";
    case "WARNING":
      return "medium";
    default:
      return "low";
  }
};

type Json = Record<string, unknown>;
const arr = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);
const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);
const withLoc = (f: Finding, file: unknown, line: unknown): Finding => {
  const fl = typeof file === "string" ? file : undefined;
  const ln = num(line);
  return { ...f, ...(fl ? { file: fl } : {}), ...(ln !== undefined ? { line: ln } : {}) };
};

/** The secret value is deliberately never copied into a finding. */
export function parseGitleaks(out: string): Finding[] {
  return arr(JSON.parse(out)).map((r) =>
    withLoc(
      {
        tool: "gitleaks",
        severity: "high",
        rule: str(r.RuleID, "secret"),
        message: str(r.Description, "secret detected"),
      },
      r.File,
      r.StartLine,
    ),
  );
}

export function parseTrivy(out: string): Finding[] {
  const root = JSON.parse(out) as Json;
  const res: Finding[] = [];
  for (const r of arr(root?.Results)) {
    const target = r.Target;
    for (const v of arr(r.Vulnerabilities))
      res.push(
        withLoc(
          {
            tool: "trivy",
            severity: trivySev(str(v.Severity)),
            rule: str(v.VulnerabilityID),
            message: `${str(v.PkgName)} ${str(v.InstalledVersion)}: ${str(v.Title)}`,
          },
          target,
          undefined,
        ),
      );
    for (const s of arr(r.Secrets))
      res.push(
        withLoc(
          { tool: "trivy", severity: trivySev(str(s.Severity)), rule: str(s.RuleID), message: str(s.Title) },
          target,
          s.StartLine,
        ),
      );
    for (const m of arr(r.Misconfigurations))
      res.push(
        withLoc(
          { tool: "trivy", severity: trivySev(str(m.Severity)), rule: str(m.ID), message: str(m.Title) },
          target,
          undefined,
        ),
      );
  }
  return res;
}

export function parseSemgrep(out: string): Finding[] {
  const root = JSON.parse(out) as Json;
  return arr(root?.results).map((r) => {
    const extra = (r.extra ?? {}) as Json;
    return withLoc(
      {
        tool: "semgrep",
        severity: lintSev(str(extra.severity)),
        rule: str(r.check_id),
        message: str(extra.message),
      },
      r.path,
      ((r.start ?? {}) as Json).line,
    );
  });
}

export function parseMobsfscan(out: string): Finding[] {
  const root = JSON.parse(out) as Json;
  const results = (root?.results ?? {}) as Record<string, Json>;
  const res: Finding[] = [];
  for (const [rule, v] of Object.entries(results)) {
    const meta = (v.metadata ?? {}) as Json;
    for (const f of arr(v.files)) {
      const lines = Array.isArray(f.match_lines) ? (f.match_lines as number[]) : [];
      res.push(
        withLoc(
          { tool: "mobsfscan", severity: lintSev(str(meta.severity)), rule, message: str(meta.description) },
          f.file_path,
          lines[0],
        ),
      );
    }
  }
  return res;
}
