import { redactUrls } from "../../core/guard";
import type { Runner } from "../../util/exec";

export type OpenPr = {
  repo: string;
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  updatedAt: string;
  head: string;
  /** Names of the checks that failed on `head`. */
  failing: string[];
};
export type Urgent = { number: number; title: string; url: string; createdAt: string };

const FAILED = new Set(["FAILURE", "ERROR", "TIMED_OUT", "STARTUP_FAILURE"]);

async function list<T>(run: Runner, args: string[]): Promise<T[]> {
  const r = await run(["gh", ...args], { timeoutMs: 60_000 });
  if (r.code !== 0)
    throw new Error(`gh ${args[0]} list failed: ${redactUrls(r.stderr).trim().slice(0, 200)}`);
  return JSON.parse(r.stdout) as T[];
}

export async function readOpenPrs(run: Runner, repo: string): Promise<OpenPr[]> {
  const rows = await list<
    Omit<OpenPr, "repo" | "head" | "failing"> & {
      headRefOid: string;
      /** A CheckRun has a name and a conclusion, an older StatusContext a context and a state. */
      statusCheckRollup: { name?: string; conclusion?: string; context?: string; state?: string }[] | null;
    }
  >(run, [
    "pr",
    "list",
    "--repo",
    repo,
    "--state",
    "open",
    "--limit",
    "100",
    "--json",
    "number,title,url,isDraft,updatedAt,headRefOid,statusCheckRollup",
  ]);
  return rows.map(({ headRefOid, statusCheckRollup, ...p }) => ({
    ...p,
    repo,
    head: headRefOid,
    failing: [
      ...new Set(
        (statusCheckRollup ?? [])
          .filter((c) => FAILED.has(c.conclusion || c.state || ""))
          .map((c) => c.name ?? c.context ?? "?"),
      ),
    ],
  }));
}

/** Open tickets with this label that nobody has: no assignee and none of the labels in `taken`. */
export async function readUrgent(
  run: Runner,
  repo: string,
  label: string,
  taken: string[],
): Promise<Urgent[]> {
  const rows = await list<Urgent & { assignees: unknown[]; labels: { name: string }[] }>(run, [
    "issue",
    "list",
    "--repo",
    repo,
    "--state",
    "open",
    "--label",
    label,
    "--limit",
    "200",
    "--json",
    "number,title,url,createdAt,assignees,labels",
  ]);
  const skip = new Set(taken.map((l) => l.toLowerCase()));
  return rows
    .filter((t) => t.assignees.length === 0 && !t.labels.some((l) => skip.has(l.name.toLowerCase())))
    .map(({ assignees: _, labels: __, ...t }) => t);
}
