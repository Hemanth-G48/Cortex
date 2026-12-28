import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Breadcrumb, Button, IconButton } from '../design/ui';
import { Plus } from '../design/icons';

describe('FE-I3 F-05 decorative icon accessibility', () => {
  it('hides Button leading/trailing icons and IconButton children from the accessibility tree', () => {
    const { container } = render(
      <>
        <Button leadingIcon={<Plus size={16} />}>New course</Button>
        <Button trailingIcon={<Plus size={16} />}>Next</Button>
        <IconButton aria-label="Add item"><Plus size={16} /></IconButton>
      </>,
    );
    const svgs = container.querySelectorAll('svg');
    expect(svgs).toHaveLength(3);
    svgs.forEach((svg) => expect(svg).toHaveAttribute('aria-hidden', 'true'));
  });

  it('hides the breadcrumb separator chevron', () => {
    const { container } = render(
      <MemoryRouter>
        <Breadcrumb items={[{ label: 'Courses', to: '/courses' }, { label: 'Operating Systems' }]} />
      </MemoryRouter>,
    );
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
  });
});
