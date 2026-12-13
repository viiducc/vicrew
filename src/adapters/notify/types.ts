export interface Notifier {
  send(text: string): Promise<{ ok: boolean; error?: string }>;
}
