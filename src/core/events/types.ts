export type EventKind =
  "ticket_opened" | "ticket_comment" | "pr_comment" | "review_comment" | "review_submitted";

/** One thing that happened on GitHub, whatever source reported it. `title` and `body` are untrusted text. */
export type InboxEvent = {
  key: string;
  kind: EventKind;
  repo: string;
  number: number;
  title: string;
  url: string;
  author: string;
  authorIsBot: boolean;
  body: string;
  createdAt: string;
  reviewState?: "approved" | "changes_requested" | "commented";
};
