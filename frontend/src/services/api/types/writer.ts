// Writer feature (4a) types + edit-with-diff types (4b).

export type WriterLength = 'short' | 'medium' | 'long';

export interface WriterPurposeOption {
  key: string;
  label: string;
  description: string;
}

export interface WriterLengthOption {
  key: WriterLength;
  label: string;
  description: string;
  min_words: number;
  max_words: number;
}

export interface WriterEditPreset {
  key: string;
  label: string;
  description: string;
}

export interface WriterOptions {
  purposes: WriterPurposeOption[];
  lengths: WriterLengthOption[];
  default_purpose: string;
  default_length: WriterLength;
  max_sources: number;
  max_source_chars: number;
  max_instructions: number;
  edit_presets: WriterEditPreset[];
}

export interface WriterSourceRef {
  id: number;
  title: string;
  path_rel?: string | null;
  char_count?: number | null;
}

export interface WriterGrounding {
  cited_source_ids?: number[];
  uncited_source_ids?: number[];
  invalid_citations?: (number | string)[];
  grounded?: boolean;
  fully_cited?: boolean;
  elaboration_markers?: number;
  warnings?: string[];
}

export interface WriterDraftSummary {
  id: number;
  content_hash: string;
  title: string;
  purpose: string;
  length: WriterLength;
  instructions: string | null;
  ai_generated: boolean;
  generator: string;
  client_request_id?: string | null;
  source_document_ids: number[];
  sources: WriterSourceRef[];
  grounding: WriterGrounding;
  created_at: string | null;
  updated_at: string | null;
}

export interface WriterDraft extends WriterDraftSummary {
  content: string;
  previous_content: string | null;
}

export interface WriterDraftCreate {
  title: string;
  source_document_ids: number[];
  purpose: string;
  length: WriterLength;
  instructions?: string | null;
  client_request_id?: string | null;
}

export interface WriterDraftUpdate {
  title?: string;
  content?: string;
  purpose?: string;
  length?: WriterLength;
  instructions?: string | null;
  base_content_hash?: string;
}

export type WriterEditScope = 'document' | 'selection';

export interface WriterHunk {
  id: string;
  kind: 'insert' | 'delete' | 'replace' | string;
  old_start_line: number;
  old_end_line: number;
  new_start_line: number;
  new_end_line: number;
  old_lines: string[];
  new_lines: string[];
  old_text: string;
  new_text: string;
  context_before: string[];
  context_after: string[];
  removed_citations: number[];
  added_citations: number[];
  removes_elaboration: boolean;
  qualifier_warnings: string[];
}

export interface WriterEditRequest {
  instruction?: string | null;
  preset?: string | null;
  scope: WriterEditScope;
  selection_start?: number | null;
  selection_end?: number | null;
  selected_text?: string | null;
  base_content_hash: string;
}

export interface WriterEditProposal {
  id: number | null;
  draft_id: number;
  status: string;
  scope: WriterEditScope | string;
  selection_start: number | null;
  selection_end: number | null;
  base_content_hash: string;
  proposed_content_hash: string | null;
  instruction: string | null;
  preset: string | null;
  changed: boolean;
  hunks: WriterHunk[];
  warnings: string[];
  created_at: string | null;
}

export interface WriterEditAcceptRequest {
  hunk_ids: string[];
  acknowledge_attribution_removal?: boolean;
}

export interface WriterEditAcceptResult {
  draft: WriterDraft;
  applied_hunk_ids: string[];
  warnings: string[];
  revision_id: number | null;
}

export interface WriterEditRejectResult {
  ok: boolean;
  status: string;
}

export interface WriterRevisionSummary {
  id: number;
  draft_id: number;
  origin: string;
  content_hash: string;
  char_count: number;
  proposal_id: number | null;
  created_at: string | null;
}

export interface WriterRevisionDetail extends WriterRevisionSummary {
  content: string;
}
