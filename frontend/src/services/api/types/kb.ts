// Second Brain / Knowledge Base types (Phases 1-10).
// Extracted from services/api.ts (F8 split).

// ----- Second Brain / Knowledge Base types (Phase 1) -----
export type KbSourceType = 'vault_folder' | 'local_dir' | 'upload' | 'cloud';

export type KbSyncType = 'none' | 'git' | 'drive' | 'clip' | 'local';

export interface KbSource {
  id: number;
  user_id: number;
  name: string;
  source_type: KbSourceType;
  root_path: string | null;
  enabled: boolean;
  last_scanned_at: string | null;
  files_seen: number;
  files_added: number;
  files_changed: number;
  files_removed: number;
  created_at: string | null;
  document_count: number;
  // Phase 9 (Idea 89): external sync adapter + per-source cursor.
  sync_type: KbSyncType;
  sync_cursor: Record<string, unknown> | null;
  // "local" adapter (Copy Recent Notes): external vault dir mirrored into
  // the source's knowledge root (second_brain/notes).
  sync_source_path: string | null;
}

export type KbDocumentStatus = 'new' | 'changed' | 'unchanged' | 'deleted' | 'failed' | 'draft';

export interface KbDocument {
  id: number;
  user_id: number;
  source_id: number | null;
  path_rel: string | null;
  title: string | null;
  doc_type: string;
  content_hash: string | null;
  char_count: number;
  frontmatter: Record<string, unknown> | null;
  outline: { level: number; text: string; char_start: number }[] | null;
  metadata: {
    wikilinks?: string[];
    tags?: string[];
    callouts?: string[];
    arxiv_id?: string;
    authors?: string[];
    abstract?: string;
    clipped?: boolean;
    canonical_url?: string | null;
    retrieved_at?: string;
  } | null;
  ocr_used: boolean;
  needs_ocr: boolean;
  status: KbDocumentStatus;
  /** Why the last ingest failed; null after a successful ingest. */
  last_error?: string | null;
  doc_date: string | null;
  // Phase 2 metadata fields (Idea 13)
  author: string | null;
  source_url: string | null;
  language: string | null;
  reading_time_seconds: number | null;
  // Phase 2 dirty flags (Idea 20)
  embedding_dirty: boolean;
  graph_dirty: boolean;
  tags_dirty: boolean;
  // Phase 4 note-quality cache (Idea 39)
  quality_score: number | null;
  quality_detail: Record<string, unknown> | null;
  // Phase 9 (Idea 86): summary stale flag consumed by the nightly job.
  summary_dirty: boolean;
  created_at: string | null;
  updated_at: string | null;
  indexed_at: string | null;
  chunk_count: number;
}

export interface KbChunk {
  id: number;
  document_id: number;
  seq: number;
  content: string;
  char_start: number;
  char_end: number;
  heading_path: string | null;
  token_estimate: number;
}

export type KbJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'interrupted';

export interface KbJob {
  id: number;
  user_id: number;
  job_type: string;
  status: KbJobStatus;
  total_items: number;
  processed_items: number;
  error: string | null;
  ref_type: string | null;
  ref_id: number | null;
  created_at: string | null;
  finished_at: string | null;
  summary: Record<string, number> | null;
}

export interface KbScanResult {
  job: KbJob;
  summary: Record<string, number> | null;
}

// GAP-02 review strategies (GET/PUT /api/kb/review/strategy). A strategy sets the
// FSRS desired retention and the max-interval scale for future reviews.
export type KbReviewPresetId = 'daily-long-term' | 'exam-cramming' | 'language' | 'science';

export interface KbReviewPreset {
  id: KbReviewPresetId;
  name: string;
  description: string;
  desired_retention: number;
  interval_scale: number;
  // Reference review rounds (days) per knowledge type; FSRS retention drives actual timing.
  intervals: Record<KbKnowledgeType, number[]>;
}

export interface KbReviewStrategies {
  items: KbReviewPreset[];
  default: KbReviewPresetId;
  bounds: { desired_retention: [number, number] };
}

