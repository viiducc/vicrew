import type { Runner } from "../../util/exec";
import type { Comment } from "../review/classify";

export type PrInfo = {
  number: number;
  state: "open" | "merged" | "closed";
  mergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  isDraft: boolean;
  url: string;
  headCommittedAt?: string;
};
export interface PrSource {
  find(repo: string, branch: string): Promise<PrInfo | undefined>;
  comments(repo: string, number: number): Promise<Comment[]>;
}

async function gh(run: Runner, args: string[]): Promise<string> {
  const r = await run(["gh", ...args], { timeoutMs: 60_000 });
  if (r.code !== 0)
    throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${r.stderr.trim().slice(0, 200)}`);
  return r.stdout;
}

export class GithubPrSource implements PrSource {
  constructor(private run: Runner) {}

  async find(repo: string, branch: string): Promise<PrInfo | undefined> {
    const rows = JSON.parse(
      await gh(this.run, [
        "pr",
        "list",
        "--repo",
        repo,
        "--head",
        branch,
        "--state",
        "all",
        "--limit",
        "1",
        "--json",
        "number,state,mergeable,isDraft,url,commits",
      ]),
    ) as {
      number: number;
      state: string;
      mergeable?: string;
      isDraft: boolean;
      url: string;
      commits?: { committedDate: string }[];
    }[];
    const p = rows[0];
    if (!p) return undefined;
    const last = p.commits?.[p.commits.length - 1]?.committedDate;
    return {
      number: p.number,
      state: p.state.toLowerCase() as PrInfo["state"],
      ...(p.mergeable ? { mergeable: p.mergeable as NonNullable<PrInfo["mergeable"]> } : {}),
      isDraft: p.isDraft,
      url: p.url,
      ...(last ? { headCommittedAt: last } : {}),
    };
  }

  async comments(repo: string, number: number): Promise<Comment[]> {
    const j = JSON.parse(
      await gh(this.run, ["pr", "view", String(number), "--repo", repo, "--json", "comments"]),
    ) as { comments?: Comment[] };
    return (j.comments ?? []).map((c) => ({ body: c.body, createdAt: c.createdAt }));
  }
}
