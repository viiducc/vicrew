import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Inbox } from "../../../src/core/events/inbox";
import type { InboxEvent } from "../../../src/core/events/types";
import { Store } from "../../../src/core/state";

const ev = (key: string, createdAt = "2026-01-01T00:00:00Z"): InboxEvent => ({
  key,
  kind: "pr_comment",
  repo: "o/web",
  number: 1,
  title: "t",
  url: "u",
  author: "lan",
  authorIsBot: false,
  body: `secret body ${key}`,
  createdAt,
});

test("inbox: each key is stored once, pending is oldest first and survives a restart", () => {
  const path = join(mkdtempSync(join(tmpdir(), "vicrew-in-")), "state.db");
  const a = new Store(path);
  const inbox = new Inbox(a);
  expect(inbox.add(ev("c:2", "2026-01-01T00:02:00Z"), 10)).toBe(true);
  expect(inbox.add(ev("c:1", "2026-01-01T00:01:00Z"), 10)).toBe(true);
  expect(inbox.add(ev("c:0"), 20)).toBe(true);
  expect(inbox.add(ev("c:1"), 30)).toBe(false);
  a.close();

  const b = new Store(path);
  const again = new Inbox(b);
  expect(again.pending().map((e) => e.key)).toEqual(["c:1", "c:2", "c:0"]);
  expect(again.pending()[0]).toEqual({ ...ev("c:1", "2026-01-01T00:01:00Z"), seenAt: 10 });
  again.markSent(["c:1", "c:2"], 40);
  expect(again.pending().map((e) => e.key)).toEqual(["c:0"]);
  expect(again.add(ev("c:1"), 50)).toBe(false);
  expect(JSON.stringify(b.db.query("SELECT * FROM inbox WHERE key = 'c:1'").all())).not.toContain("secret");
  b.close();
});