export interface KbReviewStrategyView {
  binding: {
    scope: 'subject' | 'topic';
    scope_id: number;
    preset: KbReviewPresetId;
    desired_retention: number;
    interval_scale: number;
  } | null;
  effective: {
    preset: KbReviewPresetId;
    desired_retention: number;
    interval_scale: number;
    source: 'binding' | 'global';
  };
}

export interface KbReviewStrategyInput {
  scope: 'subject' | 'topic';
  subject_id?: number;
  topic_id?: number;
  preset: KbReviewPresetId;
  desired_retention?: number;
}

// GAP-01 mastery gate (GET /api/kb/mastery/overview). Evidence is observed
// results only; overrides and deferrals are learner decisions.
export type KbKnowledgeType = 'memory' | 'procedure' | 'concept' | 'design';
export type KbMasteryStage = 'not_started' | 'explain' | 'practice' | 'completed';
export type KbMasteryNextAction = 'probe' | 'teach' | 'practice' | 'complete';

export interface KbMasteryOverride {
  action: 'master' | 'defer';
  reason: string;
  defer_until: string | null;
}

export interface KbMasteryGateTopic {
  topic_id: number;
  topic_name: string;
  subject_id: number;
  knowledge_type: KbKnowledgeType;
  stage: KbMasteryStage;
  next_action: KbMasteryNextAction;
  // Observed-evidence score from the gate (derived, not the legacy scorer).
  mastery_score: number;
  evidence_count: number;
  gate: { threshold: number | null; cleared: boolean; missing: string[]; reason: string };
  override: KbMasteryOverride | null;
  // P6-09/P6-12: six-state label, confidence and reason sentence (absent on older backends).
  state?: KbLearnerState;
  confidence?: number;
  state_reason?: string;
  method?: string;
}

export interface KbMasteryOverview {
  items: KbMasteryGateTopic[];
}

export interface KbMasteryOverrideInput {
  action: 'master' | 'reopen' | 'defer';
  reason: string;
  defer_until?: string;
}

// Vault mastery read model (audit defects #40, #71, #76, #82, #96).
// GET /api/kb/mastery — scores derived from LearningEvent practice logs.
export interface KbMasteryTopic {
  topic_id: number;
  name: string;
  score: number;
  score_pct: number;
  /** XP-F2: gate state (the label users see). */
  classification: string;
  state?: string;
  evidence: number;
}

export interface KbMastery {
  subject_id: number | null;
  subject_name: string | null;
  topics_total: number;
  topics_mastered: number;
  topics_weak: number;
  topics_unknown: number;
  avg_score: number;
  score_pct: number;
  classification: string;
  coverage_pct: number;
  hours_logged: number;
  evidence_events: number;
  events: Record<string, number>;
  trend: { date: string; score: number; score_pct: number }[];
  topics: KbMasteryTopic[];
}

// Flat vault-domain list for non-study surfaces (audit defect #83).
// GET /api/kb/domains — top-level KbFolder rows with live doc_count.
export interface KbDomainSummary {
  id: number;
  name: string;
  path: string;
  depth: number;
  doc_count: number;
  description: string | null;
  status: string | null;
  color: string | null;
  created_at: string | null;
  updated_at: string | null;
  course_id: number | null;
}

export interface KbDomainsResponse {
  domains: KbDomainSummary[];
  total_documents: number;
}

// Auto-detected course subjects from the vault (audit defect #27).
// GET /api/kb/auto-subjects/preview — no tags are written by this call.
export interface KbAutoSubjectPreview {
  sample_size: number;
  documents_with_subjects: number;
  subjects_detected: number;
  top_subjects: [string, number][];
  samples: { id: number; title: string; subjects: string[] }[];
}

// POST /api/kb/auto-subjects/detect — analyzes and tags documents.
export interface KbAutoSubjectDetectResult {
  total_documents: number;
  tagged: number;
  skipped_already_tagged: number;
  subjects_detected: number;
  top_subjects: [string, number][];
  dry_run: boolean;
}

// Result of appending a line to today's daily-life note (defects #52, #66).
// ``ok: false`` + ``reason`` when no daily-life folder is reachable.
export interface DailyNoteWriteResult {
  ok: boolean;
  reason: string | null;
  date: string | null;
  path: string | null;
  created: boolean;
}

