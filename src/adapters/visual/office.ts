import type { Runner } from "../../util/exec";

const REPO_URL = "https://github.com/michaellandi/herdr-office-layout";

export type OfficeFs = {
  exists(path: string): boolean;
  mkdirp(path: string): void;
  copy(from: string, to: string): void;
};

export type OfficeDeps = {
  runner: Runner;
  home: string;
  appHome: string;
  vendorDir: string;
  fs: OfficeFs;
};

export const HERDR_MISSING = `Herdr is not installed (or has never been opened), so there is nothing to install the office into.
Install it, then open the app once and re-run \`vicrew office install\`:
  macOS/Linux:  curl -fsSL https://releases.herdr.dev/app/install.sh | sh
  macOS (dmg):  https://releases.herdr.dev/app/Herdr.dmg
  Windows:      powershell -c "irm https://releases.herdr.dev/app/install.ps1 | iex"`;

export async function installOffice(d: OfficeDeps): Promise<{ ok: boolean; message: string }> {
  if (!d.fs.exists(d.appHome)) return { ok: false, message: HERDR_MISSING };

  const repo = `${d.vendorDir}/herdr-office-layout`;
  if (!d.fs.exists(`${repo}/layouts/office.json`)) {
    d.fs.mkdirp(d.vendorDir);
    const c = await d.runner(["git", "clone", "--depth", "1", REPO_URL, repo]);
    if (c.code !== 0)
      return { ok: false, message: `Could not download the office layout: ${c.stderr.trim()}` };
  } else {
    await d.runner(["git", "-C", repo, "pull", "--ff-only"]); // best effort refresh
  }

  d.fs.mkdirp(`${d.appHome}/layouts`);
  d.fs.mkdirp(`${d.appHome}/mods`);
  d.fs.copy(`${repo}/layouts/office.json`, `${d.appHome}/layouts/office.json`);
  d.fs.copy(`${repo}/layouts/office.svg`, `${d.appHome}/layouts/office.svg`);
  d.fs.copy(`${repo}/mods/office`, `${d.appHome}/mods/office`);
  d.fs.copy(`${repo}/mods/office-peek`, `${d.appHome}/mods/office-peek`);

  const check = await d.runner(["herdr-app", "check", `${d.appHome}/mods/office`]);
  if (check.code !== 0)
    return { ok: false, message: `herdr-app check failed: ${(check.stderr || check.stdout).trim()}` };

  const sw = await d.runner(["herdr-app", "do", "layout.switch", '{"name":"office"}']);
  if (sw.code !== 0)
    return { ok: false, message: `Installed, but switching layout failed: ${sw.stderr.trim()}` };
  return {
    ok: true,
    message: "Herdr office installed and active. Ctrl+Shift+L switches back to your previous layout.",
  };
}
