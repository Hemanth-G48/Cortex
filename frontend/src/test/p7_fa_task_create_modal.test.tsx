import { useState } from 'react';
import { describe, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TaskCreateModal } from '../components/shared/TaskCreateModal';
import { expectModalContract } from './modalContract';

vi.mock('../services/api', () => ({ endpoints: { tasks: { create: vi.fn(), update: vi.fn() } } }));

const Harness = () => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open task</button>
      {open && <TaskCreateModal projects={[]} onClose={() => setOpen(false)} onSaved={() => setOpen(false)} />}
    </>
  );
};

describe('DS-1 TaskCreateModal uses the shared Modal', () => {
  it('p7_task_create_modal_contract', async () => {
    render(<Harness />);
    await expectModalContract(screen.getByRole('button', { name: 'Open task' }), 'Add New Task');
  });
});
