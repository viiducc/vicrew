import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Note = {
  title: string;
  situation: string;
  lesson: string;
  evidence: string;
  tags: string[];
  date?: string;
};
/** `lesson` is cut at `MAX_LESSON`. */
export type Hit = { path: string; title: string; lesson: string };

const MAX_LESSON = 600;
/** How many lessons go into one prompt. */
export const LESSONS_USED = 3;

const slug = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50) || "note";

function section(md: string, name: string): string {
  const m = new RegExp(`## ${name}\\n([\\s\\S]*?)(?=\\n## |$)`).exec(md);
  return (m?.[1] ?? "").trim();
}

/** Whether the owner agreed to a lesson file, which its front matter tells. */
export function isAccepted(raw: string): boolean {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(raw.replace(/\r\n/g, "\n"))?.[1] ?? "";
  return /^accepted: true$/m.test(front);
}

/**
 * Lessons the owner accepted. Markdown files are the source of truth; the SQLite FTS5 index is a rebuildable
 * cache. Files without `accepted: true` are passed over: earlier versions stored them without asking.
 */
export class Knowledge {
  private db: Database;

  constructor(private dir: string) {
    mkdirSync(dir, { recursive: true });
    this.db = new Database(join(dir, ".index.sqlite"));
    this.db.run("PRAGMA busy_timeout = 5000"); // the chat and the work loop both open it
    this.db.run(
      "CREATE VIRTUAL TABLE IF NOT EXISTS lessons USING fts5(title, situation, lesson, evidence, tags, path UNINDEXED)",
    );
  }

  /** Stores a lesson, which the owner must have accepted. */
  add(n: Note): string {
    const date = n.date ?? new Date().toISOString().slice(0, 10);
    let path = join(this.dir, `${date}-${slug(n.title)}.md`);
    for (let i = 2; existsSync(path); i++) path = join(this.dir, `${date}-${slug(n.title)}-${i}.md`);
    const md = `---\ntitle: ${n.title}\ndate: ${date}\ntags: [${n.tags.join(", ")}]\naccepted: true\n---\n\n## Situation\n${n.situation}\n\n## Lesson\n${n.lesson}\n\n## Evidence\n${n.evidence}\n`;
    writeFileSync(path, md);
    this.index(path, md);
    return path;
  }

  private index(path: string, raw: string): void {
    const md = raw.replace(/\r\n/g, "\n");
    if (!isAccepted(md)) return;
    const title = /^title: (.*)$/m.exec(md)?.[1] ?? path;
    const tags = /^tags: \[(.*)\]$/m.exec(md)?.[1] ?? "";
    this.db
      .query("INSERT INTO lessons (title, situation, lesson, evidence, tags, path) VALUES (?, ?, ?, ?, ?, ?)")
      .run(title, section(md, "Situation"), section(md, "Lesson"), section(md, "Evidence"), tags, path);
  }

  /** Makes the index match the files, which the owner may have changed or deleted. */
  reindex(): void {
    this.db.transaction(() => {
      this.db.run("DELETE FROM lessons");
      for (const f of readdirSync(this.dir, { withFileTypes: true })) {
        if (!f.isFile() || !f.name.endsWith(".md")) continue;
        const p = join(this.dir, f.name);
        this.index(p, readFileSync(p, "utf8"));
      }
    })();
  }

  search(query: string, limit = 5): Hit[] {
    const terms = query.match(/[\p{L}\p{N}]+/gu) ?? [];
    if (terms.length === 0) return [];
    const q = terms.map((t) => `"${t}"`).join(" OR ");
    const rows = this.db
      .query("SELECT title, path, lesson FROM lessons WHERE lessons MATCH ? ORDER BY bm25(lessons) LIMIT ?")
      .all(q, limit) as Hit[];
    return rows.map((r) => ({ ...r, lesson: r.lesson.slice(0, MAX_LESSON) }));
  }
}
