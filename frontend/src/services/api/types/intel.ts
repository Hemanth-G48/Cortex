// Phase 8 Intelligence contracts. Mirrors backend/app/schemas/intel.py (W-A).
// Keep field names and literal unions in step with the Pydantic models.

export type IntelFreshness = 'fresh' | 'stale' | 'unknown'
export type IntelSourceStatus = 'ok' | 'empty' | 'unavailable'
export type IntelConfidence = 'confirmed' | 'inferred'
export type IntelReevaluateWhen = 'evidence_changed' | 'deadline_passed' | 'expires'

export interface IntelEvidenceRef {
  source: string // table:id
  as_of: string | null
  freshness: IntelFreshness
  label: string
}

export interface IntelContextItem {
  source: string
  as_of: string | null
  freshness: IntelFreshness
  confidence: IntelConfidence
  label: string
  conflicts: string[]
}

export interface IntelContextSection {
  status: IntelSourceStatus
  items: IntelContextItem[]
  as_of: string | null
  freshness: IntelFreshness
  source_refs: string[]
}

export interface IntelContextSources {
  assignments: IntelContextSection
  courses: IntelContextSection
  academic: IntelContextSection
  tasks: IntelContextSection
  mastery: IntelContextSection
  activity: IntelContextSection
  notes: IntelContextSection
  preferences: IntelContextSection
  history: IntelContextSection
  memory: IntelContextSection
  plan: IntelContextSection
}

// Existing bundle keys are kept alongside `sources`.
export interface IntelContextBundle {
  sources: IntelContextSources
  [key: string]: unknown
}

export interface IntelExpectedBenefit {
  text: string
  estimate: true
}

export interface IntelRecommendationItem {
  id: string // domain:target
  domain: 'study' | 'revisit' | 'read' | 'practice' | 'deadline' | 'project' | 'workload'
  action: string
  title: string
  reason: string
  reason_text: string
  evidence: IntelEvidenceRef[] // at least one
  priority: number // 0..1
  rank: number
  expected_benefit: IntelExpectedBenefit
  estimated_minutes: number
  deadline: string | null
  confidence: number // 0..1
  expires_at: string
  reevaluate_when: IntelReevaluateWhen
}

export interface IntelRecommendationList {
  items: IntelRecommendationItem[]
  total: number
  weights: Record<string, number>
}

export interface IntelStateResult {
  kind: string
  item_key: string
  status: string
  fingerprint: string | null
  reevaluate_after: string | null
}

// GET /api/kb/recommendations/dismissed: dismissals that still hide a current item (W-L).
export interface IntelDismissedItem {
  id: string
  title: string
  domain: string
  dismissed_at: string | null
  reevaluate_after: string | null
  reevaluate_when: IntelReevaluateWhen
}

export interface IntelDismissedList {
  items: IntelDismissedItem[]
  total: number
}

export type IntelRiskKind =
  | 'deadline_approaching'
  | 'deadline_overdue'
  | 'revision_needed'
  | 'prep_gap'
  | 'unrealistic_schedule'

export interface IntelRiskFactor {
  name: string
  value: number | string
  source: string
  weight: number
}

export interface IntelRiskFact {
  label: string
  value: string
  source: string
}

export interface IntelPrediction {
  label: 'estimate'
  statement: string
  method_id: string
}

export interface IntelRiskItem {
  id: string // risk:<kind>:<target>
  kind: IntelRiskKind
  target: string
  title: string
  factors: IntelRiskFactor[]
  evidence: IntelRiskFact[] // facts only
  prediction: IntelPrediction | null
  confidence: number
  freshness: IntelFreshness
  dismissible: true
  corrected: boolean
  // 'risk' = the rule met the gate on the labelled set; 'watch' = shown, not gated.
  tier: 'risk' | 'watch'
}

export interface IntelRiskList {
  items: IntelRiskItem[]
  total: number
  as_of: string
}

// A correction can remove the item (item is null then); the stored correction stays.
export interface IntelRiskCorrectionResult {
  saved: boolean
  status: 'active' | 'no_longer_flagged'
  item: IntelRiskItem | null
}

export interface IntelPlanBlock {
  activity: string
  time_range: string // HH:MM-HH:MM
  source_type: string | null
  source_id: number | null
  minutes: number
  reason: string
  locked: boolean
}

export interface IntelUnscheduledItem {
  label: string
  minutes: number
  reason: string
}

export interface IntelPlanFeasibility {
  scheduled_minutes: number
  available_minutes: number
  feasible: boolean
  conflicts: string[]
  adjustments: string[]
}

export interface IntelPlanDiff {
  added: IntelPlanBlock[]
  removed: IntelPlanBlock[]
  kept_locked: number
}

export interface IntelDayPlanProposal {
  date: string // YYYY-MM-DD
  status: 'proposed' | 'applied' | 'rejected'
  blocks: IntelPlanBlock[]
  unscheduled: IntelUnscheduledItem[]
  feasibility: IntelPlanFeasibility
  diff: IntelPlanDiff
  input_fingerprint: string
  created_at: string
  // Set by GET /day/plan/proposal: stored fingerprint still matches the current inputs.
  is_current: boolean
}

export interface IntelPreferenceProvenance {
  source: 'default' | 'explicit' | 'inferred' | 'unknown'
  updated_at: string | null
}

export interface IntelPendingInference {
  key: string
  field: string
  old: unknown
  new: unknown
  reason: string
  created_at: string | null
}

export interface IntelPreferenceView {
  values: Record<string, unknown>
  provenance: Record<string, IntelPreferenceProvenance>
  pending: IntelPendingInference[]
}
