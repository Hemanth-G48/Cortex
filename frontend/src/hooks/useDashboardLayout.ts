import { useCallback, useState } from 'react';

/**
 * Dashboard section order and visibility (PERS-1).
 *
 * Store: localStorage. D-P7-01 prefers server preferences, but
 * `PUT /users/me/preferences` only accepts a fixed set of learning-profile
 * fields (`PreferencesRequest` in `routers/kb_personal.py`), so it cannot hold
 * a layout without a backend change. Default applied by the orchestrator,
 * owner not yet decided.
 */
export const DASH_SECTION_IDS = ['today', 'learning', 'productivity', 'life'] as const;
export type DashSectionId = (typeof DASH_SECTION_IDS)[number];

export interface DashboardLayout {
  order: DashSectionId[];
  hidden: DashSectionId[];
}

const STORAGE_KEY = 'cortex.dashboard.layout.v1';

const isId = (v: unknown): v is DashSectionId => DASH_SECTION_IDS.includes(v as DashSectionId);

const defaults = (): DashboardLayout => ({ order: [...DASH_SECTION_IDS], hidden: [] });

/** Drop unknown/duplicate ids and append any section the stored order omits. */
const sanitize = (raw: unknown): DashboardLayout => {
  const r = (raw ?? {}) as { order?: unknown; hidden?: unknown };
  const order = (Array.isArray(r.order) ? r.order : []).filter(isId);
  const unique = [...new Set(order)];
  const hidden = [...new Set((Array.isArray(r.hidden) ? r.hidden : []).filter(isId))];
  return { order: [...unique, ...DASH_SECTION_IDS.filter((id) => !unique.includes(id))], hidden };
};

const read = (): DashboardLayout => {
  try {
    const text = localStorage.getItem(STORAGE_KEY);
    return text ? sanitize(JSON.parse(text)) : defaults();
  } catch {
    return defaults();
  }
};

const write = (layout: DashboardLayout) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // Storage full or blocked: the layout still works for this visit.
  }
};

export const useDashboardLayout = () => {
  const [layout, setLayout] = useState<DashboardLayout>(read);

  const update = useCallback((next: (cur: DashboardLayout) => DashboardLayout) => {
    setLayout((cur) => {
      const value = next(cur);
      write(value);
      return value;
    });
  }, []);

  const move = useCallback(
    (id: DashSectionId, dir: 'up' | 'down') =>
      update((cur) => {
        const i = cur.order.indexOf(id);
        const j = dir === 'up' ? i - 1 : i + 1;
        if (i < 0 || j < 0 || j >= cur.order.length) return cur;
        const order = [...cur.order];
        [order[i], order[j]] = [order[j], order[i]];
        return { ...cur, order };
      }),
    [update],
  );

  const setHidden = useCallback(
    (id: DashSectionId, hide: boolean) =>
      update((cur) => ({ ...cur, hidden: hide ? [...new Set([...cur.hidden, id])] : cur.hidden.filter((h) => h !== id) })),
    [update],
  );

  const reset = useCallback(() => update(defaults), [update]);

  return { layout, move, setHidden, reset };
};
