import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import type { Runner } from "../util/exec";

export type UnitOpts = {
  profile: string;
  bunPath: string;
  cliPath: string;
  home: string;
  logDir: string;
  /** Where the service finds gh, git and claude. */
  path: string[];
  vicrewHome?: string;
};

export const unitName = (profile: string) => `vicrew-${profile}.service`;
export const unitFile = (home: string, profile: string) =>
  join(home, ".config", "systemd", "user", unitName(profile));

/** `%` starts a specifier everywhere in a unit. */
const plain = (s: string) => s.replace(/%/g, "%%");
const quoted = (s: string) => `"${plain(s).replace(/[\\"]/g, "\\$&")}"`;
/** On a command line `$` starts a variable too. */
const arg = (s: string) => quoted(s).replace(/\$/g, "$$$$");

export function renderUnit(o: UnitOpts): string {
  const command = [o.bunPath, o.cliPath, "run", "--profile", o.profile].map(arg).join(" ");
  return `[Unit]
Description=vicrew (${o.profile})
StartLimitIntervalSec=0

[Service]
ExecStart=${command}
Environment=${quoted(`PATH=${[...new Set(o.path)].join(":")}`)}${o.vicrewHome ? `\nEnvironment=${quoted(`VICREW_HOME=${o.vicrewHome}`)}` : ""}
UMask=0077
Restart=on-failure
RestartSec=300
StandardOutput=append:${plain(o.logDir)}/vicrew.log
StandardError=append:${plain(o.logDir)}/vicrew.err

[Install]
WantedBy=default.target
`;
}

/** A user service. Lingering lets it run without a login; `note` tells what is left for the owner to do. */
export async function installSystemd(
  o: UnitOpts & { runner: Runner; user?: string },
): Promise<{ ok: boolean; error?: string; note?: string }> {
  const file = unitFile(o.home, o.profile);
  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(o.logDir, { recursive: true });
  writeFileSync(file, renderUnit(o));
  const unit = unitName(o.profile);
  for (const words of [["daemon-reload"], ["enable", unit], ["restart", unit]]) {
    const r = await o.runner(["systemctl", "--user", ...words]);
    if (r.code === 0) continue;
    const why = r.stderr.trim() || `systemctl exit ${r.code}`;
    // `su` and `sudo -u` give no user session
    const hint = /bus/i.test(why) ? ". Log in as this user directly (ssh), not through su or sudo" : "";
    return { ok: false, error: `${why}${hint}` };
  }
  const user = o.user ?? userInfo().username;
  const linger = await o.runner(["loginctl", "enable-linger", user]);
  return linger.code === 0
    ? { ok: true }
    : { ok: true, note: `To keep it running after you log out, run: sudo loginctl enable-linger ${user}` };
}

export async function removeSystemd(o: {
  home: string;
  profile: string;
  runner: Runner;
  running: () => number | undefined;
}): Promise<{ ok: boolean; error?: string }> {
  const r = await o.runner(["systemctl", "--user", "disable", "--now", unitName(o.profile)]);
  // a unit that never got loaded cannot be disabled, but its file can go
  if (r.code !== 0 && o.running() !== undefined)
    return { ok: false, error: r.stderr.trim() || `systemctl exit ${r.code}` };
  rmSync(unitFile(o.home, o.profile), { force: true });
  await o.runner(["systemctl", "--user", "daemon-reload"]);
  return { ok: true };
}
