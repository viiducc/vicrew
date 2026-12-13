#!/usr/bin/env bun
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chooseVisual } from "./adapters/visual/choose";
import { installOffice } from "./adapters/visual/office";
import { runDoctor, runReport } from "./core/commands";
import { compose } from "./core/compose";
import { loadProfile, loadSecrets } from "./core/config";
import { acquireLock, runDaemon } from "./core/daemon";
import { generateReport } from "./core/generate";
import { profileDir } from "./core/paths";
import { bunRunner } from "./util/exec";

const USAGE = "usage: vicrew <setup|doctor|run|report|status|office install> [--profile <name>] [--dry-run]";

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  const flag = (n: string) => rest.includes(`--${n}`);
  const opt = (n: string) => {
    const i = rest.indexOf(`--${n}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const name = opt("profile") ?? process.env.VICREW_PROFILE ?? "default";
  const dir = profileDir(name);
  const configPath = join(dir, "vicrew.config.json");
  const secretsPath = join(dir, "secrets.env");

  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(USAGE);
    return cmd ? 0 : 1;
  }

  if (cmd === "office") {
    if (rest[0] !== "install") {
      console.error("usage: vicrew office install");
      return 1;
    }
    const home = homedir();
    const r = await installOffice({
      runner: bunRunner,
      home,
      appHome: process.env.HERDR_APP_HOME ?? join(home, ".config", "herdr-app"),
      vendorDir: join(home, ".vicrew", "vendor"),
      fs: {
        exists: existsSync,
        mkdirp: (p) => void mkdirSync(p, { recursive: true }),
        copy: (from, to) => cpSync(from, to, { recursive: true }),
      },
    });
    console.log(r.message);
    return r.ok ? 0 : 1;
  }

  if (cmd === "doctor") {
    const r = await runDoctor({ configPath, secretsPath, dir, runner: bunRunner, fetch });
    console.log(r.lines.join("\n"));
    return r.ok ? 0 : 1;
  }

  if (cmd === "report" || cmd === "run" || cmd === "status") {
    if (!existsSync(configPath)) {
      console.error(`No profile at ${configPath}. Run \`vicrew setup\` first.`);
      return 1;
    }
    const profile = loadProfile(configPath);
    const secrets = existsSync(secretsPath) ? loadSecrets(secretsPath) : {};
    const c = compose(profile, secrets, dir);

    if (cmd === "status") {
      console.log(`profile: ${profile.name}\nlast report: ${c.store.getKv("lastReportDate") ?? "never"}`);
      return 0;
    }
    if (cmd === "report") {
      const r = await runReport({ profile, ...c }, { dryRun: flag("dry-run"), print: console.log });
      if (r.error) console.error(`send failed: ${r.error}`);
      return r.error ? 1 : 0;
    }
    if (!acquireLock(dir)) {
      console.error("another vicrew daemon is already running for this profile");
      return 1;
    }
    await runDaemon({
      profile,
      store: c.store,
      dir,
      visual: chooseVisual({ isTTY: Boolean(process.stdout.isTTY), env: process.env }),
      sendReport: async () => {
        const text = await generateReport({ profile, ...c }, Date.now());
        const r = await c.notifier.send(text);
        if (!r.ok) throw new Error(r.error ?? "send failed");
      },
    });
    return 0;
  }

  console.error(`unknown or not-yet-available command: ${cmd}\n${USAGE}`);
  return 1;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
