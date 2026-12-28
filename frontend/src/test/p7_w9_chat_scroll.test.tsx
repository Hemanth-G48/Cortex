import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { AIChat } from '../components/AIChat';
import { readSseStream } from '../deeptutor/readSseStream';

vi.mock('../deeptutor/readSseStream', () => ({ readSseStream: vi.fn() }));

describe('PERF-5 AIChat scrolling', () => {
  beforeEach(() => localStorage.clear());

  it('p7_chat_scroll_not_per_token', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    // Run animation frames on demand so the test controls "one frame".
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length; });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames[id - 1] = () => {}; });
    let emit!: (e: { event: string; data: unknown }) => void;
    vi.mocked(readSseStream).mockImplementation(async (_u, _b, opts) => { emit = opts.onEvent as typeof emit; });

    render(<AIChat />);
    fireEvent.click(screen.getByLabelText('Open AI assistant'));
    // The panel loads on first open.
    fireEvent.change(await screen.findByPlaceholderText('Ask about your study life…'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByLabelText('Send message'));
    await waitFor(() => expect(typeof emit).toBe('function'));
    const flush = () => act(() => { frames.splice(0).forEach((cb) => cb(0)); });
    flush();
    scroll.mockClear();

    // 40 tokens arrive inside one frame.
    for (let i = 0; i < 40; i++) act(() => emit({ event: 'token', data: { text: `t${i} ` } }));
    flush();
    expect(scroll.mock.calls.length).toBeLessThanOrEqual(1);
    vi.unstubAllGlobals();
  });
});
