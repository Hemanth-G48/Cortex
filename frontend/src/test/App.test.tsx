import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import App from '../app/App';

describe('App', () => {
  it('renders without crashing', () => {
    const { container } = render(<App />);
    expect(container.querySelector('.app-shell')).toBeInTheDocument();
  });

  it('renders the sidebar with the Cortex brand', () => {
    render(<App />);
    expect(screen.getByText('Cortex')).toBeInTheDocument();
  });

  it('renders at least one navigation link', () => {
    render(<App />);
    const links = screen.getAllByRole('link');
    expect(links.length).toBeGreaterThanOrEqual(10);
  });
});
