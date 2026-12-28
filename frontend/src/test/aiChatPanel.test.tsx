import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { AIChat } from '../components/AIChat';
import { openAIChat } from '../components/assistant/assistantBus';
import { toggleAIChat } from '../utils/aiChatBus';
import { readSseStream } from '../deeptutor/readSseStream';

vi.mock('../deeptutor/readSseStream', () => ({ readSseStream: vi.fn() }));
const mockRead = vi.mocked(readSseStream);

// The panel loads on first open, so opening is async.
const open = async () => {
  render(<AIChat />);
  fireEvent.click(screen.getByLabelText('Open AI assistant'));
  await screen.findByRole('complementary', { name: 'Assistant' });
};

describe('Assistant panel semantics (F3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('is a non-modal region named Assistant, not a dialog, with focus in the composer on open', async () => {
    await open();
    expect(screen.getByRole('complementary', { name: 'Assistant' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('Ask about your study life…')).toHaveFocus();
  });

  it('closed, only the button is rendered: the panel is not loaded until first opened', () => {
    render(<AIChat />);
    expect(screen.getByLabelText('Open AI assistant')).toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Ask about your study life…')).not.toBeInTheDocument();
  });

  it('Escape closes it from inside and returns focus to the opening button', async () => {
    await open();
    fireEvent.keyDown(screen.getByPlaceholderText('Ask about your study life…'), { key: 'Escape' });
    expect(screen.queryByRole('complementary', { name: 'Assistant' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Open AI assistant')).toHaveFocus();
  });

  it('Escape pressed outside the panel does not close it', async () => {
    await open();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByRole('complementary', { name: 'Assistant' })).toBeInTheDocument();
  });

  it('Ctrl+J and Cmd+J toggle it, including while typing', async () => {
    await open();
    fireEvent.keyDown(screen.getByPlaceholderText('Ask about your study life…'), { key: 'j', ctrlKey: true });
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'j', metaKey: true });
    expect(screen.getByRole('complementary', { name: 'Assistant' })).toBeInTheDocument();
  });

  it('the shell toggle bus still opens and closes it', async () => {
    render(<AIChat />);
    act(() => toggleAIChat());
    expect(await screen.findByRole('complementary', { name: 'Assistant' })).toBeInTheDocument();
    act(() => toggleAIChat());
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });

  it('keeps the unsent draft when the panel is closed and reopened', async () => {
    await open();
    fireEvent.change(screen.getByPlaceholderText('Ask about your study life…'), { target: { value: 'half a question' } });
    fireEvent.click(screen.getByLabelText('Close AI assistant'));
    fireEvent.click(screen.getByLabelText('Open AI assistant'));
    expect(screen.getByPlaceholderText('Ask about your study life…')).toHaveValue('half a question');
  });

  it('openAIChat(prompt) opens the panel and prefills the composer without sending', async () => {
    render(<AIChat />);
    act(() => openAIChat('What is due this week?'));
    expect(await screen.findByPlaceholderText('Ask about your study life…')).toHaveValue('What is due this week?');
    expect(mockRead).not.toHaveBeenCalled();
    act(() => openAIChat());
    expect(screen.getByRole('complementary', { name: 'Assistant' })).toBeInTheDocument();
  });

  it('Stop ends the reply and keeps the partial text as a finished message', async () => {
    mockRead.mockImplementation(async (_u, _b, opts) => {
      opts.onEvent({ event: 'token', data: { text: 'Partial answer' } });
      await new Promise((_, reject) => opts.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    });
    await open();
    fireEvent.change(screen.getByPlaceholderText('Ask about your study life…'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByLabelText('Send message'));
    fireEvent.click(await screen.findByLabelText('Stop generating'));
    await waitFor(() => expect(screen.getByLabelText('Send message')).toBeInTheDocument());
    expect(screen.getByText(/Partial answer/)).toBeInTheDocument();
    expect(screen.queryByText(/Assistant is typing/)).not.toBeInTheDocument();
  });

  it('a failed reply offers Retry, which re-sends the same question once without duplicating it', async () => {
    mockRead.mockRejectedValueOnce(new Error('boom'));
    await open();
    fireEvent.change(screen.getByPlaceholderText('Ask about your study life…'), { target: { value: 'What is due?' } });
    fireEvent.click(screen.getByLabelText('Send message'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn't reach the assistant/i);

    mockRead.mockImplementationOnce(async (_u, _b, opts) => {
      opts.onEvent({ event: 'done', data: { message: 'Two things.', ai_used: false } });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Two things.')).toBeInTheDocument();
    expect(screen.getAllByText('What is due?')).toHaveLength(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // The retry sends the question with the history it had the first time (none), not the failed attempt.
    const body = mockRead.mock.calls[1][1] as { message: string; history: unknown[] };
    expect(body).toEqual({ message: 'What is due?', history: [] });
  });

  it('says whether a reply came from the AI model or the built-in answer', async () => {
    mockRead.mockImplementation(async (_u, _b, opts) => {
      opts.onEvent({ event: 'done', data: { message: 'Local reply', ai_used: false } });
    });
    await open();
    fireEvent.click(screen.getByText('Help'));
    expect(await screen.findByText('Local reply')).toBeInTheDocument();
    expect(screen.getByText(/Built-in answer from your data/)).toBeInTheDocument();
  });
});
