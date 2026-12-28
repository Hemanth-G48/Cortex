import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { Button, Checkbox, DateInput, Field, IconButton, Input, Radio, RadioGroup, SearchInput, Select, Switch, Textarea } from '../design/ui';

describe('Button', () => {
  it('renders variant/size classes and defaults to type=button', () => {
    render(<Button variant="primary" size="lg">Save</Button>);
    const b = screen.getByRole('button', { name: 'Save' });
    expect(b).toHaveAttribute('type', 'button');
    expect(b).toHaveClass('ds-btn-primary', 'ds-btn-lg');
  });

  it('loading: aria-busy, ignores clicks, keeps focusability (not disabled)', () => {
    const onClick = vi.fn();
    render(<Button loading onClick={onClick}>Save</Button>);
    const b = screen.getByRole('button', { name: 'Save' });
    expect(b).toHaveAttribute('aria-busy', 'true');
    expect(b).not.toBeDisabled();
    fireEvent.click(b);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('disabled does not fire; enabled does', () => {
    const onClick = vi.fn();
    const { rerender } = render(<Button disabled onClick={onClick}>Go</Button>);
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(onClick).not.toHaveBeenCalled();
    rerender(<Button onClick={onClick}>Go</Button>);
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('renders icon slots next to the label', () => {
    render(<Button leadingIcon={<svg data-testid="lead" />} trailingIcon={<svg data-testid="trail" />}>Next</Button>);
    expect(screen.getByTestId('lead')).toBeInTheDocument();
    expect(screen.getByTestId('trail')).toBeInTheDocument();
  });

  it('IconButton takes its name from aria-label', () => {
    render(<IconButton aria-label="Close panel"><svg /></IconButton>);
    expect(screen.getByRole('button', { name: 'Close panel' })).toHaveClass('ds-btn-icon');
  });
});

describe('Field wiring', () => {
  it('links label, help and error to the control and marks it invalid', () => {
    render(
      <Field label="Title" help="Short and clear" error="Required" required>
        <Input />
      </Field>,
    );
    const input = screen.getByLabelText(/Title/);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toBeRequired();
    const described = input.getAttribute('aria-describedby')!.split(' ');
    expect(described).toHaveLength(2);
    expect(document.getElementById(described[0])).toHaveTextContent('Short and clear');
    expect(document.getElementById(described[1])).toHaveTextContent('Required');
  });

  it('works for Textarea and Select, and without error the control is valid', () => {
    render(
      <>
        <Field label="Notes"><Textarea /></Field>
        <Field label="Course"><Select><option value="a">A</option></Select></Field>
      </>,
    );
    expect(screen.getByLabelText('Notes')).not.toHaveAttribute('aria-invalid');
    expect(screen.getByLabelText('Course')).toHaveValue('a');
  });

  it('hideLabel keeps the label for screen readers', () => {
    render(<Field label="Due" hideLabel><DateInput /></Field>);
    expect(screen.getByLabelText('Due')).toHaveAttribute('type', 'date');
  });

  it('a control outside Field still takes an explicit invalid prop', () => {
    render(<Input aria-label="Standalone" invalid />);
    expect(screen.getByLabelText('Standalone')).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('Checkbox, Radio, Switch', () => {
  it('Checkbox toggles through its label', () => {
    const Demo = () => {
      const [on, setOn] = useState(false);
      return <Checkbox label="Remind me" checked={on} onChange={(e) => setOn(e.target.checked)} />;
    };
    render(<Demo />);
    fireEvent.click(screen.getByLabelText('Remind me'));
    expect(screen.getByLabelText('Remind me')).toBeChecked();
  });

  it('Radio group: one selected, legend names the group', () => {
    render(
      <RadioGroup legend="Priority">
        <Radio label="Low" name="p" value="low" defaultChecked />
        <Radio label="High" name="p" value="high" />
      </RadioGroup>,
    );
    expect(screen.getByRole('group', { name: 'Priority' })).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('High'));
    expect(screen.getByLabelText('High')).toBeChecked();
    expect(screen.getByLabelText('Low')).not.toBeChecked();
  });

  it('Switch exposes role=switch with checked state and description', () => {
    render(<Switch label="Notifications" description="Daily summary" defaultChecked />);
    const sw = screen.getByRole('switch', { name: 'Notifications' });
    expect(sw).toBeChecked();
    expect(sw).toHaveAccessibleDescription('Daily summary');
    fireEvent.click(sw);
    expect(sw).not.toBeChecked();
  });
});

describe('SearchInput', () => {
  const Demo = ({ onValue }: { onValue?: (v: string) => void }) => {
    const [v, setV] = useState('');
    return <SearchInput aria-label="Search tasks" value={v} onValueChange={(x) => { setV(x); onValue?.(x); }} />;
  };

  it('types, clears with the button, and Escape clears', () => {
    render(<Demo />);
    const box = screen.getByRole('searchbox', { name: 'Search tasks' });
    fireEvent.change(box, { target: { value: 'physics' } });
    expect(box).toHaveValue('physics');
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(box).toHaveValue('');
    fireEvent.change(box, { target: { value: 'abc' } });
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(box).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument();
  });
});
