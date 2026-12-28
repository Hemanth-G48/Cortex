import { CALENDAR_SHORTCUTS, GLOBAL_SHORTCUTS, GO_SHORTCUTS, PAGE_SHORTCUTS, showKeys } from '../app/shortcuts';
import { Button, Dialog } from '../design/ui';
import './shortcut-modal.css';

interface Props {
  open: boolean;
  onClose: () => void;
}

/** The keyboard help. It lists app/shortcuts.ts, the same map the key handler reads, so it cannot drift. */
export const ShortcutModal = ({ open, onClose }: Props) => {
  // Mounted fresh on every open, so the path at render time is the page the key was pressed on.
  const onCalendar = window.location.pathname.startsWith('/calendar');
  return (
  <Dialog
    open={open}
    title="Keyboard shortcuts"
    size="lg"
    onClose={onClose}
    footer={<Button variant="primary" onClick={onClose}>Close</Button>}
  >
    <div className="sc">
      <div className="sc-top">
        <section aria-labelledby="sc-global">
          <h3 id="sc-global" className="sc-head">Anywhere</h3>
          <dl className="sc-list">
            {GLOBAL_SHORTCUTS.map((b) => <Row key={b.keys} keys={showKeys(b.keys)} label={b.label} />)}
          </dl>
        </section>
        <section aria-labelledby="sc-page">
          <h3 id="sc-page" className="sc-head">On a page</h3>
          <dl className="sc-list">
            {PAGE_SHORTCUTS.map((b) => <Row key={b.keys} keys={b.keys} label={b.label} />)}
          </dl>
        </section>
      </div>
      {onCalendar && (
        <section aria-labelledby="sc-cal">
          <h3 id="sc-cal" className="sc-head">On the Calendar</h3>
          <dl className="sc-list sc-go">
            {CALENDAR_SHORTCUTS.map((b) => <Row key={b.keys} keys={b.keys} label={b.label} />)}
          </dl>
        </section>
      )}
      <section aria-labelledby="sc-go">
        <h3 id="sc-go" className="sc-head">Go to: press <kbd>g</kbd>, then a letter</h3>
        <dl className="sc-list sc-go">
          {GO_SHORTCUTS.map((b) => <Row key={b.key} keys={b.key.split('').join(' ')} label={b.label} />)}
        </dl>
      </section>
    </div>
  </Dialog>
  );
};

function Row({ keys, label }: { keys: string; label: string }) {
  const parts = keys.includes(' ') ? keys.split(' ') : keys.split('+');
  return (
    <div className="sc-row">
      <dt className="sc-label">{label}</dt>
      <dd className="sc-keys">
        {parts.map((k, i) => <kbd key={i}>{k}</kbd>)}
      </dd>
    </div>
  );
}
