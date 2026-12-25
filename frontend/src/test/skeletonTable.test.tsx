import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { SkeletonTable } from '../components/shared/Skeleton';

describe('SkeletonTable', () => {
  it('p7_skeleton_table_is_component', () => {
    // Used as JSX, it must render `rows` body bars plus one header bar.
    const { container } = render(<SkeletonTable rows={4} />);
    expect(container.querySelectorAll('.skeleton')).toHaveLength(5);
  });

  it('keeps the positional call form used by unmigrated pages', () => {
    const { container } = render(<>{SkeletonTable(2)}</>);
    expect(container.querySelectorAll('.skeleton')).toHaveLength(3);
  });
});
