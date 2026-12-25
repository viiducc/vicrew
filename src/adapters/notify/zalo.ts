import { randomUUID } from "node:crypto";
import type { Lang } from "../../core/format";
import { parseStyled, type Style } from "../../core/style";
import { ChatRefused } from "./refused";
import type { Card, Channel, ChatHandlers } from "./types";

const MAX = 2000;
const POLL_S = 30;
const POLL_LIMIT_MS = 40_000; // a little longer than Zalo itself waits
const MIN_POLL_MS = 1000;
const FIRST_WAIT_MS = 5000;
const MAX_WAIT_MS = 120_000;
const MAX_SEEN = 200;
const STYLES: Record<Style, string[]> = {
  bold: ["b"],
  good: ["b", "c_15a85f"],
  bad: ["b", "c_db342e"],
  warn: ["b", "c_f27806"],
};

/** Cuts on line ends where it can. `measure` is the length of a piece as the chat counts it. */
export function splitMessage(
  text: string,
  max = MAX,
  measure: (s: string) => number = (s) => s.length,
): string[] {
  const parts: string[] = [];
  let cur = "";
  let curSize = 0;
  let open = false; // a part is being built (cur may legitimately be "" for a blank line)
  const flush = () => {
    if (open) parts.push(cur);
    cur = "";
    open = false;
  };
  for (const line of text.split("\n")) {
    const size = measure(line);
    if (size > max) {
      flush();
      let piece = "";
      let used = 0;
      for (const ch of line) {
        const n = measure(ch);
        if (used + n > max) {
          parts.push(piece);
          piece = "";
          used = 0;
        }
        piece += ch;
        used += n;
      }
      if (piece) parts.push(piece);
      continue;
    }
    if (open && curSize + 1 + size > max) flush();
    curSize = open ? curSize + 1 + size : size;
    cur = open ? `${cur}\n${line}` : line;
    open = true;
  }
  flush();
  return parts;
}

type Update = {
  event_name?: string;
  message?: {
    message_id?: string;
    date?: number;
    from?: { is_bot?: boolean };
    chat?: { id?: string; chat_type?: string };
    text?: string;
    caption?: string;
    link_url?: string;
  };
};
/** What the owner typed. With a link in it Zalo sends a caption, not a text; a photo's words alone would mislead. */
const words = (m: NonNullable<Update["message"]>): string =>
  m.text ?? (m.link_url ? m.caption || m.link_url : "");
/** `code` is Zalo's error code or else the HTTP status. */
type Reply = { ok: true; result?: unknown } | { ok: false; code?: number; error: string };
/** Remembers which messages were handled: Zalo has no way to say that one arrived. */
type Seen = { get(): string[]; set(ids: string[]): void };

/** The private chat between a Zalo bot and its owner. It has no buttons, so actions are picked by number. */
export class ZaloNotifier implements Channel {
  readonly name = "zalo";
  readonly numbered = true;
  private token: string;
  private chatId: string;
  private lang: Lang;
  private f: typeof fetch;
  private log: (m: string) => void;
  private sleep: (ms: number) => Promise<void>;
  private now: () => number;
  private seen: Seen;

  constructor(o: {
    token: string;
    chatId: string;
    lang?: Lang;
    fetch?: typeof fetch;
    log?: (m: string) => void;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    seen?: Seen;
  }) {
    this.token = o.token;
    this.chatId = o.chatId;
    this.lang = o.lang ?? "vi";
    this.f = o.fetch ?? fetch;
    this.log = o.log ?? (() => {});
    this.sleep = o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
    this.now = o.now ?? Date.now;
    let ids: string[] = [];
    this.seen = o.seen ?? {
      get: () => ids,
      set: (x) => {
        ids = x;
      },
    };
  }

  private redact(s: string): string {
    return this.token ? s.split(this.token).join("<token>") : s;
  }

  split(text: string): string[] {
    return splitMessage(text);
  }

  async send(text: string): Promise<{ ok: boolean; error?: string }> {
    const { messageRef: _, ...r } = await this.deliver(text);
    return r;
  }

  sendCard(c: Card): Promise<{ ok: boolean; messageRef?: string; error?: string }> {
    const vi = this.lang === "vi";
    const lines = c.buttons.map((b) => {
      const type = `${b.n} ${c.code}${b.words === "needed" ? (vi ? " <nội dung>" : " <text>") : ""}`;
      const more = vi ? " (thêm chữ phía sau để sửa lại lời)" : " (add words to change it)";
      return `${vi ? "Nhắn" : "Send"} ${type} → ${b.label}${b.words === "optional" ? more : ""}`;
    });
    const how = c.code ? lines.join("\n") : "";
    return this.deliver([c.text, c.foot, c.url, how].filter(Boolean).join("\n\n"));
  }

