// AI Tutor, practice, mocks, interview, skills types (Phase 7).
// Extracted from services/api.ts (F8 split).

// ----- Second Brain Phase 7 types (AI Tutor & Assessment, Ideas 61-70) -----
export interface TutorSource {
  chunk_id: number | null;
  document_id: number | null;
  title: string | null;
  source_path: string | null;
  snippet: string;
  score: number | null;
}

/** GAP-08: one step of a Deep Solve plan. ``done`` steps carry their result. */
export interface SolveStep {
  goal: string;
  status: 'pending' | 'done' | 'failed';
  result: string;
}

/** W3-3: why a reply is an abstention or not model-generated. */
export type TutorReason = 'no_evidence' | 'retrieval_error' | 'provider_unavailable' | 'budget';

export interface TutorChatResponse {
  session_id: number;
  answer: string;
  /** The blocks the answer cites (W3-2). */
  sources: TutorSource[];
  /** Every block that was retrieved, for inspection. */
  retrieved?: TutorSource[];
  empty_retrieval: boolean;
  ai_used: boolean;
  /** GAP-08: 'solve' when Deep Solve ran; steps are empty for chat turns and for offline solve. */
  mode?: 'chat' | 'solve';
  steps?: SolveStep[];
  /** False when the reply has no marker that resolves to a retrieved block. */
  cited?: boolean;
  reason?: TutorReason | null;
  // P8 W-A2 (W-G): the Cortex-data items the reply was built from, the sources that could not be read,
  // and why the deterministic fallback ran (null when a model answered).
  evidence?: { source: string; label: string; freshness?: string }[];
  unavailable?: string[];
  fallback_reason?: string | null;
}

export interface BlockingConcept {
  concept: string;
  definition: string | null;
  topic_id: number | null;
  topic_name: string | null;
  kind: string;
}

export interface TutorDoubtResponse extends TutorChatResponse {
  blocking_concepts: BlockingConcept[];
  follow_ups: string[];
}

export interface TutorSessionItem {
  id: number;
  created_at: string | null;
  updated_at?: string | null;
  title?: string;
  message_count?: number;
}

/** GAP-08: a saved turn when a past session is reopened. */
export interface TutorTranscriptItem {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  sources: TutorSource[];
  mode: 'chat' | 'solve';
  steps: SolveStep[] | null;
  created_at: string | null;
}

export interface TutorTranscriptResponse {
  session: { id: number; created_at: string | null; updated_at: string | null };
  items: TutorTranscriptItem[];
}

/** F1: the Learning Journal entry for one Tutor session; `created` is false when an existing entry was refreshed. */
export interface TutorJournalSaveResponse {
  id: number;
  date: string;
  content: string;
  mood: string | null;
  tags: string | null;
  user_id: number;
  created: boolean;
}

export interface PracticeQuestionItem {
  id: number;
  topic_id: number;
  topic_name: string | null;
  question: string;
  options: string[];
  answer: string;
  explanation: string;
  bloom_level: string;
  difficulty: string;
  status: string;
  created_at: string | null;
  question_type?: string;
}

/** GAP-06: how the question set was produced. ``fallback`` means template questions, not the model. */
export interface PracticePipelineMeta {
  mode: 'ai' | 'fallback';
  /** True when the template fallback was used instead of model-written questions. */
  fallback: boolean;
  fallback_reason: string | null;
  stopped_early: string | null;
  explored_chunks: number;
  planned: string[];
  calls: number;
  repaired: number;
  rejected: number;
  duplicates: number;
  generated: number;
  persisted?: number;
}

export interface PracticeGenerateResponse {
  items: PracticeQuestionItem[];
  generated: number;
  deduped_skipped: boolean;
  pipeline?: PracticePipelineMeta;
}

export interface AdaptiveSession {
  topic_id: number;
  tier: string;
  reason: string;
  available_tiers: string[];
  streak: number;
}

/** A served practice question: no answer key or explanation until it is answered (GAP-04). */
export type PublicPracticeQuestion = Omit<PracticeQuestionItem, 'answer' | 'explanation' | 'status' | 'created_at'>;

export interface PracticeSessionResponse {
  session: AdaptiveSession;
  question: PublicPracticeQuestion | null;
  interaction_id: number | null;
  /** GAP-05: 'review' when a due mistake was served, otherwise the adaptive pick. */
  source?: 'review' | 'adaptive';
}

/** GAP-05: a rating from the spaced-review queue. A typed answer is checked deterministically instead. */
export type ReviewRating = 'again' | 'hard' | 'good' | 'easy';

export interface ReviewQueueItem {
  question_id: number;
  question: PublicPracticeQuestion;
  due_at: string | null;
  interval_days: number;
  ease: number;
  lapses: number;
  review_count: number;
}

