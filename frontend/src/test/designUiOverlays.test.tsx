import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { Button, ConfirmDialog, ConfirmProvider, Dialog, Drawer, Menu, Popover, Tooltip, useConfirm } from '../design/ui';
import { expectModalContract } from './modalContract';

const DialogDemo = ({ busy = false }: { busy?: boolean }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open it</button>
      <Dialog open={open} title="Edit task" description="Change the details." busy={busy} onClose={() => setOpen(false)} footer={<Button onClick={() => setOpen(false)}>Done</Button>}>
        <input aria-label="Name" />
      </Dialog>
    </>
  );
};

describe('Dialog (built on shared Modal)', () => {
  it('keeps the DS-1 modal contract: dialog named by title, Escape closes, focus returns to the opener', async () => {
    render(<DialogDemo />);
    await expectModalContract(screen.getByRole('button', { name: 'Open it' }), 'Edit task');
  });

  it('is described by its description and portals to body', () => {
    render(<DialogDemo />);
    fireEvent.click(screen.getByRole('button', { name: 'Open it' }));
    const dlg = screen.getByRole('dialog', { name: 'Edit task' });
    expect(dlg).toHaveAccessibleDescription('Change the details.');
    expect(dlg.closest('.modal-overlay')?.parentElement).toBe(document.body);
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(document.body.style.overflow).not.toBe('hidden');
  });

  it('busy: Escape and backdrop clicks are ignored', () => {
    render(<DialogDemo busy />);
    fireEvent.click(screen.getByRole('button', { name: 'Open it' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(document.querySelector('.modal-overlay')!);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('closed renders nothing', () => {
    render(<Dialog open={false} title="Hidden" onClose={() => {}} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('Drawer', () => {
  it('is a dialog with the same Escape contract, aligned right by default', () => {
    const onClose = vi.fn();
    render(<Drawer open title="Task details" onClose={onClose}>body</Drawer>);
    expect(screen.getByRole('dialog', { name: 'Task details' })).toHaveClass('ds-drawer');
    expect(document.querySelector('.modal-overlay')).toHaveClass('ds-drawer-overlay-right');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});

describe('ConfirmDialog and useConfirm', () => {
  it('controlled: confirm and cancel callbacks; busy disables Cancel and marks Confirm busy', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const { rerender } = render(<ConfirmDialog open title="Delete?" message="Cannot be undone." tone="danger" confirmLabel="Delete" onConfirm={onConfirm} onCancel={onCancel} />);
    expect(screen.getByRole('dialog', { name: 'Delete?' })).toHaveAccessibleDescription('Cannot be undone.');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
    rerender(<ConfirmDialog open busy title="Delete?" confirmLabel="Delete" onConfirm={onConfirm} onCancel={onCancel} />);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete' })).toHaveAttribute('aria-busy', 'true');
  });

  const Asker = ({ onResult }: { onResult: (ok: boolean) => void }) => {
    const confirm = useConfirm();
    return <button type="button" onClick={async () => onResult(await confirm({ title: 'Remove course?', tone: 'danger', confirmLabel: 'Remove' }))}>Ask</button>;
  };

  it('useConfirm resolves true on confirm', async () => {
    const onResult = vi.fn();
    render(<ConfirmProvider><Asker onResult={onResult} /></ConfirmProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(true));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('useConfirm resolves false on Cancel and on Escape, and focus returns to the opener', async () => {
    const onResult = vi.fn();
    render(<ConfirmProvider><Asker onResult={onResult} /></ConfirmProvider>);
    const ask = screen.getByRole('button', { name: 'Ask' });
    ask.focus();
    fireEvent.click(ask);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(onResult).toHaveBeenLastCalledWith(false));
    expect(ask).toHaveFocus();
    fireEvent.click(ask);
    await screen.findByRole('dialog');
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(onResult).toHaveBeenCalledTimes(2));
    expect(onResult).toHaveBeenLastCalledWith(false);
  });

  it('without a provider it never confirms silently', async () => {
    const onResult = vi.fn();
    render(<Asker onResult={onResult} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(false));
  });
});

describe('Tooltip', () => {
  it('shows on focus, links aria-describedby, hides on Escape and blur', () => {
    render(<Tooltip content="Delete task"><button type="button">x</button></Tooltip>);
    const btn = screen.getByRole('button', { name: 'x' });
    fireEvent.focus(btn);
    const tip = screen.getByRole('tooltip');
    expect(tip).toHaveTextContent('Delete task');
    expect(btn).toHaveAttribute('aria-describedby', tip.id);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    fireEvent.focus(btn);
    fireEvent.blur(btn);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('shows after the hover delay and not before', () => {
    vi.useFakeTimers();
    render(<Tooltip content="Hint" delay={300}><button type="button">h</button></Tooltip>);
    const btn = screen.getByRole('button', { name: 'h' });
    fireEvent.mouseEnter(btn);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(310));
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    fireEvent.mouseLeave(btn);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    vi.useRealTimers();
  });
});

describe('Popover', () => {
  it('toggles, reports aria-expanded, closes on Escape and returns focus to the trigger', () => {
    render(
      <Popover label="Filters" trigger={(p) => <button type="button" {...p}>Filter</button>}>
        <input aria-label="Min" />
      </Popover>,
    );
    const trigger = screen.getByRole('button', { name: 'Filter' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('dialog', { name: 'Filters' })).toBeInTheDocument();
    expect(screen.getByLabelText('Min')).toHaveFocus();
    fireEvent.keyDown(screen.getByLabelText('Min'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('closes on an outside click', () => {
    render(
      <>
        <Popover label="P" trigger={(p) => <button type="button" {...p}>Open</button>}>content</Popover>
        <span>outside</span>
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    fireEvent.mouseDown(screen.getByText('outside'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('Menu', () => {
  const setup = () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    render(
      <Menu
        label="Task actions"
        trigger={(p) => <button type="button" {...p}>More</button>}
        items={[
          { id: 'edit', label: 'Edit', onSelect: onEdit },
          { id: 'dup', label: 'Duplicate', onSelect: () => {}, disabled: true },
          { id: 'del', label: 'Delete', onSelect: onDelete, danger: true },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    return { onEdit, onDelete };
  };

  it('opens with the first item focused; arrows skip disabled items; Home/End jump', () => {
    setup();
    const menu = screen.getByRole('menu', { name: 'Task actions' });
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'End' });
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'Home' });
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveFocus();
  });

  it('typeahead jumps; selecting runs the action and closes, returning focus', () => {
    const { onDelete } = setup();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'd' });
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(onDelete).toHaveBeenCalled();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More' })).toHaveFocus();
  });

  it('Escape closes and returns focus; the disabled item is not selectable', () => {
    setup();
    expect(screen.getByRole('menuitem', { name: 'Duplicate' })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More' })).toHaveFocus();
  });
});
