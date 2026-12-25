import { randomBytes } from "node:crypto";
import type { ChannelName } from "../../adapters/notify/types";
import type { InboxEvent } from "../events/types";
import type { Store } from "../state";

export type ActionKind = "take" | "fix" | "reply" | "ignore" | "post" | "ask" | "learn";
/** `closed`: another action of the card made it pointless. */
export type ActionState = "open" | "running" | "done" | "closed";
export type StoredAction = {
  id: string;
  cardId: string;
  kind: ActionKind;
  state: ActionState;
  /** What the owner typed, or the lesson to save. Kept when posting fails, so it is not lost. */
  text?: string;
  result?: string;
  createdAt: number;
};
export type StoredCard = {
  id: string;
  /** Names the card where actions are picked by number. Only cards with actions have one. */
  code?: string;
  repo: string;
  number: number;
  isPr: boolean;
  text: string;
  foot?: string;
  url: string;
  events: InboxEvent[];
  createdAt: number;
};

const KEEP_MS = 7 * 24 * 3600_000;
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ"; // without I, L and O, which read like digits
const PER_LETTER = 99;

/** Cards told in chat and what can still be done with them. A button only carries an action's random id. */
export class Cards {
  constructor(
    private store: Store,
    private now: () => number,
  ) {
    const { db } = store;
    db.run(
      "CREATE TABLE IF NOT EXISTS cards (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, number INTEGER NOT NULL, card TEXT NOT NULL)",
    );
    db.run(
      "CREATE TABLE IF NOT EXISTS card_messages (channel TEXT NOT NULL, ref TEXT NOT NULL, card_id TEXT NOT NULL, PRIMARY KEY (channel, ref))",
    );
    db.run(
      "CREATE TABLE IF NOT EXISTS actions (id TEXT PRIMARY KEY, card_id TEXT NOT NULL, created_at INTEGER NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL, text TEXT, result TEXT)",
    );
  }

  create(
    c: Omit<StoredCard, "id" | "code" | "createdAt">,
    kinds: ActionKind[],
    text?: string,
  ): { card: StoredCard; actions: StoredAction[] } {
    const card: StoredCard = { ...c, id: randomBytes(8).toString("hex"), createdAt: this.now() };
    const { db } = this.store;
    db.transaction(() => {
      // a card made from another one must not keep its code
      if (kinds.length) card.code = this.nextCode();
      else delete card.code;
      db.query("INSERT INTO cards (id, created_at, number, card) VALUES (?, ?, ?, ?)").run(
        card.id,
        card.createdAt,
        card.number,
        JSON.stringify(card),
      );
      const q = db.query(
        "INSERT INTO actions (id, card_id, created_at, kind, state, text) VALUES (?, ?, ?, ?, 'open', ?)",
      );
      for (const k of kinds)
        q.run(randomBytes(16).toString("base64url"), card.id, card.createdAt, k, text ?? null);
    })();
    return { card, actions: this.actions(card.id) };
  }

  /** A1 to A99, then B1. It takes over two thousand cards to come back to a code. */
  private nextCode(): string {
    const n = Number(this.store.getKv("chat:code") ?? "0") % (LETTERS.length * PER_LETTER);
    this.store.setKv("chat:code", String(n + 1));
    return `${LETTERS[Math.floor(n / PER_LETTER)]}${(n % PER_LETTER) + 1}`;
  }

  private oldest(): number {
    return this.now() - KEEP_MS;
  }

