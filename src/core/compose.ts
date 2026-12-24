import { join } from "node:path";
import { DiscordChannel } from "../adapters/notify/discord/channel";
import { DiscordRest } from "../adapters/notify/discord/rest";
import { FanOut } from "../adapters/notify/fanout";
import { GuardedNotifier } from "../adapters/notify/guarded";
import type { Channel, ChannelName, Notifier } from "../adapters/notify/types";
import { ZaloNotifier } from "../adapters/notify/zalo";
import { GithubTracker } from "../adapters/tracker/github";
import type { TicketSource, Tracker } from "../adapters/tracker/types";
import { GithubVcs } from "../adapters/vcs/github";
import type { Vcs } from "../adapters/vcs/types";
import { bunRunner, type Runner } from "../util/exec";
import type { Profile } from "./config";
import type { Lang } from "./format";
import { Store } from "./state";

export type Composed = {
  notifier: Notifier;
  /** The chats without the shared daily cap, for jobs that keep their own. */
  channels: Channel[];
  tracker: Tracker & TicketSource;
  vcs: Vcs;
  store: Store;
};

const SEEN = "chat:zalo:seen";

function makeChannel(name: ChannelName, secrets: Record<string, string>, lang: Lang, store: Store): Channel {
  if (name === "discord")
    return new DiscordChannel({
      rest: new DiscordRest({ token: secrets.DISCORD_BOT_TOKEN ?? "" }),
      channelId: secrets.DISCORD_CHANNEL_ID ?? "",
      ownerId: secrets.DISCORD_OWNER_ID ?? "",
      log: (m) => console.log(m),
    });
  return new ZaloNotifier({
    token: secrets.ZALO_BOT_TOKEN ?? "",
    chatId: secrets.ZALO_CHAT_ID ?? "",
    lang,
    log: (m) => console.log(m),
    seen: {
      get: () => JSON.parse(store.getKv(SEEN) || "[]") as string[],
      set: (ids) => store.setKv(SEEN, JSON.stringify(ids)),
    },
  });
}

export function compose(
  profile: Profile,
  secrets: Record<string, string>,
  dir: string,
  runner: Runner = bunRunner,
): Composed {
  const store = new Store(join(dir, "state.db"));
  const channels = profile.notify.channels.map((n) => makeChannel(n, secrets, profile.language, store));
  const guarded = channels.map((c) => ({
    name: c.name,
    to: new GuardedNotifier(c, store, {
      dailyCap: profile.notify.dailyCap,
      split: (t) => c.split(t),
      prefix: c.name === "zalo" ? "" : `${c.name}:`, // Zalo came first and keeps its stored keys
    }),
  }));
  return {
    store,
    channels,
    notifier: new FanOut(guarded, (m) => console.log(m)),
    tracker: new GithubTracker(runner, {
      repo: profile.tracker.repo,
      ...(profile.tracker.claimLabel ? { claimLabel: profile.tracker.claimLabel } : {}),
      ...(profile.tracker.doneLabel ? { doneLabel: profile.tracker.doneLabel } : {}),
    }),
    vcs: new GithubVcs(runner, { repos: profile.vcs.repos }),
  };
}
