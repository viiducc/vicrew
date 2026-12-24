# Zalo: Replies by Number Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner acts on event cards, replies on GitHub and asks questions from Zalo, by sending a number.

**Architecture:** `ZaloNotifier` gains `start`, a `getUpdates` long poll that emits the same `ChatInput` text as Discord. A wrapper, `withNumbers`, sits in front of `withAnswers`: it turns `1 A7` into the existing `runAction`, remembers which reply is being typed, and passes everything else on as a question. Actions, access checks, posting and answers are reused unchanged.

**Tech Stack:** Bun, TypeScript strict, zod 4, bun:sqlite, Biome. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-24-events-channels-permissions-design.md`: sections 3, 4 and 5, for Zalo through `getUpdates`. Webhooks (section 6) stay a later step.

**Builds on:** `main` at b0f5b3c. Work on a new branch `feat/zalo-numbers`.

## What the owner sees

```
💬 shop-tickets#42 · Lan commented
Total is wrong when a discount applies.
https://github.com/...

Reply: 1 Take it · 2 Reply · 3 Ignore  (#A7)
```

| Owner sends | Result |
|---|---|
| `1 A7`, `1a7`, `1 #A7` | Runs action 1 of card A7 |
| `1` | Same, if exactly one open card was made in the last 30 minutes; otherwise the bot asks which |
| `2 A7` (Reply) | "Send your reply to shop-tickets #42 within 10 minutes. Send 0 to cancel." The next text is posted as written |
| `2 A7 I will fix it today` | Posted at once, in one message |
| `0` | Cancels the reply being typed |
| Anything else | A question; the bot answers in chat |

## Changes from the spec

- Codes run A1…A99, B1… (without I, L, O) instead of two characters, so a code is not reused while its card can still be used. A reused code would act on the wrong ticket.
- `2 A7 <text>` posts in one message. It saves quota and is as explicit as a tap.
- A card whose only action is **Ignore** shows no number line on Zalo. Ignoring changes nothing there and costs a message.
- A text that arrives after the 10 minutes is not posted and not lost: the bot shows it with **Post to GitHub** and **Ask the bot**.

## Global Constraints

- `chat.enabled` stays false by default. With it off, Zalo messages are byte for byte what they are today and nothing polls.
- Free text never writes to GitHub unless it follows an explicit number within 10 minutes, or stands in the same message as number and code.
- A text that is only a number, or a number and a code, is never posted while a reply is awaited.
- Actions go through `runAction`: access is read from disk again, an action runs once, and it expires after 7 days.
- Only the paired chat (`ZALO_CHAT_ID`), only when `chat_type` is `PRIVATE`, and never a bot. Other input is dropped without an answer and logged without its text.
- Never log tokens, comment bodies or chat text. The token is part of every Zalo URL, so every error goes through `redact`.
- Core stays project-agnostic (`tests/purity.test.ts`). Discord behaviour does not change.
- All texts in Vietnamese and English.
- Commits need the owner's permission. Never push.
- Finish every task with `bun test && bun run typecheck && bun run lint`, with no new lint warnings (baseline: 11 warnings, 1 info).

## Zalo facts used

Read on bot.zapps.me on 2026-12-25.

| Topic | Fact |
|---|---|
| Receiving | `POST /bot<token>/getUpdates`, only parameter `timeout` in seconds as a string, default 30. Does not work while a webhook is set. Meant for development; production should use a webhook "to avoid missing events". |
| Shape | `{ok, result: {event_name, message}}`; `result` is shown as one object, not a list |
| Message | `message_id`, `date` in milliseconds, `from {id, is_bot}`, `chat {id, chat_type: PRIVATE or GROUP}`, `text` |
| Other content | `message.image.received`, `.sticker.`, `.voice.`, `.file.`, `.link.`, `.unsupported.` |
| Missing | No buttons, no editing, no quoted message in what is received |
| Quota | Every `sendMessage` counts against a monthly quota. The wizard text says 3,000 for the free plan. |

Not stated, so the code must accept every variant: whether `result` can be a list, what a quiet poll returns (an error code such as 408 is likely), whether messages wait while nobody polls, and whether one can come twice. Task 6 observes them.

## Review Focus

1. The owner sends `1` for a new card while a reply is awaited: "1" must not appear on GitHub. (Task 4)
2. The Mac slept: messages arrive hours late, all at once. A bare number or a reply is judged by when it was sent, not when it arrived. (Task 4)
3. The same update is delivered twice, also across a restart: it is handled once. (Task 2)
4. Posting fails: Zalo cannot edit the card, so the owner must still be told, and how to try again. (Task 3)
5. An action was used up on Discord: the numbers on the Zalo card keep their meaning, and the used one says it was handled. (Tasks 1 and 4)

---

### Task 1: Codes and stable numbers on cards

**Files:**
- Modify: `src/core/chat/cards.ts`, `src/core/chat/offer.ts`, `src/adapters/notify/types.ts`
- Test: `tests/core/chat/cards.test.ts`, `tests/core/chat/offer.test.ts`

**Interfaces:**
- Produces:
  - `StoredCard.code?: string` (absent on cards stored before this change), kept in the card JSON; no table changes
  - `Cards.byCode(code: string): StoredCard | undefined`, ignoring case, newest first, within 7 days
  - `Cards.openSince(channel: ChannelName, from: number, to: number): StoredCard[]`: cards sent on that channel, created in `[from, to]`, with at least one open action other than `ignore`; newest first
  - `CardButton = { id: string; label: string; n: number }`, `Card.code?: string`
  - `Channel.numbered?: true`: no buttons and no editing; actions are picked by number

- [ ] **Step 1: Failing tests**
  - `codes run A1..A99, B1 and skip I, L and O`: create 100 cards; the first is `A1`, the 99th `A99`, the 100th `B1`; with kv `chat:code` set past the last letter, it wraps to `A1`
  - `a code finds its card in any case, until it is 7 days old`
  - `openSince leaves out other channels, cards with nothing but ignore open, and cards outside the window`
  - `a number keeps its action after another one was used`: actions take, reply, ignore; finish `take`; `renderCard` gives `n` 2 and 3
- [ ] **Step 2:** `bun test tests/core/chat` → the new tests fail
- [ ] **Step 3:** Implement. The counter lives in kv `chat:code` and is raised inside the `create` transaction. `n` is the 1-based position among **all** actions of the card, in stored order. `byCode` uses `json_extract(card, '$.code')`.
- [ ] **Step 4:** `bun test && bun run typecheck && bun run lint` → green
- [ ] **Step 5: Commit** `feat(chat): give cards a short code and fixed action numbers`

### Task 2: Zalo sends numbers and listens

**Files:**
- Modify: `src/adapters/notify/zalo.ts`, `src/adapters/notify/types.ts`, `src/core/compose.ts`, `src/core/chat/listen.ts`, `src/adapters/notify/discord/gateway.ts`
- Create: `src/adapters/notify/refused.ts`
- Test: `tests/adapters/zalo.test.ts`, `tests/adapters/zalo-listen.test.ts`, `tests/core/chat/listen.test.ts`

**Interfaces:**
- Consumes: `Card.code`, `CardButton.n`, `Channel.numbered`
- Produces:
  - `new ZaloNotifier({ token, chatId, lang?: Lang, seen?: { get(): string[]; set(ids: string[]): void }, log?, fetch?, sleep? })`, `numbered = true`
  - `sendCard` returns `messageRef`: `result.message_id` of the last part, when present
  - `typing()` through `sendChatAction`
  - `start(h, signal)`
  - `ChatInput` of kind `text` gains `at?: number`, when the owner sent it
  - `class ChatRefused extends Error`; `GatewayRefused` extends it, and `keepListening` checks for `ChatRefused`

- [ ] **Step 1: Failing tests for sending**
  - `a card ends with its numbers and code`: buttons Take it 1, Reply 2, Ignore 3, code A7 → last line exactly `Reply: 1 Take it · 2 Reply · 3 Ignore  (#A7)`; in Vietnamese it starts with `Trả lời: `
  - `a card with only Ignore, or without a code, looks as it does today`
  - `the id of the sent message is returned`
- [ ] **Step 2: Failing tests for listening**, with a fake `fetch`
  - `one update and a list of updates are both read`
  - `a message from another chat, a group or a bot is dropped, and its text is not logged`
  - `a sticker arrives as empty text`: also for `message.unsupported.received`
  - `the same message_id is handled once, also by a new instance with the same seen list`
  - `a quiet poll asks again at once and logs nothing`: for `{ok:false, error_code:408}`, `{ok:true}` without result, and a client-side timeout
  - `a poll that answers at once with nothing does not spin`: at least 1 second between two polls that both ended within 1 second
  - `other errors wait 5, 10, 20 … up to 120 seconds and are logged without the token`
  - `401 ends listening with ChatRefused`
  - `a slow answer does not hold up the next poll`
  - `aborting the signal ends a running poll`
- [ ] **Step 3:** `bun test tests/adapters tests/core/chat/listen.test.ts` → the new tests fail
- [ ] **Step 4:** Implement. Poll with `timeout: "30"` and a client limit of 40 seconds combined with the signal. Remember a `message_id` before handling it; keep the last 200 in kv `chat:zalo:seen`, wired in `compose.ts`. `start` never removes a webhook by itself.
- [ ] **Step 5:** `bun test && bun run typecheck && bun run lint` → green
- [ ] **Step 6: Commit** `feat(zalo): show numbers on cards and listen for replies`

### Task 3: Tell the outcome where a card cannot change

**Files:**
- Modify: `src/core/chat/actions.ts`
- Test: `tests/core/chat/actions.test.ts`

**Interfaces:**
- Consumes: `Channel.numbered`, `renderCard`
- Produces: after `runAction`, a `numbered` channel that the input came from gets one message with the outcome. `recoverActions` does the same on each numbered channel the card was sent to.

- [ ] **Step 1: Failing tests** with a numbered fake channel
  - `the outcome is sent, naming the ticket`: `✅ Replied on GitHub · shop-app #128`
  - `a failed post says how to try again`: the message holds the reason and ends with the number line of the actions still open
  - `asking the bot sends the answer only, not "Asked the bot" as well`
  - `an action settled after a restart is told once`
  - `Discord gets no extra message`
- [ ] **Step 2:** `bun test tests/core/chat/actions.test.ts` → the new tests fail
- [ ] **Step 3:** Implement. Replace "tap again" and "bấm lại" in the results by wording that fits both: `Your text is kept, please try again.` / `Nội dung vẫn còn, hãy thử lại.` Replace `This button has expired.` by `This action has expired.` / `Thao tác này đã hết hạn.`
- [ ] **Step 4:** `bun test && bun run typecheck && bun run lint` → green
- [ ] **Step 5: Commit** `feat(chat): send the outcome where a card cannot be edited`

### Task 4: Numbers become actions

**Files:**
- Create: `src/core/chat/numbers.ts`
- Modify: `src/core/compose-work.ts` (`composeChat` returns `withNumbers(withAnswers(...))`)
- Test: `tests/core/chat/numbers.test.ts`

**Interfaces:**
- Consumes: `Cards.byCode`, `Cards.openSince`, `Cards.messages`, `runAction`, `ChatInput.at`
- Produces:
  - `parseNumber(text: string): { n: number; code?: string; rest?: string } | undefined`
  - `withNumbers(d: ChatDeps): ChatDeps`, wrapping `text` only; channels without `numbered` pass straight through

Rules, in this order, with `at = i.at ?? now()`:

| Input | Does |
|---|---|
| Empty text | Passed on ("Only text can be read here"); an awaited reply stays |
| `0` | Awaited reply: dropped, "Cancelled, nothing was posted." None: "Nothing to cancel." |
| Number, code | Drops an awaited reply, then runs the action. Unknown code: says the card is not there, cards are kept for 7 days. Unknown number: sends the card's number line. |
| Number, code, text | For **Reply**: `runAction` with that text. Any other action: nothing runs, says to send the number and code alone. |
| Number alone, reply awaited | Nothing is posted or run; says a reply is awaited, and how to send, cancel, or name a card |
| Number alone | Cards from `openSince(channel, at - 30 min, at)`: one → runs it; none or several → asks which, listing up to 5 as `1 A7 · shop-tickets #42` |
| Text, reply awaited and `at` within its 10 minutes | `runAction` with the text |
| Text, within one hour after those 10 minutes | Passed on with `repliedTo` set to the card's message, which shows **Post to GitHub** and **Ask the bot** |
| Anything else | Passed on as a question |

- **Reply** without text: when a failed try left its text, that text is posted again; otherwise the wait starts, in kv `chat:awaiting:<channel>` as `{ actionId, cardId, from: at }`. An action that is no longer open goes to `runAction`, which says what happened to it.
- State is read and written before the first `await`, so two messages arriving together are judged in order.

- [ ] **Step 1: Failing tests**
  - `parseNumber`: `1`, `1 A7`, `1a7`, `1 #A7`, `2 A7 two\nlines` parse; `10 orders are late`, `1 more thing`, `A7`, `12` do not
  - one test per row of the table
  - `"1" while a reply is awaited is never posted`: no `gh` command ran
  - `a late batch is judged by when it was sent`: `2 A7` and its text, sent 1 minute apart and handled 3 hours later, are posted; a text sent 11 minutes after `2 A7` is not
  - `a restart between "2 A7" and the text keeps the wait`
  - `a read-only repo is refused even when its card had Reply`: profile changed in between, nothing is posted, the reason is sent
  - `text from Discord is passed on untouched`: also `1 A7`
- [ ] **Step 2:** `bun test tests/core/chat/numbers.test.ts` → fails, module missing
- [ ] **Step 3:** Implement
- [ ] **Step 4:** `bun test && bun run typecheck && bun run lint` → green
- [ ] **Step 5: Commit** `feat(chat): act on cards by number`

### Task 5: Setup, doctor and README

**Files:**
- Modify: `src/init/zalo-setup.ts`, `src/init/wizard.ts`, `src/core/channel-command.ts`, `src/core/commands.ts`, `src/cli.ts`, `README.md`
- Test: `tests/init/wizard.test.ts`, `tests/core/channel-command.test.ts`, `tests/cli.test.ts`, the existing Zalo setup and doctor tests

**Interfaces:**
- Produces:
  - `waitForChatId(token, code, o)`: only a private message that is exactly the 6-digit code pairs the chat
  - `askZalo(io, deps, known?): Promise<{ secrets; act: boolean } | undefined>`, the twin of `askDiscord`
  - `vicrew channel add zalo`; `RECEIVES` includes `zalo`

- [ ] **Step 1: Failing tests**
  - `pairing takes the code only`: "hi" from a stranger, then the code from the owner → the owner's chat; a group sending the code is ignored
  - `the wizard asks whether to act from Zalo, and no is the default`: `chat.enabled` only after `y`
  - `with both chats, chat is on when either said yes`
  - `channel add zalo on a profile that has it pairs again and can turn chat on`; other secrets are kept
  - `removing discord keeps chat on when zalo is left`
  - `doctor, with chat on: a webhook on the bot fails` with a hint that numbers will not arrive; with chat off it is not checked
- [ ] **Step 2:** run them → they fail
- [ ] **Step 3:** Implement. `channel add zalo` first says to stop a running vicrew that already listens on this bot, because the two would split the messages. The question before `act` states that replies post to GitHub within each repo's access, and that questions go to Claude. `doctor` uses `getWebhookInfo`; when that call fails it reports nothing.
- [ ] **Step 4:** README: how numbers work, the quota (events up to 30 a day, answers up to `chat.maxPerDay`, confirmations on top), that Zalo reserves `getUpdates` for development and may miss messages while the machine sleeps, and that a bot can be used by one running vicrew only.
- [ ] **Step 5:** `bun test && bun run typecheck && bun run lint` → green
- [ ] **Step 6: Commit** `feat(setup): connect Zalo with a code and allow acting from it`

### Task 6: One live run (needs the owner)

Touches the live bot and GitHub: ask before each part.

- [ ] **Step 1:** With the live service still on the old version (it does not poll), run a script in the scratchpad that calls `getUpdates` for a few minutes while the owner sends "hi", a sticker and one message during a pause. Print field names, codes and types only, never the token or text. Record: list or object, quiet reply, whether the paused message arrived, repeats, that `date` is in milliseconds, what a message with a link looks like, and that the chat id matches.
- [ ] **Step 2:** Fix what differs from Task 2, test first.
- [ ] **Step 3:** Run with a temporary profile whose only `comment` repo is one the owner names, with a test ticket: Ignore, Reply in two steps, Reply in one message, a bare `1` with two open cards, a question.
- [ ] **Step 4:** Close the test ticket, delete the temporary profile, and report. Turning `chat.enabled` on in the live profile is a separate approval.
