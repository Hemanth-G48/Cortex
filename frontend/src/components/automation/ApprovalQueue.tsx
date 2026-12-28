import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, useConfirm } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { useOnline } from '../../hooks/useOnline';
import { endpoints } from '../../services/api';
import type { ApprovalOut } from '../../services/api';
import { AutomationPanel } from './AutomationPanel';
import { approvalStatus, formatEpochSeconds, isExpired, prettyJson } from './automationCentre';
import './automationCentre.css';

/**
 * Human wording for a 409 refusal. The route answers `{detail: {reason, approval_id,
 * decision}}`; `userMessage` carries that detail as JSON. Map the closed refusal
 * reasons to a sentence and keep the server reason token in parentheses; a plain
 * string detail is shown exactly as sent.
 */
const refusalText = (raw: string): string => {
  const REASON_WORDS: Record<string, string> = {
    not_found: 'the approval no longer exists',
    not_pending: 'it was already decided, replaced or expired in the meantime',
    hash_mismatch: 'the inputs hash no longer matches the stored inputs',
    expired: 'the approval expired before it was decided',
  };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && 'reason' in parsed) {
      const reason = String((parsed as { reason: unknown }).reason);
      return REASON_WORDS[reason] ? `${REASON_WORDS[reason]} (${reason})` : reason;
    }
  } catch {
    // plain-string detail: shown as sent
  }
  return raw;
};

/**
 * Approvals tab (P9-G): pending approvals with the exact stored inputs preview.
 * Approve/reject send only `{ id, inputs_hash }` (A-3); the stored inputs_json is what runs.
 * Single use, hash-bound and expiring; a 409 refusal names the reason from the server.
 */
export function ApprovalQueue() {
  const online = useOnline();
  const confirm = useConfirm();
  const [refusal, setRefusal] = useState<{ id: number; message: string } | null>(null);
  const request = useRequest<ApprovalOut[]>(['automation', 'approvals', 'pending'], () =>
    endpoints.automation.approvals.list('pending'),
  );
  const approve = useMutation<ApprovalOut, ApprovalOut>(
    (approval) =>
      endpoints.automation.approvals.approve(approval.id, { id: approval.id, inputs_hash: approval.inputs_hash }),
    {
      invalidate: [['automation']],
      success: (result, approval) =>
        `Approved ${approval.tool} for run #${approval.run_id} — ${approvalStatus(result.status).label}`,
      error: "Couldn't approve the request",
    },
  );
  const reject = useMutation<ApprovalOut, ApprovalOut>(
    (approval) =>
      endpoints.automation.approvals.reject(approval.id, { id: approval.id, inputs_hash: approval.inputs_hash }),
    {
      invalidate: [['automation']],
      success: (result, approval) =>
        `Rejected ${approval.tool} for run #${approval.run_id} — ${approvalStatus(result.status).label}`,
      error: "Couldn't reject the request",
    },
  );
  const busy = approve.isPending || reject.isPending;

  const decide = async (approval: ApprovalOut, kind: 'approve' | 'reject') => {
    const ok = await confirm(
      kind === 'approve'
        ? {
            title: `Approve “${approval.tool}” for run #${approval.run_id}?`,
            message:
              'The stored inputs shown here are exactly what runs. This approval is single use and bound to the run, step and inputs hash.',
            confirmLabel: 'Approve',
          }
        : {
            title: `Reject “${approval.tool}” for run #${approval.run_id}?`,
            message: 'The step is skipped and nothing runs. The refusal is recorded in the audit history.',
            confirmLabel: 'Reject',
          },
    );
    if (!ok) return;
    setRefusal(null);
    const result = kind === 'approve' ? await approve.mutate(approval) : await reject.mutate(approval);
    if (!result.ok) setRefusal({ id: approval.id, message: result.error.userMessage });
  };

  const now = Date.now();
  return (
    <AutomationPanel
      title="Pending approvals"
      description="Each request is bound to its run, step and inputs hash. Approving runs the stored inputs once."
      testId="automation-approvals"
      request={request}
      what="pending approvals"
      isEmpty={(approvals) => approvals.length === 0}
      empty={{
        title: 'No approvals are waiting',
        description: 'When a workflow step needs your approval it appears here with a preview of the exact inputs.',
        action: (
          <Link className="ds-btn ds-btn-secondary ds-btn-md" to="/automation?tab=runs">
            <span className="ds-btn-label">View runs</span>
          </Link>
        ),
      }}
    >
      {(approvals) => (
        <ul className="ac-list" aria-label="Pending approvals">
          {approvals.map((approval) => {
            const expired = isExpired(approval.expires_at, now);
            const status = approvalStatus(approval.status);
            const disabled = !online || busy || expired;
            return (
              <li key={approval.id} className="ac-card">
                <div className="ac-card-head">
                  <h3 className="ds-title-card ac-card-title">
                    <span className="ac-mono">{approval.tool}</span>
                    <Badge tone="info">L{approval.level}</Badge>
                    <Badge tone={status.tone}>{status.label}</Badge>
                    {expired && <Badge tone="warning">Expired</Badge>}
                  </h3>
                </div>
                <div className="ac-approval-grid">
                  <div className="ac-approval-main">
                    <dl className="ac-meta-list">
                      <dt>Run</dt>
                      <dd>#{approval.run_id}</dd>
                      <dt>Step</dt>
                      <dd>#{approval.step_id}</dd>
                      <dt>Expires</dt>
                      <dd>
                        {formatEpochSeconds(approval.expires_at)}
                        {expired ? ' — the server will refuse this decision' : ''}
                      </dd>
                      <dt>Inputs hash</dt>
                      <dd>
                        <span className="ac-mono">{approval.inputs_hash}</span>
                      </dd>
                    </dl>
                    <div>
                      <h4 className="ds-title-card ac-section-title">Exact inputs</h4>
                      {approval.inputs === null ? (
                        <p className="ac-muted">
                          The preview was cleared when the run reached a terminal status; only the inputs hash is kept.
                        </p>
                      ) : (
                        <pre
                          className="ac-json"
                          tabIndex={0}
                          aria-label={`Stored inputs for ${approval.tool} in run ${approval.run_id}`}
                        >
                          {prettyJson(approval.inputs)}
                        </pre>
                      )}
                    </div>
                  </div>
                  <div className="ac-approval-side">
                    <div className="ac-actions" role="group" aria-label={`Decision for ${approval.tool} in run ${approval.run_id}`}>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={disabled}
                        aria-label={`Approve ${approval.tool} for run ${approval.run_id}`}
                        onClick={() => void decide(approval, 'approve')}
                      >
                        Approve
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={disabled}
                        aria-label={`Reject ${approval.tool} for run ${approval.run_id}`}
                        onClick={() => void decide(approval, 'reject')}
                      >
                        Reject
                      </Button>
                    </div>
                    <p className="ac-hint">
                      Single use: approving runs these stored inputs once for this run and step. Changed inputs need a new
                      approval.
                    </p>
                    {refusal?.id === approval.id && (
                      <p role="alert" className="ac-refusal">
                        Approval refused: {refusalText(refusal.message)}
                      </p>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </AutomationPanel>
  );
}
