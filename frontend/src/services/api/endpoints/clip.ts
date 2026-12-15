import { request } from '../core'
import type {
  KbClipConfirmInput,
  KbClipConfirmResult,
  KbClipPreview,
} from '../types/kb'

// Feature 5 — secure web page clipping.
// Imported directly by the clip modal; not re-exported through services/api.ts.

export const clipApi = {
  /** Validate, fetch and extract a URL. Nothing is stored. */
  preview: (url: string) =>
    request<KbClipPreview>('/kb/clips/preview', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),

  /** Save the previewed content through the existing ingest pipeline. */
  confirm: (payload: KbClipConfirmInput) =>
    request<KbClipConfirmResult>('/kb/clips/confirm', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
}
