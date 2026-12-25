import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Knowledge } from "../../src/core/knowledge";

const mk = () => new Knowledge(mkdtempSync(join(tmpdir(), "vicrew-k-")));

test("add writes a markdown note: frontmatter plus Situation, Lesson, Evidence", () => {
  const k = mk();
  const p = k.add({
    title: "Stock totals ignore paginated pages",
    situation: "Totals looked wrong on page 2.",
    lesson: "Sum on the server, not per page.",
    evidence: "ticket #51",
    tags: ["inventory", "bug"],
    date: "2026-12-13",
  });
  const md = readFileSync(p, "utf8");
  expect(md.startsWith("---\n")).toBe(true);
  expect(md).toContain("title: Stock totals ignore paginated pages");
  expect(md).toContain("tags: [inventory, bug]");
  for (const h of ["## Situation", "## Lesson", "## Evidence"]) expect(md).toContain(h);
  expect(p.endsWith(".md")).toBe(true);
});

test("search finds notes by words in any section, ranked, and nothing for unrelated words", () => {
  const k = mk();
  k.add({
    title: "Paginated totals",
    situation: "stock-in list",
    lesson: "aggregate on the server",
    evidence: "#51",
    tags: [],
  });
  k.add({
    title: "Login redirect",
    situation: "session expired",
    lesson: "keep the session on network errors",
    evidence: "#17",
    tags: [],
  });
  const hits = k.search("server aggregate");
  expect(hits[0]?.title).toBe("Paginated totals");
  expect(k.search("session")[0]?.title).toBe("Login redirect");
  expect(k.search("kubernetes")).toEqual([]);
});

test("search tolerates punctuation and quotes in the query", () => {
  const k = mk();
  k.add({ title: "Quote's test", situation: "s", lesson: "l", evidence: "e", tags: [] });
  expect(() => k.search(`it's "weird" AND (query) *`)).not.toThrow();
});

test("same title twice does not overwrite: files get distinct names", () => {
  const k = mk();
  const a = k.add({ title: "Same", situation: "1", lesson: "1", evidence: "1", tags: [] });
  const b = k.add({ title: "Same", situation: "2", lesson: "2", evidence: "2", tags: [] });
  expect(a).not.toBe(b);
});

test("reindex rebuilds the index from the markdown files (the files are the source of truth)", () => {
  const dir = mkdtempSync(join(tmpdir(), "vicrew-k-"));
  new Knowledge(dir).add({
    title: "Durable",
    situation: "s",
    lesson: "survives restarts",
    evidence: "e",
    tags: ["t"],
  });
  const again = new Knowledge(dir);
  again.reindex();
  expect(again.search("survives")[0]?.title).toBe("Durable");
  expect(readdirSync(dir).filter((f) => f.endsWith(".md"))).toHaveLength(1);
});

test("search gives the whole lesson, up to 600 characters", () => {
  const k = mk();
  const lesson = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
  const note = { situation: "s", evidence: "e", tags: [] };
  k.add({ ...note, title: "Whole", lesson });
  k.add({ ...note, title: "Endless", lesson: "z".repeat(900) });
  expect(k.search("word39")[0]?.lesson).toBe(lesson);
  expect(k.search("endless")[0]?.lesson).toHaveLength(600);
});

test("reindex forgets deleted files, for every open knowledge base", () => {
  const dir = mkdtempSync(join(tmpdir(), "vicrew-k-"));
  const k = new Knowledge(dir);
  const other = new Knowledge(dir);
  const p = k.add({ title: "Gone", situation: "s", lesson: "l", evidence: "e", tags: [] });
  k.add({ title: "Stays", situation: "s", lesson: "l", evidence: "e", tags: [] });
  rmSync(p);
  k.reindex();
  expect(other.search("gone")).toEqual([]);
  expect(other.search("stays")).toHaveLength(1);
});

test("reindex reads files with Windows line ends and passes over what is no file", () => {
  const dir = mkdtempSync(join(tmpdir(), "vicrew-k-"));
  mkdirSync(join(dir, "folder.md"));
  writeFileSync(
    join(dir, "a.md"),
    "---\r\ntitle: Totals\r\ntags: [x]\r\naccepted: true\r\n---\r\n\r\n## Situation\r\ns\r\n\r\n## Lesson\r\nsum on the server\r\n\r\n## Evidence\r\ne\r\n",
  );
  const k = new Knowledge(dir);
  k.reindex();
  expect(k.search("totals")).toMatchObject([{ title: "Totals", lesson: "sum on the server" }]);
});

test("only lessons the owner accepted are used, not the summaries earlier versions stored without asking", () => {
  const dir = mkdtempSync(join(tmpdir(), "vicrew-k-"));
  const note = (title: string, front: string, lesson: string) =>
    `---\ntitle: ${title}\n${front}tags: []\n---\n\n## Situation\ns\n\n## Lesson\n${lesson}\n\n## Evidence\ne\n`;
  writeFileSync(join(dir, "old.md"), note("Old", "", "totals\naccepted: true"));
  writeFileSync(join(dir, "mine.md"), note("Mine", "accepted: true\n", "totals"));
  // the index an earlier version left behind
  const db = new Database(join(dir, ".index.sqlite"));
  db.run("CREATE VIRTUAL TABLE notes USING fts5(title, situation, lesson, evidence, tags, path UNINDEXED)");
  db.run("INSERT INTO notes VALUES ('Old', 's', 'totals', 'e', '', 'old.md')");
  db.close();
  const k = new Knowledge(dir);
  expect(k.search("totals")).toEqual([]);
  k.reindex();
  expect(k.search("totals").map((h) => h.title)).toEqual(["Mine"]);
});