// Pre-flight check for a candidate source root (audit defect #20).
// GET /api/kb/sources/validate?path= — mirrors what the scanner would index.
export interface KbSourcePathValidation {
  path: string;
  absolute_path: string | null;
  valid: boolean;
  reason: string | null;
  exists: boolean;
  is_dir: boolean;
  readable: boolean;
  writable: boolean;
  markdown_count: number;
  document_count: number;
  sample_files: string[];
  already_registered: { id: number; name: string } | null;
  inside_source: { id: number; name: string; root_path: string | null } | null;
}

export interface KbDocumentListResponse {
  items: KbDocument[];
  total: number;
  page: number;
  page_size: number;
}

export interface KbUploadResult {
  document: KbDocument | null;
  deduped: boolean;
  duplicate_of_id: number | null;
}

// ----- Feature 5: web page clipping -----

export interface KbClipPreview {
  title: string;
  source_url: string;
  canonical_url: string | null;
  retrieved_at: string;
  content: string;
  content_preview: string;
  length: number;
  language: string | null;
  warnings: string[];
  duplicate_of_id: number | null;
}

export interface KbClipConfirmInput {
  source_url: string;
  title?: string | null;
  canonical_url?: string | null;
  content: string;
  retrieved_at?: string | null;
  language?: string | null;
  source_id?: number | null;
}

export interface KbClipConfirmResult {
  document: KbDocument | null;
  deduped: boolean;
  duplicate_of_id: number | null;
  duplicate_reason: string | null;
  warnings: string[];
}

export interface KbVersion {
  id: number;
  document_id: number;
  version_seq: number;
  content_hash: string | null;
  snapshot_text: string | null;
  created_at: string | null;
}

export interface KbDiffResponse {
  from_version: number;
  to_version: number;
  changed: boolean;
  diff: string;
}

// ----- Second Brain Phase 2 types (Embeddings, Indexing & Knowledge Graph) -----
export interface KbStats {
  document_count: number;
  chunk_count: number;
  embedding_count: number;
  embedded_documents: number;
  tag_count: number;
  concept_count: number;
  edge_count: number;
  duplicate_count: number;
  total_tokens: number;
  embeddings_today: number;
  embeddings_limit: number;
  inferences_today: number;
  inference_limit: number;
  dirty_documents: number;
  // Audit defect #67: the vault's activity window (first/last indexed note).
  oldest_document_date?: string | null;
  newest_document_date?: string | null;
}

export interface KbRelatedItem {
  id: number;
  title: string;
  relation: string | null;
  weight: number | null;
  provenance?: string | null;
  direction?: string | null;
}

export interface KbRelatedResponse {
  document_id: number;
  related: KbRelatedItem[];
  method: string;
}

export interface KbTagSuggestion {
  tag_id: number;
  name: string;
  provenance: string;
  confidence: number;
}

export interface KbDocumentTagsResponse {
  document_id: number;
  tags: KbTagSuggestion[];
  // Rule + manual tags already linked to the document (applied chips).
  applied?: KbTagSuggestion[];
}

export interface KbConcept {
  id: number;
  canonical_name: string;
  definition: string | null;
  aliases: string[] | null;
  document_count: number;
  created_at: string | null;
  updated_at: string | null;
}

export interface KbDuplicateItem {
  document_id: number;
  duplicate_of_id: number;
  similarity: number;
  method: string;
  created_at: string | null;
}

export interface KbDuplicatesResponse {
  items: KbDuplicateItem[];
  total: number;
  method: string;
}

export interface KbMetadataUpdate {
  author?: string | null;
  source_url?: string | null;
  language?: string | null;
  reading_time_seconds?: number | null;
  metadata?: Record<string, unknown> | null;
}

// ----- Knowledge Graph types (Group 8, Phase 2) -----
export type KbGraphNodeKind = 'document' | 'concept' | 'tag';

export interface KbGraphNode {
  id: string;
  kind: KbGraphNodeKind;
  label: string;
  doc_type?: string | null;
  status?: string | null;
  degree: number;
}

