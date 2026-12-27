import { useState } from 'react';
import { PageState } from '../../app/PageState';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { Badge, Button, Field, IconButton, Select, Skeleton } from '../../design/ui';
import { Trash2 } from '../../design/icons';
import { endpoints } from '../../services/api';
import type { DependencyEdge, SubjectProfile } from '../../services/api';
import '../curriculum/curriculum.css';

/** Topic dependency graph: seed from the syllabus, add or remove prerequisite edges (removal can be undone). */
export function DependenciesTab({ profile }: { profile: SubjectProfile }) {
  const graph = useRequest(['subjects', 'dependencies', profile.id], () => endpoints.subjects.dependencies.get(profile.id));
  const [prereq, setPrereq] = useState('');
  const [postreq, setPostreq] = useState('');
  const keys = [['subjects', 'dependencies', profile.id]];

  const seed = useMutation(() => endpoints.subjects.dependencies.generate(profile.id), {
    invalidate: keys,
    success: (r) => `Seeded ${r.created} dependency edge${r.created === 1 ? '' : 's'}`,
    error: "Couldn't seed dependencies",
  });
  const add = useMutation((v: { pre: number; post: number }) => endpoints.subjects.dependencies.add(profile.id, v.pre, v.post), {
    invalidate: keys,
    success: 'Dependency added',
    error: "Couldn't add the dependency",
  });
  const remove = useMutation((e: DependencyEdge) => endpoints.subjects.dependencies.remove(e.id), {
    invalidate: keys,
    success: 'Dependency removed',
    error: "Couldn't remove the dependency",
    undo: (_r, e) => endpoints.subjects.dependencies.add(profile.id, e.prereq_topic_id, e.postreq_topic_id),
  });
  const busy = seed.isPending || add.isPending || remove.isPending;

  const onAdd = async () => {
    const r = await add.mutate({ pre: Number(prereq), post: Number(postreq) });
    if (r.ok) {
      setPrereq('');
      setPostreq('');
    }
  };

  return (
    <PageState request={graph} what="dependencies" skeleton={<Skeleton height="8rem" />} isEmpty={() => false}>
      {(g) => {
        const byId = new Map(g.topics.map((t) => [t.id, t.name]));
        const name = (id: number) => byId.get(id) ?? `Topic ${id}`;
        return (
          <div className="sj-form-stack">
            <div className="sj-toolbar">
              <Button variant="primary" loading={seed.isPending} disabled={busy && !seed.isPending || g.topics.length === 0} onClick={() => void seed.mutate(undefined)}>Seed from syllabus</Button>
              <span className="sj-note" role="status">{g.topics.length} {g.topics.length === 1 ? 'topic' : 'topics'} · {g.edges.length} {g.edges.length === 1 ? 'edge' : 'edges'}</span>
              {g.topics.length === 0 && <span className="sj-note">Confirm some topics first, then seed their dependencies.</span>}
            </div>

            <form
              className="sj-toolbar"
              aria-label="Add a dependency"
              onSubmit={(e) => {
                e.preventDefault();
                void onAdd();
              }}
            >
              <Field label="Prerequisite">
                <Select value={prereq} onChange={(e) => setPrereq(e.target.value)}>
                  <option value="">Choose a topic…</option>
                  {g.topics.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </Select>
              </Field>
              <Field label="Depends on it">
                <Select value={postreq} onChange={(e) => setPostreq(e.target.value)}>
                  <option value="">Choose a topic…</option>
                  {g.topics.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </Select>
              </Field>
              <Button type="submit" loading={add.isPending} disabled={!prereq || !postreq || prereq === postreq || busy && !add.isPending}>Add dependency</Button>
            </form>

            {g.edges.length === 0 ? (
              <p className="sj-note">No dependencies yet. Seed them from the syllabus or add one above; cycles are rejected automatically.</p>
            ) : (
              <ul className="sj-edges" aria-label="Dependencies">
                {g.edges.map((e) => (
                  <li key={e.id} className="sj-edge">
                    <span className="sj-edge-name">{name(e.prereq_topic_id)}</span>
                    <span className="sj-edge-arrow" aria-label="is a prerequisite of">→</span>
                    <span className="sj-edge-name">{name(e.postreq_topic_id)}</span>
                    <Badge icon={false} variant="outline">{e.provenance}</Badge>
                    <span className="sj-row-end">
                      <IconButton size="sm" aria-label={`Remove dependency ${name(e.prereq_topic_id)} → ${name(e.postreq_topic_id)}`} disabled={busy} onClick={() => void remove.mutate(e)}>
                        <Trash2 size={16} aria-hidden="true" />
                      </IconButton>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      }}
    </PageState>
  );
}
