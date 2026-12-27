import { useRequest, type UseRequestResult } from '../data/useRequest';
import { endpoints } from '../services/api';
import type { CurriculumUnit, MaterialListResponse, Subject } from '../services/api';

export const MATERIALS_PAGE_SIZE = 20;

/**
 * A unit, its subject (for the breadcrumb) and one page of its searchable material list.
 * Each is its own keyed request, so the unit shows as soon as it arrives and a failed subject
 * only costs the breadcrumb label. `query` and `page` come from the caller (the URL).
 */
export const useUnit = (unitId: number, query: string, page: number): {
  unit: UseRequestResult<CurriculumUnit>;
  subject: UseRequestResult<Subject>;
  materials: UseRequestResult<MaterialListResponse>;
} => {
  const valid = Number.isFinite(unitId);
  const unit = useRequest<CurriculumUnit>(['curriculum', 'unit', unitId], () => endpoints.curriculum.unit(unitId), { enabled: valid });
  const subjectId = unit.data?.subject_id;
  const subject = useRequest<Subject>(['curriculum', 'subject', subjectId ?? null], () => endpoints.curriculum.subject(subjectId as number), { enabled: subjectId != null });
  const materials = useRequest<MaterialListResponse>(
    ['materials', unitId, query, page],
    () => endpoints.materials.list(unitId, query || undefined, page, MATERIALS_PAGE_SIZE),
    { enabled: valid, keepPreviousData: true },
  );
  return { unit, subject, materials };
};
