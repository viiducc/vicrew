import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function stub(dir: string, name: string, body: string) {
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\n${body}\n`);
  chmodSync(p, 0o755);
}

test("install.sh parses as POSIX sh", () => {
  const r = Bun.spawnSync(["sh", "-n", "install.sh"]);
  expect(r.exitCode).toBe(0);
});

test("install.sh creates the shim in a temp HOME and touches nothing else", () => {
  const home = mkdtempSync(join(tmpdir(), "vicrew-home-"));
  const bin = mkdtempSync(join(tmpdir(), "vicrew-bin-"));
  stub(bin, "bun", "exit 0");
  stub(bin, "git", "exit 0");
  stub(bin, "curl", "exit 0");
  stub(
    bin,
    "gh",
    'case "$1 $2" in "auth status") exit 0;; "repo clone") mkdir -p "$4/src"; : > "$4/src/cli.ts"; exit 0;; esac; exit 0',
  );
  const r = Bun.spawnSync(["sh", "install.sh"], {
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, VICREW_SKIP_SETUP: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(r.exitCode).toBe(0);
  const shim = join(home, ".local", "bin", "vicrew");
  expect(existsSync(shim)).toBe(true);
  expect(statSync(shim).mode & 0o111).toBeGreaterThan(0);
  const text = readFileSync(shim, "utf8");
  expect(text).toContain(join(home, ".vicrew", "app", "src", "cli.ts"));
  expect(text).not.toMatch(/sudo/);
  expect(readdirSync(home).sort()).toEqual([".local", ".vicrew"]);
});

test("install.sh fails clearly (and installs nothing) when git is missing", () => {
  const home = mkdtempSync(join(tmpdir(), "vicrew-home-"));
  const bin = mkdtempSync(join(tmpdir(), "vicrew-bin-"));
  stub(bin, "bun", "exit 0");
  stub(bin, "curl", "exit 0");
  symlinkSync("/usr/bin/uname", join(bin, "uname")); // the only system tool the script needs before checking git
  const r = Bun.spawnSync(["/bin/sh", join(process.cwd(), "install.sh")], {
    env: { HOME: home, PATH: bin, VICREW_SKIP_SETUP: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(r.exitCode).not.toBe(0);
  expect(r.stderr.toString()).toMatch(/git/);
  expect(existsSync(join(home, ".local"))).toBe(false);
});
