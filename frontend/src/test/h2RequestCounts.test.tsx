import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { renderInHub } from './renderInHub';
import { LifePlannerDashboard } from '../pages/LifePlannerDashboard';
import { LifeAreas } from '../pages/LifeAreas';
import { Journal } from '../pages/Journal';
import { SleepScreen } from '../pages/SleepScreen';
import { FitnessHubDashboard } from '../pages/FitnessHubDashboard';
import { Fitness } from '../pages/Fitness';
import { clearCache } from '../data/cache';

// Answers every GET with an object whose list-ish fields are empty, and records the URL.
const calls: string[] = [];
const body = (url: string): unknown => {
  if (/life-planner\/summary/.test(url)) return { daily_log_today: { time_focused: 0 } };
  if (/sleep\/summary/.test(url)) return { week: [], target_hours: 8, avg_hours: null, nights_under_target: 0, last_night: null };
  if (/fitness-hub\/summary/.test(url)) return { weight_goal: null, pr_tracker: [], membership: null, diet_plans: [], expenses_summary: { total: 0, by_category: {} }, weekly_split: {}, muscle_groups: [], spec_habits: [] };
  if (/quest-centre\/board/.test(url)) return { characters: { level: 1, total_xp: 0 } };
  if (/enrollment\/summary/.test(url)) return { subjects: [] };
  if (/mood\/analytics/.test(url)) return { total_entries: 0, distribution: [], dominant_mood: null, avg_energy: null };
  if (/eisenhower/.test(url)) return { urgent_important: [], important_not_urgent: [], urgent_not_important: [], not_important: [] };
  if (/summary|stats|overview|analytics|weekly-review|\/board$/.test(url)) return {};
  return [];
};

beforeEach(() => {
  calls.length = 0;
  clearCache();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (!init?.method || init.method === 'GET') calls.push(String(url).replace(/^\/api/, ''));
    return new Response(JSON.stringify(body(String(url))), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

const tabs: Array<[string, () => ReactElement, string, string?]> = [
  ['planner', () => <LifePlannerDashboard />, 'planner'],
  ['areas', () => <LifeAreas />, 'areas'],
  ['journal', () => <Journal />, 'journal'],
  ['sleep', () => <SleepScreen />, 'sleep'],
  ['fitness dashboard', () => <FitnessHubDashboard />, 'fitness'],
  ['fitness workouts', () => <Fitness />, 'fitness', 'workouts'],
];

describe('Life hub tabs: every GET is made once on mount (no duplicate requests)', () => {
  it.each(tabs)('%s', async (_name, ui, tab, view) => {
    renderInHub(ui(), { hub: 'life', tab, view });
    await new Promise((r) => setTimeout(r, 400));
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    const dupes = calls.filter((u, i) => calls.indexOf(u) !== i);
    // eslint-disable-next-line no-console
    console.log(`REQCOUNT ${_name}: ${calls.length} GETs, ${dupes.length} duplicates ${JSON.stringify(dupes)}`);
    expect(dupes).toEqual([]);
  });
});
