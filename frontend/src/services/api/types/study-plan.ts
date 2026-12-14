// Study plan types.
// Extracted from services/api.ts (F8 split).

// ----- Study plans types (99-phase plan, Groups 6-7) -----
export interface StudyPlanWeek {
  week: number;
  topic: string;
  tasks: string[];
  // Extra per-week fields stored by topic-grounded plans (services/kb/plans.py).
  // Named here so they round-trip through an edit instead of being dropped
  // by the editor's spread. (No index signature: AIStudyPlanWeek must stay
  // assignable to this type at the generate call site.)
  topic_ids?: number[];
  chunk_refs?: string[];
  hours_estimate?: number;
}

export interface StudyPlan {
  id: number;
  subject: string;
  exam_date: string | null;
  weeks: StudyPlanWeek[];
  created_at: string | null;
}
