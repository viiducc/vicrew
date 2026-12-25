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
  /** Whether a daemon of this profile runs now. */
  running: () => boolean;
  which: (cmd: string) => string | null;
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

/** launchd on macOS, a systemd user service on Linux. */
export async function installService(o: ServiceOpts): Promise<Done> {
  const platform = o.platform ?? process.platform;
  if (platform !== "darwin" && platform !== "linux") return unsupported(platform);
  if (o.running() && !existsSync(fileOf(o, platform)))
    return {
      ok: false,
      error: "vicrew already runs for this profile, started in another way. Stop that one first",
    };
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
  if (r.code !== 0 && o.running()) return { ok: false, error: r.stderr.trim() || `launchctl exit ${r.code}` };
  rmSync(file);
  return { ok: true };
}
