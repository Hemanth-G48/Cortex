import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { NoteActions } from '../components/kb/NoteActions';

function TutorProbe() {
  const location = useLocation();
  return <div data-testid="tutor-state">{JSON.stringify(location.state)}</div>;
}

describe('note action: Ask Tutor about this note (W5-3)', () => {
  it('test_note_action_opens_tutor_with_document', () => {
    render(
      <MemoryRouter initialEntries={['/notes']}>
        <Routes>
          <Route path="/notes" element={<NoteActions documentId={7} onFlash={() => {}} />} />
          <Route path="/tutor" element={<TutorProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: /ask tutor about this note/i }));

    expect(screen.getByTestId('tutor-state')).toHaveTextContent('{"documentId":7}');
  });

  it('F-12: passes the note title so the Tutor banner can name it', () => {
    render(
      <MemoryRouter initialEntries={['/notes']}>
        <Routes>
          <Route path="/notes" element={<NoteActions documentId={7} title="Gradient descent" onFlash={() => {}} />} />
          <Route path="/tutor" element={<TutorProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: /ask tutor about this note/i }));

    expect(screen.getByTestId('tutor-state')).toHaveTextContent('{"documentId":7,"documentTitle":"Gradient descent"}');
  });
});
