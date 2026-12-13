import { readFileSync } from "node:fs";
import { z } from "zod";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "must be HH:MM");

export const ProfileSchema = z.object({
  name: z.string().min(1),
  timezone: z.string().default("Asia/Ho_Chi_Minh"),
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
