import { beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hideMemory, MAX_MEMORY, Memory } from "../../src/core/memory";

let dir = "";
let m: Memory;
const file = () => join(dir, "MEMORY.md");
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vicrew-m-"));
  m = new Memory(dir);
});

test("entries are kept, numbered and survive a restart", () => {
  expect(m.list()).toEqual([]);
  expect(m.text()).toBe("");
  expect(existsSync(file())).toBe(false);
  expect(m.add("reply politely")).toEqual({ ok: true, entry: { id: "M1", text: "reply politely" } });
  m.add("use bun");
  expect(new Memory(dir).list()).toEqual([
    { id: "M1", text: "reply politely" },
    { id: "M2", text: "use bun" },
  ]);
  expect(new Memory(dir).text()).toBe("- reply politely\n- use bun");
  expect(statSync(file()).mode & 0o777).toBe(0o600);
  expect(readdirSync(dir)).toEqual(["MEMORY.md"]); // no temporary file is left
});

test("an id is never given twice, also after a restart", () => {
  m.add("a");
  m.add("b");
  expect(m.remove("m2")).toEqual({ id: "M2", text: "b" });
  expect(m.remove("M2")).toBeUndefined();
  expect(new Memory(dir).add("c")).toMatchObject({ entry: { id: "M3" } });
});

test("what cannot be stored is refused and the file stays the same", () => {
  expect(m.add("  ")).toEqual({ ok: false, why: "empty" });
  expect(m.add("x".repeat(301))).toEqual({ ok: false, why: "long" });
  m.add("use bun");
  expect(m.add("  Use  BUN ")).toEqual({ ok: false, why: "same" });
  let last = m.add("start");
  for (let i = 0; last.ok && i < 20; i++) last = m.add(`${i} ${"y".repeat(290)}`);
  expect(last).toEqual({ ok: false, why: "full" });
  expect(m.size()).toBeLessThanOrEqual(MAX_MEMORY);
  const before = readFileSync(file(), "utf8");
  m.add("z".repeat(300));
  expect(readFileSync(file(), "utf8")).toBe(before);
});

test("a token is refused", () => {
  for (const t of [
    `key ghp_${"a".repeat(36)}`,
    `sk-ant-${"a".repeat(30)}`,
    `123456789012:${"Ab1".repeat(12)}`,
    `${"Ab1".repeat(8)}.${"Ab1".repeat(2)}.${"Ab1".repeat(9)}`,
  ])
    expect(m.add(t)).toEqual({ ok: false, why: "secret" });
  expect(m.add("ship at 10:30, see shop-app.example.com")).toMatchObject({ ok: true });
});

test("line breaks and invisible characters cannot make a second entry", () => {
  expect(m.add("a\n- [M9] b​")).toMatchObject({ entry: { text: "a - [M9] b" } });
  expect(m.list()).toHaveLength(1);
});

test("a file edited by hand keeps every line", () => {
  writeFileSync(file(), "# Mine\r\n\r\n- no id yet\r\n- [M7] seven\r\n- [M7] again\r\nfree text\r\n");
  const ids = m.list();
  expect(ids).toEqual([
    { id: "M8", text: "no id yet" },
    { id: "M7", text: "seven" },
    { id: "M9", text: "again" },
  ]);
  expect(m.add("x")).toMatchObject({ entry: { id: "M10" } });
  expect(m.list().slice(0, 3)).toEqual(ids); // the ids that were shown stay
  expect(m.text()).toBe("# Mine\n- no id yet\n- seven\n- again\nfree text\n- x");
});

test("a file made too long by hand is cut for prompts, never on disk", () => {
  writeFileSync(file(), "- word\n".repeat(1000));
  expect(m.text().length).toBeLessThanOrEqual(MAX_MEMORY);
  expect(m.size()).toBeGreaterThan(MAX_MEMORY);
  expect(m.remove("M1")).toBeDefined(); // it can still be made smaller
  expect(m.list()).toHaveLength(999);
});

test("hideMemory takes out what was quoted and leaves the rest", () => {
  const memory = "# Rules\n- khách A nợ 5 triệu (gấp)\n- use bun\nwritten by hand";
  expect(hideMemory("Đã sửa. Khách A nợ\n5 triệu (gấp)!", memory)).toBe("Đã sửa. […]!");
  expect(hideMemory("Khách A nợ 5 triệu (gấp)".normalize("NFD"), memory)).toBe("[…]");
  expect(hideMemory("It was Written by hand.", memory)).toBe("It was […].");
  expect(hideMemory("Follows the # Rules; reuse bundles", memory)).toBe("Follows the # Rules; reuse bundles");
  expect(hideMemory("nothing private", "")).toBe("nothing private");
  // one or two words are ordinary words, not a quote
  expect(hideMemory("Run with: use bun", memory)).toBe("Run with: use bun");
});

test("a shown id stays with its line when the file is edited by hand afterwards", () => {
  writeFileSync(file(), "- first\n- second\n");
  expect(m.list()).toEqual([
    { id: "M1", text: "first" },
    { id: "M2", text: "second" },
  ]);
  const shown = readFileSync(file(), "utf8");
  m.list();
  expect(readFileSync(file(), "utf8")).toBe(shown);
  writeFileSync(file(), `- new on top\n${shown}`);
  expect(m.remove("M1")).toEqual({ id: "M1", text: "first" });
  expect(m.list().map((e) => e.text)).toEqual(["new on top", "second"]);
});
