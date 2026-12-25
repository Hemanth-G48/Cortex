import { describe, it, expect, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ClipScroller } from '../components/shared/ClipScroller';

// F-08 / F-07: horizontal card strips clip their cards with no affordance. The strip must be a named,
// keyboard-focusable region, and it must mark which edge is clipped so CSS can fade that edge.
// jsdom has no layout, so the scroll geometry is stubbed.
let scrollLeft = 0;
const geometry = { scrollWidth: 500, clientWidth: 300 };

const defineGetter = (prop: string, get: () => number) =>
  Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get });

// The stylesheet side: the fade must follow the data-clip-* markers and the region needs a focus ring.
// Pixel proof lives in the QA harness; this checks the rules exist.
describe('ClipScroller styles (F-08, F-07)', () => {
  it('theme.css fades the clipped side of both card strips and rings them when focused', async () => {
    // @ts-expect-error the app tsconfig has no Node types; this test only runs under Node.
    const { readFileSync } = await import('node:fs');
    // A variable path keeps Vite from rewriting the URL into an asset.
    const rel = '../styles/theme.css';
    const css = readFileSync(new URL(rel, import.meta.url), 'utf8') as string;
    expect(css).toMatch(/\.ht-habit-scroll\[data-clip-end='true'\][^{]*\{[^}]*mask-image/);
    expect(css).toMatch(/\.fh-split-scroll\[data-clip-start='true'\][^{]*\{[^}]*mask-image/);
    expect(css).toMatch(/\.fh-split-scroll:focus-visible\s*\{[^}]*outline:\s*2px solid/);
  });
});

describe('ClipScroller (F-08, F-07)', () => {
  afterEach(() => {
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollWidth;
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth;
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollLeft;
    scrollLeft = 0;
  });

  it('is a named, keyboard-focusable region carrying the strip class', () => {
    render(<ClipScroller className="ht-habit-scroll" label="Habit cards"><div>card</div></ClipScroller>);
    const region = screen.getByRole('region', { name: 'Habit cards' });
    expect(region).toHaveClass('ht-habit-scroll');
    expect(region).toHaveAttribute('tabindex', '0');
  });

  it('marks the clipped end, then both edges as the strip is scrolled', () => {
    defineGetter('scrollWidth', () => geometry.scrollWidth);
    defineGetter('clientWidth', () => geometry.clientWidth);
    defineGetter('scrollLeft', () => scrollLeft);
    render(<ClipScroller className="ht-habit-scroll" label="Habit cards"><div>card</div></ClipScroller>);
    const region = screen.getByRole('region', { name: 'Habit cards' });
    expect(region.dataset.clipStart).toBe('false');
    expect(region.dataset.clipEnd).toBe('true');

    scrollLeft = 200;
    act(() => { fireEvent.scroll(region); });
    expect(region.dataset.clipStart).toBe('true');
    expect(region.dataset.clipEnd).toBe('false');
  });

  it('marks neither edge when the content fits', () => {
    geometry.scrollWidth = 300;
    defineGetter('scrollWidth', () => geometry.scrollWidth);
    defineGetter('clientWidth', () => geometry.clientWidth);
    defineGetter('scrollLeft', () => 0);
    render(<ClipScroller className="fh-split-scroll" label="Weekly split"><div>day</div></ClipScroller>);
    const region = screen.getByRole('region', { name: 'Weekly split' });
    expect(region.dataset.clipStart).toBe('false');
    expect(region.dataset.clipEnd).toBe('false');
    geometry.scrollWidth = 500;
  });
});
