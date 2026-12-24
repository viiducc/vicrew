import { expect, test } from "bun:test";
import { keepEvent } from "../../../src/core/events/filter";
import type { InboxEvent } from "../../../src/core/events/types";

const o = {
  self: "crew",
  markers: ["<!-- vicrew"],
  reviewMarker: "<!-- rb -->",
  trusted: ["review-bot"],
  ignoreAuthors: ["noisy"],
};
const ev = (over: Partial<InboxEvent>): InboxEvent => ({
  key: "k",
  kind: "ticket_comment",
  repo: "o/web",
  number: 1,
  title: "t",
  url: "u",
  author: "lan",
  authorIsBot: false,
  body: "hello",
  createdAt: "2026-01-01T00:00:00Z",
  ...over,
});
const review = (over: Partial<InboxEvent>) => ev({ kind: "review_submitted", body: "", ...over });

const CASES: [string, InboxEvent, boolean][] = [
  ["a person", ev({}), true],
  ["vicrew's own comment", ev({ author: "crew" }), false],
  ["vicrew's own comment, other case", ev({ author: "Crew" }), false],
  ["a ticket opened from vicrew's account", ev({ kind: "ticket_opened", author: "crew" }), true],
  ["a comment with a vicrew marker", ev({ body: "ok\n<!-- vicrew-reply -->" }), false],
  ["another bot", ev({ author: "ci[bot]", authorIsBot: true }), false],
  ["a ticket by another bot", ev({ kind: "ticket_opened", author: "ci[bot]", authorIsBot: true }), false],
  ["another bot with the review marker", ev({ authorIsBot: true, body: "<!-- rb -->\nBLOCK" }), true],
  ["a trusted bot", ev({ author: "review-bot[bot]", authorIsBot: true }), true],
  ["an ignored author", ev({ author: "Noisy" }), false],
  ["a ticket by an ignored author", ev({ kind: "ticket_opened", author: "Noisy" }), false],
  ["an empty 'commented' review", review({ reviewState: "commented" }), false],
  ["an empty approval", review({ reviewState: "approved" }), true],
  ["a comment of spaces", ev({ body: "  \n" }), false],
  ["a ticket without a body", ev({ kind: "ticket_opened", body: "" }), true],
];
for (const [name, e, kept] of CASES)
  test(`filter: ${name} is ${kept ? "kept" : "dropped"}`, () => {
    expect(keepEvent(e, o)).toBe(kept);
  });
