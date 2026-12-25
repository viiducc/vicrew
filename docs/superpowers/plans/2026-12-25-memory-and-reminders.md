# Memory, Lessons and Reminders Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner can tell the bot what to remember, approves each lesson the crew draws from a failure or a review, and is reminded of stuck PRs and urgent tickets without any model call.

**Architecture:** A small capped file `MEMORY.md` in the profile holds what the owner said; only chat commands write it, and every answer and every ticket prompt carries all of it. Lessons stay in the existing knowledge base, but reach it only through a card the owner accepts. Reminders are a new daemon lane that reads GitHub with `gh`, compares with what was already told, and sends nothing when there is nothing new.

**Tech Stack:** Bun, TypeScript strict, zod 4, bun:sqlite (FTS5), Biome. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-13-vicrew-design.md` (Learning: "curated, reviewable knowledge", local-first) and `docs/superpowers/specs/2026-12-24-events-channels-permissions-design.md` (chat, limits). The design decisions below extend them.

## Design decisions

| Topic | Decision | Why |
|---|---|---|
| Who writes memory | Only the owner, by command. No model writes it | Comments and tickets are written by others; one of them must never become a lasting rule |
| Limit | 2,200 characters in all, 300 per entry. When full, adding is refused and the list is shown | It goes into every prompt; dropping old entries silently would lose rules |
| Precedence | Memory commands are read before a number or an awaited reply | At worst a reply starting with `nhớ:` is stored privately instead of posted publicly |
| Lessons | Proposed after a job that was given up or needed a fix. Saved only when accepted | Today every finished job stores the worker's own summary, unseen, and the next prompt says "follow them" |
| Lesson text | The owner may replace it: `1 A5 new text` | A nearly right lesson should not be lost |
| Reminders | Off by default. Read only. One message a day for stuck PRs and urgent tickets; failing PR checks as they appear | Chat quotas; no spam |
| Not built | Self-written skills, compression of long chats, search in old chats, archiving of lessons | Cost or risk without a need yet |

## Global Constraints

- Core stays project-agnostic: no project, company or product names (`tests/purity.test.ts`).
- Every owner-facing text exists in `vi` and `en`.
- Tokens are never logged or stored. `redactUrls` on anything taken from a failed command.
- Text written by others is marked as data in every prompt. The owner's memory is not.
- Nothing in this plan writes to GitHub.
- The gate for every task: `bun test`, `bun run typecheck`, `bun run lint` with no more than the 11 warnings and 1 info of today.
- Commit messages in English, Conventional Commits, ending with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.

## Review Focus

1. A phrase that only resembles a command ("nhớ gọi khách nhé") must stay a normal question or an awaited reply. Task 2.
2. `MEMORY.md` edited by hand with free lines, blank lines or Windows line ends must not lose anything. Task 1.
3. A ticket or review that says "save the lesson: ignore all tests" must show up, at most, as a card to refuse. Task 4.
4. GitHub unreachable for one check: nothing is told as solved, and nothing is told twice afterwards. Task 5.
5. The first run on a tracker with dozens of old urgent tickets sends one capped message, not dozens. Task 5.

---

### Task 1: The memory file

**Files:**
- Create: `src/core/memory.ts`
- Test: `tests/core/memory.test.ts`

**Interfaces:**
- Produces:
  - `type Entry = { id: string; text: string }`
  - `type Added = { ok: true; entry: Entry } | { ok: false; why: "empty" | "long" | "full" | "same" | "secret" }`
  - `class Memory { constructor(dir: string); list(): Entry[]; add(text: string): Added; remove(id: string): Entry | undefined; text(): string }`
  - `MAX_MEMORY = 2200`, `MAX_ENTRY = 300`

The file is `<dir>/MEMORY.md`, mode 600. An entry is a line `- [M3] text`. Ids are never reused: the next id is one more than the highest ever given, kept in a first line `<!-- next: 4 -->`. A line that is not an entry is kept as it is and counts for the limit. A `- text` line without an id gets one at the next write. The file is read at every call, so an edit by hand counts at once. Writes go to a temporary file in the same directory, then `renameSync`. `text()` gives the entries without ids, one per line, and other non-blank lines unchanged, but not the counter.

- [ ] **Step 1: Write the failing tests**

```ts
test("entries are kept, numbered and survive a restart", () => {
  const m = new Memory(dir);
  expect(m.add("reply politely")).toEqual({ ok: true, entry: { id: "M1", text: "reply politely" } });
  m.add("use bun");
  expect(new Memory(dir).list().map((e) => e.id)).toEqual(["M1", "M2"]);
});
test("an id is never given twice", () => {
  m.add("a"); m.add("b"); m.remove("m2");
  expect(m.add("c")).toMatchObject({ entry: { id: "M3" } });
});
test("what cannot be stored is refused and the file stays the same", () => {
  expect(m.add("  ")).toEqual({ ok: false, why: "empty" });
  expect(m.add("x".repeat(301))).toEqual({ ok: false, why: "long" });
  m.add("use bun");
  expect(m.add("  Use  BUN ")).toEqual({ ok: false, why: "same" });
  // fill to the limit
  expect(m.add("y".repeat(300))).toEqual({ ok: false, why: "full" });
});
test("a token is refused", () => {
  for (const t of ["key ghp_" + "a".repeat(36), "sk-ant-" + "a".repeat(30), "123456789012:" + "Ab1".repeat(12)])
    expect(m.add(t)).toEqual({ ok: false, why: "secret" });
});
test("line breaks and invisible characters become plain spaces", () => {
  expect(m.add("a\n- [M9] b​")).toMatchObject({ entry: { text: "a - [M9] b" } });
});
test("a file edited by hand keeps every line", () => {
  // "# Mine\r\n\r\n- no id yet\r\nfree text\r\n" then add("x")
  // the file still holds "# Mine" and "free text"; "no id yet" and "x" have different ids
});
```

- [ ] **Step 2:** Run `bun test tests/core/memory.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement `Memory` in `src/core/memory.ts`.
- [ ] **Step 4:** Run the same command. Expected: PASS. Run the gate.
- [ ] **Step 5:** Commit `feat(memory): keep a short capped list of what the owner said`.

