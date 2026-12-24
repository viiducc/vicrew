import { join } from "node:path";
import { GuardedNotifier } from "../adapters/notify/guarded";
import type { Notifier } from "../adapters/notify/types";
import { ZaloNotifier } from "../adapters/notify/zalo";
import { GithubTracker } from "../adapters/tracker/github";
import type { Tracker } from "../adapters/tracker/types";
import { GithubVcs } from "../adapters/vcs/github";
import type { Vcs } from "../adapters/vcs/types";
import { bunRunner, type Runner } from "../util/exec";
import type { Profile } from "./config";
import { Store } from "./state";

export type Composed = {
  notifier: Notifier;
  /** The chat without the shared daily cap, for jobs that keep their own. */
  channel: Notifier;
  tracker: Tracker;
  vcs: Vcs;
  store: Store;
};

export function compose(
  profile: Profile,
  secrets: Record<string, string>,
  dir: string,
  runner: Runner = bunRunner,
): Composed {
  const store = new Store(join(dir, "state.db"));
  const zalo = new ZaloNotifier({ token: secrets.ZALO_BOT_TOKEN ?? "", chatId: secrets.ZALO_CHAT_ID ?? "" });
  return {
    store,
    channel: zalo,
    notifier: new GuardedNotifier(zalo, store, { dailyCap: profile.notify.dailyCap }),
    tracker: new GithubTracker(runner, {
      repo: profile.tracker.repo,
      ...(profile.tracker.claimLabel ? { claimLabel: profile.tracker.claimLabel } : {}),
      ...(profile.tracker.doneLabel ? { doneLabel: profile.tracker.doneLabel } : {}),
    }),
    vcs: new GithubVcs(runner, { repos: profile.vcs.repos }),
  };
}
