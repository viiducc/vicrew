import { homedir } from "node:os";
import { join } from "node:path";

export function profileDir(name: string, env: Record<string, string | undefined> = process.env): string {
  return join(env.VICREW_HOME ?? join(homedir(), ".vicrew"), name);
}

export function isValidProfileName(name: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name);
}
