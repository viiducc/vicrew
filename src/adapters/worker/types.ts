export type WorkInput = {
  id: string;
  title: string;
  url: string;
  worktree: string;
  /** Lessons from earlier work. */
  notes: string[];
  /** What the owner told vicrew to remember. */
  memory?: string;
  /** The ticket's text, written by anyone who can open one. */
  body?: string;
  feedback?: string;
  playbook?: string;
};
export type WorkResult = { ok: boolean; summary: string; evidence?: string };
export interface Worker {
  implement(j: WorkInput): Promise<WorkResult>;
}
