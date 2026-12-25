import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { RpgLayout } from '../components/rpg/RpgLayout';

describe('RpgLayout (F-02, F-20)', () => {
  it('renders page content in the main column with no page-level aside', () => {
    const { container } = render(
      <RpgLayout>
        <p>page body</p>
      </RpgLayout>,
    );
    // A page-level aside was fixed over the global nav at 240px; the global Sidebar already links these routes.
    expect(container.querySelector('aside')).toBeNull();
    expect(container.querySelector('.rpg-sidebar')).toBeNull();
    expect(container.querySelector('main.rpg-main p')?.textContent).toBe('page body');
  });
});
