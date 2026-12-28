import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { AIChat } from '../components/AIChat';
import { readSseStream } from '../deeptutor/readSseStream';
import { api } from '../services/api/core';

// The chat screen now streams via readSseStream (POST SSE). Mock that helper
// so tests drive token/done/error events without a network or fetch Reader.
vi.mock('../deeptutor/readSseStream', () => ({
  readSseStream: vi.fn(async (_url: string, _body: unknown, opts: { onEvent: (e: { event: string; data: unknown }) => void }) => {
    opts.onEvent({ event: 'token', data: { text: 'You have 3 pending assignments. ' } });
    opts.onEvent({ event: 'token', data: { text: 'Want a study plan?' } });
    opts.onEvent({ event: 'done', data: { message: 'You have 3 pending assignments. Want a study plan?', should_generate_plan: false } });
  }),
}));

const mockRead = vi.mocked(readSseStream);

// The panel loads on first open (it is not in the initial bundle), so opening is async.
async function openChat() {
  render(<AIChat />);
  fireEvent.click(screen.getByLabelText('Open AI assistant'));
  await screen.findByRole('complementary', { name: 'Assistant' });
}

describe('AIChat', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mockRead.mockImplementation(async (_url: string, _body: unknown, opts: { onEvent: (e: { event: string; data: unknown }) => void }) => {
      opts.onEvent({ event: 'token', data: { text: 'You have 3 pending assignments. ' } });
      opts.onEvent({ event: 'token', data: { text: 'Want a study plan?' } });
      opts.onEvent({ event: 'done', data: { message: 'You have 3 pending assignments. Want a study plan?', should_generate_plan: false } });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('starts collapsed and opens on the FAB click', async () => {
    render(<AIChat />);
    expect(screen.getByLabelText('Open AI assistant')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Open AI assistant'));
    expect(await screen.findByRole('heading', { name: 'Assistant' })).toBeInTheDocument();
    expect(screen.getByText(/Hi, I can answer questions/)).toBeInTheDocument();
  });

  it('returns focus to the assistant button when the panel is closed', async () => {
    await openChat();
    fireEvent.click(screen.getByLabelText('Close AI assistant'));
    expect(screen.getByLabelText('Open AI assistant')).toHaveFocus();
  });

  it('sends a message and renders the AI reply', async () => {
    await openChat();

    const input = screen.getByPlaceholderText('Ask about your study life…');
    fireEvent.change(input, { target: { value: 'What are my deadlines?' } });
    fireEvent.click(screen.getByLabelText('Send message'));

    await waitFor(() => expect(screen.getByText(/3 pending assignments/)).toBeInTheDocument());
    // The user's message should appear in the thread
    expect(screen.getByText('What are my deadlines?')).toBeInTheDocument();
    expect(mockRead).toHaveBeenCalledTimes(1);
    const [url, body] = mockRead.mock.calls[0] as unknown as [string, { message: string; history: unknown[] }];
    expect(url).toContain('/ai/chat/stream');
    expect(body.message).toBe('What are my deadlines?');
    expect(Array.isArray(body.history)).toBe(true);
  });

  it('shows the reply progressively as tokens arrive', async () => {
    let emit: ((e: { event: string; data: unknown }) => void) | null = null;
    mockRead.mockImplementation(async (_url: string, _body: unknown, opts: { onEvent: (e: { event: string; data: unknown }) => void }) => {
      emit = opts.onEvent;
      // Stream stays open until the test emits `done` via emit.
    });

    await openChat();
    const input = screen.getByPlaceholderText('Ask about your study life…');
    fireEvent.change(input, { target: { value: 'What are my deadlines?' } });
    fireEvent.click(screen.getByLabelText('Send message'));

    await waitFor(() => expect(emit).not.toBeNull());
    const onEvent = emit as unknown as (e: { event: string; data: unknown }) => void;

    act(() => {
      onEvent({ event: 'token', data: { text: 'First ' } });
    });
    await waitFor(() => expect(screen.getByText(/First/)).toBeInTheDocument());

    act(() => {
      onEvent({ event: 'token', data: { text: 'second' } });
    });
    await waitFor(() => expect(screen.getByText(/First second/)).toBeInTheDocument());

    act(() => {
      onEvent({ event: 'done', data: { message: 'First second', should_generate_plan: false } });
    });
    await waitFor(() => expect(screen.getByText(/First second/)).toBeInTheDocument());
    expect(screen.queryByText(/Assistant is typing/)).not.toBeInTheDocument();
  });

  it('shows an error state when the stream errors', async () => {
    mockRead.mockImplementation(async () => {
      throw new Error('provider exploded');
    });
    await openChat();
    const input = screen.getByPlaceholderText('Ask about your study life…');
    fireEvent.change(input, { target: { value: 'hello' } });
    fireEvent.click(screen.getByLabelText('Send message'));

    await waitFor(() => expect(screen.getByText(/check that the backend is running/i)).toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn't reach the assistant/i);
  });

  it('sends a quick prompt chip', async () => {
    await openChat();
    fireEvent.click(screen.getByText('Help'));
    await waitFor(() => expect(screen.getByText(/3 pending assignments/)).toBeInTheDocument());
  });

  it('sends the last 6 history turns to the stream', async () => {
    await openChat();
    // Seed a long thread via localStorage then remount: simpler to just send
    // several messages and inspect the final request body.
    const input = screen.getByPlaceholderText('Ask about your study life…');
    for (let i = 0; i < 8; i += 1) {
      fireEvent.change(input, { target: { value: `turn ${i}` } });
      fireEvent.click(screen.getByLabelText('Send message'));
      await waitFor(() => expect(screen.queryByText(/Assistant is typing/)).not.toBeInTheDocument());
    }
    const lastCall = mockRead.mock.calls[mockRead.mock.calls.length - 1] as unknown as [string, { history: { role: string; content: string }[] }];
    expect(lastCall[1].history.length).toBeLessThanOrEqual(6);
  });

  it('clear button also deletes server-side chat memory', async () => {
    const delSpy = vi.spyOn(api, 'del').mockResolvedValue({ ok: true, deleted: 3 } as never);
    await openChat();

    // Send one message so the thread has content and the clear button shows.
    const input = screen.getByPlaceholderText('Ask about your study life…');
    fireEvent.change(input, { target: { value: 'Remember this topic please' } });
    fireEvent.click(screen.getByLabelText('Send message'));
    await waitFor(() => expect(screen.getByText(/3 pending assignments/)).toBeInTheDocument());

    fireEvent.click(screen.getByLabelText('Clear chat history'));

    await waitFor(() => expect(delSpy).toHaveBeenCalledWith('/ai/chat/memory'));
    // Local thread is reset to just the welcome bubble.
    await waitFor(() => expect(screen.queryByText('Remember this topic please')).not.toBeInTheDocument());
    expect(screen.getByText(/Hi, I can answer questions/)).toBeInTheDocument();
  });
});
