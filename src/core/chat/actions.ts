import { createHash } from "node:crypto";
import type { Channel, ChannelName, ChatHandlers, ChatInput } from "../../adapters/notify/types";
import type { Runner } from "../../util/exec";
import { checkAccess, ghNeed, resolveAccess } from "../access";
import type { Profile } from "../config";
import { describeEvents } from "../events/describe";
import { type Lang, shortRepo } from "../format";
import { checkCommand, recordDenied, redactUrls } from "../guard";
import { requestFix, requestTake } from "../requests";
import type { Store } from "../state";
import { jobsToday, readJob, workGuardOpts } from "../work";
import type { Cards, StoredAction, StoredCard } from "./cards";
import { canFix, renderCard } from "./offer";

export type ChatDeps = {
  /** Read from disk at each action: what the owner allowed may have changed since the card was sent. */
  profile: () => Profile;
  lang: Lang;
  store: Store;
  cards: Cards;
  channels: Channel[];
  runner: Runner;
  now: () => number;
  log: (m: string) => void;
  /** Answers a stored question in the chat it was asked in. True when the owner got an answer. */
  answer?: (q: {
    channel: ChannelName;
    text: string;
    card: StoredCard;
    replyTo?: string;
  }) => Promise<boolean>;
  /** Keeps a lesson the owner accepted. */
  learn?: (card: StoredCard, lesson: string) => void;
  /** Handles what the owner writes. */
  text?: (i: Extract<ChatInput, { kind: "text" }> & { channel: ChannelName }) => Promise<void>;
};

const MAX_FEEDBACK = 4000;
type Outcome = { state: "done" | "open" | "closed"; result?: string };

/** Hidden in every reply, so a repeat can be recognised and it is never read as a review verdict. */
export const replyMarker = (actionId: string): string =>
  `<!-- vicrew-reply:${createHash("sha256").update(actionId).digest("hex").slice(0, 12)} -->`;

/** The text box a button opens, with what was typed before when posting it failed. */
export function formFor(d: ChatDeps, actionId: string): ReturnType<ChatHandlers["form"]> {
  const a = d.cards.action(actionId);
  const card = a && d.cards.get(a.cardId);
  if (a?.kind !== "reply" || a.state !== "open" || !card) return undefined;
  const vi = d.lang === "vi";
  return {
    title: `${vi ? "Trả lời" : "Reply to"} ${shortRepo(card.repo)} #${card.number}`,
    label: vi ? "Nội dung bình luận" : "Your comment",
    ...(a.text ? { value: a.text } : {}),
  };
}

/** Whether the comment of this action is on GitHub already; undefined when GitHub cannot say. */
async function alreadyPosted(d: ChatDeps, card: StoredCard, a: StoredAction): Promise<boolean | undefined> {
  const since = new Date(a.createdAt).toISOString();
  const r = await d.runner(
    [
      "gh",
      "api",
      "--paginate",
      "--slurp",
      `repos/${card.repo}/issues/${card.number}/comments?per_page=100&since=${since}`,
    ],
    { timeoutMs: 60_000 },
  );
  return r.code === 0 ? r.stdout.includes(replyMarker(a.id)) : undefined;
}

async function post(
  d: ChatDeps,
  p: Profile,
  card: StoredCard,
  a: StoredAction,
  reworded: boolean,
): Promise<Outcome> {
  const vi = d.lang === "vi";
  const done: Outcome = { state: "done", result: vi ? "✅ Đã trả lời trên GitHub" : "✅ Replied on GitHub" };
  const text = a.text?.trim();
  if (!text) return { state: "open" };
  if (a.result !== undefined) {
    // an earlier try may have arrived even though it looked failed
    const there = await alreadyPosted(d, card, a);
    if (there && reworded)
      return {
        state: "done",
        result: vi
          ? "✅ Nội dung gửi lần trước đã lên GitHub rồi, nên chưa đăng nội dung mới"
          : "✅ The earlier text had reached GitHub after all; the new one was not posted",
      };
    if (there) return done;
    if (there === undefined)
      return {
        state: "open",
        result: vi
          ? "⚠️ Chưa đăng: không kiểm tra được lần gửi trước đã lên chưa. Hãy xem GitHub rồi thử lại."
          : "⚠️ Not posted: could not tell whether the last try arrived. Please check GitHub, then try again.",
      };
  }
  const cmd = [
    "gh",
    card.isPr ? "pr" : "issue",
    "comment",
    String(card.number),
    "--repo",
    card.repo,
    `--body=${text}\n\n${replyMarker(a.id)}`,
  ];
  // without the owner's words: the rules judge commands, and the log must not keep what was written
  const bare = [...cmd.slice(0, -1), "--body="];
  const rules = checkCommand(bare, workGuardOpts(p));
  const v = rules.allow ? await checkAccess(bare, { table: resolveAccess(p), runner: d.runner }) : rules;
  if (!v.allow) {
    recordDenied(d.store, d.now, v.rule, bare);
    const why =
      v.rule === "repo-access"
        ? vi
          ? `vicrew không được phép ghi vào ${card.repo}`
          : `vicrew may not write to ${card.repo}`
        : v.reason;
    return {
      state: "open", // the owner may allow it and try again
      result: vi ? `⛔ Chưa đăng: ${why}. Nội dung vẫn còn.` : `⛔ Not posted: ${why}. Your text is kept.`,
    };
  }
  const r = await d.runner(cmd, { timeoutMs: 60_000 });
  if (r.code === 0) return done;
  const why = redactUrls(r.stderr.trim().split("\n")[0] ?? "").slice(0, 200) || `exit ${r.code}`;
  return {
    state: "open",
    result: vi
      ? `⚠️ Chưa đăng được: ${why}. Nội dung vẫn còn, hãy thử lại.`
      : `⚠️ Could not post: ${why}. Your text is kept, please try again.`,
  };
}

