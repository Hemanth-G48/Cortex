import { GLOBAL_SHORTCUTS, SHORTCUTS } from '../hooks/useKeyboardShortcuts';
import { Modal } from './shared/Modal';

interface Props {
  open: boolean;
  onClose: () => void;
}

// Shared Modal gives Escape, Tab wrap, backdrop close and focus return to the opener.
export const ShortcutModal = ({ open, onClose }: Props) => {
  if (!open) return null;

  return (
    <Modal title="⌨️ Keyboard Shortcuts" onClose={onClose}>
      <div className="modal-body">
        <button type="button" className="modal-close" onClick={onClose} aria-label="Close">
          ✕
        </button>
        <p className="shortcut-section-label">NAVIGATION — press g, then a letter</p>
        <div className="shortcut-grid">
          {SHORTCUTS.map(({ key, label }) => (
            <ShortcutRow key={key} keyStr={key} label={label} />
          ))}
        </div>

        <p className="shortcut-section-label">GLOBAL</p>
        <div className="shortcut-grid">
          {GLOBAL_SHORTCUTS.map(({ key, label }) => (
            <ShortcutRow key={key} keyStr={key} label={label} />
          ))}
        </div>
      </div>
      <div className="modal-footer">Press Esc or click outside to close</div>
    </Modal>
  );
};

function ShortcutRow({ keyStr, label }: { keyStr: string; label: string }) {
  const keys = keyStr.split('+');
  return (
    <div className="shortcut-row">
      <span className="shortcut-label">{label}</span>
      <div className="shortcut-keys">
        {keys.map((k, i) => (
          <kbd key={i}>{k}</kbd>
        ))}
      </div>
    </div>
  );
}
