import { Badge, Button, IconButton, type Tone } from '../../design/ui';
import { Trash2 } from '../../design/icons';
import type { Book, BookCategory } from '../../services/api';

export const CATEGORY_LABEL: Record<BookCategory, string> = { reading: 'Reading', finished: 'Finished', want: 'Want to read' };
const CATEGORY_TONE: Record<BookCategory, Tone> = { reading: 'info', finished: 'success', want: 'warning' };

/** The one status change that makes sense from each shelf: finish what you read, start what you want, read a finished book again. */
const NEXT: Record<BookCategory, { to: BookCategory; label: string }> = {
  reading: { to: 'finished', label: 'Mark finished' },
  want: { to: 'reading', label: 'Start reading' },
  finished: { to: 'reading', label: 'Read again' },
};

interface BookCardProps {
  book: Book;
  busy?: boolean;
  onOpen: (book: Book) => void;
  onMove: (book: Book, to: BookCategory) => void;
  onRemove: (book: Book) => void;
}

export const BookCard = ({ book, busy = false, onOpen, onMove, onRemove }: BookCardProps) => {
  const next = NEXT[book.category];
  return (
    <li className="rd-card">
      {book.cover_url && <img className="rd-cover" src={book.cover_url} alt={`Cover of ${book.title}`} loading="lazy" />}
      <div className="rd-card-head">
        <h3 className="rd-title">{book.title}</h3>
        {book.author && <p className="rd-author">{book.author}</p>}
      </div>
      <div className="rd-card-meta">
        <Badge tone={CATEGORY_TONE[book.category]}>{CATEGORY_LABEL[book.category]}</Badge>
        {!book.file_url && <span className="rd-note">No PDF attached</span>}
      </div>
      <div className="rd-card-actions">
        {book.file_url && (
          <Button size="sm" variant="primary" onClick={() => onOpen(book)} aria-label={`Read ${book.title}`}>Read</Button>
        )}
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => onMove(book, next.to)} aria-label={`${next.label}: ${book.title}`}>
          {next.label}
        </Button>
        <span className="rd-spacer" />
        <IconButton size="sm" aria-label={`Remove ${book.title}`} disabled={busy} onClick={() => onRemove(book)}>
          <Trash2 size={14} aria-hidden="true" />
        </IconButton>
      </div>
    </li>
  );
};