export interface KbGraphEdge {
  source: string;
  target: string;
  relation: string;
  weight: number;
  provenance: string;
}

export interface KbGraphResponse {
  nodes: KbGraphNode[];
  edges: KbGraphEdge[];
  truncated: boolean;
  total_nodes: number;
  total_edges: number;
}

// ----- Second Brain Phase 3 types (Search & Retrieval, Ideas 21-30) -----
export type KbSearchMode = 'keyword' | 'semantic' | 'hybrid';

export interface KbSearchItem {
  /** Fused score. When `reranked`, list order follows `rerank_score`, not this. */
  fusion_score?: number | null;
  rerank_score?: number | null;
  reranked?: boolean;
  chunk_id: number;
  document_id: number;
  seq: number;
  title: string;
  snippet: string;
  score: number;
  mode: string;
  source_path: string | null;
  /** Source URL for a clipped web page (Feature 5 attribution). */
  source_url?: string | null;
  heading_path: string | null;
  doc_type: string;
  doc_date: string | null;
  char_start: number;
  char_end: number;
  /** PDF page from boundaries stored at extraction; null when unknown (W3-7). */
  page?: number | null;
  sources: string[] | null;
}

export interface KbSearchResponse {
  items: KbSearchItem[];
  total: number;
  page: number;
  page_size: number;
  mode: string;
  original_query: string;
  expanded_query: string;
}

export interface KbSearchEventItem {
  id: number;
  query: string;
  mode: string;
  clicked_id: number | null;
  rating: number | null;
  created_at: string | null;
}

/** Optional metadata filters for vault search (all AND-combined). */
export interface KbSearchFilters {
  /** Folder inside the vault, e.g. "cybersecurity". */
  folder?: string;
  doc_type?: string;
  source_id?: number;
  tag?: string;
}

export interface KbIntegrityCheck {
  count: number;
  documents?: number;
  sample_document_ids?: number[];
  models?: Record<string, number>;
}

/** Result of GET /api/kb/integrity — does the index match the notes? */
export interface KbIntegrityReport {
  ok: boolean;
  issues: number;
  totals: {
    documents: number;
    chunks: number;
    embeddings: number;
    edges: number;
    index_vectors: number;
    index_dim: number;
  };
  checks: Record<string, KbIntegrityCheck>;
  /** Which embedding model the index is built with (absent on older backends). */
  embedding_space?: {
    /** The space retrieval uses: `provider:model:dim`. */
    active: string;
    /** What the settings describe; in use only when it equals `active`. */
    configured: string;
    configured_differs: boolean;
    /** Vectors of other registered spaces (migration candidates, retired). */
    other_spaces: Record<string, number>;
    provider: string;
    model: string;
    dim: number;
    labelled: number;
    legacy_unlabelled: number;
    unknown_origin: number;
    /** Vectors made by another model, by space. Not used by search. */
    foreign: Record<string, number>;
    foreign_count: number;
  };
}

export type KbEmbeddingSpaceStatus = 'active' | 'building' | 'ready' | 'failed' | 'retired' | 'purged';

export interface KbEmbeddingSpaceCheck {
  ok: boolean;
  [detail: string]: unknown;
}

/** Stored result of the last validation of a migration candidate. */
export interface KbEmbeddingSpaceValidation {
  ok: boolean;
  space: string;
  checked_at: string;
  checks: Record<string, KbEmbeddingSpaceCheck>;
}

/** One embedding space: a model the vault's vectors were (or are being) built with. */
export interface KbEmbeddingSpaceInfo {
  id: number;
  /** `provider:model:dim` */
  space_key: string;
  provider: string;
  model: string;
  dim: number;
  status: KbEmbeddingSpaceStatus;
  created_at: string | null;
  activated_at: string | null;
  retired_at: string | null;
  purged_at: string | null;
  vector_count: number;
  document_count: number;
  chunk_total: number;
  /** Passages without a vector in this space; null for retired and purged spaces. */
  missing_chunks: number | null;
  last_error: string | null;
  previous_space_id: number | null;
  job: {
    id: number;
    status: string;
    processed_items: number;
    total_items: number;
    error: string | null;
  } | null;
  validation: KbEmbeddingSpaceValidation | null;
  validated_at: string | null;
}

