/**
 * The command palette's command table. Pure data plus two helpers, so each command can be tested on its own
 * (test/commands.test.ts calls every `run`). Commands run with the router's `navigate`; everything else goes
 * through the typed event bus or an existing module, never a new request.
 */
import type { LucideIcon } from '../design/icons';
import { invalidateAll } from '../data/cache';
import { emit } from '../data/events';
import { Monitor, Moon, Plus, RefreshCw, Search, Sun } from '../design/icons';
import { setThemePref } from '../design/theme';
import { openAIChat } from '../components/assistant/assistantBus';
import { FALLBACK_ICON, HUB_ICONS, Keyboard, PanelLeft, Sparkles } from '../components/layout/navIcons';
import { toggleSidebar } from '../hooks/useSidebar';
import { HUBS } from './nav';
import { showKeys } from './shortcuts';
import type { GlobalSearchHit } from '../services/api';

export interface CommandCtx {
  navigate: (to: string) => void;
  /** What the person typed (already trimmed). Empty when the palette is showing its idle list. */
  query: string;
}

export type CommandGroup = 'Go to' | 'Create' | 'Assistant' | 'Appearance' | 'App';

export interface Command {
  id: string;
  title: string;
  group: CommandGroup;
  icon: LucideIcon;
  /** Extra words that match the query (old page names, synonyms). Not shown. */
  keywords?: string;
  /** Right-aligned text: the shortcut or the destination. */
  hint?: string;
  /** Hidden while offline: the command needs the backend. */
  needsNetwork?: boolean;
  /** Only offered when the query is not empty (it acts on the query). */
  needsQuery?: boolean;
  /** Takes the typed text as its input, so it is offered for ANY query (listed after the real matches). */
  actsOnQuery?: boolean;
  run: (ctx: CommandCtx) => void;
}

export interface CommandEnv {
  isAdmin: boolean;
  dev: boolean;
}

const tabUrl = (path: string, tab: string): string => `${path}?tab=${tab}`;

/** One entry per hub, and one per real tab of a hub (`Courses › Timetable`). */
function navCommands(env: CommandEnv): Command[] {
  const out: Command[] = [];
  for (const hub of HUBS) {
    const icon = HUB_ICONS[hub.id] ?? FALLBACK_ICON;
    out.push({ id: `go:${hub.id}`, title: hub.label, group: 'Go to', icon, hint: hub.path, run: ({ navigate }) => navigate(hub.path) });
    for (const tab of hub.tabs) {
      if (tab.planned || (tab.adminOnly && !env.isAdmin)) continue;
      out.push({
        id: `go:${hub.id}:${tab.id}`,
        title: `${hub.label} › ${tab.label}`,
        group: 'Go to',
        icon,
        keywords: tab.legacyPaths.map((p) => p.replace(/[/-]/g, ' ')).join(' '),
        hint: tabUrl(hub.path, tab.id),
        run: ({ navigate }) => navigate(tabUrl(hub.path, tab.id)),
      });
    }
  }
  if (env.dev) out.push({ id: 'go:design-system', title: 'Design system', group: 'Go to', icon: Sparkles, hint: '/design-system', run: ({ navigate }) => navigate('/design-system') });
  return out;
}

export function buildCommands(env: CommandEnv): Command[] {
  return [
    ...navCommands(env),
    { id: 'new:task', title: 'New task', group: 'Create', icon: Plus, keywords: 'add todo capture', hint: showKeys('Ctrl+Shift+A'), run: () => emit('shell:capture', { kind: 'task' }) },
    { id: 'new:assignment', title: 'New assignment', group: 'Create', icon: Plus, keywords: 'add homework capture', run: () => emit('shell:capture', { kind: 'assignment' }) },
    { id: 'new:note', title: 'New note', group: 'Create', icon: Plus, keywords: 'add write capture', run: () => emit('shell:capture', { kind: 'note' }) },
    { id: 'ai:ask', title: 'Ask the Assistant', group: 'Assistant', icon: Sparkles, keywords: 'ai chat question', hint: showKeys('Mod+J'), needsNetwork: true, actsOnQuery: true, run: ({ query }) => openAIChat(query || undefined) },
    { id: 'search:vault', title: 'Search the vault for this text', group: 'Assistant', icon: Search, keywords: 'deep knowledge base notes', needsNetwork: true, needsQuery: true, actsOnQuery: true, run: ({ navigate, query }) => navigate(`/knowledge-base?tab=search&q=${encodeURIComponent(query)}`) },
    { id: 'theme:light', title: 'Theme: light', group: 'Appearance', icon: Sun, keywords: 'appearance mode', run: () => setThemePref('light') },
    { id: 'theme:dark', title: 'Theme: dark', group: 'Appearance', icon: Moon, keywords: 'appearance mode night', run: () => setThemePref('dark') },
    { id: 'theme:system', title: 'Theme: match system', group: 'Appearance', icon: Monitor, keywords: 'appearance mode auto', run: () => setThemePref('system') },
    { id: 'app:sidebar', title: 'Collapse or expand the sidebar', group: 'App', icon: PanelLeft, keywords: 'rail menu', hint: '[', run: () => toggleSidebar() },
    { id: 'app:shortcuts', title: 'Keyboard shortcuts', group: 'App', icon: Keyboard, keywords: 'keys help', hint: '?', run: () => emit('shell:shortcuts') },
    { id: 'app:reload', title: 'Reload data', group: 'App', icon: RefreshCw, keywords: 'refresh refetch', needsNetwork: true, run: () => invalidateAll() },
  ];
}

/** Rank a command for a query: 0 = no match. Every word must appear in the title or keywords. */
export function scoreCommand(c: Command, query: string): number {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return 1;
  const title = c.title.toLowerCase();
  const hay = `${title} ${(c.keywords ?? '').toLowerCase()}`;
  if (!words.every((w) => hay.includes(w))) return 0;
  const first = words[0];
  if (title === query.toLowerCase()) return 5;
  if (title.startsWith(first)) return 4;
  if (title.split(/[\s›]+/).some((t) => t.startsWith(first))) return 3;
  return 2;
}

export function filterCommands(all: Command[], query: string, online: boolean): Command[] {
  const q = query.trim();
  return all
    .filter((c) => (online || !c.needsNetwork) && (!c.needsQuery || q))
    // A command that takes the typed text as input matches any query, but ranks below a real title match.
    .map((c) => ({ c, s: scoreCommand(c, q) || (c.actsOnQuery && q ? 0.5 : 0) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.c);
}

/** The backend's hit `url` values do not match the routes, so map by domain here (change request CR-C2-5). */
export function hitPath(hit: Pick<GlobalSearchHit, 'domain' | 'id'>, query: string): string {
  switch (hit.domain) {
    case 'tasks': return '/tasks';
    case 'assignments': return '/assignments';
    case 'notes': return '/knowledge-base?tab=notes';
    case 'subjects': return `/subjects/${hit.id}`;
    case 'units': return `/units/${hit.id}`;
    case 'materials': return '/subjects';
    case 'vault':
    default: return `/knowledge-base?tab=search&q=${encodeURIComponent(query)}`;
  }
}

const RECENT_KEY = 'cortex.palette.recent';
const RECENT_MAX = 5;

export function readRecent(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function pushRecent(id: string): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...readRecent().filter((x) => x !== id)].slice(0, RECENT_MAX)));
  } catch {
    /* private mode / quota: recents are a nicety */
  }
}
