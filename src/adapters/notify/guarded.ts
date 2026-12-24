import { createHash } from "node:crypto";
import type { Store } from "../../core/state";
import type { Notifier } from "./types";
import { splitMessage } from "./zalo";

const DAY = 24 * 3600 * 1000;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

export class GuardedNotifier implements Notifier {
  private now: () => number;
  private split: (text: string) => string[];
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private inner: Notifier,
    private store: Store,
    private o: {
      dailyCap: number;
      now?: () => number;
      split?: (text: string) => string[];
      /** Keeps the counts of channels that share a store apart. */
      prefix?: string;
    },
  ) {
    this.now = o.now ?? Date.now;
    this.split = o.split ?? ((t) => splitMessage(t));
  }

  /** Sends part by part. A part sent in the last 24h is skipped, so a retry after a partial failure resumes where it stopped. */
  send(text: string): Promise<{ ok: boolean; error?: string }> {
    // one at a time: jobs run side by side, and the cap is read before and written after each send
    const mine = this.last.then(() => this.sendParts(text));
    this.last = mine.catch(() => {});
    return mine;
  }

  private async sendParts(text: string): Promise<{ ok: boolean; error?: string }> {
    for (const part of this.split(text)) {
      if (part.trim() === "") continue;
      const now = this.now();
      const pre = this.o.prefix ?? "";
      const sentKey = `${pre}notify:sent:${hash(part)}`;
      const last = Number(this.store.getKv(sentKey) ?? "0");
      if (last > 0 && now - last < DAY) continue;

      const countKey = `${pre}notify:count:${new Date(now).toISOString().slice(0, 10)}`;
      const count = Number(this.store.getKv(countKey) ?? "0");
      if (count >= this.o.dailyCap)
        return { ok: false, error: `daily cap of ${this.o.dailyCap} messages reached` };

      const r = await this.inner.send(part);
      if (!r.ok) return r;
      this.store.setKv(sentKey, String(now));
      this.store.setKv(countKey, String(count + 1));
    }
    return { ok: true };
  }
}
