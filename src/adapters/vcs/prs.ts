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
  /** The login gh acts as. */
  viewer(): Promise<string>;
}

async function gh(run: Runner, args: string[]): Promise<string> {
  const r = await run(["gh", ...args], { timeoutMs: 60_000 });
  if (r.code !== 0)
    throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${r.stderr.trim().slice(0, 200)}`);
  return r.stdout;
}

export class GithubPrSource implements PrSource {
  private login?: string;

  constructor(private run: Runner) {}

  async viewer(): Promise<string> {
    if (this.login) return this.login;
    const out = (await gh(this.run, ["api", "user", "--jq", ".login"])).trim();
    if (!out) throw new Error("gh api user returned no login");
    this.login = out;
    return out;
  }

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
        "30",
        "--json",
        "number,state,mergeable,isDraft,isCrossRepository,url,commits",
      ]),
    ) as {
      number: number;
      state: string;
      mergeable?: string;
      isDraft: boolean;
      isCrossRepository?: boolean;
      url: string;
      commits?: { committedDate: string }[];
    }[];
    // --head also matches forks; a row without the flag counts as a fork
    const p = rows.find((r) => r.isCrossRepository === false);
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
    ) as { comments?: { body: string; createdAt: string; author?: { login?: string } | null }[] };
    return (j.comments ?? []).map((c) => ({
      body: c.body,
      createdAt: c.createdAt,
      ...(c.author?.login ? { author: c.author.login } : {}),
    }));
  }
}
