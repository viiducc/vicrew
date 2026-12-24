import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { Runner } from "../util/exec";
import { AccessDenied } from "./access";
import type { Profile } from "./config";
import { tokenize } from "./guard";

export type Diff = { key: string; reference: unknown; actual: unknown };
export type Check = { name: string; ok: boolean; detail: string };
export type VerifyResult = {
  status: "pass" | "fail" | "off";
  text: string;
  checks: Check[];
  comparison?: { ok: boolean; diffs: Diff[] };
  evidence: string[];
};

function flatten(v: unknown, prefix = "", out: Record<string, unknown> = {}): Record<string, unknown> {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    for (const [k, x] of Object.entries(v as Record<string, unknown>))
      flatten(x, prefix ? `${prefix}.${k}` : k, out);
  } else out[prefix] = v;
  return out;
}

const same = (a: unknown, b: unknown, o: { tolerance: number; relativeTolerance: number }): boolean => {
  if (typeof a === "number" && typeof b === "number") {
    const d = Math.abs(a - b);
    return d <= o.tolerance || d <= Math.abs(a) * o.relativeTolerance;
  }
  if (typeof a === "string" && typeof b === "string") return a.trim() === b.trim();
  return JSON.stringify(a) === JSON.stringify(b);
};

/** Every key the reference product shows must match in ours. Extra keys on our side are ignored. */
export function compareObservations(
  reference: unknown,
  actual: unknown,
  o: { tolerance: number; relativeTolerance: number },
): { ok: boolean; diffs: Diff[] } {
  const r = flatten(reference);
  const a = flatten(actual);
  const diffs: Diff[] = [];
  for (const [key, ref] of Object.entries(r))
    if (!(key in a) || !same(ref, a[key], o)) diffs.push({ key, reference: ref, actual: a[key] });
  return { ok: diffs.length === 0, diffs };
}

function parseObservation(stdout: string): unknown {
  const t = stdout.trim();
  try {
    return JSON.parse(t);
  } catch {
    const last = t.split("\n").filter(Boolean).pop() ?? "";
    return JSON.parse(last);
  }
}

function listFiles(root: string, dir = root, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) listFiles(root, p, out);
    else out.push(relative(root, p));
    if (out.length >= 50) break;
  }
  return out;
}

const tail = (s: string) => s.trim().slice(-300);

/** The QA stage: run the profile's verification commands in the worktree, compare with the reference product, keep evidence. */
export async function runVerify(o: {
  run: Runner;
  cwd: string;
  cfg: Profile["verify"];
  evidenceTo?: string;
}): Promise<VerifyResult> {
  const { cfg } = o;
  if (!cfg.enabled || (cfg.runs.length === 0 && !cfg.compare))
    return { status: "off", text: "", checks: [], evidence: [] };

  const checks: Check[] = [];
  for (const r of cfg.runs) {
    const res = await o.run(tokenize(r.command), { cwd: o.cwd, timeoutMs: r.timeoutSec * 1000 });
    checks.push({
      name: r.name,
      ok: res.code === 0,
      detail: res.code === 0 ? "passed" : tail(res.stderr || res.stdout) || `exit ${res.code}`,
    });
  }

  let comparison: VerifyResult["comparison"];
  if (cfg.compare) {
    const c = cfg.compare;
    try {
      const [ref, act] = [
        await o.run(tokenize(c.reference), { cwd: o.cwd, timeoutMs: c.timeoutSec * 1000 }),
        await o.run(tokenize(c.actual), { cwd: o.cwd, timeoutMs: c.timeoutSec * 1000 }),
      ];
      if (ref.code !== 0) throw new Error(`reference command failed: ${tail(ref.stderr || ref.stdout)}`);
      if (act.code !== 0) throw new Error(`our app's command failed: ${tail(act.stderr || act.stdout)}`);
      comparison = compareObservations(parseObservation(ref.stdout), parseObservation(act.stdout), c);
      checks.push({
        name: "compare with reference",
        ok: comparison.ok,
        detail: comparison.ok ? "all reference values match" : `${comparison.diffs.length} differ`,
      });
    } catch (e) {
      if (e instanceof AccessDenied) throw e; // a refusal is not a failed comparison
      comparison = { ok: false, diffs: [] };
      checks.push({
        name: "compare with reference",
        ok: false,
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }

  const evidence: string[] = [];
  const src = join(o.cwd, cfg.evidenceDir);
  if (existsSync(src) && o.evidenceTo) {
    for (const f of listFiles(src)) {
      mkdirSync(dirname(join(o.evidenceTo, f)), { recursive: true });
      copyFileSync(join(src, f), join(o.evidenceTo, f));
      evidence.push(f);
    }
  }

  const ok = checks.every((c) => c.ok);
  const lines = [
    `Verification: ${ok ? "PASS" : "FAIL"}`,
    ...checks.map((c) => `- ${c.ok ? "ok" : "FAILED"} ${c.name}: ${c.detail}`),
    ...(comparison?.diffs.map(
      (d) => `  differs: ${d.key} reference=${JSON.stringify(d.reference)} ours=${JSON.stringify(d.actual)}`,
    ) ?? []),
    ...(evidence.length
      ? [`Evidence: ${evidence.length} files${o.evidenceTo ? ` in ${o.evidenceTo}` : ""}`]
      : []),
  ];
  const text = lines.join("\n");
  if (o.evidenceTo) {
    mkdirSync(o.evidenceTo, { recursive: true });
    writeFileSync(
      join(o.evidenceTo, "report.md"),
      `# ${text.split("\n")[0]}\n\n${lines.slice(1).join("\n")}\n\n## Files\n${evidence.map((f) => `- ${f}`).join("\n") || "none"}\n`,
    );
  }
  return { status: ok ? "pass" : "fail", text, checks, ...(comparison ? { comparison } : {}), evidence };
}
