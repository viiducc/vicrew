import type { ChannelName, ChatInput } from "../../adapters/notify/types";
import { shortRepo } from "../format";
import { checkEntry } from "../memory";
import { type ChatDeps, runAction } from "./actions";
import { type Awaited, awaitedAt, setAwaited } from "./awaiting";
import type { StoredCard } from "./cards";
import { renderCard } from "./offer";
import { explain, isMemoryLike } from "./remember";

const MINUTE = 60_000;
const RECENT_MS = 30 * MINUTE;
const WEEK_MS = 7 * 24 * 60 * MINUTE;
const MAX_LISTED = 5;

type TextInput = Extract<ChatInput, { kind: "text" }> & { channel: ChannelName };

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

/** A mistyped pick such as `1, A2`, `0.` or `12`: digits, at most one letter, and signs. Too risky to post unasked. */
const isPickLike = (words: string): boolean =>
  /^(?=.*\d)\d*[a-z]?\d*$/i.test(words.replace(/[^\p{L}\p{N}]/gu, ""));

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

    const awaited = awaitedAt(d.store, i.channel, at);
    const inTime = awaited?.inTime === true;
    const stopWaiting = () => setAwaited(d.store, i.channel);

    /** Shows the text with the choice to post it or to ask the bot, like an answer to that card. */
    const offer = async (cardId: string, reply: string) => {
      const ref = d.cards.messages(cardId).find((m) => m.channel === i.channel)?.ref;
      await d.text?.({ ...i, text: reply, ...(ref ? { repliedTo: ref } : {}) });
    };
    /** Posts nothing and keeps waiting. */
    const hold = (a: Awaited): Promise<void> => {
      const card = d.cards.get(a.cardId);
      const to = card ? where(card) : "GitHub";
      const n = d.cards.actions(a.cardId).findIndex((x) => x.id === a.actionId) + 1;
      const exact = `${n} ${card?.code} ${words}`;
      // what was meant for the memory may be private: no hint that would post it
      const hint = isMemoryLike(words)
        ? vi
          ? "Muốn bot nhớ, gửi: nhớ: <nội dung>. Muốn xem hoặc bỏ, gửi: bộ nhớ, quên M1"
          : "To have something remembered, send: remember: <text>. To see or remove it, send: memory, forget M1"
        : vi
          ? `Nếu muốn đăng đúng dòng vừa rồi, gửi: ${exact}`
          : `To post exactly what you just sent, send: ${exact}`;
      return say(
        vi
          ? `Chưa đăng gì, vì đang chờ nội dung trả lời cho ${to}. Gửi nội dung, hoặc gửi 0 để hủy rồi chọn lại.\n${hint}`
          : `Nothing was posted: your reply to ${to} is awaited. Send the text, or send 0 to cancel and then pick again.\n${hint}`,
      );
    };

    const pick = (card: StoredCard, n: number, reply?: string): Promise<void> => {
      const actions = d.cards.actions(card.id);
      const a = actions[n - 1];
      if (!a) {
        const { url: _, foot: __, ...shown } = renderCard(card, actions, d.lang);
        const none = vi ? `Tin ${card.code} không có số ${n}` : `${card.code} has no number ${n}`;
        return channel.sendCard({ ...shown, text: `${none} · ${where(card)}` }).then(() => {});
      }
      if (a.kind === "learn" && reply !== undefined && a.state === "open") {
        const checked = checkEntry(reply);
        if (checked.ok) return run(a.id, checked.text);
        return say(explain(checked.why, d.lang));
      }
      if (a.kind === "learn" && reply !== undefined)
        return say(
          vi
            ? "⚠️ Chưa lưu lời mới: bài học này đã xử lý rồi. Muốn bot nhớ thêm, gửi: nhớ: <nội dung>"
            : "⚠️ Your words were not saved: this lesson was already handled. To have them remembered, send: remember: <text>",
        );
      if (a.kind === "learn") return run(a.id);
      if (a.kind !== "reply") {
        if (reply === undefined) return run(a.id);
        return say(
          vi
            ? `Chưa làm gì. Số này không nhận thêm chữ, hãy gửi riêng: ${n} ${card.code}`
            : `Nothing was done. This number takes no text; send it alone: ${n} ${card.code}`,
        );
      }
      if (reply !== undefined && a.state !== "open") return offer(card.id, reply);
      // a text kept from a failed try goes out again; one that is not open says what became of it
      if (reply !== undefined || a.state !== "open" || a.text) return run(a.id, reply);
      setAwaited(d.store, i.channel, { actionId: a.id, cardId: card.id, from: at });
      return say(
        vi
          ? `✍️ Gửi nội dung trả lời cho ${where(card)} trong 10 phút. Gửi 0 để hủy.`
          : `✍️ Send your reply to ${where(card)} within 10 minutes. Send 0 to cancel.`,
      );
    };

    const p = parseNumber(words);
    if (p?.code) {
      const found = d.cards.byCode(p.code);
      const card =
        found && d.cards.messages(found.id).some((m) => m.channel === i.channel) ? found : undefined;
      // a reply may start like a pick of another card: better to ask than to post it there
      if (inTime && p.rest && card?.id !== awaited.cardId) return hold(awaited);
      stopWaiting();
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
    if (inTime && (p || isPickLike(words) || isMemoryLike(words))) return hold(awaited);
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
    const a = d.cards.action(awaited.actionId);
    // too late, or answered in the meantime: not posted without asking
    if (!inTime || (a && a.state !== "open")) return offer(awaited.cardId, words);
    return run(awaited.actionId, words);
  };

  return { ...d, text };
}
