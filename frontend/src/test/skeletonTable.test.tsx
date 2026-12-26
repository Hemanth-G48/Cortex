import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { SkeletonTable } from '../components/shared/Skeleton';

describe('SkeletonTable', () => {
  it('p7_skeleton_table_is_component', () => {
    // Used as JSX, it must render `rows` body bars plus one header bar.
    const { container } = render(<SkeletonTable rows={4} />);
    expect(container.querySelectorAll('.skeleton')).toHaveLength(5);
  });

  it('defaults to three body rows when rows is omitted', () => {
    const { container } = render(<SkeletonTable />);
    expect(container.querySelectorAll('.skeleton')).toHaveLength(4);
  });
});
