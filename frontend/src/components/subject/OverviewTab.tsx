import { useState } from 'react';
import { useMutation } from '../../data/useMutation';
import { Badge, Button, Checkbox, EmptyState, SectionHeader, Select, Table, type Column } from '../../design/ui';
import { MasteryMap } from '../shared/mastery/MasteryMap';
import { endpoints } from '../../services/api';
import type { SubjectProfile, UnitMatchCandidate } from '../../services/api';
import { ReviewStrategyCard } from './ReviewStrategyCard';
import '../curriculum/curriculum.css';

/** Overview: mastery, review strategy, the parsed units, and the match of parsed units to existing ones. */
export function OverviewTab({ profile }: { profile: SubjectProfile }) {
  const [matches, setMatches] = useState<UnitMatchCandidate[] | null>(null);
  const [useEmbeddings, setUseEmbeddings] = useState(false);
  const [mapping, setMapping] = useState<Record<string, number | null>>({});
  const [assigned, setAssigned] = useState<number | null>(null);

  const find = useMutation((embeddings: boolean) => endpoints.subjects.matchUnits.list(profile.id, embeddings), { error: "Couldn't load unit matches" });
  const save = useMutation(() => endpoints.subjects.matchUnits.confirm(profile.id, mapping), {
    success: (r) => `${r.topics_assigned} topics linked to units`,
    error: "Couldn't save the mapping",
  });

  const load = async (embeddings: boolean) => {
    setAssigned(null);
    const r = await find.mutate(embeddings);
    if (r.ok) {
      setMatches(r.data.items);
      setMapping(Object.fromEntries(r.data.items.map((m) => [m.title, m.candidate_unit_id])));
    }
  };
  const onSave = async () => {
    const r = await save.mutate(undefined);
    if (r.ok) setAssigned(r.data.topics_assigned);
  };

  const units = profile.parsed?.units ?? [];
  const candidates = matches
    ? matches.filter((v, i, arr) => v.candidate_unit_id && arr.findIndex((x) => x.candidate_unit_id === v.candidate_unit_id) === i)
    : [];

  const columns: Column<UnitMatchCandidate>[] = [
    { id: 'title', header: 'Parsed unit', cell: (m) => <strong>{m.title}</strong> },
    {
      id: 'match',
      header: 'Match to existing unit',
      cell: (m) => (
        <Select
          aria-label={`Match for ${m.title}`}
          value={mapping[m.title] ?? ''}
          onChange={(e) => setMapping((prev) => ({ ...prev, [m.title]: e.target.value === '' ? null : Number(e.target.value) }))}
        >
          <option value="">Create a new unit</option>
          {candidates.map((c) => <option key={c.candidate_unit_id} value={c.candidate_unit_id ?? ''}>{c.candidate_title ?? `Unit ${c.candidate_unit_id}`}</option>)}
        </Select>
      ),
    },
    {
      id: 'score',
      header: 'Score',
      cell: (m) =>
        m.match_type === 'none' ? (
          <Badge icon={false} variant="outline">New</Badge>
        ) : (
          <Badge tone={m.score >= 0.8 ? 'success' : 'warning'}>{`${Math.round(m.score * 100)}%${m.match_type === 'embedding' ? ' (embeddings)' : ''}`}</Badge>
        ),
    },
  ];

  return (
    <div className="sj-form-stack">
      {profile.curriculum_subject_id !== null && <MasteryMap subjectId={profile.curriculum_subject_id} />}
      {profile.curriculum_subject_id !== null && <ReviewStrategyCard subjectId={profile.curriculum_subject_id} />}

      <section className="sj-section" aria-label="Parsed units">
        <SectionHeader level={2} title="Parsed units" description="What the syllabus contained." />
        {units.length === 0 ? (
          <EmptyState compact title="No units were parsed from this syllabus" />
        ) : (
          <div className="sj-units-grid">
            {units.map((u, i) => (
              <div key={i} className="sj-unit-card">
                <div className="sj-unit-card-top"><Badge icon={false} variant="outline">{`Unit ${i + 1}`}</Badge></div>
                <span className="sj-unit-card-name">{u.title}</span>
                {u.description && <span className="sj-unit-card-desc">{u.description}</span>}
                {u.topics.length > 0 && (
                  <div className="sj-topic-badges">{u.topics.map((t, j) => <Badge key={j} icon={false} variant="outline">{t.name}</Badge>)}</div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="sj-section" aria-label="Match units">
        <SectionHeader level={2} title="Match units" description="Link parsed units to units that already exist, or create new ones." />
        <div className="sj-toolbar">
          <Button loading={find.isPending} onClick={() => { setUseEmbeddings(false); void load(false); }}>Find matches</Button>
          <Checkbox label="Use embeddings" checked={useEmbeddings} disabled={find.isPending} onChange={(e) => { setUseEmbeddings(e.target.checked); void load(e.target.checked); }} />
        </div>
        {matches && (
          matches.length === 0 ? (
            <EmptyState compact title="Nothing to match" description="This profile has no parsed units." />
          ) : (
            <>
              <Table caption="Unit matches" className="sj-match-table" columns={columns} rows={matches} rowKey={(m) => m.title} />
              <div className="sj-row">
                <Button variant="primary" loading={save.isPending} onClick={() => void onSave()}>Save mapping</Button>
                {assigned !== null && <span className="sj-note" role="status">{assigned} topics assigned</span>}
              </div>
            </>
          )
        )}
      </section>
    </div>
  );
}
