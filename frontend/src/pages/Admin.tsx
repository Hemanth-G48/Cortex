import { useState } from 'react';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Badge, Field, Select, Skeleton } from '../design/ui';
import { endpoints } from '../services/api';
import type { CurriculumUnit, Institution, Program, Subject } from '../services/api';
import { InstitutionTable } from '../components/curriculum/InstitutionTable';
import { InstitutionForm } from '../components/curriculum/InstitutionForm';
import { ProgramForm } from '../components/curriculum/ProgramForm';
import { SubjectForm } from '../components/curriculum/SubjectForm';
import { UnitForm } from '../components/curriculum/UnitForm';
import { SettingsSection } from '../components/settings/SettingsUi';

const INSTITUTIONS = ['admin', 'institutions'];

/** Settings › Curriculum admin (header-less tab content; the hub only shows it to the owner account). */
export const Admin = () => {
  const [instId, setInstId] = useState<number | null>(null);
  const [progId, setProgId] = useState<number | null>(null);
  const [subjId, setSubjId] = useState<number | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const institutions = useRequest<Institution[]>(INSTITUTIONS, () => endpoints.admin.allInstitutions());
  const programs = useRequest<Program[]>(['curriculum', 'programs', instId], () => endpoints.curriculum.programs(instId as number), { enabled: instId != null });
  const subjects = useRequest<Subject[]>(['curriculum', 'subjects', progId], () => endpoints.curriculum.subjects(progId as number), { enabled: progId != null });
  const units = useRequest<CurriculumUnit[]>(['curriculum', 'units', subjId], () => endpoints.curriculum.units(subjId as number), { enabled: subjId != null });

  const toggle = useMutation((i: Institution) => endpoints.admin.toggleInstitution(i.id), {
    invalidate: [INSTITUTIONS],
    success: (r, i) => (r.is_active ? `${i.name} approved` : `${i.name} deactivated`),
    error: "Couldn't update the status",
    // Approve and Deactivate are inverses, so Undo is the same call again.
    undo: (_r, i) => endpoints.admin.toggleInstitution(i.id),
  });
  const onToggle = async (i: Institution) => {
    setBusyId(i.id);
    await toggle.mutate(i);
    setBusyId(null);
  };

  const pickInstitution = (id: number | null) => { setInstId(id); setProgId(null); setSubjId(null); };
  const pickProgram = (id: number | null) => { setProgId(id); setSubjId(null); };

  return (
    <div className="st-col is-wide">
      <SettingsSection title="Institutions" description="Approve institutions so they appear in the catalogue and in student enrolment. Deactivating hides one again; nothing is deleted.">
        <PageState
          request={institutions}
          what="institutions"
          skeleton={<Skeleton height="8rem" />}
          empty={{ title: 'No institutions yet', description: 'Add the first one below.' }}
        >
          {(list) => <InstitutionTable institutions={list} onToggle={(i) => void onToggle(i)} busyId={busyId} />}
        </PageState>
      </SettingsSection>

      <SettingsSection title="Add institution" description="New institutions start as Pending until you approve them above.">
        <InstitutionForm onCreated={institutions.reload} />
      </SettingsSection>

      <SettingsSection title="Curate catalog" description="Pick an institution to add programs, then a program for subjects, then a subject for units.">
        <div className="st-catalog">
          <div className="st-catalog-col">
            <Field label="Institution (for program)">
              <Select value={instId ?? ''} onChange={(e) => pickInstitution(e.target.value ? Number(e.target.value) : null)}>
                <option value="">— Select —</option>
                {institutions.data?.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
              </Select>
            </Field>
            {instId != null && <ProgramForm key={instId} institutionId={instId} onCreated={programs.reload} />}
          </div>

          <div className="st-catalog-col">
            <Field label="Program (for subject)" help={instId == null ? 'Choose an institution first.' : programs.status === 'error' ? `Couldn't load programs: ${programs.error?.userMessage}` : undefined}>
              <Select value={progId ?? ''} onChange={(e) => pickProgram(e.target.value ? Number(e.target.value) : null)} disabled={instId == null}>
                <option value="">{instId != null && programs.status === 'loading' ? 'Loading…' : '— Select —'}</option>
                {programs.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
            {progId != null && <SubjectForm key={progId} programId={progId} onCreated={subjects.reload} />}
          </div>

          <div className="st-catalog-col">
            <Field label="Subject (for unit)" help={progId == null ? 'Choose a program first.' : subjects.status === 'error' ? `Couldn't load subjects: ${subjects.error?.userMessage}` : undefined}>
              <Select value={subjId ?? ''} onChange={(e) => setSubjId(e.target.value ? Number(e.target.value) : null)} disabled={progId == null}>
                <option value="">{progId != null && subjects.status === 'loading' ? 'Loading…' : '— Select —'}</option>
                {subjects.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            </Field>
            {subjId != null && <UnitForm key={subjId} subjectId={subjId} onCreated={units.reload} />}
          </div>
        </div>
      </SettingsSection>

      {subjId != null && (
        <SettingsSection title="Units under subject">
          <PageState
            request={units}
            what="units"
            skeleton={<Skeleton height="4rem" />}
            empty={{ title: 'No units yet', description: 'Add the first unit with the form above.' }}
          >
            {(list) => (
              <div className="st-units">
                {list.map((u) => (
                  <div key={u.id} className="st-unit">
                    <Badge tone="neutral" icon={false}>Unit {u.unit_number}</Badge>
                    {u.name}
                  </div>
                ))}
              </div>
            )}
          </PageState>
        </SettingsSection>
      )}
    </div>
  );
};

export default Admin;
