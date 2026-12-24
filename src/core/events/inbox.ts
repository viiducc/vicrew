import type { Store } from "../state";
import type { InboxEvent } from "./types";

/** GitHub events waiting to be told, each stored once. Kept in the same SQLite file as the rest of the state. */
export class Inbox {
  constructor(private store: Store) {
    store.db.run(
      "CREATE TABLE IF NOT EXISTS inbox (key TEXT PRIMARY KEY, created_at TEXT NOT NULL, seen_at INTEGER NOT NULL, sent_at INTEGER, event TEXT NOT NULL)",
    );
  }

  /** False when the event is already known. */
  add(e: InboxEvent, seenAt: number): boolean {
    const r = this.store.db
      .query("INSERT OR IGNORE INTO inbox (key, created_at, seen_at, event) VALUES (?, ?, ?, ?)")
      .run(e.key, e.createdAt, seenAt, JSON.stringify(e));
    return r.changes > 0;
  }

  pending(): (InboxEvent & { seenAt: number })[] {
    const rows = this.store.db
      .query("SELECT event, seen_at FROM inbox WHERE sent_at IS NULL ORDER BY seen_at, created_at, key")
      .all() as { event: string; seen_at: number }[];
    return rows.map((r) => ({ ...(JSON.parse(r.event) as InboxEvent), seenAt: r.seen_at }));
  }

  /** The key stays, so the event is never told again; its text is not needed any more and is erased. */
  markSent(keys: string[], at: number): void {
    const q = this.store.db.query("UPDATE inbox SET sent_at = ?, event = '' WHERE key = ?");
    this.store.db.transaction(() => {
      for (const k of keys) q.run(at, k);
    })();
  }
}