function take(d: ChatDeps, p: Profile, card: StoredCard): Outcome {
  const vi = d.lang === "vi";
  if (!p.work.enabled)
    return { state: "closed", result: vi ? "⛔ Tự làm ticket đang tắt" : "⛔ The work loop is off" };
  const job = readJob(d.store);
  if (job?.id === String(card.number))
    return { state: "done", result: vi ? "▶️ Đang làm ticket này rồi" : "▶️ Already working on this ticket" };
  requestTake(d.store, card.number);
  const when =
    jobsToday(d.store, d.now()) >= p.work.maxJobsPerDay
      ? vi
        ? "hôm nay đã đủ số ticket, ngày mai làm"
        : "today's limit is reached, it starts tomorrow"
      : job
        ? vi
          ? `làm sau ticket #${job.id}`
          : `it starts after ticket #${job.id}`
        : vi
          ? "bắt đầu trong vài phút"
          : "it starts within a few minutes";
  return { state: "done", result: `▶️ ${vi ? "Đã nhận" : "Taken"}: ${when}` };
}

function fix(d: ChatDeps, p: Profile, card: StoredCard): Outcome {
  const vi = d.lang === "vi";
  if (!canFix(p, readJob(d.store), card.repo, card.number))
    return {
      state: "closed",
      result: vi
        ? "⛔ Không sửa được nữa: việc này đã xong hoặc hết số vòng sửa"
        : "⛔ This can no longer be fixed: the job ended or has no rounds left",
    };
  const feedback = describeEvents(card.events, MAX_FEEDBACK);
  if (!feedback)
    return {
      state: "closed",
      result: vi ? "⛔ Không có nội dung nào để sửa" : "⛔ There is nothing to fix in these comments",
    };
  requestFix(d.store, { repo: card.repo, number: card.number, feedback });
  return {
    state: "done",
    result: vi ? "🔧 Sẽ sửa trong vài phút" : "🔧 It will be fixed within a few minutes",
  };
}

/** Shows a card as it stands now in every chat that can change a sent message. */
async function refresh(d: ChatDeps, cardId: string): Promise<void> {
  const card = d.cards.get(cardId);
  if (!card) return;
  const shown = renderCard(card, d.cards.actions(cardId), d.lang);
  await Promise.all(
    d.cards
      .messages(cardId)
      .map((m) => d.channels.find((c) => c.name === m.channel)?.updateCard?.(m.ref, shown)),
  );
}

/** Says what came of an action in a chat that cannot change its card, with the numbers when it can be tried again. */
async function tell(
  d: ChatDeps,
  name: ChannelName,
  { cardId, id }: { cardId: string; id: string },
  out: Outcome,
): Promise<void> {
  const channel = d.channels.find((c) => c.name === name);
  const card = d.cards.get(cardId);
  if (!channel?.numbered || !card || !out.result) return;
  const where = `${shortRepo(card.repo)} #${card.number}`;
  const actions = d.cards.actions(cardId);
  const again = out.state === "open" ? renderCard(card, actions, d.lang) : undefined;
  const a = actions.find((x) => x.id === id);
  const pick = `${actions.findIndex((x) => x.id === id) + 1} ${again?.code}`;
  const kept =
    again?.code && a?.kind === "reply" && a.text
      ? d.lang === "vi"
        ? `\n${pick} để gửi lại nội dung cũ, ${pick} <nội dung> để thay bằng nội dung mới.`
        : `\n${pick} sends the same text again, ${pick} <text> sends a new one.`
      : "";
  const r = await channel.sendCard({
    text: out.state === "done" ? `${out.result} · ${where}` : `${where}\n${out.result}${kept}`,
    ...(again?.code ? { code: again.code } : {}),
    buttons: again?.buttons ?? [],
  });
  if (!r.ok) d.log(`chat: outcome not sent to ${name}: ${r.error ?? "unknown error"}`);
}