  async typing(): Promise<void> {
    await this.call("sendChatAction", { chat_id: this.chatId, action: "typing" });
  }

  /** Asks Zalo for messages until the signal aborts. Only the owner's private chat is heard. */
  async start(h: ChatHandlers, signal: AbortSignal): Promise<void> {
    let failures = 0;
    while (!signal.aborted) {
      const began = this.now();
      const limit = AbortSignal.timeout(POLL_LIMIT_MS);
      const r = await this.call("getUpdates", { timeout: String(POLL_S) }, AbortSignal.any([signal, limit]));
      if (!r.ok && signal.aborted) return;
      if (!r.ok && r.code === 401) throw new ChatRefused("zalo refused the bot token");
      if (!r.ok && r.code !== 408) {
        const wait = Math.min(FIRST_WAIT_MS * 2 ** failures++, MAX_WAIT_MS);
        this.log(`zalo: could not read messages, trying again in ${wait / 1000} s: ${r.error}`);
        await this.sleep(wait);
        continue;
      }
      failures = 0;
      const updates = r.ok && r.result ? ([r.result].flat() as Update[]) : [];
      const fresh = updates.filter((u) => this.receive(u, h)).length;
      if (!fresh && this.now() - began < MIN_POLL_MS) await this.sleep(MIN_POLL_MS);
    }
  }

  /** False for a message seen before. */
  private receive(u: Update, h: ChatHandlers): boolean {
    const m = u.message;
    if (!m?.message_id) return false;
    const seen = this.seen.get();
    if (seen.includes(m.message_id)) return false;
    this.seen.set([...seen, m.message_id].slice(-MAX_SEEN)); // before handling, so a crash cannot repeat it
    if (m.chat?.id !== this.chatId || m.chat.chat_type !== "PRIVATE" || m.from?.is_bot) {
      this.log("zalo: ignored input that is not from the owner's chat");
      return true;
    }
    const at = typeof m.date === "number" ? { at: m.date } : {};
    h.onInput({ kind: "text", text: words(m), messageRef: m.message_id, ...at }).catch((e) =>
      this.log(`zalo: input not handled: ${e instanceof Error ? e.message : String(e)}`),
    );
    return true;
  }

  /** Sends part by part. The id is that of the last part, which holds the numbers. */
  private async deliver(text: string): Promise<{ ok: boolean; messageRef?: string; error?: string }> {
    let messageRef: string | undefined;
    for (const part of splitMessage(text)) {
      const { text: body, runs } = parseStyled(part);
      if (body.trim() === "") continue;
      const r = await this.call("sendMessage", {
        chat_id: this.chatId,
        text: body,
        ...(runs.length
          ? { text_styles: runs.map((s) => ({ start: s.start, len: s.len, st: STYLES[s.style] })) }
          : {}),
      });
      if (!r.ok) return { ok: false, error: r.error };
      // an id of our own still tells that the card was shown here
      messageRef = (r.result as { message_id?: string } | undefined)?.message_id ?? `sent:${randomUUID()}`;
    }
    return { ok: true, ...(messageRef ? { messageRef } : {}) };
  }

  /** Never throws. The token is part of the address, so every error is redacted. */
  private async call(
    method: string,
    body: unknown,
    signal: AbortSignal = AbortSignal.timeout(20_000),
  ): Promise<Reply> {
    try {
      const res = await this.f(`https://bot-api.zaloplatforms.com/bot${this.token}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      });
      const reply = await res.text().catch(() => "");
      if (!res.ok)
        return {
          ok: false,
          code: res.status,
          error: this.redact(`zalo HTTP ${res.status}: ${reply.slice(0, 200)}`),
        };
      let j: { ok?: boolean; description?: string; error_code?: number; result?: unknown };
      try {
        j = JSON.parse(reply);
      } catch {
        return { ok: true }; // a non-JSON 2xx body is treated as delivered
      }
      if (j.ok === false)
        return {
          ok: false,
          ...(j.error_code ? { code: j.error_code } : {}),
          error: this.redact(`zalo error ${j.error_code ?? "?"}: ${j.description ?? "unknown"}`),
        };
      return { ok: true, result: j.result };
    } catch (e) {
      // a poll that ran out of time is a quiet one
      const code = e instanceof Error && e.name === "TimeoutError" ? { code: 408 } : {};
      return { ok: false, ...code, error: this.redact(e instanceof Error ? e.message : String(e)) };
    }
  }
}
