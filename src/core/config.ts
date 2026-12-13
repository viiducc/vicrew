import { readFileSync } from "node:fs";
import { z } from "zod";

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

export const ProfileSchema = z.object({
  name: z.string().min(1),
  timezone: timezone.default("Asia/Ho_Chi_Minh"),
  language: z.enum(["vi", "en"]).default("vi"),
  report: z.object({ time: hhmm.default("07:00") }).default({ time: "07:00" }),
  notify: z
    .object({ type: z.literal("zalo").default("zalo"), dailyCap: z.number().int().positive().default(20) })
    .default({ type: "zalo", dailyCap: 20 }),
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
        })
        .default({}),
      extraDeny: z.array(z.string()).default([]),
    })
    .default({
      enabled: false,
      pollSeconds: 120,
      maxFixRounds: 3,
      branchPrefix: "bot/",
      repoPaths: {},
      routing: [],
      checks: [],
      review: {},
      extraDeny: [],
    }),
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
      maxDiffBytes: z.number().int().positive().default(120000),
    })
    .default({
      enabled: false,
      pollSeconds: 120,
      blockOn: "medium",
      approve: true,
      autoMerge: "off",
      skipLabels: ["wip", "no-auto-merge", "human-review"],
      marker: "<!-- vicrew-review -->",
      maxDiffBytes: 120000,
    }),
  vcs: z.object({
    type: z.literal("github"),
    repos: z.array(z.string().min(1)).min(1),
    integrationBranch: z.string().min(1),
  }),
});

export type Profile = z.infer<typeof ProfileSchema>;

export function loadProfile(path: string): Profile {
  const parsed = ProfileSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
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
