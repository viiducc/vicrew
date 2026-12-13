import { createHash } from "node:crypto";
import type { Runner } from "../util/exec";
import type { Store } from "./state";

export type Signals = {
  tickets: { id: number; updatedAt: string }[];
  prs: { repo: string; number: number; state: string; updatedAt: string; head: string }[];
};

async function ghList<T>(runner: Runner, args: string[]): Promise<T[]> {
  const r = await runner(["gh", ...args], { timeoutMs: 60_000 });
  if (r.code !== 0)
    throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${r.stderr.trim().slice(0, 200)}`);
  return JSON.parse(r.stdout) as T[];
}

/** Cheap, read-only polling: no model calls. A failed poll throws instead of looking like "nothing changed". */
export async function collectSignals(
  runner: Runner,
  o: { trackerRepo: string; repos: readonly string[] },
): Promise<Signals> {
  const issues = await ghList<{ number: number; updatedAt: string }>(runner, [
    "issue",
    "list",
    "--repo",
    o.trackerRepo,
    "--state",
    "open",
    "--limit",
    "200",
    "--json",
    "number,updatedAt",
  ]);
  const prs: Signals["prs"] = [];
  for (const repo of o.repos) {
    const rows = await ghList<{ number: number; state: string; updatedAt: string; headRefOid: string }>(
      runner,
      [
        "pr",
        "list",
        "--repo",
        repo,
        "--state",
        "all",
        "--limit",
        "50",
        "--json",
        "number,state,updatedAt,headRefOid",
      ],
    );
    for (const p of rows)
      prs.push({ repo, number: p.number, state: p.state, updatedAt: p.updatedAt, head: p.headRefOid });
  }
  return { tickets: issues.map((i) => ({ id: i.number, updatedAt: i.updatedAt })), prs };
}

export function fingerprint(s: Signals): string {
  const t = [...s.tickets].sort((a, b) => a.id - b.id).map((x) => `t${x.id}@${x.updatedAt}`);
  const p = [...s.prs]
    .sort((a, b) => a.repo.localeCompare(b.repo) || a.number - b.number)
    .map((x) => `p${x.repo}#${x.number}:${x.state}@${x.updatedAt}:${x.head}`);
  return createHash("sha256")
    .update([...t, ...p].join("\n"))
    .digest("hex");
}

export function checkWake(store: Store, s: Signals): { wake: boolean; fp: string } {
  const fp = fingerprint(s);
  const prev = store.getKv("watch:fp");
  store.setKv("watch:fp", fp);
  return { wake: prev !== fp, fp };
}
