import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Notice, type NoticeKind } from '../components/shared/Notice';

describe('Notice', () => {
  it('p7_notice_variant_matches_result', () => {
    const table: Array<[NoticeKind, string]> = [
      ['success', 'notice-success'],
      ['error', 'notice-error'],
      ['info', 'notice-info'],
    ];
    for (const [kind, cls] of table) {
      const { unmount } = render(<Notice kind={kind}>{kind} message</Notice>);
      const el = screen.getByText(`${kind} message`);
      expect(el).toHaveClass('notice', cls);
      unmount();
    }
  });
});
