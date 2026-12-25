import { useState } from 'react';
import { describe, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { LifeAreaModal } from '../components/rpg/LifeAreaModal';
import type { LifeArea } from '../services/api';
import { expectModalContract } from './modalContract';

vi.mock('../services/api', () => ({ endpoints: { lifeAreas: { update: vi.fn() } } }));

const area = { id: 1, name: 'Health', description: null, progress_percent: 0 } as LifeArea;

const Harness = () => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open area</button>
      {open && <LifeAreaModal area={area} onClose={() => setOpen(false)} onSaved={() => setOpen(false)} />}
    </>
  );
};

describe('DS-1 LifeAreaModal uses the shared Modal', () => {
  it('p7_life_area_modal_contract', async () => {
    render(<Harness />);
    await expectModalContract(screen.getByRole('button', { name: 'Open area' }), 'Edit Life Area');
  });
});
