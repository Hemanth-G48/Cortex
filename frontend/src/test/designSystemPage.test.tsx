import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../components/shared/Toast';
import { DesignSystem } from '../pages/DesignSystem';
import { initTheme } from '../design/theme';

const renderPage = () => {
  initTheme();
  return render(<MemoryRouter><ToastProvider><DesignSystem /></ToastProvider></MemoryRouter>);
};

describe('/design-system reference page', () => {
  it('has one h1 and shows both themes side by side, each wrapped in its own theme scope', () => {
    renderPage();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByTestId('scope-light')).toHaveAttribute('data-theme', 'light');
    expect(screen.getByTestId('scope-dark')).toHaveAttribute('data-theme', 'dark');
    expect(screen.getByTestId('scope-dark')).toHaveAttribute('data-accent');
  });

  it('every control has an accessible name (no unlabeled buttons, inputs or selects)', () => {
    renderPage();
    for (const el of [...screen.getAllByRole('button'), ...screen.getAllByRole('textbox'), ...screen.getAllByRole('searchbox'), ...screen.getAllByRole('combobox'), ...screen.getAllByRole('checkbox'), ...screen.getAllByRole('switch')])
      expect(el, el.outerHTML.slice(0, 80)).toHaveAccessibleName();
  });

  it('shows every state family: loading, empty, error, disabled, invalid', () => {
    renderPage();
    const light = within(screen.getByTestId('scope-light'));
    expect(light.getByText('No tasks yet')).toBeInTheDocument();
    expect(light.getByRole('alert')).toBeInTheDocument();
    expect(light.getAllByRole('button', { name: 'Saving' }).length).toBe(2);
    expect(light.getByLabelText('Due date')).toHaveAttribute('aria-invalid', 'true');
    for (const el of light.getAllByLabelText('Disabled')) expect(el).toBeDisabled();
  });

  it('its overlays open and close with Escape (dialog contract inside the page)', () => {
    renderPage();
    fireEvent.click(within(screen.getByTestId('scope-light')).getByRole('button', { name: 'Dialog' }));
    expect(screen.getByRole('dialog', { name: 'Edit task' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('the compare toggle switches to a single scope', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Show current theme only' }));
    expect(screen.getAllByTestId(/^scope-/)).toHaveLength(1);
  });
});
