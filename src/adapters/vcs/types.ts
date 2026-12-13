export type Pr = {
  repo: string;
  number: number;
  title: string;
  url: string;
  state: "open" | "merged" | "closed";
  mergedAt?: string;
  isDraft: boolean;
};

export interface Vcs {
  listOpenPrs(): Promise<Pr[]>;
  listMergedSince(iso: string): Promise<Pr[]>;
}
