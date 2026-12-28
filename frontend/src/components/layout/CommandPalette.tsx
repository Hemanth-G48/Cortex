import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { buildCommands, filterCommands, hitPath, pushRecent, readRecent, type Command, type CommandGroup } from '../../app/commands';
import { showKeys } from '../../app/shortcuts';
import { on } from '../../data/events';
import { Search } from '../../design/icons';
import { Button, cx } from '../../design/ui';
import { useOnline } from '../../hooks/useOnline';
import { useProfile } from '../../hooks/useProfile';
import { endpoints, type GlobalSearchHit } from '../../services/api';
import { Modal } from '../shared/Modal';
import './command-palette.css';

const DOMAIN_LABELS: Record<string, string> = {
  vault: 'Vault',
  materials: 'Materials',
  subjects: 'Subjects',
  units: 'Units',
  tasks: 'Tasks',
  assignments: 'Assignments',
  notes: 'Notes',
};
const DEBOUNCE_MS = 250;
const MAX_COMMANDS = 8;
const GROUP_ORDER: CommandGroup[] = ['Go to', 'Create', 'Assistant', 'Appearance', 'App'];

type Row = { key: string; group: string; title: string; hint?: string; snippet?: string; icon?: Command['icon']; run: () => void };
type Search = { status: 'idle' | 'loading' | 'ready' | 'error'; groups: Record<string, GlobalSearchHit[]> };

/**
 * Command palette: jump to any hub or tab, run a command, or search the vault / curriculum / tasks.
 * Opens on Mod+K, Ctrl+Shift+K and the `shell:palette` event; self-listening so it works mounted anywhere.
 * It is built on shared/Modal (portal, Tab trap, Escape, focus returns to the opener).
 */
export const CommandPalette = () => {
  const navigate = useNavigate();
  const online = useOnline();
  const { profile } = useProfile();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'k' || !(e.ctrlKey || e.metaKey)) return;
      if (e.altKey) return;
      // Dispatched on `window` by some callers, so the target is not always an element.
      if (e.target instanceof Element && e.target.closest('[data-shortcuts="off"]')) return;
      // Another dialog owns the keyboard (the palette itself counts as owning it, so it toggles).
      const modal = document.querySelector('[aria-modal="true"]:not(.palette)');
      if (modal) return;
      e.preventDefault();
      setOpen((o) => !o);
    };
    window.addEventListener('keydown', onKey);
    const off = on('shell:palette', () => setOpen(true));
    return () => {
      window.removeEventListener('keydown', onKey);
      off();
    };
  }, []);

  if (!open) return null;
  return <PaletteBody onClose={close} navigate={navigate} online={online} isAdmin={!!profile?.is_admin} />;
};

interface BodyProps {
  onClose: () => void;
  navigate: (to: string) => void;
  online: boolean;
  isAdmin: boolean;
}