export interface KbEmbeddingSpacesOverview {
  active: string;
  active_id: number | null;
  configured: string;
  configured_differs: boolean;
  /** Key of the space `rollback` would return to, if any. */
  rollback_to: string | null;
  spaces: KbEmbeddingSpaceInfo[];
}

export interface KbEmbeddingSpacePurge {
  dry_run: boolean;
  space: string;
  status: string;
  vectors: number;
  ends_rollback: boolean;
  deleted?: number;
}

export interface KbEmbeddingRollbackResult {
  active: string;
  retired: string;
  caught_up_passages: number;
  documents_flagged_for_embedding: number;
}

export interface KbIntegrityRepairResult {
  dry_run: boolean;
  before: KbIntegrityReport;
  actions: Record<string, number | null>;
  after: KbIntegrityReport | null;
}

export interface KbHealth {
  score: number;
  document_count: number;
  edge_count: number;
  signals: {
    orphans: { count: number; document_ids: number[] };
    dead_links: {
      count: number;
      edges: {
        edge_id: number;
        source_document_id: number | null;
        target_document_id: number | null;
        relation: string;
      }[];
    };
    stale_notes: { count: number; document_ids: number[] };
    unindexed_files: {
      count: number;
      documents: { document_id: number; missing: string[] }[];
    };
    coverage_gaps: { topic: string; covered: number; coverage: number }[];
    // Phase 4 (Idea 39, phrase 90)
    avg_quality?: { average: number; weight: number };
  };
}

export interface KbGapItem {
  topic: string;
  coverage: number;
  is_gap: boolean;
}

export interface KbGapsResponse {
  items: KbGapItem[];
  gaps: KbGapItem[];
  threshold: number;
  total: number;
}

// ----- Second Brain Phase 4 types (Note Intelligence & Content Generation, Ideas 31-40) -----
export interface KbSummaryResponse {
  document_id: number;
  cached: boolean;
  summary: {
    content: string;
    key_points: string[];
    definitions: { term: string; definition: string }[];
    open_questions: string[];
  };
}

export interface KbExplainCitation {
  chunk_id: number;
  document_id: number | null;
  title: string | null;
  snippet: string;
  source_path: string | null;
  heading_path: string | null;
}

export interface KbExplainResponse {
  concept: string;
  depth: string;
  explanation: string;
  citations: KbExplainCitation[];
  fallback: boolean;
  document_ids: number[];
}

export interface KbFlashcardCandidate {
  id: number;
  document_id: number;
  document_title?: string;
  question: string;
  answer: string;
  source_chunk_id: number | null;
  status: string;
  // Phase 9 (Idea 85): manual | auto
  source?: string;
  created_at?: string | null;
}

export interface KbFlashcardGenerateResult {
  document_id: number;
  generated: number;
  skipped_duplicates: number;
  fallback: boolean;
  candidates: KbFlashcardCandidate[];
}

export interface KbCitation {
  id: number;
  document_id: number | null;
  cite_key: string;
  title: string | null;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxiv_id: string | null;
  raw_text: string | null;
  created_at?: string | null;
}

export interface KbMindMapNode {
  id: string;
  label: string;
  children: KbMindMapNode[];
  concepts: string[];
  chunk_ids: number[];
}

export interface KbDailyNoteDoc {
  id: number;
  title: string;
  doc_type: string;
  char_count: number;
  reading_time_seconds: number | null;
  quality_score: number | null;
}

export interface KbDailyNoteSchedule {
  id: number;
  time_range: string;
  activity: string;
  category: string;
  done: boolean;
}

export interface KbDailyNoteJournal {
  id: number;
  mood: string | null;
  content: string;
  tags: string | null;
}

export interface KbDailyNotes {
  date: string;
  documents: KbDailyNoteDoc[];
  schedule: KbDailyNoteSchedule[];
  journal: KbDailyNoteJournal[];
}

export interface KbQualitySuggestion {
  id: number;
  action: string;
  detail: string | null;
  status: string;
}

