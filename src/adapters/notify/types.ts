export interface Notifier {
  send(text: string): Promise<{ ok: boolean; error?: string }>;
}

export type ChannelName = "zalo" | "discord";

/** `id` is an opaque random id; what it does is stored on our side. */
/** `n` is its place among all actions of the card, so it stays the same when another one is used up. */
/** `words`: the owner has to write something for it, or may. */
export type CardButton = { id: string; label: string; n: number; words?: "needed" | "optional" };
/** `foot` stands below the text and is never cut: what came of a button, or how much will be posted. */
/** `code` names the card where actions are picked by number. Without one there is nothing worth picking. */
export type Card = { text: string; foot?: string; url?: string; code?: string; buttons: CardButton[] };

/** `messageRef` is the message the input came with: the card for a tap, the owner's own message for text. */
export type ChatInput =
  | { kind: "button"; actionId: string; messageRef: string }
  | { kind: "form"; actionId: string; messageRef: string; text: string }
  | {
      kind: "text";
      text: string;
      messageRef: string;
      repliedTo?: string;
      repliedText?: string;
      /** When the owner sent it, where the chat may hand it over late. */
      at?: number;
    };

export type ChatHandlers = {
  /** The text box to open for this button, or undefined when it needs none. Must not wait for anything. */
  form(actionId: string): { title: string; label: string; value?: string } | undefined;
  onInput(i: ChatInput): Promise<void>;
};

/** A chat that can show cards. One without `start` only sends. */
export interface Channel extends Notifier {
  readonly name: ChannelName;
  /** This chat has no buttons and cannot change a sent message: actions are picked by number. */
  readonly numbered?: true;
  /** Cuts a text into messages this chat accepts. */
  split(text: string): string[];
  /** The same `key` within a few minutes is the same message, where the chat supports it. */
  sendCard(
    c: Card,
    o?: { key?: string; replyTo?: string },
  ): Promise<{ ok: boolean; messageRef?: string; error?: string }>;
  /** Shows that an answer is being written. */
  typing?(): Promise<void>;
  updateCard?(messageRef: string, c: Card): Promise<void>;
  start?(h: ChatHandlers, signal: AbortSignal): Promise<void>;
}
