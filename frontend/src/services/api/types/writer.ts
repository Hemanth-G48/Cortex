// Writer feature (4a) types — draft from selected Second Brain notes.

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

export interface WriterOptions {
  purposes: WriterPurposeOption[];
  lengths: WriterLengthOption[];
  default_purpose: string;
  default_length: WriterLength;
  max_sources: number;
  max_source_chars: number;
  max_instructions: number;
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
}
