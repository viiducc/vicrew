export type AgentState = "idle" | "working" | "done" | "blocked" | "error";

export interface Visual {
  setState(role: string, state: AgentState, detail?: string): void;
}