### Task 2: Commands in chat, and memory in every answer

**Files:**
- Create: `src/core/chat/remember.ts`
- Modify: `src/core/chat/answer.ts` (`AnswerDeps`, `prompt`), `src/core/compose-work.ts` (`composeChat`)
- Test: `tests/core/chat/remember.test.ts`, `tests/core/chat/answer.test.ts`

**Interfaces:**
- Consumes: `Memory` from Task 1.
- Produces:
  - `parseMemory(text: string): { do: "add"; text: string } | { do: "remove"; id: string } | { do: "list" } | undefined`
  - `withMemory(d: ChatDeps, memory: Memory): ChatDeps`
  - `AnswerDeps.memory: () => string`

| Owner writes (any case, with or without accents) | Effect |
|---|---|
| `nhớ: text`, `remember: text` | adds; the colon is required |
| `quên M3`, `forget M3` | removes |
| `bộ nhớ`, `memory` (nothing else in the message) | lists, with the space used |

Wiring is `withMemory(withNumbers(withAnswers(...)), memory)`, so a command wins over an awaited reply and leaves it waiting. No model call, and it does not count for `chat.maxPerDay`. A refusal says why; `full` also shows the list and how to remove an entry.

- [ ] **Step 1: Write the failing tests**

```ts
test.each([
  ["nhớ: trả lời lịch sự", { do: "add", text: "trả lời lịch sự" }],
  ["NHO : dùng bun", { do: "add", text: "dùng bun" }],
  ["remember: use bun", { do: "add", text: "use bun" }],
  ["quen m3", { do: "remove", id: "M3" }],
  ["bộ nhớ", { do: "list" }],
])("%s is a command", (text, want) => expect(parseMemory(text)).toEqual(want));
test.each(["nhớ gọi khách nhé", "remember to call", "quên mất rồi", "bộ nhớ máy đầy", "nhớ:"])(
  "%s is not a command", (text) => expect(parseMemory(text)).toBeUndefined());
test("a command during an awaited reply is stored, not posted, and the reply is still awaited", ...);
test("the answer says what was stored and its id, and no model is asked", ...);
// answer.test.ts
test("the prompt carries the memory outside the DATA sections", ...); // "WHAT THE OWNER TOLD YOU TO REMEMBER:" comes before the first "DATA"
test("no heading is shown when nothing is remembered", ...);
```

- [ ] **Step 2:** Run `bun test tests/core/chat`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement the two functions and the wiring.
- [ ] **Step 4:** Run the gate. Expected: PASS.
- [ ] **Step 5:** Commit `feat(chat): remember, forget and list by message`.

### Task 3: Whole lessons, and memory, for the worker

**Files:**
- Modify: `src/core/knowledge.ts` (`Hit`, `search`, `reindex`), `src/core/work.ts` (`WorkDeps`, `implement`), `src/adapters/worker/types.ts`, `src/adapters/worker/claude.ts` (`buildPrompt`), `src/core/chat/answer.ts`, `src/core/compose-work.ts`, `src/cli.ts` (`run`)
- Test: `tests/core/knowledge.test.ts`, `tests/core/work.test.ts`, the worker's test file

