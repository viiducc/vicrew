import type { Runner } from "../../util/exec";
import { ghJson } from "../tracker/github";
import type { Pr, Vcs } from "./types";

type GhPr = {
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  mergedAt?: string | null;
  state: string;
};

export class GithubVcs implements Vcs {
  constructor(
    private run: Runner,
    private o: { repos: string[] },
  ) {}

  private async list(state: "open" | "merged", search?: string): Promise<Pr[]> {
    const out: Pr[] = [];
    for (const repo of this.o.repos) {
      const rows = await ghJson<GhPr[]>(this.run, "vcs", [
        "pr",
        "list",
        "--repo",
        repo,
        "--state",
        state,
        ...(search ? ["--search", search] : []),
        "--json",
        "number,title,url,isDraft,mergedAt,state",
        "--limit",
        "300",
      ]);
      for (const r of rows) {
        out.push({
          repo,
          number: r.number,
          title: r.title,
          url: r.url,
          isDraft: r.isDraft,
          state: r.state === "MERGED" ? "merged" : r.state === "CLOSED" ? "closed" : "open",
          ...(r.mergedAt ? { mergedAt: r.mergedAt } : {}),
        });
      }
    }
    return out;
  }

  listOpenPrs(): Promise<Pr[]> {
    return this.list("open");
  }

  async listMergedSince(iso: string): Promise<Pr[]> {
    const since = Date.parse(iso);
    return (await this.list("merged", `merged:>=${iso.slice(0, 10)}`)).filter(
      (p) => p.mergedAt && Date.parse(p.mergedAt) >= since,
    );
  }
}
