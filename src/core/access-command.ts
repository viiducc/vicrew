import {
  chmodSync,
  existsSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { type AccessLevel, type AccessTable, renderAccess, repoKey, resolveAccess } from "./access";
import { ProfileSchema } from "./config";

const USAGE = "usage: vicrew access [set <owner/repo> <read|comment|write>] [--profile <name>]";
const LEVELS: string[] = ["read", "comment", "write"];

export const DERIVED_NOTE =
  "These levels are derived from your work and reviewer settings. Pin them with `vicrew access set <owner/repo> <level>`.";

const oneLine = (s: string) => s.split("\n").join(" | ");

/** `vicrew access`: show the repo levels, or `set` one. `args` are the words after `access`, without flags. */
export function runAccess(args: string[], o: { configPath: string; print: (s: string) => void }): number {
  const [sub, repo, level, ...extra] = args;
  if (
    sub !== undefined &&
    (sub !== "set" || !repo || !level || extra.length > 0 || !LEVELS.includes(level))
  ) {
    o.print(USAGE);
    return 1;
  }
  if (!existsSync(o.configPath)) {
    o.print(`No profile at ${o.configPath}. Run \`vicrew setup\` first.`);
    return 1;
  }
  let raw: Record<string, unknown>;
  let table: AccessTable;
  let hasAccess: boolean;
  try {
    raw = JSON.parse(readFileSync(o.configPath, "utf8"));
    const parsed = ProfileSchema.safeParse(raw);
    if (!parsed.success)
      throw new Error(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    table = resolveAccess(parsed.data);
    hasAccess = parsed.data.access !== undefined;
  } catch (e) {
    o.print(
      `vicrew: config error in ${o.configPath}: ${oneLine(e instanceof Error ? e.message : String(e))}`,
    );
    return 78;
  }
  if (sub === undefined) {
    o.print(renderAccess(table));
    if (!hasAccess) o.print(DERIVED_NOTE);
    return 0;
  }
  const name = Object.keys(table).find((k) => repoKey(k) === repoKey(repo as string));
  if (!name) {
    o.print(`${repo} is not in this profile (the tracker or vcs.repos); check the spelling.`);
    return 1;
  }
  const next: AccessTable = { ...table, [name]: level as AccessLevel };
  const candidate = { ...raw, access: next };
  const check = ProfileSchema.safeParse(candidate);
  if (!check.success) {
    o.print(
      `Cannot set ${name} to "${level}": ${check.error.issues.map((i) => i.message).join("; ")}. Nothing was changed.`,
    );
    return 1;
  }
  const tmp = join(dirname(o.configPath), `.vicrew.config.${process.pid}.tmp`);
  try {
    writeFileSync(tmp, `${JSON.stringify(candidate, null, 2)}\n`);
    chmodSync(tmp, statSync(o.configPath).mode & 0o777);
    renameSync(tmp, o.configPath);
  } catch (e) {
    if (existsSync(tmp)) unlinkSync(tmp);
    o.print(`Could not write ${o.configPath}: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  o.print(renderAccess(next));
  o.print("Saved. Restart the background service for the change to take effect.");
  return 0;
}
