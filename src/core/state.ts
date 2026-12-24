import { Database } from "bun:sqlite";

export type Event = { ts: number; kind: string; ref?: string; detail?: string };

export class Store {
  readonly db: Database;

  constructor(path: string | ":memory:") {
    this.db = new Database(path);
    this.db.run("PRAGMA busy_timeout = 5000"); // a command may run beside the daemon
    this.db.run("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    this.db.run(
      "CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, kind TEXT NOT NULL, ref TEXT, detail TEXT)",
    );
    this.db.run("CREATE INDEX IF NOT EXISTS events_ts ON events (ts)");
  }

  getKv(k: string): string | undefined {
    const row = this.db.query("SELECT v FROM kv WHERE k = ?").get(k) as { v: string } | null;
    return row?.v;
  }

  setKv(k: string, v: string): void {
    this.db
      .query("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v")
      .run(k, v);
  }

  addEvent(e: Event): void {
    this.db
      .query("INSERT INTO events (ts, kind, ref, detail) VALUES (?, ?, ?, ?)")
      .run(e.ts, e.kind, e.ref ?? null, e.detail ?? null);
  }

  eventsBetween(fromMs: number, toMs: number): Event[] {
    const rows = this.db
      .query("SELECT ts, kind, ref, detail FROM events WHERE ts >= ? AND ts < ? ORDER BY ts, id")
      .all(fromMs, toMs) as { ts: number; kind: string; ref: string | null; detail: string | null }[];
    return rows.map((r) => ({
      ts: r.ts,
      kind: r.kind,
      ...(r.ref !== null ? { ref: r.ref } : {}),
      ...(r.detail !== null ? { detail: r.detail } : {}),
    }));
  }

  close(): void {
    this.db.close();
  }
}
