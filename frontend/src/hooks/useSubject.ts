import { useRequest, type UseRequestResult } from '../data/useRequest';
import { endpoints } from '../services/api';
import type { Subject, CurriculumUnit } from '../services/api';

export interface SubjectUnit extends CurriculumUnit {
  /** Number of materials, or null when the count could not be loaded (shown as unavailable, never as 0). */
  material_count: number | null;
}

/**
 * A curriculum subject and its units, each annotated with a material count.
 * The catalogue units carry no count and there is no bulk endpoint, so it is one small request per unit
 * (change request CR-E2-1 asks for `material_count` on the units list).
 */
export const useSubject = (subjectId: number): { subject: UseRequestResult<Subject>; units: UseRequestResult<SubjectUnit[]> } => {
  const valid = Number.isFinite(subjectId);
  const subject = useRequest<Subject>(['curriculum', 'subject', subjectId], () => endpoints.curriculum.subject(subjectId), { enabled: valid });
  const units = useRequest<SubjectUnit[]>(
    ['curriculum', 'subject-units', subjectId],
    async () => {
      const rows = await endpoints.curriculum.units(subjectId);
      const counts = await Promise.all(
        // best-effort: a failed count shows "unavailable" for that unit; the units themselves still load.
        rows.map((u) => endpoints.materials.list(u.id, undefined, 1, 1).then((r) => r.total).catch(() => null)),
      );
      return rows.map((u, i) => ({ ...u, material_count: counts[i] }));
    },
    { enabled: valid },
  );
  return { subject, units };
};
