import { Badge, Button, SectionHeader } from '../../design/ui';
import { PageState } from '../../app/PageState';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { endpoints } from '../../services/api';
import { stripFrontMatter } from '../../utils/frontMatter';
import './secondBrain.css';

interface Props {
  documentId: number;
}

// The model often repeats a point with different case or spacing; keep the first.
const uniqueKeyPoints = (items: string[]): string[] => {
  const seen = new Set<string>();
  return items.filter((k) => {
    const norm = k.trim().toLowerCase();
    if (!norm || seen.has(norm)) return false;
    seen.add(norm);
    return true;
  });
};

export const SummaryPanel = ({ documentId }: Props) => {
  const summary = useRequest(['kb', 'doc', documentId, 'summary'], () => endpoints.kb.summaries.get(documentId));
  const { mutate: setSummary } = summary;
  const regenerate = useMutation(() => endpoints.kb.summaries.regenerate(documentId), { success: 'Summary regenerated', error: 'Could not regenerate the summary' });
  const { mutate: regenerateMutate } = regenerate;

  const onRegenerate = async () => {
    const r = await regenerateMutate();
    if (r.ok) setSummary(() => r.data);
  };

  return (
    <section className="sb-stack-tight" aria-label="AI summary">
      <SectionHeader
        level={3}
        title="AI summary"
        actions={
          <>
            {summary.data?.cached && <Badge tone="success" icon={false}>cached</Badge>}
            <Button size="sm" variant="secondary" loading={regenerate.isPending} disabled={summary.status === 'loading'} onClick={() => void onRegenerate()}>
              {regenerate.isPending ? 'Regenerating…' : 'Regenerate'}
            </Button>
          </>
        }
      />
      <PageState request={summary} isEmpty={() => false} what="the summary" skeleton={<p className="sb-hint" role="status">Generating summary…</p>}>
        {(data) => {
          // F-22: a note whose only content is front matter must not show the YAML as its summary.
          const text = stripFrontMatter(data.summary.content);
          const keyPoints = uniqueKeyPoints(data.summary.key_points);
          return (
            <div className="sb-stack-tight" aria-live="polite">
              <p className="sb-prose">{text || 'No summary text for this note.'}</p>
              {keyPoints.length > 0 && (
                <>
                  <h4 className="ds-title-card">Key points</h4>
                  <ul className="sb-bullets">{keyPoints.map((k, i) => <li key={i}>{k}</li>)}</ul>
                </>
              )}
              {data.summary.definitions.length > 0 && (
                <>
                  <h4 className="ds-title-card">Definitions</h4>
                  <ul className="sb-bullets">{data.summary.definitions.map((d, i) => <li key={i}><strong>{d.term}</strong>: {d.definition}</li>)}</ul>
                </>
              )}
              {data.summary.open_questions.length > 0 && (
                <>
                  <h4 className="ds-title-card">Open questions</h4>
                  <ul className="sb-bullets">{data.summary.open_questions.map((q, i) => <li key={i}>{q}</li>)}</ul>
                </>
              )}
            </div>
          );
        }}
      </PageState>
    </section>
  );
};
