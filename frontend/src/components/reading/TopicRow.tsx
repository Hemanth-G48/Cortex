import { Badge, Button } from '../../design/ui';
import { RefreshCw } from '../../design/icons';
import type { BookGapTopic } from '../../services/api';
import { LEVEL_LABEL, pageRange, STATUS_META } from './bookGapMeta';

interface DeepProps {
  topic: BookGapTopic;
  canOpenBook: boolean;
  busy: boolean;
  onReAnalyze: (topic: BookGapTopic) => void;
  onOpenPage: (page: number) => void;
}

function DeepResult({ topic, canOpenBook, busy, onReAnalyze, onOpenPage }: DeepProps) {
  const deep = topic.deep_result;
  if (topic.deep_status === 'ANALYZING') {
    return <p className="rd-note" role="status">Analysing this topic against your Second Brain…</p>;
  }
  if (topic.deep_status === 'FAILED') {
    return (
      <div className="rd-deep rd-deep-failed" role="alert">
        <p>Deep analysis failed{deep?.error ? `: ${deep.error}` : ''}.</p>
        <Button size="sm" variant="secondary" disabled={busy} leadingIcon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => onReAnalyze(topic)}>Retry</Button>
      </div>
    );
  }
  if (topic.deep_status !== 'ANALYZED' || !deep) return null;

  const missing = deep.missing ?? [];
  const covered = deep.covered ?? [];
  return (
    <div className="rd-deep">
      {deep.summary && <p className="rd-why">{deep.summary}</p>}
      {covered.length > 0 && (
        <div>
          <span className="rd-label">Already covered in your Second Brain</span>
          <ul className="rd-chips">
            {covered.map((c) => <li key={c}><Badge tone="success">{c}</Badge></li>)}
          </ul>
        </div>
      )}
      {missing.length > 0 && (
        <div>
          <span className="rd-label">Missing from your Second Brain</span>
          <ul className="rd-missing">
            {missing.map((m, i) => (
              <li key={`${m.concept}-${i}`}>
                <strong>{m.concept}</strong>
                {m.why && <span className="rd-why"> — {m.why}</span>}
                {m.deterministic && <Badge tone="info" icon={false}>heading check</Badge>}
              </li>
            ))}
          </ul>
          <p className="rd-note">Open the pages to review. Gaps are only added to your Second Brain when you add them.</p>
        </div>
      )}
      <div className="rd-actions">
        {topic.page_start != null && (
          <Button size="sm" variant="primary" disabled={!canOpenBook} onClick={() => onOpenPage(topic.page_start!)}>Read in book (p. {topic.page_start})</Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} leadingIcon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => onReAnalyze(topic)}>Re-analyse</Button>
      </div>
    </div>
  );
}

interface TopicRowProps {
  topic: BookGapTopic;
  canOpenBook: boolean;
  busyAnalyze: boolean;
  busyAdd: boolean;
  added: boolean;
  onAnalyze: (topic: BookGapTopic) => void;
  onAddToBrain: (topic: BookGapTopic) => void;
  onOpenPage: (page: number) => void;
}

/** One topic of the book's table of contents with its Second Brain match and the action that fits it. */
export const TopicRow = ({ topic, canOpenBook, busyAnalyze, busyAdd, added, onAnalyze, onAddToBrain, onOpenPage }: TopicRowProps) => {
  const meta = STATUS_META[topic.status];
  const isGap = topic.status === 'UNKNOWN' || topic.status === 'NEEDS_REVIEW';
  const pages = pageRange(topic.page_start, topic.page_end);
  return (
    <li className="rd-topic" data-level={topic.level}>
      <div className="rd-topic-head">
        <div className="rd-topic-main">
          <h4 className="rd-topic-title">{topic.title}</h4>
          <div className="rd-badges">
            <Badge tone={meta.tone}>{meta.label}</Badge>
            <Badge icon={false} variant="outline">{LEVEL_LABEL[topic.level] ?? 'Topic'}</Badge>
            {pages && <Badge icon={false} variant="outline">{pages}</Badge>}
            {topic.second_brain_match && <Badge tone="success" icon={false}>Second Brain: {topic.second_brain_match}</Badge>}
          </div>
        </div>
        <div className="rd-actions">
          {isGap ? (
            <Button size="sm" variant="primary" disabled={busyAdd || added} loading={busyAdd} onClick={() => onAddToBrain(topic)}>
              {added ? 'Added to Second Brain' : busyAdd ? 'Adding…' : 'Add to Second Brain'}
            </Button>
          ) : (
            <Button size="sm" variant={topic.deep_status === 'ANALYZED' ? 'secondary' : 'primary'} disabled={busyAnalyze} onClick={() => onAnalyze(topic)}>
              {topic.deep_status === 'ANALYZED' ? 'Re-analyze Knowledge Gap' : busyAnalyze ? 'Analyzing…' : 'Analyze Knowledge Gap'}
            </Button>
          )}
          {topic.deep_status === 'ANALYZED' && topic.deep_result && (
            <Button size="sm" variant="ghost" disabled={!canOpenBook} onClick={() => onOpenPage(topic.page_start ?? 1)}>Read in book</Button>
          )}
        </div>
      </div>
      <DeepResult topic={topic} canOpenBook={canOpenBook} busy={busyAnalyze} onReAnalyze={onAnalyze} onOpenPage={onOpenPage} />
    </li>
  );
};