export interface KbQualityResult {
  document_id: number;
  score: number;
  components: Record<string, number>;
  weights: Record<string, number>;
  computed_at?: string;
  suggestions: KbQualitySuggestion[];
}

export interface KbQualityItem {
  document_id: number;
  title: string;
  doc_type: string;
  score: number;
  components: Record<string, number>;
  suggestions: number;
}

export interface KbLinksResponse {
  document_id: number;
  concepts: { concept_id: number; edge_id?: number; name: string; weight: number }[];
  related: { id: number; edge_id?: number; title: string; relation: string; weight: number }[];
  /** Incoming links: notes that point AT this one. */
  backlinks?: KbBacklink[];
  /** All incoming links; `backlinks` holds only the first page. */
  backlinks_total?: number;
}

export interface KbBacklink {
  id: number;
  edge_id: number;
  title: string;
  path: string | null;
  relation: string;
}

export interface KbBacklinksPage {
  document_id: number;
  items: KbBacklink[];
  total: number;
  limit: number;
  offset: number;
}

export interface GlobalSearchHit {
  id: number;
  title: string;
  domain: string;
  snippet: string;
  url: string;
  score: number;
}

export interface GlobalSearchResponse {
  items: GlobalSearchHit[];
  groups: Record<string, GlobalSearchHit[]>;
  total: number;
  query: string;
  domains: string[];
}

export interface KbMemoryItem {
  concept_id: number;
  concept: string;
  strength: number;
  exposure_count: number;
  last_seen: string | null;
  source: string;
}

export interface KbRecommendItem {
  topic_id: number;
  topic_name: string;
  subject_id: number;
  score: number;
  ready: boolean;
  blocked_by: number[];
  session_length_mins: number;
  reasons: Record<string, number>;
  /** P6-12: six-state label and its reason sentence (absent on older backends). */
  state?: KbLearnerState;
  confidence?: number;
  reason?: string;
  /** The full reason sentence the backend shows for this recommendation (preferred over `reason`). */
  reason_text?: string;
  /** Machine-readable reason (e.g. `weak_state`, `blocked_by_prerequisite`), used when `reason_text` is absent. */
  reason_code?: string;
}

export interface KbConnectSuggestion {
  document_id: number;
  title: string;
  shared_concepts: string[];
  reasons: string[];
  target_status: string;
}

export interface KbConnectSuggestionsResponse {
  items: KbConnectSuggestion[];
  contradiction_hints: number[];
}

export interface KbMissingNoteSuggestion {
  id: number;
  concept_id: number | null;
  concept: string | number;
  reason: string;
  outline: string[];
  linked_material_ids: number[];
  status: 'suggested' | 'accepted' | 'dismissed';
}

export interface KbOutdatedNote {
  id: number;
  document_id: number;
  title: string;
  reason: 'contradiction' | 'stale' | 'material_changed';
  evidence: Record<string, unknown> | null;
  status: 'open' | 'updated' | 'archived' | 'dismissed';
  created_at: string | null;
}

export interface KbPersonalizedExplainResponse extends KbExplainResponse {
  anchors: string[];
  personalized: boolean;
}

export interface KbAdaptation {
  roadmap_id: number | null;
  version: number | null;
  status: string | null;
  topic_ids: number[];
  diff: {
    added_reviews: number;
    added_topic_ids: number[];
    removed_topics: number[];
    removed_topic_ids: number[];
    reordered: number[];
    reason: string;
    reasons: string[];
  };
}

// ----- Second Brain Phase 9 types (Automation, Ideas 81-90) -----
export interface KbAutomationJob {
  name: string;
  enabled: boolean;
  toggle: string;
  cap: number | null;
  budget_kind: string | null;
  description: string;
}

export interface KbAutomationRunResult {
  job?: string;
  job_id?: number;
  status?: string;
  skipped?: boolean;
  reason?: string;
  results?: { job: string; skipped?: boolean; reason?: string }[];
  count?: number;
}

