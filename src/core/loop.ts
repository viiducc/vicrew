import type { ReviewVerdict } from "../adapters/review/classify";

export type PrObs = {
  state: "open" | "merged" | "closed";
  mergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  isDraft: boolean;
};
export type Obs = {
  pr?: PrObs;
  review: ReviewVerdict;
  fixRounds: number;
  testsOk?: boolean;
  scan?: "pass" | "fail" | "incomplete" | "off";
  verify?: "pass" | "fail" | "off";
};
export type Action =
  | { do: "implement" }
  | { do: "fix-security" }
  | { do: "fix-verification" }
  | { do: "open-mr" }
  | { do: "wait" }
  | { do: "fix"; reason: "review" | "conflicts"; round: number }
  | { do: "complete" }
  | { do: "escalate"; kind: "needs-human" | "blocked"; reason: string };

/** Pure: what the crew should do next for one ticket, given what it can observe. Never merges. */
export function decide(obs: Obs, o: { maxFixRounds: number }): Action {
  if (!obs.pr) {
    if (obs.testsOk !== true) return { do: "implement" };
    if (obs.scan === "fail" || obs.scan === "incomplete") return { do: "fix-security" };
    if (obs.verify === "fail") return { do: "fix-verification" };
    return { do: "open-mr" };
  }
  if (obs.pr.state === "merged") return { do: "complete" };
  if (obs.pr.state === "closed")
    return { do: "escalate", kind: "blocked", reason: "the MR was closed without merging" };
  const fix = (reason: "review" | "conflicts"): Action =>
    obs.fixRounds >= o.maxFixRounds
      ? {
          do: "escalate",
          kind: "blocked",
          reason: `still failing after ${o.maxFixRounds} fix rounds (${reason})`,
        }
      : { do: "fix", reason, round: obs.fixRounds + 1 };
  if (obs.pr.mergeable === "CONFLICTING") return fix("conflicts");
  switch (obs.review) {
    case "blocked":
      return fix("review");
    case "needs-human":
      return { do: "escalate", kind: "needs-human", reason: "the reviewer asked for a human" };
    case "unknown":
      return { do: "escalate", kind: "needs-human", reason: "the review verdict could not be understood" };
    default:
      return { do: "wait" };
  }
}
