import { Dialog } from '../../design/ui';

interface PDFReaderProps {
  url: string;
  title: string;
  onClose: () => void;
  /** Jump straight to a page (book gaps: "Read in book"). Appended as a #page=N fragment, which the browser's PDF viewer understands. */
  initialPage?: number | null;
}

/** The book's PDF in a dialog (Esc closes, focus returns to the button that opened it). */
export const PDFReader = ({ url, title, onClose, initialPage }: PDFReaderProps) => {
  const src = initialPage ? `${url}#page=${initialPage}` : url;
  return (
    <Dialog
      open
      title={title}
      onClose={onClose}
      size="lg"
      description={initialPage ? `Opened at page ${initialPage}.` : undefined}
      footer={
        <>
          <a className="ds-btn ds-btn-ghost ds-btn-md" href={src} target="_blank" rel="noreferrer">
            <span className="ds-btn-label">Open in a new tab</span>
          </a>
          <button type="button" className="ds-btn ds-btn-secondary ds-btn-md" onClick={onClose}>
            <span className="ds-btn-label">Close</span>
          </button>
        </>
      }
    >
      <iframe className="rd-pdf-frame" src={src} title={`${title} (PDF)`} />
    </Dialog>
  );
};
