import { readFileSync } from "node:fs";
import { z } from "zod";
import type { ChannelName } from "../adapters/notify/types";
import { atLeast, levelOf, repoKey } from "./access";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "must be HH:MM");

export function isValidTime(s: string): boolean {
  return hhmm.safeParse(s).success;
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const timezone = z.string().refine(isValidTimezone, "must be an IANA timezone such as Asia/Ho_Chi_Minh");

const BaseProfile = z.object({
  name: z.string().min(1),
  timezone: timezone.default("Asia/Ho_Chi_Minh"),
  language: z.enum(["vi", "en"]).default("vi"),
  report: z.object({ time: hhmm.default("07:00") }).default({ time: "07:00" }),
  notify: z
    .object({
      type: z.literal("zalo").optional(), // how profiles named their only channel before `channels`
      channels: z
        .array(z.enum(["zalo", "discord"]))
        .min(1)
        .refine((xs) => new Set(xs).size === xs.length, "each channel may be listed once")
        .default(["zalo"]),
      dailyCap: z.number().int().positive().default(20),
    })
    .default({ channels: ["zalo"], dailyCap: 20 }),
  chat: z
    .object({
      enabled: z.boolean().default(false),
      maxPerDay: z.number().int().positive().default(50),
      model: z.string().min(1).default("sonnet"),
    })
    .default({ enabled: false, maxPerDay: 50, model: "sonnet" }),
  tracker: z.object({
    type: z.literal("github"),
    repo: z.string().min(1),
    claimLabel: z.string().optional(),
    doneLabel: z.string().optional(),
  }),
  security: z
    .object({
      mode: z.enum(["off", "local", "ci", "both"]).default("off"),
      tools: z.array(z.enum(["gitleaks", "trivy", "semgrep", "mobsfscan"])).default([]),
      failOn: z.enum(["critical", "high", "medium", "low"]).default("high"),
    })
    .default({ mode: "off", tools: [], failOn: "high" }),
  work: z
    .object({
      enabled: z.boolean().default(false),
      pollSeconds: z.number().int().min(60).default(120),
      maxFixRounds: z.number().int().min(1).max(10).default(3),
      branchPrefix: z.string().min(1).default("bot/"),
      repos: z.array(z.string().min(1)).default([]),
      onlyLabel: z.string().min(1).optional(),
      maxJobsPerDay: z.number().int().positive().default(3),
      repoPaths: z.record(z.string(), z.string()).default({}),
      routing: z.array(z.object({ match: z.string(), repo: z.string() })).default([]),
      checks: z.array(z.string()).default([]),
      playbook: z.string().optional(),
      review: z
        .object({
          marker: z.string().optional(),
          pass: z.string().optional(),
          blocked: z.string().optional(),
          needsHuman: z.string().optional(),
          authors: z.array(z.string()).default([]),
        })
        .default({ authors: [] }),
      extraDeny: z.array(z.string()).default([]),
    })
    .default({
      enabled: false,
      pollSeconds: 120,
      maxFixRounds: 3,
      branchPrefix: "bot/",
      repos: [],
      maxJobsPerDay: 3,
      repoPaths: {},
      routing: [],
      checks: [],
      review: { authors: [] },
      extraDeny: [],
    }),
  verify: z
    .object({
      enabled: z.boolean().default(false),
      runs: z
        .array(
          z.object({
            name: z.string().min(1),
            command: z.string().min(1),
            timeoutSec: z.number().int().positive().default(900),
          }),
        )
        .default([]),
      evidenceDir: z.string().min(1).default("vicrew-evidence"),
      compare: z
        .object({
          reference: z.string().min(1),
          actual: z.string().min(1),
          tolerance: z.number().min(0).default(0),
          relativeTolerance: z.number().min(0).max(1).default(0),
          timeoutSec: z.number().int().positive().default(900),
        })
        .optional(),
    })
    .default({ enabled: false, runs: [], evidenceDir: "vicrew-evidence" }),
  reviewer: z
    .object({
      enabled: z.boolean().default(false),
      pollSeconds: z.number().int().min(60).default(120),
      blockOn: z.enum(["critical", "high", "medium", "low"]).default("medium"),
      approve: z.boolean().default(true),
      autoMerge: z.enum(["off", "squash"]).default("off"),
      skipLabels: z.array(z.string()).default(["wip", "no-auto-merge", "human-review"]),
      marker: z.string().min(1).default("<!-- vicrew-review -->"),
      rubric: z.string().optional(),
      repos: z.array(z.string().min(1)).default([]),
      only: z.enum(["crew", "all"]).default("crew"),
      since: z.string().datetime().optional(),
      maxPerTick: z.number().int().positive().default(3),
      maxPerDay: z.number().int().positive().default(20),
      autoMergeRepos: z.array(z.string().min(1)).default([]),
      chunkBytes: z.number().int().min(1000).default(60000),
    })
    .default({
      enabled: false,
      pollSeconds: 120,
      blockOn: "medium",
      approve: true,
      autoMerge: "off",
      skipLabels: ["wip", "no-auto-merge", "human-review"],
      marker: "<!-- vicrew-review -->",
      repos: [],
      only: "crew",
      maxPerTick: 3,
      maxPerDay: 20,
      autoMergeRepos: [],
      chunkBytes: 60000,
    }),
  vcs: z.object({
    type: z.literal("github"),
    repos: z.array(z.string().min(1)).min(1),
    integrationBranch: z.string().min(1),
  }),
  events: z
    .object({
      enabled: z.boolean().default(false),
      pollSeconds: z.number().int().min(60).default(120),
      repos: z.array(z.string().min(1)).min(1).optional(),
      dailyCap: z.number().int().positive().optional(),
      ignoreAuthors: z.array(z.string().min(1)).default([]),
      summaryModel: z.string().min(1).default("haiku"),
    })
    .default({ enabled: false, pollSeconds: 120, ignoreAuthors: [], summaryModel: "haiku" }),
  reminders: z
    .object({
      enabled: z.boolean().default(false),
      time: hhmm.default("09:00"),
      repos: z.array(z.string().min(1)).min(1).optional(),
      prIdleHours: z.number().int().positive().default(48),
      urgentLabel: z.string().min(1).default("P1"),
      urgentHours: z.number().int().positive().default(24),
      againDays: z.number().int().positive().default(3),
      pollSeconds: z.number().int().min(300).default(600),
    })
    .default({
      enabled: false,
      time: "09:00",
      prIdleHours: 48,
      urgentLabel: "P1",
      urgentHours: 24,
      againDays: 3,
      pollSeconds: 600,
    }),
  access: z.record(z.string().min(1), z.enum(["read", "comment", "write"])).optional(),
});

export const ProfileSchema = BaseProfile.superRefine((p, ctx) => {
  const code = new Set(p.vcs.repos);
  const bad = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
  if (p.verify.enabled && p.verify.runs.length === 0 && !p.verify.compare)
    bad(["verify", "runs"], "verify needs at least one run or a compare section");
  const inCode = (xs: string[]) => xs.length > 0 && xs.every((r) => code.has(r));
  if (p.reviewer.enabled && !inCode(p.reviewer.repos))
    bad(
      ["reviewer", "repos"],
      "list the repos to review (each must be in vcs.repos); nothing is reviewed by default",
    );
  if (
    p.reviewer.autoMerge === "squash" &&
    (p.reviewer.autoMergeRepos.length === 0 ||
      !p.reviewer.autoMergeRepos.every((r) => p.reviewer.repos.includes(r)))
  )
    bad(["reviewer", "autoMergeRepos"], "auto-merge needs autoMergeRepos, each one also in reviewer.repos");
  if (p.work.enabled) {
    if (!inCode(p.work.repos))
      bad(["work", "repos"], "list the repos the crew may work in (each must be in vcs.repos)");
    for (const r of p.work.repos)
      if (!p.work.repoPaths[r])
        bad(["work", "repoPaths", r], `repoPaths needs a local checkout path for ${r}`);
  }
  const known = new Set([p.tracker.repo, ...p.vcs.repos].map(repoKey));
  for (const r of p.events.repos ?? [])
    if (!known.has(repoKey(r)))
      bad(["events", "repos"], `${r} is not a repo of this profile (the tracker or vcs.repos)`);
  const codeKeys = new Set(p.vcs.repos.map(repoKey));
  for (const r of p.reminders.repos ?? [])
    if (!codeKeys.has(repoKey(r))) bad(["reminders", "repos"], `${r} is not in vcs.repos`);
  if (p.access) validateAccess(p, bad);
});

function validateAccess(
  p: z.infer<typeof BaseProfile>,
  bad: (path: (string | number)[], message: string) => void,
): void {
  const access = p.access ?? {};
  const key = repoKey;
  const known = new Set([p.tracker.repo, ...p.vcs.repos].map(key));
  const seen = new Set<string>();
  for (const k of Object.keys(access)) {
    if (!known.has(key(k)))
      bad(["access", k], `${k} is not a repo of this profile (the tracker or vcs.repos); check the spelling`);
    if (seen.has(key(k))) bad(["access", k], `${k} is listed twice in access (names ignore case)`);
    seen.add(key(k));
  }
  const need = (repo: string, level: "comment" | "write", why: string) => {
    if (!atLeast(levelOf(access, repo), level))
      bad(["access"], `${repo} is "${levelOf(access, repo)}" in access but ${why} needs "${level}"`);
  };
  if (p.work.enabled) {
    for (const r of p.work.repos) need(r, "write", "the work loop pushing there");
    need(p.tracker.repo, "comment", "the work loop claiming tickets");
  }
  if (p.reviewer.enabled) {
    for (const r of p.reviewer.repos) need(r, "comment", "the reviewer commenting there");
    if (p.reviewer.autoMerge === "squash")
      for (const r of p.reviewer.autoMergeRepos) need(r, "write", "auto-merge there");
  }
}

export type Profile = z.infer<typeof ProfileSchema>;

/** The repos whose tickets, comments and reviews are told in chat, each once. Reading needs no access level. */
export function eventRepos(p: Profile): string[] {
  const all = p.events.repos ?? [p.tracker.repo, ...p.vcs.repos];
  return all.filter((r, i) => all.findIndex((x) => repoKey(x) === repoKey(r)) === i);
}

export const CHANNEL_SECRETS: Record<ChannelName, string[]> = {
  zalo: ["ZALO_BOT_TOKEN", "ZALO_CHAT_ID"],
  discord: ["DISCORD_BOT_TOKEN", "DISCORD_OWNER_ID", "DISCORD_CHANNEL_ID"],
};

/** Event messages per day. Zalo counts every message against a monthly quota, so it gets fewer. */
export function eventDailyCap(p: Profile): number {
  return p.events.dailyCap ?? (p.notify.channels.includes("zalo") ? 30 : 100);
}

export const loadProfile = (path: string): Profile => parseProfile(readFileSync(path, "utf8"), path);

export function parseProfile(text: string, path: string): Profile {
  const parsed = ProfileSchema.safeParse(JSON.parse(text));
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid profile ${path}:\n${lines.join("\n")}`);
  }
  return parsed.data;
}

export function loadSecrets(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of readFileSync(path, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[line.slice(0, eq).trim()] = v;
  }
  return out;
}

/** The marker the work loop reads verdicts by: its own setting, or else what the built-in reviewer writes. */
export const verdictMarker = (p: Profile): string | undefined =>
  p.work.review.marker ?? (p.reviewer.enabled ? p.reviewer.marker : undefined);
