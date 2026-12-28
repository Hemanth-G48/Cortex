import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { onAIChatToggle } from '../utils/aiChatBus';
import { onAIChatOpen } from './assistant/assistantBus';
import './assistant/assistant.css';

// The panel (design primitives, stream code) loads on first open; until then only this button is in the bundle.
const AssistantPanel = lazy(() => import('./assistant/AssistantPanel').then((m) => ({ default: m.AssistantPanel })));

/**
 * The Assistant: opens from its button, Ctrl/Cmd+J, the shell's toggle bus or `openAIChat(prompt?)`.
 * Focus returns to the button when the panel closes.
 */
export const AIChat = () => {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [prompt, setPrompt] = useState<{ text: string; n: number } | null>(null);
  const fabRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);

  const show = (o: boolean) => {
    if (o) setLoaded(true);
    setOpen(o);
  };

  useEffect(() => {
    const toggle = () => setOpen((o) => { if (!o) setLoaded(true); return !o; });
    const offToggle = onAIChatToggle(toggle);
    const offOpen = onAIChatOpen((text) => {
      setLoaded(true);
      setOpen(true);
      if (text) setPrompt((p) => ({ text, n: (p?.n ?? 0) + 1 }));
    });
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        toggle();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      offToggle();
      offOpen();
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  useEffect(() => {
    if (wasOpen.current && !open) fabRef.current?.focus();
    wasOpen.current = open;
  }, [open]);

  return (
    <>
      {loaded && (
        <Suspense fallback={null}>
          <AssistantPanel open={open} onClose={() => show(false)} prompt={prompt} />
        </Suspense>
      )}
      {!open && (
        <button ref={fabRef} type="button" className="asst-fab" onClick={() => show(true)} aria-label="Open AI assistant" title="Assistant (Ctrl+J)">
          Assistant
        </button>
      )}
    </>
  );
};
