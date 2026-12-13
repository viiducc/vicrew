import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

test("core has no project-specific strings", () => {
  const offenders = walk("src").filter((f) => /shop|ref|acme/i.test(readFileSync(f, "utf8")));
  expect(offenders).toEqual([]);
});
