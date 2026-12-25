import { describe, it, expect } from 'vitest';
import { stripFrontMatter } from './frontMatter';

describe('stripFrontMatter (F-04/F-22)', () => {
  it('removes a leading YAML block and keeps the body', () => {
    expect(stripFrontMatter('---\ntitle: Gradient descent\ntags: [ml, optimisation]\n---\nGradient descent minimizes loss.'))
      .toBe('Gradient descent minimizes loss.');
  });

  it('returns empty text for a chunk that is front matter only', () => {
    expect(stripFrontMatter('---\ntitle: Gradient descent\ntags: [ml, optimisation]\n---\n')).toBe('');
  });

  it('leaves text without front matter unchanged', () => {
    expect(stripFrontMatter('Plain text about gradients')).toBe('Plain text about gradients');
  });

  it('does not strip a markdown rule that appears later in the note', () => {
    expect(stripFrontMatter('Intro\n\n---\n\nMore')).toBe('Intro\n\n---\n\nMore');
  });

  it('handles CRLF line endings and an empty block', () => {
    expect(stripFrontMatter('---\r\ntitle: x\r\n---\r\nBody')).toBe('Body');
    expect(stripFrontMatter('---\n---\nBody')).toBe('Body');
  });
});