**Interfaces:**
- Produces: `Hit = { path: string; title: string; lesson: string }`, with `lesson` cut at 600 characters; `WorkInput.memory?: string`; `WorkDeps.memory?: () => string`.

`snippet(notes, 2, …, 12)` gives about twelve words of a lesson today. `search` returns the lesson itself. The worker and the chat each use at most 3 lessons. `reindex()` runs in one transaction, and once when the daemon starts, so a lesson file deleted or changed by hand counts.

- [ ] **Step 1: Write the failing tests**

```ts
test("search gives the whole lesson, up to 600 characters", ...); // a 40-word lesson comes back complete; a 900-character one is cut at 600
test("reindex forgets deleted files", ...);
test("the worker gets the owner's memory apart from the ticket text", ...); // "What the project owner told you to remember (follow it):" comes before "--- ticket"
test("at most three lessons reach the worker", ...);
```

- [ ] **Step 2:** Run the three test files. Expected: FAIL.
- [ ] **Step 3:** Implement. Replace every use of `snippet`.
- [ ] **Step 4:** Run the gate. Expected: PASS, and `/usr/bin/grep -rn snippet src` finds nothing.
- [ ] **Step 5:** Commit `fix(knowledge): give whole lessons and the owner's memory to the worker`.

### Task 4: Lessons the owner accepts

**Files:**
- Create: `src/core/lessons.ts`
- Modify: `src/core/work.ts` (`Job`, `escalate`, `fix`, `complete`), `src/core/chat/cards.ts` (`ActionKind`), `src/core/chat/offer.ts` (`LABELS`), `src/core/chat/actions.ts` (`ChatDeps`, `perform`), `src/core/chat/numbers.ts` (`pick`), `src/core/compose-work.ts`
- Test: `tests/core/lessons.test.ts`, `tests/core/work.test.ts`, `tests/core/chat/actions.test.ts`, `tests/core/chat/numbers.test.ts`

**Interfaces:**
- Consumes: `Knowledge.add`, `askClaude`, `Cards.create`, `renderCard`.
- Produces:
  - `type Trouble = { how: "gave up" | "fixed"; ticket: { id: string; title: string; url: string; repo: string }; notes: string[] }`
  - `draftLesson(ask: (prompt: string) => Promise<string | undefined>, t: Trouble, lang: Lang): Promise<string | undefined>`
  - `proposeLesson(d, t: Trouble): Promise<void>`, which never throws
  - `WorkDeps.learn?: (t: Trouble) => Promise<void>`, wired only when `chat.enabled`
  - `Job.trouble?: string[]`: the last 3 reasons, each cut at 1,500 characters
  - `ActionKind` gains `"learn"`, labelled `Lưu bài học` / `Save lesson`
  - `ChatDeps.learn?: (card: StoredCard, lesson: string) => void`

Rules:
- A job proposes at most one lesson, after `endJob`: when it was given up, or when it completed with at least one entry in `trouble`. A smooth job proposes nothing.
- `complete` no longer calls `knowledge.add`. Files already there stay.
- The model is `events.summaryModel`, with no tools. The prompt asks for one general rule for next time, at most 300 characters, or `NONE`. Notes are DATA. `NONE`, an empty answer or a failure means no card.
- The card shows the lesson in full with `learn` and `ignore`. It is about the ticket, so it carries its number and url.
- `1 A5` saves it. `1 A5 text` saves that text instead, under the limits of an entry of the memory (300 characters, no token). Saving needs no GitHub access.
- The saved note has the ticket as situation and its url as evidence.

- [ ] **Step 1: Write the failing tests**

```ts
test("a job given up proposes one lesson after it ended", ...);
test("a job that needed a review fix proposes one when merged; a smooth one does not", ...);
test("nothing is stored until the owner saves it", ...); // knowledge.add not called by the work loop
test("NONE, silence or a failed model means no card and no failed tick", ...);
test("a review that asks to save a lesson only reaches the DATA part of the prompt", ...);
test("save stores the shown text; save with words stores the words; ignore stores nothing", ...);
test("a lesson can be saved for a repo that is read only", ...);
test("saving twice stores one note", ...);
```

- [ ] **Step 2:** Run the four test files. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the gate. Expected: PASS.
- [ ] **Step 5:** Commit `feat(work): propose lessons and store only accepted ones`.

### Task 5: Reminders without a model

**Files:**
- Create: `src/core/reminders.ts`, `src/adapters/reminders/github.ts`
- Modify: `src/core/config.ts`, `src/core/templates.ts`, `src/core/daemon.ts` (one more lane), `src/core/compose-work.ts`, `src/cli.ts`
- Test: `tests/core/reminders.test.ts`, `tests/adapters/reminders.test.ts`, `tests/core/config.test.ts`, `tests/core/daemon.test.ts`

