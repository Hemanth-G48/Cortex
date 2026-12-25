import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Header } from '../components/layout/Header';
import { endpoints } from '../services/api';
import type { StudyPlan, StudyPlanWeek } from '../services/api';
import { confirmDelete } from '../utils/confirm';
import { exportStudyPlanToPDF } from '../utils/pdfExport';

export const StudyPlans = () => {
  const [plans, setPlans] = useState<StudyPlan[]>([]);
  const [form, setForm] = useState({ subject: '', examDate: '' });
  const [loading, setLoading] = useState(false);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [aiMode, setAiMode] = useState('Offline');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<{ subject: string; examDate: string; weeks: StudyPlanWeek[] } | null>(null);
  const [preview, setPreview] = useState<{ subject: string; weeks: StudyPlanWeek[] } | null>(null);
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const p = await endpoints.studyPlans.list();
      setPlans(p);
      setActiveId((cur) => cur ?? p[0]?.id ?? null);
    } catch {
      /* silent */
    }
    // Defect #72: prefer the plan the vault's focus board recommends. The board
    // reports readiness per curriculum subject, so the recommended subject's
    // name is resolved via the mastery read model and matched to a saved plan.
    try {
      const board = await endpoints.kb.focus.board();
      const top = board.recommendations[0];
      if (!top) return;
      const mastery = await endpoints.kb.mastery({ subject: top.subject_id });
      const name = mastery.subject_name?.trim().toLowerCase();
      if (!name) return;
      const recommended = (await endpoints.studyPlans.list()).find(
        (plan) =>
          plan.subject.trim().toLowerCase() === name ||
          plan.subject.trim().toLowerCase().includes(name),
      );
      if (recommended) setActiveId(recommended.id);
    } catch {
      /* the focus board is advisory — keep the user's selection */
    }
  }, []);

  useEffect(() => {
    void refresh();
    endpoints.ai
      .health()
      .then((h) => setAiMode(h.available && h.model ? `AI · ${h.model}` : 'Offline'))
      .catch(() => setAiMode('Offline'));
  }, [refresh]);

  const generate = async () => {
    if (!form.subject.trim() || loading) return;
    setLoading(true);
    setError('');
    try {
      const res = await endpoints.ai.studyPlan(form.subject.trim(), form.examDate || undefined);
      const plan = res.plan;
      if (aiMode === 'Offline') {
        // Offline output is a sample: preview only, never saved as a real plan (default applied by the orchestrator, owner not yet decided: D-P7-10).
        setPreview({ subject: plan.subject, weeks: plan.weeks });
      } else {
        const saved = await endpoints.studyPlans.create({
          subject: plan.subject,
          exam_date: plan.exam_date,
          weeks: plan.weeks,
        });
        await refresh();
        setActiveId(saved.id);
      }
      setForm({ subject: '', examDate: '' });
    } catch {
      setError('Generation failed — please try again.');
    }
    setLoading(false);
  };

  const handleDelete = async (id: number) => {
    if (!confirmDelete('this study plan')) return;
    try {
      await endpoints.studyPlans.delete(id);
      await refresh();
    } catch {
      /* silent */
    }
  };

  const startEdit = () => {
    if (!active) return;
    setDraft({
      subject: active.subject,
      examDate: active.exam_date ?? '',
      weeks: active.weeks.map((w) => ({ ...w })),
    });
    setSaveError('');
    setEditing(true);
  };

  const cancelEdit = () => {
    setEditing(false);
    setDraft(null);
    setSaveError('');
  };

  const updateDraftWeek = (index: number, patch: Partial<StudyPlanWeek>) => {
    setDraft((d) =>
      d ? { ...d, weeks: d.weeks.map((w, i) => (i === index ? { ...w, ...patch } : w)) } : d,
    );
  };

  const addWeek = () => {
    setDraft((d) =>
      d
        ? {
            ...d,
            weeks: [
              ...d.weeks,
              { week: d.weeks.length + 1, topic: '', tasks: [] } as StudyPlanWeek,
            ],
          }
        : d,
    );
  };

  const removeWeek = (index: number) => {
    setDraft((d) =>
      d
        ? {
            ...d,
            weeks: d.weeks
              .filter((_, i) => i !== index)
              .map((w, i) => ({ ...w, week: i + 1 })),
          }
        : d,
    );
  };

  const saveEdit = async () => {
    if (!active || !draft || saving) return;
    if (!draft.subject.trim()) {
      setSaveError('Subject must not be empty.');
      return;
    }
    setSaving(true);
    setSaveError('');
    try {
      // Tasks are edited one per line; blank lines are dropped on save.
      const weeks = draft.weeks.map((w) => ({
        ...w,
        topic: w.topic,
        tasks: w.tasks.map((t) => t.trim()).filter((t) => t.length > 0),
      }));
      const saved = await endpoints.studyPlans.update(active.id, {
        subject: draft.subject.trim(),
        exam_date: draft.examDate || null,
        weeks,
      });
      setPlans((cur) => cur.map((p) => (p.id === saved.id ? saved : p)));
      setEditing(false);
      setDraft(null);
    } catch {
      setSaveError('Could not save the changes — please try again.');
    }
    setSaving(false);
  };

  const active = plans.find((p) => p.id === activeId) ?? plans[0] ?? null;
  const canGenerate = !loading && form.subject.trim().length > 0;

  return (
    <div className="fade-in" style={{ maxWidth: 820 }}>
      <Header title="Study Plans" />

      <nav aria-label="Related pages" style={{ display: 'flex', gap: '0.75rem', fontSize: '0.8rem', marginBottom: '1rem' }}>
        <Link to="/calendar" style={{ color: 'var(--accent)' }}>📅 Calendar</Link>
        <Link to="/tasks" style={{ color: 'var(--accent)' }}>✅ Tasks</Link>
      </nav>

      {/* Generator */}
      <div className="card" style={{ marginBottom: '1.5rem' }}>
        <h2 className="widget-title" style={{ marginBottom: '0.75rem' }}>✨ Generate AI Study Plan</h2>
        {aiMode === 'Offline' && (
          <div
            style={{
              display: 'flex',
              gap: '0.5rem',
              alignItems: 'flex-start',
              background: 'var(--warning-muted)',
              border: '1px solid var(--warning)',
              borderRadius: 10,
              padding: '0.6rem 0.85rem',
              fontSize: '0.75rem',
              color: 'var(--warning)',
              marginBottom: '0.85rem',
            }}
          >
            <span>⚠️</span> AI is offline — a sample plan will be generated.
          </div>
        )}
        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
          <input
            aria-label="Subject or topic"
            value={form.subject}
            onChange={(e) => setForm((f) => ({ ...f, subject: e.target.value }))}
            placeholder="Subject or topic (e.g. Calculus Final)"
            onKeyDown={(e) => e.key === 'Enter' && void generate()}
            style={{ flex: 2, minWidth: 200 }}
          />
          <input
            type="date"
            aria-label="New plan exam date"
            value={form.examDate}
            onChange={(e) => setForm((f) => ({ ...f, examDate: e.target.value }))}
            style={{ flex: 1, minWidth: 140 }}
          />
          <button type="button" className="btn btn-primary" onClick={() => void generate()} disabled={!canGenerate}>
            {loading ? 'Generating…' : '✨ Generate'}
          </button>
        </div>
        {error && <p style={{ fontSize: '0.75rem', color: 'var(--danger)', marginTop: '0.5rem' }}>{error}</p>}
      </div>

      {preview && (
        <div className="card" style={{ marginBottom: '1.25rem' }}>
          <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
            Sample preview, not saved. Turn on AI to generate a plan you can keep.
          </div>
          <h3 style={{ margin: '0.5rem 0' }}>{preview.subject}</h3>
          {preview.weeks.map((w, i) => (
            <div key={i} style={{ marginBottom: '0.5rem' }}>
              <strong>W{i + 1}</strong> {w.topic}
              <ul>
                {w.tasks.map((t, j) => (
                  <li key={j}>{t}</li>
                ))}
              </ul>
            </div>
          ))}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPreview(null)}>
            Dismiss preview
          </button>
        </div>
      )}

      {/* Saved plan chips */}
      {plans.length > 0 && (
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '1.25rem' }}>
          {plans.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                // Switching away from an open draft would discard it, so ask first.
                if (p.id !== activeId && draft && !window.confirm('Discard unsaved changes to this study plan?')) return;
                setActiveId(p.id);
                setEditing(false);
                setDraft(null);
                setSaveError('');
              }}
              className="btn btn-sm"
              style={activeId === p.id ? { color: 'var(--info)', borderColor: 'var(--info)', background: 'var(--info-muted)' } : undefined}
            >
              {p.subject}
            </button>
          ))}
        </div>
      )}

      {/* Active plan */}
      {active ? (
        editing && draft ? (
          <div>
            <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
              <input
                value={draft.subject}
                onChange={(e) => setDraft((d) => (d ? { ...d, subject: e.target.value } : d))}
                placeholder="Subject"
                aria-label="Subject"
                style={{ flex: 2, minWidth: 200 }}
              />
              <input
                type="date"
                value={draft.examDate}
                onChange={(e) => setDraft((d) => (d ? { ...d, examDate: e.target.value } : d))}
                aria-label="Exam date"
                style={{ flex: 1, minWidth: 140 }}
              />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              {draft.weeks.map((w, i) => (
                <div key={i} className="card" style={{ padding: '1.25rem' }}>
                  <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', marginBottom: '0.75rem' }}>
                    <span
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 10,
                        background: 'var(--info)',
                        color: '#0b0e14',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontWeight: 700,
                        fontSize: '0.8rem',
                        flexShrink: 0,
                        boxShadow: '0 4px 12px var(--info-muted)',
                      }}
                    >
                      W{w.week}
                    </span>
                    <input
                      value={w.topic}
                      onChange={(e) => updateDraftWeek(i, { topic: e.target.value })}
                      placeholder="Week topic"
                      aria-label={`Week ${w.week} topic`}
                      style={{ flex: 1 }}
                    />
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => removeWeek(i)}>
                      Remove week
                    </button>
                  </div>
                  <textarea
                    value={w.tasks.join('\n')}
                    onChange={(e) =>
                      updateDraftWeek(i, { tasks: e.target.value.split('\n') })
                    }
                    placeholder="Tasks — one per line"
                    aria-label={`Week ${w.week} tasks`}
                    rows={Math.max(3, w.tasks.length)}
                    style={{ width: '100%', resize: 'vertical' }}
                  />
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '1rem', alignItems: 'center' }}>
              <button type="button" className="btn btn-ghost btn-sm" onClick={addWeek}>
                + Add week
              </button>
              <span style={{ flex: 1 }} />
              <button type="button" className="btn btn-ghost btn-sm" onClick={cancelEdit} disabled={saving}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void saveEdit()} disabled={saving}>
                {saving ? 'Saving…' : 'Save'}
              </button>
            </div>
            {saveError && (
              <p style={{ fontSize: '0.75rem', color: 'var(--danger)', marginTop: '0.5rem' }}>{saveError}</p>
            )}
          </div>
        ) : (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
            <h2 style={{ fontSize: '1.05rem', fontWeight: 700 }}>
              {active.subject}
              {active.exam_date ? <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginLeft: '0.5rem' }}>exam {active.exam_date}</span> : null}
            </h2>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button type="button" className="btn btn-ghost btn-sm" onClick={startEdit}>
                ✏️ Edit
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => exportStudyPlanToPDF(active.subject, active.exam_date, active.weeks)}>
                📄 Export PDF
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void handleDelete(active.id)}>
                🗑 Delete
              </button>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            {active.weeks.map((w) => (
              <div key={w.week} className="card" style={{ padding: '1.25rem' }}>
                <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', marginBottom: '0.75rem' }}>
                  <span
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 10,
                      background: 'var(--info)',
                      color: '#0b0e14',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontWeight: 700,
                      fontSize: '0.8rem',
                      flexShrink: 0,
                      boxShadow: '0 4px 12px var(--info-muted)',
                    }}
                  >
                    W{w.week}
                  </span>
                  <span style={{ fontWeight: 700, fontSize: '0.9rem' }}>{w.topic}</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  {w.tasks.map((t, i) => (
                    <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      <span style={{ width: 5, height: 5, borderRadius: '50%', background: 'var(--info)', flexShrink: 0 }} />
                      {t}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
        )
      ) : (
        <div className="card empty-state">
          <div className="empty-icon">📚</div>
          <div className="empty-title">No study plans yet</div>
          <div className="empty-message">Type a subject above and let AI build you a week-by-week plan.</div>
        </div>
      )}
    </div>
  );
};
