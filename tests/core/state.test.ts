import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../../src/core/state";

test("kv roundtrip + overwrite", () => {
  const s = new Store(":memory:");
  expect(s.getKv("a")).toBeUndefined();
  s.setKv("a", "1");
  s.setKv("a", "2");
  expect(s.getKv("a")).toBe("2");
});

test("eventsBetween is inclusive-from, exclusive-to and ordered by ts", () => {
  const s = new Store(":memory:");
  s.addEvent({ ts: 30, kind: "c" });
  s.addEvent({ ts: 10, kind: "a" });
  s.addEvent({ ts: 20, kind: "b", ref: "r", detail: "d" });
  s.addEvent({ ts: 40, kind: "d" });
  expect(s.eventsBetween(10, 40).map((e) => e.kind)).toEqual(["a", "b", "c"]);
});

test("persists across reopen", () => {
  const p = join(mkdtempSync(join(tmpdir(), "vicrew-")), "s.db");
  const a = new Store(p);
  a.setKv("k", "v");
  a.addEvent({ ts: 1, kind: "x" });
  a.close();
  const b = new Store(p);
  expect(b.getKv("k")).toBe("v");
  expect(b.eventsBetween(0, 5)).toHaveLength(1);
});
