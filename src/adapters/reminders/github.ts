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

/** A CheckRun has a name and a conclusion, an older StatusContext a context and a state. */
type Check = {
  name?: string;
  workflowName?: string;
  conclusion?: string;
  context?: string;
  state?: string;
  startedAt?: string;
};
const nameOf = (c: Check) => c.name ?? c.context ?? "?";

/** GitHub also lists the earlier runs of a check on the same commit: only the last one says how it stands. */
function newest(checks: Check[]): Check[] {
  const last = new Map<string, Check>();
  for (const c of checks) {
    const key = `${c.workflowName ?? ""}\n${nameOf(c)}`;
    const other = last.get(key);
    if (!other || (c.startedAt ?? "") >= (other.startedAt ?? "")) last.set(key, c);
  }
  return [...last.values()];
}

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
      statusCheckRollup: Check[] | null;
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
        newest(statusCheckRollup ?? [])
          .filter((c) => FAILED.has(c.conclusion || c.state || ""))
          .map(nameOf),
      ),
    ],
  }));
}

/**
 * Open tickets with this label that nobody has: no assignee and none of the labels in `taken`. One the crew
 * gave up on keeps `claimLabel`, which then says nothing.
 */
export async function readUrgent(
  run: Runner,
  repo: string,
  label: string,
  taken: { claimLabel?: string; doneLabel?: string; gaveUp?: string[] },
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
  const gaveUp = new Set(taken.gaveUp);
  const has = (t: (typeof rows)[number], label?: string) =>
    label !== undefined && t.labels.some((l) => l.name.toLowerCase() === label.toLowerCase());
  return rows
    .filter(
      (t) =>
        t.assignees.length === 0 &&
        !has(t, taken.doneLabel) &&
        (!has(t, taken.claimLabel) || gaveUp.has(String(t.number))),
    )
    .map(({ assignees: _, labels: __, ...t }) => t);
}
