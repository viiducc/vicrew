import type { Card, Channel, ChatHandlers, ChatInput } from "../types";
import { splitMessage } from "../zalo";
import { type GatewayNet, runGateway } from "./gateway";
import { shorten, toDiscord } from "./render";
import type { DiscordRest } from "./rest";

const MAX = 2000;
const NO_PREVIEWS = 4; // SUPPRESS_EMBEDS

const DIRECT_MESSAGES = 1 << 12;

type Interaction = {
  id: string;
  token: string;
  type: number;
  guild_id?: string;
  channel_id?: string;
  user?: { id: string }; // in a server it would be `member`
  message?: { id: string };
  data?: { custom_id?: string; components?: { component?: { custom_id?: string; value?: string } }[] };
};
type Message = {
  id: string;
  type: number;
  guild_id?: string;
  channel_id: string;
  author: { id: string; bot?: boolean };
  content: string;
  message_reference?: { message_id?: string };
  referenced_message?: { content?: string } | null;
};

/** One private chat between the bot and its owner. */
export class DiscordChannel implements Channel {
  readonly name = "discord";

  constructor(
    private o: {
      rest: DiscordRest;
      channelId: string;
      ownerId: string;
      log: (m: string) => void;
      gateway?: GatewayNet;
    },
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

  async typing(): Promise<void> {
    await this.o.rest.call("POST", `/channels/${this.o.channelId}/typing`);
  }

  async updateCard(messageRef: string, c: Card): Promise<void> {
    const r = await this.o.rest.call("PATCH", `/channels/${this.o.channelId}/messages/${messageRef}`, {
      ...this.body(c),
      allowed_mentions: { parse: [] },
    });
    if (!r.ok) this.o.log(`discord: card not updated: ${r.error}`);
  }

  /** Listens until the signal aborts. Only the owner, in this chat, is heard. */
  start(h: ChatHandlers, signal: AbortSignal): Promise<void> {
    const handle = (i: ChatInput) =>
      h
        .onInput(i)
        .catch((e) =>
          this.o.log(`discord: input not handled: ${e instanceof Error ? e.message : String(e)}`),
        );
    return runGateway({
      ...this.o.gateway,
      token: this.o.rest.token,
      intents: DIRECT_MESSAGES,
      signal,
      log: this.o.log,
      onEvent: (type, data) => {
        if (type === "INTERACTION_CREATE") void this.onInteraction(data as Interaction, h, handle);
        else if (type === "MESSAGE_CREATE") this.onMessage(data as Message, handle);
      },
    });
  }

  private fromOwner(who: string | undefined, at: { guild_id?: string; channel_id?: string }): boolean {
    if (who === this.o.ownerId && at.channel_id === this.o.channelId && !at.guild_id) return true;
    this.o.log("discord: ignored input that is not from the owner's chat");
    return false;
  }

  private async onInteraction(
    i: Interaction,
    h: ChatHandlers,
    handle: (i: ChatInput) => Promise<void>,
  ): Promise<void> {
    if (!this.fromOwner(i.user?.id, i)) return;
    const actionId = i.data?.custom_id ?? "";
    const messageRef = i.message?.id ?? "";
    // Discord waits three seconds for this answer, so it comes before any work
    const answer = async (body: unknown) => {
      const r = await this.o.rest.call("POST", `/interactions/${i.id}/${i.token}/callback`, body);
      if (!r.ok) this.o.log(`discord: a tap was not acknowledged: ${r.error}`);
    };
    if (i.type === 5) {
      const text = i.data?.components?.map((c) => c.component?.value ?? "").join("") ?? "";
      await answer({ type: 6 });
      return handle({ kind: "form", actionId, messageRef, text });
    }
    if (i.type !== 3) return;
    const form = h.form(actionId);
    if (!form) {
      await answer({ type: 6 });
      return handle({ kind: "button", actionId, messageRef });
    }
    await answer({
      type: 9,
      data: {
        custom_id: actionId,
        title: form.title.slice(0, 45),
        components: [
          {
            type: 18,
            label: form.label.slice(0, 45),
            component: {
              type: 4,
              custom_id: "text",
              style: 2,
              required: true,
              max_length: 4000,
              ...(form.value ? { value: form.value.slice(0, 4000) } : {}),
            },
          },
        ],
      },
    });
  }

  private onMessage(m: Message, handle: (i: ChatInput) => Promise<void>): void {
    if (m.author.bot || (m.type !== 0 && m.type !== 19)) return; // its own messages, "pinned a message"...
    if (!this.fromOwner(m.author.id, m)) return;
    const repliedTo = m.type === 19 ? m.message_reference?.message_id : undefined;
    const repliedText = m.type === 19 ? m.referenced_message?.content : undefined;
    void handle({
      kind: "text",
      text: m.content,
      messageRef: m.id,
      ...(repliedTo ? { repliedTo } : {}),
      ...(repliedText ? { repliedText } : {}),
    });
  }

  private body(c: Card) {
    const buttons = [
      ...c.buttons.map((b) => ({ type: 2, style: 2, label: b.label.slice(0, 80), custom_id: b.id })),
      ...(c.url ? [{ type: 2, style: 5, label: "GitHub", url: c.url }] : []),
    ];
    const foot = c.foot ? `\n\n${shorten(c.foot, MAX / 2)}` : "";
    return {
      content: `${shorten(c.text, MAX - foot.length)}${foot}`,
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