export interface KbSourceSyncResult {
  source_id: number;
  sync_type?: string;
  changes?: number;
  imported?: number;
  unchanged?: number;
  skipped_stale?: number;
  failed?: number;
  skipped?: boolean;
  reason?: string;
  // "local" adapter (Copy Recent Notes) counters.
  copied?: number;
  removed?: number;
  scanned?: Record<string, number | undefined>;
}

export interface KbSourceSyncStatus {
  source_id: number;
  name: string;
  sync_type: string;
  last_scanned_at: string | null;
  cursor: Record<string, unknown>;
}

// ----- Second Brain Phase 10 types (Advanced AI, Analytics & Platform, Ideas 91-100) -----
export interface KbAgentStep {
  agent: string;
  status?: string;
  output?: Record<string, unknown>;
  error?: string | null;
  latency_ms?: number;
}

export interface KbAgentRun {
  id?: number;
  run_id?: number;
  request: string;
  status?: string;
  plan?: { agent: string; inputs: Record<string, unknown>; expected_output?: string; budget?: number }[];
  steps?: KbAgentStep[];
  result?: string | null;
  latency_ms?: number;
  cost_estimate?: number;
  created_at?: string | null;
}

export interface KbMemoryEpisode {
  id: number;
  event_type: string;
  summary: string;
  refs: Record<string, unknown> | null;
  created_at: string | null;
}

export interface KbMemoryTimeline {
  episodes: KbMemoryEpisode[];
  durable_facts: { concept: string; strength: number }[];
  total: number;
}

export interface KbContextBundle {
  active_subject: { subject_id: number | null; subject_name: string | null } | null;
  upcoming_exams: { exam_id: number; title: string; subject_id: number; days_until: number; date: string }[];
  recent_topics: { topic_id: number; topic_name: string; subject_id: number | null }[];
  question_history: { attempts_7d: number; avg_accuracy_7d: number | null };
  session_length_mins: number;
  memory: { concepts_known: number; anchors: number; concept_rows: number };
  override: Record<string, unknown>;
}

export interface KbResearchContribution {
  statement: string;
  novelty?: string;
  limitation?: string;
}

export interface KbRelatedPaper {
  document_id: number;
  title: string | null;
  doc_type: string;
  score: number;
  signals: { shared_concepts: number; title_overlap: number; shared_citations: number };
}

export interface KbResearchExplainResult {
  document_id: number;
  title: string | null;
  summary: { content: string; key_points: string[]; definitions: unknown[]; open_questions: string[] } | null;
  cached?: boolean;
  contributions: KbResearchContribution[];
  related: KbRelatedPaper[];
  synthesis: {
    answer: string;
    faithfulness_score: number;
    ai_used: boolean;
    citations: { chunk_id: number; document_id: number | null; title: string | null; source_path: string | null }[];
    grounded: boolean;
  } | null;
}

export type KbRecommendationDomain = 'study' | 'revisit' | 'read' | 'practice';

export interface KbRecommendationItem {
  id: string;
  domain: KbRecommendationDomain;
  target: number;
  title: string;
  reason: string;
  score: number;
  urgency: number;
  weakness: number;
  readiness: number;
}

export interface KbReflection {
  id: number;
  week_start: string;
  content: string;
  insights: { worked: string[]; struggled: string[]; change: string[]; insights: string[] };
  created_at: string | null;
  pushed?: boolean;
}

export interface KbDerivedGoal {
  subject_id: number;
  title: string;
  quarter: string;
  year: number;
  target_date: string;
  roadmap_id?: number | null;
}

export interface KbGoalItem {
  id: number;
  title: string;
  quarter: string;
  year: number;
  subject_id: number | null;
  roadmap_id: number | null;
  target_date: string | null;
  progress_percentage: number;
  is_completed: boolean;
}

export interface KbForecastPoint {
  date: string;
  value: number;
  events: number;
  ewma?: number;
}

export interface KbForecast {
  subject_id: number;
  points: KbForecastPoint[];
  model: string;
  forecast: number;
  readiness: number;
  at_risk: boolean;
  risk_threshold?: number;
  exam_days_until: number | null;
  series_points: number;
}

