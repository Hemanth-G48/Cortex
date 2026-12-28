import { useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Page } from '../app/Page';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Button, Field, Select, Skeleton } from '../design/ui';
import { CircleAlert, CircleCheck } from '../design/icons';
import { useProfile } from '../hooks/useProfile';
import { endpoints } from '../services/api';
import type { EnrollmentSummary, Institution, Program } from '../services/api';
import '../components/settings/settings-ui.css';

/**
 * Enrolment: choose the institution and program that drive the curriculum, materials and quiz progress.
 * One focused form. It renders inside the app frame (the onboarding route is not yet outside the shell: CR-H1-2).
 */
export const CompleteProfile = () => {
  // Single-owner app: no auth gate — the profile is always the owner's.
  const { refresh: refreshMe } = useProfile();
  const navigate = useNavigate();
  const location = useLocation();

  const [instId, setInstId] = useState<number | null>(null);
  const [progId, setProgId] = useState<number | null>(null);
  const [tried, setTried] = useState(false);

  const institutions = useRequest<Institution[]>(['curriculum', 'institutions'], () => endpoints.curriculum.institutions());
  // One request for the enrolment: the Overview badge and this page share the cache key.
  const enrollment = useRequest<EnrollmentSummary>(['enrollment', 'summary'], () => endpoints.enrollment.summary(), { retry: false });
  const current = enrollment.data ?? null;
  const currentInstId = current?.institution_id ?? null;
  const currentProgId = current?.program_id ?? null;

  // The institution whose programs are listed: the freshly picked one, or the current enrolment.
  const target = instId ?? currentInstId;
  const programs = useRequest<Program[]>(['curriculum', 'programs', target], () => endpoints.curriculum.programs(target as number), { enabled: target != null, retry: false });

  const save = useMutation(
    (d: { institution_id: number; program_id: number }) => endpoints.enrollment.update({ institution_id: d.institution_id, program_id: d.program_id }),
    { invalidate: [['enrollment']], success: 'Enrollment saved', error: "Couldn't save your enrollment" },
  );

  const selectedInstitution = useMemo(() => institutions.data?.find((i) => i.id === instId) ?? null, [institutions.data, instId]);
  const instValue = instId ?? currentInstId;
  // The enrolled program only applies until the user picks another institution.
  const progValue = progId ?? (instId == null ? currentProgId : null);

  const onSave = async () => {
    setTried(true);
    if (instValue == null || progValue == null) return;
    const res = await save.mutate({ institution_id: instValue, program_id: progValue });
    if (!res.ok) return;
    await refreshMe();
    navigate('/');
  };
  const onCancel = () => { if (location.key === 'default') navigate('/'); else navigate(-1); };

  return (
    <Page title="Complete your profile" description="Choose your institution and program so Cortex can show your curriculum, materials and quiz progress.">
      <div className="cp-card">
        {enrollment.status === 'error' && (
          <div className="st-result is-fail" role="alert">
            <CircleAlert size={16} aria-hidden="true" />
            <span>Could not load your current enrollment. You can still choose one below.</span>
          </div>
        )}
        {current?.institution_name && (
          <div className="cp-current" role="status">
            <strong><CircleCheck size={16} aria-hidden="true" />Currently enrolled</strong>
            <span>{current.institution_name} · {current.program_name} · {current.subjects.length} subjects</span>
            <span className="st-muted">Pick a new institution or program below to switch.</span>
          </div>
        )}

        <PageState
          request={institutions}
          what="institutions"
          skeleton={<div className="st-form"><Skeleton height="3.5rem" /><Skeleton height="3.5rem" /></div>}
          empty={{ title: 'No institutions available', description: 'Ask the owner account to add one under Settings › Curriculum admin.' }}
        >
          {(list) => (
            <form className="st-form" noValidate onSubmit={(e) => { e.preventDefault(); void onSave(); }}>
              <Field label="Institution" required error={tried && instValue == null ? 'Choose your institution.' : undefined}>
                <Select aria-label="Institution" value={instValue ?? ''} onChange={(e) => { setInstId(e.target.value ? Number(e.target.value) : null); setProgId(null); }}>
                  <option value="">— Select institution —</option>
                  {list.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.short_name})</option>)}
                </Select>
              </Field>

              <Field label="Program" required error={tried && instValue != null && progValue == null ? 'Choose your program.' : undefined}>
                <Select aria-label="Program" value={progValue ?? ''} onChange={(e) => setProgId(e.target.value ? Number(e.target.value) : null)} disabled={!selectedInstitution && currentInstId == null}>
                  <option value="">{target != null && programs.status === 'loading' ? 'Loading programs…' : '— Select program —'}</option>
                  {programs.data?.map((p) => <option key={p.id} value={p.id}>{p.code ? `${p.name} (${p.code})` : p.name}</option>)}
                </Select>
              </Field>

              {programs.status === 'error' && (
                <p className="st-inline" role="alert">
                  <CircleAlert size={16} aria-hidden="true" />
                  <span>Could not load programs.</span>
                  <Button size="sm" variant="ghost" onClick={programs.reload}>Retry</Button>
                </p>
              )}
              {target != null && programs.data?.length === 0 && <p className="st-muted" role="status">No active programs for this institution yet.</p>}

              <div className="cp-actions">
                <Button variant="ghost" onClick={onCancel} disabled={save.isPending}>Cancel</Button>
                <Button variant="primary" type="submit" loading={save.isPending}>Save enrollment</Button>
              </div>
            </form>
          )}
        </PageState>
      </div>
    </Page>
  );
};

export default CompleteProfile;