  private readCard(where: string, ...args: (string | number)[]): StoredCard | undefined {
    const row = this.store.db
      .query(
        `SELECT card FROM cards WHERE ${where} AND created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(...args, this.oldest()) as { card: string } | null;
    return row ? (JSON.parse(row.card) as StoredCard) : undefined;
  }

  get(cardId: string): StoredCard | undefined {
    return this.readCard("id = ?", cardId);
  }

  /** The latest card about a ticket or PR of this number, in any repo. */
  newest(number: number): StoredCard | undefined {
    return this.readCard("number = ?", number);
  }

  byCode(code: string): StoredCard | undefined {
    return this.readCard("json_extract(card, '$.code') = ?", code.toUpperCase());
  }

  /** Cards of a chat made in this time that still wait for more than being ignored, newest first. */
  openSince(channel: ChannelName, from: number, to: number): StoredCard[] {
    const rows = this.store.db
      .query(
        `SELECT card FROM cards WHERE created_at BETWEEN ? AND ?
           AND id IN (SELECT card_id FROM card_messages WHERE channel = ?)
           AND id IN (SELECT card_id FROM actions WHERE state = 'open' AND kind <> 'ignore')
         ORDER BY created_at DESC, rowid DESC`,
      )
      .all(Math.max(from, this.oldest()), to, channel) as { card: string }[];
    return rows.map((r) => JSON.parse(r.card) as StoredCard);
  }

  private readActions(where: string, ...args: string[]): StoredAction[] {
    const rows = this.store.db
      .query(`SELECT * FROM actions WHERE ${where} AND created_at >= ? ORDER BY rowid`)
      .all(...args, this.oldest()) as {
      id: string;
      card_id: string;
      created_at: number;
      kind: ActionKind;
      state: ActionState;
      text: string | null;
      result: string | null;
    }[];
    return rows.map((r) => ({
      id: r.id,
      cardId: r.card_id,
      kind: r.kind,
      state: r.state,
      createdAt: r.created_at,
      ...(r.text !== null ? { text: r.text } : {}),
      ...(r.result !== null ? { result: r.result } : {}),
    }));
  }

  actions(cardId: string): StoredAction[] {
    return this.readActions("card_id = ?", cardId);
  }

  action(id: string): StoredAction | undefined {
    return this.readActions("id = ?", id)[0];
  }

  /** Takes an open action, for one caller only. */
  begin(id: string, text?: string): boolean {
    const r = this.store.db
      .query(
        "UPDATE actions SET state = 'running', result = NULL, text = COALESCE(?, text) WHERE id = ? AND state = 'open' AND created_at >= ?",
      )
      .run(text ?? null, id, this.oldest());
    return r.changes > 0;
  }

  finish(id: string, state: "done" | "open" | "closed", result?: string): void {
    this.store.db
      .query("UPDATE actions SET state = ?, result = ? WHERE id = ?")
      .run(state, result ?? null, id);
  }

  sentAs(cardId: string, channel: ChannelName, ref: string): void {
    this.store.db
      .query("INSERT OR IGNORE INTO card_messages (channel, ref, card_id) VALUES (?, ?, ?)")
      .run(channel, ref, cardId);
  }

  messages(cardId: string): { channel: ChannelName; ref: string }[] {
    return this.store.db
      .query("SELECT channel, ref FROM card_messages WHERE card_id = ? ORDER BY rowid")
      .all(cardId) as { channel: ChannelName; ref: string }[];
  }

  byMessage(channel: ChannelName, ref: string): StoredCard | undefined {
    const row = this.store.db
      .query("SELECT card_id FROM card_messages WHERE channel = ? AND ref = ?")
      .get(channel, ref) as { card_id: string } | null;
    return row ? this.get(row.card_id) : undefined;
  }

  /** Actions a stopped daemon left half done. */
  interrupted(): StoredAction[] {
    return this.readActions("state = 'running'");
  }

  /** Erases cards that can no longer be used, with every text in them. */
  prune(): void {
    const { db } = this.store;
    const old = "SELECT id FROM cards WHERE created_at < ?";
    db.transaction(() => {
      db.query(`DELETE FROM card_messages WHERE card_id IN (${old})`).run(this.oldest());
      db.query("DELETE FROM actions WHERE created_at < ?").run(this.oldest());
      db.query("DELETE FROM cards WHERE created_at < ?").run(this.oldest());
    })();
  }
}
