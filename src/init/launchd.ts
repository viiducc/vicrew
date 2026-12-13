import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Runner } from "../util/exec";

export type PlistOpts = {
  label: string;
  bunPath: string;
  cliPath: string;
  profile: string;
  home: string;
  logDir: string;
};

export function renderPlist(o: PlistOpts): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${o.label}</string>
  <key>ProgramArguments</key><array>
    <string>${o.bunPath}</string>
    <string>${o.cliPath}</string>
    <string>run</string>
    <string>--profile</string>
    <string>${o.profile}</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>${o.home}/.local/bin:${o.home}/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    <key>HOME</key><string>${o.home}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>300</integer>
  <key>StandardOutPath</key><string>${o.logDir}/vicrew.log</string>
  <key>StandardErrorPath</key><string>${o.logDir}/vicrew.err</string>
</dict></plist>
`;
}

export async function installLaunchd(
  o: PlistOpts & { runner: Runner; agentsDir?: string; uid?: number; sleep?: (ms: number) => Promise<void> },
): Promise<{ ok: boolean; error?: string }> {
  const dir = o.agentsDir ?? join(o.home, "Library", "LaunchAgents");
  mkdirSync(dir, { recursive: true });
  mkdirSync(o.logDir, { recursive: true });
  const file = join(dir, `${o.label}.plist`);
  writeFileSync(file, renderPlist(o));
  const uid = o.uid ?? process.getuid?.() ?? 501;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  await o.runner(["launchctl", "bootout", `gui/${uid}/${o.label}`]); // replace an older copy, ignore failure
  let last = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await sleep(1000); // bootout is asynchronous: give it a moment
    const r = await o.runner(["launchctl", "bootstrap", `gui/${uid}`, file]);
    if (r.code === 0) return { ok: true };
    last = r.stderr.trim() || `launchctl exit ${r.code}`;
  }
  return { ok: false, error: last };
}
