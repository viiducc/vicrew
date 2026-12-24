export type Item = {
  id: string;
  title: string;
  url: string;
  labels: string[];
  updatedAt: string;
  closedAt?: string;
};

export type Ticket = Item & { body: string; open: boolean };

/** Reads one ticket with its text; undefined when there is none of that number. */
export interface TicketSource {
  get(n: number): Promise<Ticket | undefined>;
}

export interface Tracker {
  listOpen(): Promise<Item[]>;
  listClosedSince(iso: string): Promise<Item[]>;
}
