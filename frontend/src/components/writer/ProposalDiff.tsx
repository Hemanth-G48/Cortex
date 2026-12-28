import { Badge, Button, Checkbox } from '../../design/ui';
import type { WriterEditProposal } from '../../services/api/types/writer';
import { hunkRangeLabel } from './writerShared';

interface ProposalDiffProps {
  proposal: WriterEditProposal;
  checked: Record<string, boolean>;
  onCheck: (id: string, value: boolean) => void;
  dirty: boolean;
  stale: boolean;
  attributionNeeded: boolean;
  attributionMessage: string | null;
  attributionChecked: boolean;
  onAttributionChecked: (v: boolean) => void;
  onAcceptAnyway: () => void;
  canAcceptAnyway: boolean;
  accepting: boolean;
  rejecting: boolean;
  acceptDisabled: boolean;
  onAcceptAll: () => void;
  onAcceptSelected: () => void;
  onReject: () => void;
  onDiscard: () => void;
}

/** One proposed AI edit as a per-hunk diff. +/- markers and labels carry the meaning, not colour alone. */
export const ProposalDiff = (p: ProposalDiffProps) => {
  const { proposal } = p;
  const added = proposal.hunks.reduce((n, h) => n + h.new_lines.length, 0);
  const removed = proposal.hunks.reduce((n, h) => n + h.old_lines.length, 0);
  const checkedCount = proposal.hunks.filter((h) => p.checked[h.id] !== false).length;

  return (
    <section className="wr-proposal" data-testid="writer-proposal" aria-labelledby="wr-proposal-h">
      <div className="wr-head">
        <h3 className="wr-h3" id="wr-proposal-h">Proposed edit</h3>
        <div className="wr-chips">
          <Badge tone="info" icon={false}>
            {proposal.scope === 'selection'
              ? `Selected text (${(proposal.selection_end ?? 0) - (proposal.selection_start ?? 0)} chars)`
              : 'Whole document'}
          </Badge>
          <span aria-label="Added lines count"><Badge tone="success" icon={false}>+{added}</Badge></span>
          <span aria-label="Removed lines count"><Badge tone="danger" icon={false}>-{removed}</Badge></span>
        </div>
      </div>

      {proposal.warnings.length > 0 && (
        <ul className="wr-warnings" data-testid="proposal-warnings" aria-label="Proposal warnings" role="status">
          {proposal.warnings.map((w, i) => <li key={i}>{w}</li>)}
        </ul>
      )}
      {p.dirty && (
        <p className="wr-warn" data-testid="accept-dirty-warning" role="status">
          You have unsaved local edits. Save or discard them before accepting this proposal.
        </p>
      )}
      {p.stale && (
        <p className="wr-warn" data-testid="proposal-stale-warning" role="status">
          This proposal is out of date. Discard it and propose a new edit from the current draft.
        </p>
      )}

      <ul className="wr-hunks">
        {proposal.hunks.map((hunk, index) => (
          <li key={hunk.id} className="wr-hunk" data-testid={`hunk-${hunk.id}`}>
            <Checkbox
              label={`Change ${index + 1} · ${hunk.kind} · ${hunkRangeLabel(hunk)}`}
              aria-label={`Include change ${index + 1}`}
              checked={p.checked[hunk.id] !== false}
              onChange={(e) => p.onCheck(hunk.id, e.target.checked)}
            />
            {hunk.context_before.length > 0 && (
              <pre className="wr-diff wr-diff-context" aria-label="Context before">{hunk.context_before.map((l) => `  ${l}`).join('\n')}</pre>
            )}
            {hunk.kind !== 'insert' && (
              <div className="wr-diff wr-diff-removed" aria-label="Removed lines" data-testid={`removed-${hunk.id}`}>
                <pre>{hunk.old_lines.length > 0 ? hunk.old_lines.map((l) => `- ${l}`).join('\n') : '- '}</pre>
              </div>
            )}
            {hunk.kind !== 'delete' && (
              <div className="wr-diff wr-diff-added" aria-label="Added lines" data-testid={`added-${hunk.id}`}>
                <pre>{hunk.new_lines.length > 0 ? hunk.new_lines.map((l) => `+ ${l}`).join('\n') : '+ '}</pre>
              </div>
            )}
            {hunk.context_after.length > 0 && (
              <pre className="wr-diff wr-diff-context" aria-label="Context after">{hunk.context_after.map((l) => `  ${l}`).join('\n')}</pre>
            )}
            {(hunk.removed_citations.length > 0 || hunk.removes_elaboration || hunk.qualifier_warnings.length > 0) && (
              <ul className="wr-warnings" aria-label={`Change ${index + 1} warnings`}>
                {hunk.removed_citations.length > 0 && (
                  <li>Removes source attribution: {hunk.removed_citations.map((id) => `[note:${id}]`).join(', ')}</li>
                )}
                {hunk.removes_elaboration && <li>Removes an [elaboration] marker.</li>}
                {hunk.qualifier_warnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            )}
          </li>
        ))}
      </ul>

      {p.attributionNeeded && (
        <div className="wr-attribution" role="alert" data-testid="attribution-warning">
          <p>{p.attributionMessage ?? 'Accepting these changes removes source attribution.'}</p>
          <Checkbox
            label="I understand this removes source attribution"
            aria-label="I understand this removes source attribution"
            checked={p.attributionChecked}
            onChange={(e) => p.onAttributionChecked(e.target.checked)}
          />
          <Button size="sm" variant="primary" disabled={!p.attributionChecked || p.accepting || !p.canAcceptAnyway} onClick={p.onAcceptAnyway}>
            {p.accepting ? 'Applying…' : 'Accept anyway'}
          </Button>
        </div>
      )}

      <div className="wr-actions">
        <Button size="sm" variant="primary" loading={p.accepting} disabled={p.acceptDisabled || p.attributionNeeded} onClick={p.onAcceptAll}>
          {p.accepting ? 'Applying…' : 'Accept all'}
        </Button>
        <Button size="sm" variant="primary" disabled={p.acceptDisabled || p.attributionNeeded || checkedCount === 0} onClick={p.onAcceptSelected}>
          Accept selected
        </Button>
        <Button size="sm" variant="secondary" loading={p.rejecting} disabled={p.accepting} onClick={p.onReject}>
          {p.rejecting ? 'Rejecting…' : 'Reject all'}
        </Button>
        <Button size="sm" variant="ghost" onClick={p.onDiscard}>Discard proposal</Button>
      </div>
    </section>
  );
};
