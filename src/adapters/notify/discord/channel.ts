import type { Card, Channel } from "../types";
import { splitMessage } from "../zalo";
import { toDiscord } from "./render";
import type { DiscordRest } from "./rest";

const MAX = 2000;
const NO_PREVIEWS = 4; // SUPPRESS_EMBEDS

/** One private chat between the bot and its owner. */
export class DiscordChannel implements Channel {
  readonly name = "discord";

  constructor(
    private o: { rest: DiscordRest; channelId: string; ownerId: string; log: (m: string) => void },
  ) {}

  /** Escaping makes text longer, so parts are measured as Discord will get them. */
  split(text: string): string[] {
    return splitMessage(text, MAX, (s) => toDiscord(s).length);
  }

  async send(text: string): Promise<{ ok: boolean; error?: string }> {
    for (const part of this.split(text)) {
      if (!part.trim()) continue;
      const r = await this.post({ content: toDiscord(part) });
      if (!r.ok) return { ok: false, ...(r.error ? { error: r.error } : {}) };
    }
    return { ok: true };
  }

  async sendCard(
    c: Card,
    o: { key?: string; replyTo?: string } = {},
  ): Promise<{ ok: boolean; messageRef?: string; error?: string }> {
    const r = await this.post({
      ...this.body(c),
      ...(o.key ? { nonce: o.key, enforce_nonce: true } : {}),
      ...(o.replyTo ? { message_reference: { message_id: o.replyTo, fail_if_not_exists: false } } : {}),
    });
    if (!r.ok) return { ok: false, ...(r.error ? { error: r.error } : {}) };
    const id = (r.data as { id?: string } | undefined)?.id;
    return { ok: true, ...(id ? { messageRef: id } : {}) };
  }

  async updateCard(messageRef: string, c: Card): Promise<void> {
    const r = await this.o.rest.call("PATCH", `/channels/${this.o.channelId}/messages/${messageRef}`, {
      ...this.body(c),
      allowed_mentions: { parse: [] },
    });
    if (!r.ok) this.o.log(`discord: card not updated: ${r.error}`);
  }

  private body(c: Card) {
    const buttons = [
      ...c.buttons.map((b) => ({ type: 2, style: 2, label: b.label.slice(0, 80), custom_id: b.id })),
      ...(c.url ? [{ type: 2, style: 5, label: "GitHub", url: c.url }] : []),
    ];
    return {
      content: toDiscord(this.split(c.text)[0] ?? ""),
      components: buttons.length ? [{ type: 1, components: buttons }] : [],
    };
  }

  private post(body: Record<string, unknown>) {
    return this.o.rest.call("POST", `/channels/${this.o.channelId}/messages`, {
      ...body,
      allowed_mentions: { parse: [] },
      flags: NO_PREVIEWS,
    });
  }
}
