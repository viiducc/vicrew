export type Item = {
  id: string;
  title: string;
  url: string;
  labels: string[];
  updatedAt: string;
  closedAt?: string;
};

export interface Tracker {
  listOpen(): Promise<Item[]>;
  listClosedSince(iso: string): Promise<Item[]>;
}