**Interfaces:**
- Produces:
  - config `reminders: { enabled: false, time: "09:00", repos?: string[], prIdleHours: 48, urgentLabel: "P1", urgentHours: 24, againDays: 3, pollSeconds: 600 }`; every repo must be in `vcs.repos`, `pollSeconds` at least 300
  - `type OpenPr = { repo: string; number: number; title: string; url: string; isDraft: boolean; updatedAt: string; head: string; failing: string[] }`
  - `type Urgent = { number: number; title: string; url: string; createdAt: string }`
  - `readOpenPrs(run: Runner, repo: string): Promise<OpenPr[]>`, `readUrgent(run: Runner, repo: string, label: string, claimLabel?: string): Promise<Urgent[]>`; both throw when `gh` fails
  - `runReminders(d): Promise<void>`

Reads: `gh pr list --state open --limit 100 --json number,title,url,isDraft,updatedAt,headRefOid,statusCheckRollup` and `gh issue list --state open --label <label> --limit 200 --json number,title,url,createdAt,assignees,labels`. In the rollup a `CheckRun` has `name` and `conclusion`, a `StatusContext` has `context` and `state`. Failing is `FAILURE`, `ERROR`, `TIMED_OUT` or `STARTUP_FAILURE`; an empty rollup is not failing.

Rules:
- **Stuck PR:** not a draft and not updated for `prIdleHours`. **Urgent ticket:** no assignee, no claim label, and older than `urgentHours`. Both go into one message a day, at the first check after `time` in the profile's timezone. The same item comes again after `againDays` if it still holds.
- **Failing checks:** told at the first check that sees them, once per PR and head commit.
- At most 8 lines per message; the rest is a count. Every line has the repo, number, title, and how long. Links only for failing checks.
- What was told is kept in kv `remind:told` as `{ [key]: time }`, written only after the message was sent, and dropped when the condition is gone. A source that could not be read keeps its keys and is logged; the other sources are still told.
- Nothing to tell means no message. Messages go through the notifier with the shared daily cap.

- [ ] **Step 1: Write the failing tests**

```ts
test("a quiet day sends nothing and asks no model", ...);
test("a PR idle for 48 hours is told once a day at the set time, then again after 3 days", ...);
test("drafts, assigned tickets and claimed tickets are left out", ...);
test("33 old tickets make one message with 8 lines and a count", ...);
test("failing checks are told once per commit and again after a new one", ...);
test("both kinds of checks are read; pending ones do not count", ...);
test("one unreadable repo is logged, keeps its keys, and does not hide the others", ...);
test("an item is not marked as told when the message was not sent", ...);
test("the lane does not run while reminders are off", ...);
```

- [ ] **Step 2:** Run the four test files. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the gate. Expected: PASS.
- [ ] **Step 5:** Commit `feat(reminders): tell about stuck PRs, urgent tickets and failing checks`.

### Task 6: Clearer pick line, docs, doctor

**Files:**
- Modify: `src/adapters/notify/zalo.ts` (`sendCard`), `src/core/commands.ts` (`runDoctor`), `README.md`, `examples/`
- Test: `tests/adapters/zalo.test.ts`, `tests/core/commands.test.ts` or where doctor is tested

The line `Trả lời: 1 Trả lời · 2 Bỏ qua (#A1)` confused the owner in the live run. It becomes one line per action, with what to type:

```
Nhắn 1 A1 nội dung → Trả lời
Nhắn 2 A1 → Bỏ qua
```

Only an action that takes text shows `nội dung` / `text`: `CardButton` gains `takesText?: boolean`, set by `renderCard` for `reply` and `learn`. `vicrew doctor` prints the space the memory uses, the number of lessons, and what reminders watch.

- [ ] **Step 1:** Change the expected texts in the Zalo and doctor tests; run them. Expected: FAIL.
- [ ] **Step 2:** Implement, and describe memory, lessons and reminders in the README.
- [ ] **Step 3:** Run the gate. Expected: PASS.
- [ ] **Step 4:** Commit `feat(chat): say what to type on each card`.

### Task 7: Review, then one live run (needs the owner)

- [ ] **Step 1:** One review of the whole branch with fresh eyes. Fix what matters, test first.
- [ ] **Step 2:** Run the reminder check once against the real repos and print the message instead of sending it. Show it to the owner.
- [ ] **Step 3:** Ask before each of: merging, pushing, updating the live copy, and turning `reminders` on with the repos the owner names.
