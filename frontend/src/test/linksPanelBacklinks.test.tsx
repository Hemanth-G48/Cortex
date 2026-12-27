import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LinksPanel } from '../components/kb/library/DocumentLinksPanel';
import type { KbLinksResponse } from '../services/api';
import { readCss } from './cssTokens';

const noop = vi.fn();
const base = {
  busy: false, onSearch: noop, onCreate: noop, onDeleteEdge: noop, onOpenDocument: noop,
  linksStatus: 'ready' as const, onRetryLinks: noop, moreBacklinks: [], moreBusy: false, onLoadMoreBacklinks: noop,
};
const bl = (id: number, title: string) => ({ id, edge_id: id * 10, title, path: `${title}.md`, relation: 'BACKLINK' });
const links = (over: Partial<KbLinksResponse> = {}): KbLinksResponse => ({ document_id: 1, concepts: [], related: [], ...over });

describe('LinksPanel backlinks', () => {
  it('lists incoming links and opens the source note', () => {
    const onOpenDocument = vi.fn();
    render(<LinksPanel {...base} links={links({ backlinks: [bl(7, 'Firewall Fundamentals')], backlinks_total: 1 })} onOpenDocument={onOpenDocument} />);
    expect(screen.getByText('Linked from (1)')).toBeTruthy();
    fireEvent.click(screen.getByText('Firewall Fundamentals'));
    expect(onOpenDocument).toHaveBeenCalledWith(7);
  });

  it('draws the backlink entry without an outlined border (F-21)', () => {
    render(<LinksPanel {...base} links={links({ backlinks: [bl(7, 'Overfitting')], backlinks_total: 1 })} />);
    // The stylesheet rule for the entry button draws no border (it was inline `borderStyle: none`).
    expect(screen.getByText('Overfitting')).toHaveClass('sb-item-title');
    expect(/\.sb-item-title\s*\{[^}]*border:\s*0/.test(readCss('../components/kb/secondBrain.css'))).toBe(true);
  });

  it('shows the empty state only for a successful empty response', () => {
    render(<LinksPanel {...base} links={links({ backlinks: [], backlinks_total: 0 })} />);
    expect(screen.getByText('No other notes link to this one.')).toBeTruthy();
  });

  it('shows loading, not empty, while the request is in flight', () => {
    render(<LinksPanel {...base} links={null} linksStatus="loading" />);
    expect(screen.getByText('Loading backlinks…')).toBeTruthy();
    expect(screen.queryByText('No other notes link to this one.')).toBeNull();
  });

  it('shows an error with Retry (never the empty state) when the fetch failed', () => {
    const onRetryLinks = vi.fn();
    render(<LinksPanel {...base} links={null} linksStatus="error" onRetryLinks={onRetryLinks} />);
    expect(screen.getByRole('alert').textContent).toContain('Could not load links');
    expect(screen.queryByText('No other notes link to this one.')).toBeNull();
    fireEvent.click(screen.getByText('Retry'));
    expect(onRetryLinks).toHaveBeenCalledTimes(1);
  });

  it('pages hub notes: shows first page + extra, offers Show more with the remainder', () => {
    const onLoadMoreBacklinks = vi.fn();
    render(
      <LinksPanel {...base} links={links({ backlinks: [bl(1, 'A'), bl(2, 'B')], backlinks_total: 5 })}
        moreBacklinks={[bl(3, 'C')]} onLoadMoreBacklinks={onLoadMoreBacklinks} />,
    );
    expect(screen.getByText('Linked from (5)')).toBeTruthy();
    expect(screen.getByText('C')).toBeTruthy();
    fireEvent.click(screen.getByText('Show more (2 left)'));
    expect(onLoadMoreBacklinks).toHaveBeenCalledTimes(1);
  });
});