export interface KbObservabilityPayload {
  total: number;
  cost_estimate: number;
  tokens: number;
  avg_latency_ms: number;
  p95_latency_ms: number;
  feedback: { positive: number; negative: number; neutral: number };
  avg_faithfulness: number | null;
  by_feature: Record<string, { count: number; cost_estimate: number; avg_latency_ms: number; feedback: number }>;
  recent?: { id: number; feature: string; request: string | null; latency_ms: number; feedback: number; created_at: string | null }[];
}

export interface KbPromptVersion {
  id: number;
  feature: string;
  version: number;
  is_active: boolean;
  template: string;
  created_at: string | null;
}

// ── Phase 6 read models (P6-27 exam readiness, P6-29 learning analytics) ──
// Contract frozen in phase6 W5/W6 reports. Readiness has no grade or
// percentage field by design (D20); keep it that way in the UI.

export type KbLearnerState =
  | 'not_assessed'
  | 'insufficient_evidence'
  | 'learning'
  | 'developing'
  | 'proficient'
  | 'strong'

export interface KbExamReadinessTopic {
  topic_id: number;
  name: string;
  state: KbLearnerState;
  n_raw: number;
  n_days: number;
  unmet_prerequisites: number;
  /** Engine sentence. Shown on hover/tooltip only where a view needs it. */
  reason: string;
}

export interface KbExamReadiness {
  subject_id: number;
  method: string;
  topic_count: number;
  buckets: {
    strong: KbExamReadinessTopic[];
    weak: KbExamReadinessTopic[];
    insufficient_evidence: KbExamReadinessTopic[];
    prerequisite_gaps: KbExamReadinessTopic[];
  };
  priority_revision: { topic_id: number; name: string; priority: number; reason: string; overdue_days: number }[];
  days_remaining: number | null;
  weighting: 'known' | 'unknown';
  confidence: 'none' | 'low' | 'medium' | 'high';
  data_limitations: string[];
}

export interface KbAnalyticsMetric<T> {
  definition: string;
  unit: string;
  value: T;
  [extra: string]: unknown;
}

export interface KbLearningAnalytics {
  generated_at: string;
  window_days: number;
  window_start: string;
  excluded: string[];
  metrics: {
    topic_progress: KbAnalyticsMetric<Record<KbLearnerState, number>>;
    mastery_trend: KbAnalyticsMetric<{ topic_id: number; week_start: string; observed_results: number }[]>;
    revision_completion: KbAnalyticsMetric<number | null> & { explicit_reviews?: number; items_reviewed?: number; items_due?: number };
    practice_accuracy: KbAnalyticsMetric<number | null> & { verified_answers?: number; correct?: number };
    consistency: KbAnalyticsMetric<number>;
    planned_vs_completed: KbAnalyticsMetric<number | null> & { scheduled?: number; completed?: number };
    weak_topic_distribution: KbAnalyticsMetric<Record<string, number>>;
    readiness_evidence: KbAnalyticsMetric<
      { subject_id: number; strong: number; weak: number; insufficient_evidence: number; prerequisite_gaps: number }[]
    >;
  };
}

/** The proposal is the same shape as a schedule plus the diff against the stored one (P6-21). */
export interface KbScheduleProposal {
  diff: { added: number[]; removed: number[]; moved: { task_id: number; from: string; to: string }[]; unchanged: number };
  missed: number[];
  days: { date: string; label?: string; tasks: { task_id: number; title: string; minutes: number; done: boolean }[] }[];
  generated_at: string;
  mode: string;
  engine: string;
  stats: { days: number; total_hours: number };
}

/** Additive daily-loop keys on GET /api/kb/today (P6-30). Absent on older backends. */
export interface KbPriorityTopic { topic_id: number; topic_name: string; subject_id: number; score: number; reason: string }
export interface KbDueRevisionItem {
  schedule_id: number;
  topic_id: number;
  topic_name: string;
  priority: number;
  priority_reason: string;
  overdue_days: number;
  effective_due_date: string;
}
export interface KbUpcomingAssessment { id: number; title: string; course_id: number; date: string; days_until: number }
export interface KbProgressWindow { observed_results: number; sessions: number; focus_minutes: number }
