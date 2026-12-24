import type { ChannelName, ChatInput } from "../../adapters/notify/types";
import { shortRepo } from "../format";
import { type ChatDeps, runAction } from "./actions";
import type { StoredCard } from "./cards";
import { renderCard } from "./offer";

const MINUTE = 60_000;
const REPLY_MS = 10 * MINUTE;
const LATE_MS = 60 * MINUTE; // after the wait: probably still meant as the reply, so it is asked
const RECENT_MS = 30 * MINUTE;
const WEEK_MS = 7 * 24 * 60 * MINUTE;
const MAX_LISTED = 5;

type TextInput = Extract<ChatInput, { kind: "text" }> & { channel: ChannelName };
/** The reply whose text is awaited; `from` is when the owner asked for it. */
type Awaited = { actionId: string; cardId: string; from: number };

/** `1`, `1 A7` or `2 A7 some text`. Undefined for anything else, such as a sentence that starts with a number. */
export function parseNumber(text: string): { n: number; code?: string; rest?: string } | undefined {
  const m = /^(\d)(?:\s*#?([a-z][1-9]\d?)(?:\s+([\s\S]+))?)?$/i.exec(text.trim());
  if (!m) return undefined;
  return {
    n: Number(m[1]),
    ...(m[2] ? { code: m[2].toUpperCase() } : {}),
    ...(m[3] ? { rest: m[3] } : {}),
  };
}

/** Lets the owner pick actions by number in chats without buttons. Anything else is passed on. */
export function withNumbers(d: ChatDeps): ChatDeps {
  const vi = d.lang === "vi";
  const where = (c: StoredCard) => `${shortRepo(c.repo)} #${c.number}`;

  // Everything up to the first `await` runs at once, so messages that come together are judged in order.
  const text = async (i: TextInput): Promise<void> => {
    const channel = d.channels.find((c) => c.name === i.channel);
    const words = i.text.trim();
    if (!channel?.numbered || !words) return d.text?.(i);

    const at = i.at ?? d.now();
    const say = async (s: string) => {
      const r = await channel.send(s);
      if (!r.ok) d.log(`chat: message not sent to ${i.channel}: ${r.error ?? "unknown error"}`);
    };
    const run = (actionId: string, reply?: string) =>
      runAction(d, {
        channel: i.channel,
        messageRef: "", // the owner's own message is no card
        actionId,
        ...(reply === undefined ? {} : { text: reply }),
      });

    const key = `chat:awaiting:${i.channel}`;
    const stored = JSON.parse(d.store.getKv(key) || "null") as Awaited | null;
    const passed = stored ? at - stored.from : 0;
    const awaited = stored && passed >= 0 && passed <= REPLY_MS + LATE_MS ? stored : undefined;
    const inTime = awaited !== undefined && passed <= REPLY_MS;
    const stopWaiting = () => d.store.setKv(key, "");

    const pick = (card: StoredCard, n: number, reply?: string): Promise<void> => {
      const actions = d.cards.actions(card.id);
      const a = actions[n - 1];
      if (!a) {
        const { url: _, foot: __, ...shown } = renderCard(card, actions, d.lang);
        const none = vi ? `Tin ${card.code} không có số ${n}` : `${card.code} has no number ${n}`;
        return channel.sendCard({ ...shown, text: `${none} · ${where(card)}` }).then(() => {});
      }
      if (a.kind !== "reply") {
        if (reply === undefined) return run(a.id);
        return say(
          vi
            ? `Chưa làm gì. Số này không nhận thêm chữ, hãy gửi riêng: ${n} ${card.code}`
            : `Nothing was done. This number takes no text; send it alone: ${n} ${card.code}`,
        );
      }
      // a text kept from a failed try goes out again; one that is not open says what became of it
      if (reply !== undefined || a.state !== "open" || a.text) return run(a.id, reply);
      d.store.setKv(key, JSON.stringify({ actionId: a.id, cardId: card.id, from: at } satisfies Awaited));
      return say(
        vi
          ? `✍️ Gửi nội dung trả lời cho ${where(card)} trong 10 phút. Gửi 0 để hủy.`
          : `✍️ Send your reply to ${where(card)} within 10 minutes. Send 0 to cancel.`,
      );
    };

    const p = parseNumber(words);
    if (p?.code) {
      stopWaiting();
      const card = d.cards.byCode(p.code);
      if (card) return pick(card, p.n, p.rest);
      return say(
        vi
          ? `Không thấy tin ${p.code}. Mỗi tin chỉ dùng được trong 7 ngày.`
          : `There is no message ${p.code}. Each one can be used for 7 days.`,
      );
    }
    if (p?.n === 0) {
      stopWaiting();
      if (inTime) return say(vi ? "Đã hủy, chưa đăng gì." : "Cancelled, nothing was posted.");
      return say(vi ? "Không có gì để hủy." : "Nothing to cancel.");
    }
    if (p && inTime) {
      const card = d.cards.get(awaited.cardId);
      const to = card ? where(card) : "GitHub";
      return say(
        vi
          ? `Đang chờ nội dung trả lời cho ${to}, nên chưa làm gì với số ${p.n}. Gửi nội dung, gửi 0 để hủy, hoặc gửi số kèm mã, ví dụ 1 A7.`
          : `Your reply to ${to} is awaited, so nothing was done with ${p.n}. Send the text, 0 to cancel, or a number with its code, such as 1 A7.`,
      );
    }
    if (p) {
      const recent = d.cards.openSince(i.channel, at - RECENT_MS, at);
      const [only, ...others] = recent;
      if (only && !others.length) return pick(only, p.n);
      const list = (only ? recent : d.cards.openSince(i.channel, at - WEEK_MS, at))
        .filter((c) => c.code)
        .slice(0, MAX_LISTED);
      const first = list[0];
      if (!first) return say(vi ? "Không có tin nào đang chờ." : "No message is waiting.");
      return say(
        [
          vi
            ? `Số ${p.n} cho tin nào? Gửi kèm mã, ví dụ ${p.n} ${first.code}`
            : `Which message is ${p.n} for? Add its code, such as ${p.n} ${first.code}`,
          ...list.map((c) => `${c.code} · ${where(c)}`),
        ].join("\n"),
      );
    }
    if (!awaited) return d.text?.(i);
    stopWaiting();
    if (inTime) return run(awaited.actionId, words);
    // too late to post without asking: treated like an answer to that card
    const ref = d.cards.messages(awaited.cardId).find((m) => m.channel === i.channel)?.ref;
    return d.text?.({ ...i, ...(ref ? { repliedTo: ref } : {}) });
  };

  return { ...d, text };
}