function PaletteBody({ onClose, navigate, online, isAdmin }: BodyProps) {
  const listId = useId();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [search, setSearch] = useState<Search>({ status: 'idle', groups: {} });
  const [retry, setRetry] = useState(0);
  const seq = useRef(0);
  const q = query.trim();

  const all = useMemo(() => buildCommands({ isAdmin, dev: import.meta.env.DEV }), [isAdmin]);

  // Debounced server search. A sequence number drops answers that arrive after a newer query.
  useEffect(() => {
    if (!q || !online) {
      seq.current++;
      setSearch({ status: 'idle', groups: {} });
      return;
    }
    const mine = ++seq.current;
    setSearch((s) => ({ status: 'loading', groups: s.groups }));
    const t = setTimeout(() => {
      endpoints.search
        .global(q)
        .then((res) => {
          if (seq.current === mine) setSearch({ status: 'ready', groups: res.groups ?? {} });
        })
        .catch(() => {
          if (seq.current === mine) setSearch({ status: 'error', groups: {} });
        });
    }, DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [q, online, retry]);

  const runCommand = useCallback(
    (c: Command) => {
      pushRecent(c.id);
      onClose();
      c.run({ navigate, query: q });
    },
    [navigate, onClose, q],
  );

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    const toRow = (c: Command, group: string): Row => ({ key: `c:${c.id}`, group, title: c.title, hint: c.hint, icon: c.icon, run: () => runCommand(c) });
    if (!q) {
      const byId = new Map(all.map((c) => [c.id, c]));
      const recent = readRecent().map((id) => byId.get(id)).filter((c): c is Command => !!c && (online || !c.needsNetwork) && !c.needsQuery);
      for (const c of recent) out.push(toRow(c, 'Recent'));
      const seen = new Set(recent.map((c) => c.id));
      for (const g of GROUP_ORDER) {
        const items = filterCommands(all, '', online).filter((c) => c.group === g && !seen.has(c.id));
        // The idle list stays short: hubs only (tabs are one keystroke away by typing).
        for (const c of g === 'Go to' ? items.filter((i) => i.id.split(':').length === 2) : items) out.push(toRow(c, g));
      }
      return out;
    }
    for (const c of filterCommands(all, q, online).slice(0, MAX_COMMANDS)) out.push(toRow(c, 'Commands'));
    for (const [domain, hits] of Object.entries(search.groups)) {
      for (const hit of hits) {
        out.push({
          key: `h:${domain}:${hit.id}`,
          group: DOMAIN_LABELS[domain] ?? domain,
          title: hit.title,
          snippet: hit.snippet,
          run: () => {
            onClose();
            navigate(hitPath(hit, q));
          },
        });
      }
    }
    return out;
  }, [all, q, online, search.groups, runCommand, onClose, navigate]);

  useEffect(() => setActive(0), [q]);
  const current = Math.min(active, Math.max(rows.length - 1, 0));
  const activeId = rows[current] ? `${listId}-${current}` : undefined;
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!rows.length) return;
      setActive((a) => (e.key === 'ArrowDown' ? (a + 1) % rows.length : (a - 1 + rows.length) % rows.length));
    } else if (e.key === 'Home' || e.key === 'End') {
      if (!rows.length) return;
      e.preventDefault();
      setActive(e.key === 'Home' ? 0 : rows.length - 1);
    } else if (e.key === 'Enter' && rows[current]) {
      e.preventDefault();
      rows[current].run();
    }
  };

  let lastGroup = '';
  return (
    <Modal title="Global search" onClose={onClose} className="palette" overlayClassName="palette-overlay">
      <div className="palette-search">
        <Search size={16} aria-hidden="true" className="palette-search-icon" />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={activeId}
          aria-autocomplete="list"
          aria-label="Global search query"
          className="palette-input"
          placeholder="Jump to a page, run a command, or search…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          autoComplete="off"
          spellCheck={false}
        />
        {search.status === 'loading' && <span className="palette-busy" role="status">Searching…</span>}
        <kbd className="palette-kbd">Esc</kbd>
      </div>

      <ul id={listId} role="listbox" aria-label="Results" className="palette-list">
        {rows.map((r, i) => {
          const head = r.group !== lastGroup;
          lastGroup = r.group;
          const Icon = r.icon;
          return (
            <li key={r.key} role="presentation">
              {head && <div className="palette-group" aria-hidden="true">{r.group}</div>}
              <div
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === current}
                className={cx('palette-item', i === current && 'is-active')}
                onMouseMove={() => i !== current && setActive(i)}
                onClick={r.run}
              >
                {Icon && <Icon size={16} aria-hidden="true" className="palette-item-icon" />}
                <span className="palette-item-main">
                  <span className="palette-item-title">{r.title}</span>
                  {r.snippet && <span className="palette-item-snippet">{r.snippet}</span>}
                </span>
                {r.hint && <span className="palette-item-hint">{r.hint}</span>}
              </div>
            </li>
          );
        })}
      </ul>

      <div className="palette-status" aria-live="polite">
        {!online && q && <p>You are offline. Pages and commands still work; search needs a connection.</p>}
        {online && search.status === 'error' && (
          <p className="palette-error" role="alert">
            Search could not be reached.{' '}
            <Button variant="ghost" size="sm" onClick={() => setRetry((n) => n + 1)}>Retry</Button>
          </p>
        )}
        {q && search.status === 'ready' && Object.keys(search.groups).length === 0 && <p>No search results for “{q}”.</p>}
        {!q && <p>Type to search your vault, curriculum, tasks and assignments. {showKeys('Mod+K')} opens this from anywhere.</p>}
      </div>
    </Modal>
  );
}
