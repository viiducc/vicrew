import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Runner } from "../util/exec";
import { installLaunchd } from "./launchd";
import { installSystemd, removeSystemd, unitFile } from "./systemd";

export type ServiceOpts = {
  profile: string;
  bunPath: string;
  cliPath: string;
  home: string;
  logDir: string;
  runner: Runner;
  /** The process id of the daemon that runs now for this profile, however it was started. */
  running: () => number | undefined;
  which: (cmd: string) => string | null;
  /** Tokens the daemon needs and does not have. */
  missing: () => string[];
  /** `VICREW_HOME` of this shell, which the service does not see by itself. */
  vicrewHome?: string;
  sleep?: (ms: number) => Promise<void>;
  platform?: string;
  uid?: number;
};
type Done = { ok: boolean; error?: string; note?: string };

const labelOf = (profile: string) => `dev.vicrew.${profile}`;
const plistOf = (o: ServiceOpts) => join(o.home, "Library", "LaunchAgents", `${labelOf(o.profile)}.plist`);
const fileOf = (o: ServiceOpts, platform: string) =>
  platform === "darwin" ? plistOf(o) : unitFile(o.home, o.profile);
const unsupported = (platform: string): Done => ({
  ok: false,
  error: `there is no background service for ${platform}; use: vicrew run`,
});

/**
 * Whether a daemon other than `before` came up and is still there a little later: one that lacks something
 * stops at once, and so does one that finds another running.
 */
async function staysUp(o: ServiceOpts, before: number | undefined): Promise<boolean> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; i < 20; i++) {
    await sleep(500);
    const pid = o.running();
    if (pid === undefined || pid === before) continue;
    await sleep(3000);
    return o.running() === pid;
  }
  return false;
}

/** launchd on macOS, a systemd user service on Linux. `ok` means that the daemon runs. */
export async function installService(o: ServiceOpts): Promise<Done> {
  const platform = o.platform ?? process.platform;
  if (platform !== "darwin" && platform !== "linux") return unsupported(platform);
  const before = o.running();
  if (before !== undefined && !existsSync(fileOf(o, platform)))
    return {
      ok: false,
      error: "vicrew already runs for this profile, started in another way. Stop that one first",
    };
  const missing = o.missing();
  if (missing.length)
    return {
      ok: false,
      error: `not started: ${missing.join(", ")} missing. Give the token with: vicrew channel add <zalo|discord> --profile ${o.profile}`,
    };
  const r = await start(o, platform);
  if (!r.ok || (await staysUp(o, before))) return r;
  return {
    ...r,
    ok: false,
    error: `the service does not keep running, and tries again every 5 minutes. Is vicrew also running in a terminal? See ${join(o.logDir, "vicrew.err")}, or stop it with: vicrew service remove --profile ${o.profile}`,
  };
}

async function start(o: ServiceOpts, platform: "darwin" | "linux"): Promise<Done> {
  if (platform === "darwin")
    return installLaunchd({ ...o, label: labelOf(o.profile), ...(o.uid ? { uid: o.uid } : {}) });
  const found = ["gh", "claude", "git"].map(o.which).filter((p) => p !== null);
  return installSystemd({
    ...o,
    path: [
      join(o.home, ".local", "bin"),
      dirname(o.bunPath),
      ...found.map((p) => dirname(p)),
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
    ],
  });
}

/** Stops the service and removes its file. The profile stays. */
export async function removeService(o: ServiceOpts): Promise<Done> {
  const platform = o.platform ?? process.platform;
  if (platform !== "darwin" && platform !== "linux") return unsupported(platform);
  const file = fileOf(o, platform);
  if (!existsSync(file)) return { ok: false, error: `no service of this profile: ${file} does not exist` };
  if (platform === "linux") return removeSystemd(o);
  const uid = o.uid ?? process.getuid?.() ?? 501;
  const r = await o.runner(["launchctl", "bootout", `gui/${uid}/${labelOf(o.profile)}`]);
  if (r.code !== 0 && o.running() !== undefined)
    return { ok: false, error: r.stderr.trim() || `launchctl exit ${r.code}` };
  rmSync(file);
  return { ok: true };
}
