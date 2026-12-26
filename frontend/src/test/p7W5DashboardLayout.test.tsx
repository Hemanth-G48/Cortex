import { describe, it, expect, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { DASH_SECTION_IDS, useDashboardLayout } from '../hooks/useDashboardLayout';

beforeEach(() => localStorage.clear());

describe('useDashboardLayout (PERS-1)', () => {
  it('p7_dashboard_layout_defaults_for_new_user', () => {
    const { result } = renderHook(() => useDashboardLayout());
    expect(result.current.layout.order).toEqual(['today', 'learning', 'productivity', 'life']);
    expect(result.current.layout.hidden).toEqual([]);
    expect(DASH_SECTION_IDS).toHaveLength(4);
  });

  it('p7_dashboard_layout_persists_after_remount', () => {
    const first = renderHook(() => useDashboardLayout());
    act(() => first.result.current.move('life', 'up'));
    act(() => first.result.current.setHidden('learning', true));
    first.unmount();

    const second = renderHook(() => useDashboardLayout());
    expect(second.result.current.layout.order).toEqual(['today', 'learning', 'life', 'productivity']);
    expect(second.result.current.layout.hidden).toEqual(['learning']);
  });

  it('p7_dashboard_layout_reset_restores_defaults', () => {
    const { result } = renderHook(() => useDashboardLayout());
    act(() => result.current.move('life', 'up'));
    act(() => result.current.setHidden('today', true));
    act(() => result.current.reset());
    expect(result.current.layout.order).toEqual(['today', 'learning', 'productivity', 'life']);
    expect(result.current.layout.hidden).toEqual([]);
    expect(renderHook(() => useDashboardLayout()).result.current.layout.hidden).toEqual([]);
  });

  it('ignores unreadable stored data and unknown ids, and appends sections it does not list', () => {
    localStorage.setItem('cortex.dashboard.layout.v1', '{not json');
    expect(renderHook(() => useDashboardLayout()).result.current.layout.order).toHaveLength(4);

    localStorage.setItem(
      'cortex.dashboard.layout.v1',
      JSON.stringify({ order: ['life', 'bogus', 'today'], hidden: ['bogus', 'life'] }),
    );
    const { result } = renderHook(() => useDashboardLayout());
    expect(result.current.layout.order).toEqual(['life', 'today', 'learning', 'productivity']);
    expect(result.current.layout.hidden).toEqual(['life']);
  });

  it('does not move the first section up or the last section down', () => {
    const { result } = renderHook(() => useDashboardLayout());
    act(() => result.current.move('today', 'up'));
    act(() => result.current.move('life', 'down'));
    expect(result.current.layout.order).toEqual(['today', 'learning', 'productivity', 'life']);
  });
});
