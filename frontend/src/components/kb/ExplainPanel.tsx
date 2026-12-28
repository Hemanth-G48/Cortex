import { useState } from 'react';
import { Badge, Button, Field, Input, SectionHeader } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { useToast } from '../../hooks/useToast';
import { errorText } from '../../data/errors';
import { endpoints, type KbExplainResponse } from '../../services/api';
import { stripFrontMatter } from '../../utils/frontMatter';
import './secondBrain.css';

interface Props {
  documentId: number;
}

const DEPTHS = [
  { key: 'overview', label: 'Overview' },
  { key: 'deep_dive', label: 'Deep dive' },
  { key: 'eli5', label: 'ELI5' },
  { key: 'analogy', label: 'Analogy' },
  { key: 'derivation', label: 'Derivation' },
] as const;

type Depth = (typeof DEPTHS)[number]['key'];

export const ExplainPanel = ({ documentId }: Props) => {
  const { toast } = useToast();
  const [concept, setConcept] = useState('');
  const [depth, setDepth] = useState<Depth>('overview');
  const [data, setData] = useState<KbExplainResponse | null>(null);
  // The passage a citation points to, shown under the explanation.
  const [cited, setCited] = useState<{ n: number; heading: string | null; text: string } | null>(null);

  const explain = useMutation((v: { concept: string; depth: Depth }) => endpoints.kb.explain.run({ concept: v.concept, depth: v.depth, document_ids: [documentId] }), {
    error: 'Explain failed',
  });
  const { mutate } = explain;

  const run = async () => {
    const c = concept.trim();
    if (!c || explain.isPending) return;
    setData(null);
    setCited(null);
    const r = await mutate({ concept: c, depth });
    if (r.ok) setData(r.data);
  };

  const openCitation = async (n: number, chunkId: number) => {
    try {
      const chunks = await endpoints.kb.documents.chunks(documentId);
      const chunk = chunks.find((ch) => ch.id === chunkId);
      if (!chunk) {
        toast('That passage is no longer in the document', 'info');
        return;
      }
      setCited({ n, heading: chunk.heading_path, text: stripFrontMatter(chunk.content).slice(0, 600) });
    } catch (e) {
      toast(`Could not open the citation: ${errorText(e)}`, 'error');
    }
  };

  return (
    <section className="sb-stack-tight" aria-label="Explain a concept">
      <SectionHeader level={3} title="Explain a concept" description="Answers from this note only." />
      <form className="sb-row" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <div className="sb-grow">
          <Field label="Concept to explain" hideLabel>
            <Input placeholder="e.g. entropy, photosynthesis…" value={concept} onChange={(e) => setConcept(e.target.value)} />
          </Field>
        </div>
        <Button type="submit" variant="primary" loading={explain.isPending} disabled={!concept.trim()}>{explain.isPending ? 'Explaining…' : 'Explain'}</Button>
      </form>

      <div className="sb-chip-row" role="group" aria-label="Explanation depth">
        {DEPTHS.map((d) => (
          <Button key={d.key} size="sm" variant={depth === d.key ? 'primary' : 'secondary'} aria-pressed={depth === d.key} onClick={() => setDepth(d.key)}>{d.label}</Button>
        ))}
      </div>

      <div aria-live="polite" className="sb-stack-tight">
        {data && (
          <>
            <p className="sb-prose sb-pre-wrap">{data.explanation}</p>
            {data.citations.length > 0 && (
              <div className="sb-chip-row" role="group" aria-label="Citations">
                {data.citations.map((c, i) => (
                  <Button key={i} size="sm" variant="ghost" title={`${c.title ?? ''} ${c.heading_path ?? ''}`.trim()} onClick={() => void openCitation(i + 1, c.chunk_id)}>
                    [{i + 1}] {c.title}
                  </Button>
                ))}
              </div>
            )}
            {cited && (
              <blockquote className="sb-callout">
                <strong>[{cited.n}]{cited.heading ? ` ${cited.heading}` : ''}</strong>
                <div>{cited.text}</div>
              </blockquote>
            )}
            {data.fallback && <Badge tone="warning">Deterministic fallback: no AI call was made</Badge>}
          </>
        )}
      </div>
    </section>
  );
};
