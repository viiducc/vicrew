import type { Runner } from "../../util/exec";
import type { Item, Ticket, TicketSource, Tracker } from "./types";

export class AdapterUnavailable extends Error {
  constructor(what: string, detail: string) {
    super(`${what} unavailable: ${detail.trim().split("\n")[0]?.slice(0, 200) ?? ""}`);
    this.name = "AdapterUnavailable";
  }
}

type GhIssue = {
  number: number;
  title: string;
  url: string;
  labels: { name: string }[];
  updatedAt: string;
  closedAt?: string | null;
};

export async function ghJson<T>(run: Runner, what: string, args: string[]): Promise<T> {
  const r = await run(["gh", ...args], { timeoutMs: 60_000 });
  if (r.code !== 0) throw new AdapterUnavailable(what, r.stderr || `exit ${r.code}`);
  try {
    return JSON.parse(r.stdout) as T;
  } catch {
    throw new AdapterUnavailable(what, "invalid JSON from gh");
  }
}

export class GithubTracker implements Tracker, TicketSource {
  constructor(
    private run: Runner,
    private o: { repo: string; claimLabel?: string; doneLabel?: string },
  ) {}

  private map(i: GhIssue): Item {
    return {
      id: `${this.o.repo}#${i.number}`,
      title: i.title,
      url: i.url,
      labels: i.labels.map((l) => l.name),
      updatedAt: i.updatedAt,
      ...(i.closedAt ? { closedAt: i.closedAt } : {}),
    };
  }

  private async list(state: "open" | "closed", search?: string): Promise<Item[]> {
    const rows = await ghJson<GhIssue[]>(this.run, "tracker", [
      "issue",
      "list",
      "--repo",
      this.o.repo,
      "--state",
      state,
      ...(search ? ["--search", search] : []),
      "--json",
      "number,title,url,labels,updatedAt,closedAt",
      "--limit",
      "300",
    ]);
    return rows.map((r) => this.map(r));
  }

  async get(n: number): Promise<Ticket | undefined> {
    try {
      const i = await ghJson<GhIssue & { body: string; state: string }>(this.run, "tracker", [
        "issue",
        "view",
        String(n),
        "--repo",
        this.o.repo,
        "--json",
        "number,title,url,labels,updatedAt,closedAt,body,state",
      ]);
      if (i.url.includes("/pull/")) return undefined; // gh shows a PR as an issue too
      return { ...this.map(i), body: i.body, open: i.state === "OPEN" };
    } catch (e) {
      if (e instanceof Error && /could not resolve to an? (issue|pullrequest)/i.test(e.message))
        return undefined;
      throw e;
    }
  }

  listOpen(): Promise<Item[]> {
    return this.list("open");
  }

  async listClosedSince(iso: string): Promise<Item[]> {
    const since = Date.parse(iso);
    return (await this.list("closed", `closed:>=${iso.slice(0, 10)}`)).filter(
      (i) => i.closedAt && Date.parse(i.closedAt) >= since,
    );
  }
}
