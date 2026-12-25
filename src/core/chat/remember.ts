import { type Lang, shortRepo } from "../format";
import { MAX_ENTRY, MAX_MEMORY, type Memory, type Refusal } from "../memory";
import type { ChatDeps } from "./actions";
import { awaitedAt } from "./awaiting";

type Command = { do: "add"; text: string } | { do: "remove"; id: string } | { do: "list" };

/** `nhớ: text`, `quên M3` or `bộ nhớ`, also in English or without accents. A sentence that only starts alike is none. */
export function parseMemory(raw: string): Command | undefined {
  const text = raw.normalize("NFC").trim();
  const add = /^(?:nhớ|nho|remember)\s*:\s*(\S[\s\S]*)$/iu.exec(text)?.[1];
  if (add) return { do: "add", text: add };
  const id = /^(?:quên|quen|forget)\s+(M\d+)$/iu.exec(text)?.[1];
  if (id) return { do: "remove", id: id.toUpperCase() };
  return /^(?:bộ nhớ|bo nho|memory)$/iu.test(text) ? { do: "list" } : undefined;
}

/**
 * A mistyped command, such as `quên M1 đi`, `ghi nhớ: x` or `bộ nhớ?`. What it says may be private, so it is
 * never posted unasked. `nhớ gọi khách nhé` is an ordinary sentence.
 */
export function isMemoryLike(raw: string): boolean {
  const text = raw.normalize("NFC").trim();
  return (
    /^(?:quên|quen|forget)\s.*(?<![\p{L}\p{N}])m\s*\d/isu.test(text) ||
    /^(?:[\p{L}]+\s+){0,2}(?:nhớ|nho|remember|memory)\s*[:：=–-]/iu.test(text) ||
    parseMemory(text.replace(/[^\p{L}\p{N}\s]+$/u, "")) !== undefined
  );
}

/** Why a text cannot be kept, for the owner. */
export function explain(why: Exclude<Refusal, "full">, lang: Lang): string {
  const vi = lang === "vi";
  switch (why) {
    case "secret":
      return vi
        ? "⛔ Chưa lưu: nội dung giống mật khẩu hoặc token. Hãy xóa tin đó đi."
        : "⛔ Not stored: this looks like a password or token. Please delete that message.";
    case "same":
      return vi ? "Đã có sẵn trong bộ nhớ." : "This is remembered already.";
    case "long":
      return vi
        ? `⛔ Chưa lưu: mỗi điều tối đa ${MAX_ENTRY} ký tự.`
        : `⛔ Not stored: at most ${MAX_ENTRY} characters each.`;
    case "empty":
      return vi ? "⛔ Chưa lưu: nội dung đang trống." : "⛔ Not stored: there is no text.";
  }
}

const SHOWN = 90; // enough to recognise an entry when the list says what could go

/** Lets the owner say what to remember. Read before anything else, so a command is never posted as a reply. */
export function withMemory(d: ChatDeps, memory: Memory): ChatDeps {
  const vi = d.lang === "vi";
  const list = (max = Number.POSITIVE_INFINITY) =>
    memory
      .list()
      .map((e) => `${e.id} · ${e.text.length > max ? `${e.text.slice(0, max - 1)}…` : e.text}`)
      .join("\n");
  const full = () => {
    const used = `(${memory.size()}/${MAX_MEMORY})`;
    const first = memory.list()[0]?.id ?? "M1";
    return vi
      ? `⛔ Chưa lưu: bộ nhớ đã đầy ${used}. Hãy bỏ bớt, ví dụ: quên ${first}\n\n${list(SHOWN)}`
      : `⛔ Not stored: the memory is full ${used}. Remove something, such as: forget ${first}\n\n${list(SHOWN)}`;
  };
  const run = (c: Command): string => {
    if (c.do === "add") {
      const r = memory.add(c.text);
      if (!r.ok) return r.why === "full" ? full() : explain(r.why, d.lang);
      return `🧠 ${vi ? "Đã nhớ" : "Remembered"} ${r.entry.id} · ${r.entry.text}\n${vi ? "Bỏ đi thì gửi" : "To remove it, send"}: ${vi ? "quên" : "forget"} ${r.entry.id}`;
    }
    if (c.do === "remove") {
      const gone = memory.remove(c.id);
      if (!gone) return vi ? `Không có ${c.id} trong bộ nhớ.` : `There is no ${c.id} in the memory.`;
      return `${vi ? "Đã quên" : "Forgotten"} ${gone.id} · ${gone.text}`;
    }
    if (!memory.list().length)
      return vi
        ? "Bộ nhớ đang trống. Để lưu, gửi: nhớ: <điều cần nhớ>"
        : "Nothing is remembered yet. To add something, send: remember: <text>";
    return `🧠 ${vi ? "Bộ nhớ" : "Memory"} (${memory.size()}/${MAX_MEMORY})\n\n${list()}`;
  };
  return {
    ...d,
    text: async (i) => {
      const c = parseMemory(i.text);
      if (!c) return d.text?.(i);
      const channel = d.channels.find((x) => x.name === i.channel);
      const waiting = awaitedAt(d.store, i.channel, i.at ?? d.now());
      const card = waiting?.inTime ? d.cards.get(waiting.cardId) : undefined;
      const where = card && `${shortRepo(card.repo)} #${card.number}`;
      const still = where
        ? vi
          ? `\n\n⏳ Vẫn đang chờ nội dung trả lời cho ${where}: tin tiếp theo sẽ được đăng lên GitHub. Gửi 0 để hủy.`
          : `\n\n⏳ Your reply to ${where} is still awaited: the next message is posted on GitHub. Send 0 to cancel.`
        : "";
      const r = await channel?.send(run(c) + still);
      if (r && !r.ok) d.log(`chat: message not sent to ${i.channel}: ${r.error ?? "unknown error"}`);
    },
  };
}
