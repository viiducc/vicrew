import { createHash } from "node:crypto";
import type { Store } from "../../core/state";
import type { Notifier } from "./types";

const DAY = 24 * 3600 * 1000;

export class GuardedNotifier implements Notifier {
  private now: () => number;

  constructor(
    private inner: Notifier,
    private store: Store,
    private o: { dailyCap: number; now?: () => number },
  ) {
    this.now = o.now ?? Date.now;
  }

  async send(text: string): Promise<{ ok: boolean; error?: string }> {
    const now = this.now();
    const sentKey = `notify:sent:${createHash("sha256").update(text).digest("hex")}`;
    const last = Number(this.store.getKv(sentKey) ?? "0");
    if (last > 0 && now - last < DAY) return { ok: true };

    const countKey = `notify:count:${new Date(now).toISOString().slice(0, 10)}`;
    const count = Number(this.store.getKv(countKey) ?? "0");
    if (count >= this.o.dailyCap)
      return { ok: false, error: `daily cap of ${this.o.dailyCap} messages reached` };

    const r = await this.inner.send(text);
    if (r.ok) {
      this.store.setKv(sentKey, String(now));
      this.store.setKv(countKey, String(count + 1));
    }
    return r;
  }
}
