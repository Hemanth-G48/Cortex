// Open-the-Assistant channel (F3). The C-owned `utils/aiChatBus` only toggles; the command palette
// and other entry points call `openAIChat(prompt?)` to open the panel and, optionally, prefill the composer.
// Kept out of AIChat.tsx so importing it does not pull the panel into callers.

export type OpenListener = (prompt?: string) => void;
const listeners = new Set<OpenListener>();

export const onAIChatOpen = (fn: OpenListener) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/** Open the Assistant panel. With a prompt the composer is prefilled (never auto-sent: a send spends AI budget). */
export const openAIChat = (prompt?: string) => {
  listeners.forEach((l) => l(prompt));
};