async function perform(
  d: ChatDeps,
  card: StoredCard,
  a: StoredAction,
  from: { channel: ChannelName; messageRef: string },
  /** The text differs from the one of the last try. */
  reworded: boolean,
): Promise<Outcome> {
  const vi = d.lang === "vi";
  if (a.kind === "ignore") return { state: "done", result: vi ? "Đã bỏ qua" : "Ignored" };
  if (a.kind === "learn") {
    if (!d.learn || !a.text) return { state: "closed" };
    d.learn(card, a.text);
    return { state: "done", result: vi ? "🧠 Đã lưu bài học" : "🧠 Lesson saved" };
  }
  if (a.kind === "ask") {
    const q = { channel: from.channel, text: a.text ?? "", card, replyTo: from.messageRef };
    if (!(await d.answer?.(q))) return { state: "open" };
    return { state: "done", result: vi ? "💬 Đã hỏi bot" : "💬 Asked the bot" };
  }
  let p: Profile;
  try {
    p = d.profile();
  } catch {
    return {
      state: "open",
      result: vi
        ? "⛔ Chưa làm: cấu hình đang lỗi, hãy chạy `vicrew doctor`"
        : "⛔ Nothing done: the profile is not valid, run vicrew doctor",
    };
  }
  if (a.kind === "take") return take(d, p, card);
  if (a.kind === "fix") return fix(d, p, card);
  return post(d, p, card, a, reworded);
}

/** Runs what a button stands for, once, and shows the outcome on the card. */
export async function runAction(
  d: ChatDeps,
  i: { channel: ChannelName; messageRef: string; actionId: string; text?: string },
): Promise<void> {
  const vi = d.lang === "vi";
  const say = (text: string) => d.channels.find((c) => c.name === i.channel)?.send(text);
  const before = d.cards.action(i.actionId);
  const card = before && d.cards.get(before.cardId);
  if (!before || !card) {
    await say(vi ? "Thao tác này đã hết hạn." : "This action has expired.");
    return;
  }
  if (i.messageRef) d.cards.sentAs(card.id, i.channel, i.messageRef);
  if (i.text !== undefined && !i.text.trim()) {
    await say(vi ? "Nội dung đang trống, chưa đăng gì." : "The text is empty, so nothing was posted.");
    return;
  }
  const reworded = i.text !== undefined && before.text !== undefined && i.text !== before.text;
  if (!d.cards.begin(before.id, i.text)) {
    await refresh(d, card.id);
    if (i.text !== undefined && i.text !== before.text) {
      await say(
        vi
          ? "⚠️ Chưa đăng nội dung vừa gửi: việc này đã xử lý rồi."
          : "⚠️ Not posted: this was already handled before your text came.",
      );
      return;
    }
    await say(
      before.result ??
        (before.state === "running"
          ? vi
            ? "Đang xử lý."
            : "Still working on it."
          : vi
            ? "Việc này đã xử lý rồi."
            : "This was already handled."),
    );
    return;
  }
  let out: Outcome;
  try {
    // `result` is from the last try: posting looks at it to know there was one
    out = await perform(
      d,
      card,
      { ...before, ...(i.text === undefined ? {} : { text: i.text }) },
      i,
      reworded,
    );
  } catch (e) {
    d.log(`chat: ${before.kind} failed: ${e instanceof Error ? e.message : String(e)}`);
    out = { state: "open", result: vi ? "⚠️ Có lỗi, hãy thử lại" : "⚠️ Something failed, please try again" };
  }
  d.cards.finish(before.id, out.state, out.result);
  // ignoring ends the card, and so does an answer to its question
  const ends = ["ignore", "post", "ask", "learn"].includes(before.kind);
  if (out.state === "done" && ends)
    for (const other of d.cards.actions(card.id))
      if (other.state === "open") d.cards.finish(other.id, "closed", other.result);
  await refresh(d, card.id);
  // an answer from the bot speaks for itself
  if (!(before.kind === "ask" && out.state === "done")) await tell(d, i.channel, before, out);
}

/** Settles what a stopped daemon left half done. Nothing is posted here. */
export async function recoverActions(d: ChatDeps): Promise<void> {
  const vi = d.lang === "vi";
  for (const a of d.cards.interrupted()) {
    const card = d.cards.get(a.cardId);
    if (!card) continue;
    const posts = a.kind === "reply" || a.kind === "post";
    const out: Outcome =
      posts && (await alreadyPosted(d, card, a))
        ? { state: "done", result: vi ? "✅ Đã trả lời trên GitHub" : "✅ Replied on GitHub" }
        : {
            state: "open",
            result: vi
              ? "⚠️ vicrew dừng giữa chừng, hãy thử lại"
              : "⚠️ vicrew stopped halfway, please try again",
          };
    d.cards.finish(a.id, out.state, out.result);
    await refresh(d, card.id);
    for (const name of new Set(d.cards.messages(card.id).map((m) => m.channel))) await tell(d, name, a, out);
  }
}

/** One GitHub write at a time across every job of the daemon; reads are not held back. */
export function serialWrites(runner: Runner): Runner {
  let last: Promise<unknown> = Promise.resolve();
  return (cmd, o) => {
    const writes = cmd[0] === "gh" ? ghNeed(cmd).level !== "read" : cmd[0] === "git" && cmd.includes("push");
    if (!writes) return runner(cmd, o);
    const mine = last.then(() => runner(cmd, o));
    last = mine.catch(() => {});
    return mine;
  };
}