export interface ReviewQueueResponse {
  items: ReviewQueueItem[];
  count: number;
}

export interface ReviewResult {
  question_id: number;
  rating: ReviewRating;
  status: string;
  due_at: string | null;
  interval_days: number;
  ease: number;
  review_count: number;
  lapses: number;
}

export interface ReviewAnalytics {
  active: number;
  due: number;
  released: number;
  reviews: number;
  by_rating: Record<ReviewRating, number>;
}

/** GAP-05: a bulk import preview or commit. Row numbers count the header as row 1. */
export interface ImportRowError {
  row: number;
  message: string;
}

export interface ImportPreviewResult {
  rows: number;
  valid: number;
  invalid: number;
  duplicates: number;
  errors: ImportRowError[];
  preview: { row: number; question: string; question_type: string; options: string[]; difficulty: string }[];
}

export interface ImportCommitResult {
  batch_id: number | null;
  created: number;
  skipped: number;
  error_count: number;
  errors: ImportRowError[];
  replayed: boolean;
}

export type PracticeVerdict = 'correct' | 'incorrect';

/** Server-graded result of one answer (GAP-04). */
export interface PracticeAnswerResponse {
  interaction_id: number;
  status: string;
  verdict: PracticeVerdict;
  verdict_source: 'deterministic' | 'judge';
  feedback: string;
  correct_answer: string;
  explanation: string;
  topic_id: number;
  tier: string;
  streak: number;
  tier_moved: boolean;
  accuracy_at_tier: number;
  /** FIX_G R4-2: a question no longer approved gets the verdict but does not count toward mastery. */
  evidence_status?: 'approved' | 'unverified';
  counts_toward_mastery?: boolean;
  evidence_note?: string;
}

export interface MistakeAnalysisResponse {
  analysis_id: number;
  divergence: string;
  missed_points: string[];
  recommendation: string;
  recommended_chunk_id: number | null;
  recommended_concept_id: number | null;
  concept_definition: string | null;
  revision_task_created: boolean;
  ai_used: boolean;
}

export interface MockSection {
  title: string;
  question_ids: number[];
}

export interface MockTestItem {
  id: number;
  subject_id: number;
  title: string;
  duration_mins: number;
  status: string;
  sections: MockSection[];
  question_count: number;
  // Exam-run surface: answers + explanations are stripped server-side.
  questions?: MockQuestionItem[];
  created_at: string | null;
  /** Server-computed attempt count for this paper (defect #75). */
  attempt_count?: number;
}

export interface MockQuestionItem {
  id: number;
  topic_id: number | null;
  question: string;
  options: string[];
  difficulty: string;
}

export interface MockAttemptItem {
  id: number;
  mock_test_id: number;
  started_at: string | null;
  finished_at: string | null;
  score: number;
  total: number;
  per_topic: Record<string, { correct: number; total: number }>;
}

export interface MockSubmitResponse {
  attempt_id: number;
  mock_test_id: number;
  score: number;
  total: number;
  percentage: number;
  late_submission: boolean;
  per_topic: Record<string, { correct: number; total: number }>;
  /** FIX_G R4-2: unverified items are scored but do not count toward mastery. */
  item_evidence?: { question_id: number; evidence_status: 'approved' | 'unverified'; counts_toward_mastery: boolean }[];
  unverified_items?: number;
  evidence_note?: string;
}

export interface InterviewQuestion {
  question: string;
  topic_id: number | null;
  expected: string;
  model_solution: string;
}

export interface InterviewSession {
  id: number;
  skill: string;
  level: string;
  questions: InterviewQuestion[];
  answers: Record<string, { answer: string; score: number; strengths: string[]; misconceptions: string[]; action_items: string[] }>;
  total_score: number;
  status: string;
  created_at: string | null;
}

export interface InterviewAnswerResponse {
  index: number;
  score: number;
  strengths: string[];
  misconceptions: string[];
  action_items: string[];
  ai_used: boolean;
}

export interface InterviewFinishResponse {
  session_id: number;
  skill: string;
  level: string;
  answered: number;
  total_score: number;
  status: string;
}

export interface GradeAnswerAdvancedResponse {
  score: number;
  strengths: string[];
  misconceptions: string[];
  action_items: string[];
  ai_used: boolean;
  mode: string;
}

export interface UserSkillItem {
  skill_id: string;
  name: string;
  level: number;
  mastery: number;
  contributing_topics: { topic_id: number; topic_name: string; score: number }[];
  updated_at: string | null;
}

export interface SkillsResponse {
  skills: UserSkillItem[];
}

export interface SkillsExportResponse {
  format: string;
  content: string;
}
