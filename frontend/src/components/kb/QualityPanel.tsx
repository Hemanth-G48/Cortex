import { Badge, Button, IconButton, SectionHeader } from '../../design/ui';
import { X } from '../../design/icons';
import { PageState } from '../../app/PageState';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { endpoints, type KbQualityResult } from '../../services/api';
import './secondBrain.css';

interface Props {
  documentId: number;
}

const COMPONENT_LABELS: Record<string, string> = {
  length: 'Length',
  headings: 'Headings',
  links: 'Link density',
  recency: 'Recency',
  coverage: 'Concept coverage',
};

/** The band is spelled out so the score never relies on colour alone. */
const band = (score: number) =>
  score >= 75 ? { label: 'Good', tone: 'success' as const } : score >= 50 ? { label: 'Fair', tone: 'warning' as const } : { label: 'Needs work', tone: 'danger' as const };

export const QualityPanel = ({ documentId }: Props) => {
  const quality = useRequest(['kb', 'doc', documentId, 'quality'], () => endpoints.kb.quality.document(documentId));
  const { mutate: setQuality } = quality;

  const generate = useMutation(() => endpoints.kb.quality.generateSuggestions(documentId), {
    success: (res) => `${res.items?.length ?? 0} suggestion${res.items?.length === 1 ? '' : 's'} generated`,
    error: 'Could not generate suggestions',
  });
  const dismiss = useMutation((id: number) => endpoints.kb.quality.dismissSuggestion(id), { error: 'Could not dismiss the suggestion' });
  const { mutate: generateMutate } = generate;
  const { mutate: dismissMutate } = dismiss;

  const onGenerate = async () => {
    const r = await generateMutate();
    if (r.ok) setQuality((prev) => ({ ...(prev as KbQualityResult), suggestions: [...(r.data.items ?? []), ...((prev as KbQualityResult).suggestions ?? [])] }));
  };
  const onDismiss = async (id: number) => {
    const r = await dismissMutate(id);
    if (r.ok) setQuality((prev) => ({ ...(prev as KbQualityResult), suggestions: (prev as KbQualityResult).suggestions.filter((s) => s.id !== id) }));
  };

  return (
    <section className="sb-stack-tight" aria-label="Note quality">
      <SectionHeader level={3} title="Note quality" />
      <PageState request={quality} isEmpty={() => false} what="the quality score" skeleton={<p className="sb-hint" role="status">Scoring…</p>}>
        {(data) => {
          const b = band(data.score);
          return (
            <div className="sb-stack-tight">
              <div className="sb-row">
                <span className="sb-score sb-num">{data.score}</span>
                <Badge tone={b.tone} icon={false}>{b.label}</Badge>
              </div>
              <ul className="sb-list">
                {Object.entries(data.components ?? {}).map(([key, value]) => {
                  const pct = Math.round((value ?? 0) * 100);
                  return (
                    <li key={key} className="sb-edge">
                      <span className="sb-quality-label">{COMPONENT_LABELS[key] ?? key}</span>
                      <progress className="sb-progress" max={100} value={pct} aria-label={COMPONENT_LABELS[key] ?? key} />
                      <span className="sb-meta sb-num">{pct}%</span>
                    </li>
                  );
                })}
              </ul>

              <div className="sb-row">
                <h4 className="ds-title-card sb-grow">Suggestions ({data.suggestions?.length ?? 0})</h4>
                <Button size="sm" loading={generate.isPending} onClick={() => void onGenerate()}>{generate.isPending ? 'Generating…' : 'Generate'}</Button>
              </div>
              {(data.suggestions ?? []).length === 0 ? (
                <p className="sb-hint">No suggestions yet. Generate coaching ideas.</p>
              ) : (
                <ul className="sb-list">
                  {(data.suggestions ?? []).map((s) => (
                    <li key={s.id} className="sb-edge">
                      <Badge tone="primary" icon={false}>{s.action}</Badge>
                      <span className="sb-secondary sb-grow">{s.detail}</span>
                      <IconButton size="sm" aria-label={`Dismiss suggestion: ${s.action}`} onClick={() => void onDismiss(s.id)}><X size={14} aria-hidden="true" /></IconButton>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        }}
      </PageState>
    </section>
  );
};
