import { join } from "node:path";
import { ClaudeReviewer, type ReviewDeps } from "../adapters/review/reviewer";
import { formatScan, runScan } from "../adapters/scan/run";
import { askClaude, ClaudeSummarizer } from "../adapters/summary/claude";
import { GithubPrSource } from "../adapters/vcs/prs";
import type { Visual } from "../adapters/visual/types";
import { ClaudeWorker } from "../adapters/worker/claude";
import { bunRunner, type Runner } from "../util/exec";
import type { ChatDeps } from "./chat/actions";
import { withAnswers } from "./chat/answer";
import { Cards } from "./chat/cards";
import { withNumbers } from "./chat/numbers";
import { withMemory } from "./chat/remember";
import type { Composed } from "./compose";
import { type Profile, verdictMarker } from "./config";
import type { EventsDeps } from "./events/tick";
import { cleanLine, shortRepo } from "./format";
import { generateReport } from "./generate";
import { Knowledge } from "./knowledge";
import { proposeLesson } from "./lessons";
import { Memory } from "./memory";
import { plain } from "./style";
import { collectSignals } from "./watch";
import type { WorkDeps } from "./work";

/** Wires the real adapters for the work loop. Only built when `work.enabled` is true. */
export function composeWork(
  profile: Profile,
  c: Composed,
  dir: string,
  visual: Visual,
  log: (m: string) => void,
  runner: Runner = bunRunner,
): WorkDeps {
  const sec = profile.security;
  const scanOn = (sec.mode === "local" || sec.mode === "both") && sec.tools.length > 0;
  // the work loop reads verdicts with the same marker the built-in reviewer writes, unless the profile sets one
  const marker = verdictMarker(profile);
  const effective = marker
    ? { ...profile, work: { ...profile.work, review: { ...profile.work.review, marker } } }
    : profile;
  return {
    profile: effective,
    store: c.store,
    runner,
    notifier: c.notifier,
    visual,
    worker: new ClaudeWorker(runner),
    tracker: c.tracker,
    prs: new GithubPrSource(runner),
    evidenceRoot: join(dir, "evidence"),
    scan: async (target) => {
      if (!scanOn) return { status: "off", text: "" };
      const s = await runScan({ runner, dir: target, tools: sec.tools, failOn: sec.failOn });
      return { status: s.ok ? "pass" : s.incomplete ? "incomplete" : "fail", text: formatScan(s) };
    },
    signals: () => collectSignals(runner, { trackerRepo: profile.tracker.repo, repos: profile.vcs.repos }),
    knowledge: new Knowledge(join(dir, "knowledge")),
    memory: () => new Memory(dir).text(),
    // without the chat nobody could accept one
    ...(profile.chat.enabled
      ? {
          learn: (t) =>
            proposeLesson(
              {
                ask: (prompt) => askClaude(runner, { prompt, model: profile.events.summaryModel }),
                cards: new Cards(c.store, Date.now),
                channels: c.channels,
                lang: profile.language,
                trackerRepo: profile.tracker.repo,
                log,
              },
              t,
            ),
        }
      : {}),
    now: Date.now,
    log,
  };
}

export function composeReview(
  profile: Profile,
  c: Composed,
  visual: Visual,
  log: (m: string) => void,
  runner: Runner = bunRunner,
): ReviewDeps {
  return {
    profile,
    store: c.store,
    runner,
    reviewer: new ClaudeReviewer(runner),
    notifier: c.notifier,
    visual,
    now: Date.now,
    log,
  };
}

export function composeEvents(
  profile: Profile,
  c: Composed,
  log: (m: string) => void,
  runner: Runner = bunRunner,
): EventsDeps {
  return {
    profile,
    store: c.store,
    runner,
    channels: c.channels,
    cards: new Cards(c.store, Date.now),
    summarizer: new ClaudeSummarizer(runner, { model: profile.events.summaryModel }),
    now: Date.now,
    log,
  };
}

export function composeChat(
  profile: Profile,
  c: Composed,
  dir: string,
  readProfile: () => Profile,
  log: (m: string) => void,
  runner: Runner = bunRunner,
): ChatDeps {
  const knowledge = new Knowledge(join(dir, "knowledge"));
  const memory = new Memory(dir);
  const answering = withAnswers({
    ask: (prompt) => askClaude(runner, { prompt, model: profile.chat.model }),
    notes: (q) => knowledge.search(q),
    memory: () => memory.text(),
    learn: (card, lesson) =>
      void knowledge.add({
        title: cleanLine(card.events[0]?.title ?? "", 120) || `#${card.number}`,
        situation: `Ticket #${card.number} (${card.repo})`,
        lesson,
        evidence: card.url,
        tags: [shortRepo(card.repo)],
      }),
    ticket: (n) => c.tracker.get(n),
    overview: async () => plain(await generateReport({ profile, ...c }, Date.now())),
    profile: readProfile,
    lang: profile.language,
    store: c.store,
    cards: new Cards(c.store, Date.now),
    channels: c.channels,
    runner,
    now: Date.now,
    log,
  });
  return withMemory(withNumbers(answering), memory);
}
