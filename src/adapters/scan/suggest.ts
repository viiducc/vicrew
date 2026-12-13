import type { Runner } from "../../util/exec";

export const CI_WORKFLOW_NAME = "vicrew-security.yml";
export type CiStatus = { repo: string; status: "present" | "missing" | "unknown"; detail?: string };

/** Read-only: lists each repo's workflows with a GET and reports where the security workflow is absent. */
export async function suggestCi(o: { runner: Runner; repos: readonly string[] }): Promise<CiStatus[]> {
  const out: CiStatus[] = [];
  for (const repo of o.repos) {
    const r = await o.runner(["gh", "api", `repos/${repo}/contents/.github/workflows`], {
      timeoutMs: 60_000,
    });
    if (r.code !== 0) {
      out.push(
        /404|Not Found/i.test(r.stderr)
          ? { repo, status: "missing" }
          : { repo, status: "unknown", detail: r.stderr.trim().slice(0, 120) },
      );
      continue;
    }
    try {
      const names = (JSON.parse(r.stdout) as { name?: string }[]).map((f) => f.name);
      out.push({ repo, status: names.includes(CI_WORKFLOW_NAME) ? "present" : "missing" });
    } catch {
      out.push({ repo, status: "unknown", detail: "unreadable response" });
    }
  }
  return out;
}

export function formatSuggestions(rs: CiStatus[], profile: string): string {
  const lines = ["CI security scan: suggestions"];
  for (const r of rs) {
    if (r.status === "present") lines.push(`  ${r.repo}: already has ${CI_WORKFLOW_NAME}`);
    else if (r.status === "unknown")
      lines.push(`  ${r.repo}: could not check (${r.detail ?? "unknown error"})`);
    else
      lines.push(
        `  ${r.repo}: no security workflow. Proposed: vicrew scan --ci-init --dir <path to ${r.repo}> --profile ${profile}, review the file, then open it as an MR into the integration branch (needs the owner's OK).`,
      );
  }
  return lines.join("\n");
}
