/**
 * Typed app events. Replaces the ad-hoc `window` CustomEvents (and the
 * `onHabitChange` export that coupled two page files): new code emits and
 * listens here, never on `window`.
 *
 * `habits:changed` is also dispatched on `window` for the legacy listeners in
 * `pages/HabitTracker.tsx` / `VaultDashboard.tsx` until D2/D3 switch to this
 * module; those files own that migration.
 *
 * Browser storage keys in use (documented so packages do not collide):
 *   cortex-theme, cortex-accent          design/theme.ts
 *   cortex.sidebar                       C2 sidebar: { collapsed, closed: string[] } (hooks/useSidebar.ts)
 *   cortex.palette.recent                C2 command palette: last 5 command ids
 *   (page-specific keys stay with their page; add new shared keys here)
 */
export interface AppEvents {
  'habits:changed': undefined;
  'tasks:changed': undefined;
  'profile:changed': undefined;
  /** Shell chrome (C2): any entry point (top bar, shortcut, palette) asks the shell to open an overlay. */
  'shell:palette': undefined;
  'shell:capture': { kind?: 'task' | 'assignment' | 'note' } | undefined;
  'shell:shortcuts': undefined;
}

type Handler<K extends keyof AppEvents> = (payload: AppEvents[K]) => void;

const handlers = new Map<keyof AppEvents, Set<Handler<keyof AppEvents>>>();

export function on<K extends keyof AppEvents>(name: K, handler: Handler<K>): () => void {
  const set = handlers.get(name) ?? new Set();
  set.add(handler as Handler<keyof AppEvents>);
  handlers.set(name, set);
  return () => { set.delete(handler as Handler<keyof AppEvents>); };
}

export function emit<K extends keyof AppEvents>(name: K, payload?: AppEvents[K]): void {
  handlers.get(name)?.forEach((h) => h(payload as never));
  if (name === 'habits:changed') window.dispatchEvent(new CustomEvent('habits:changed'));
}
