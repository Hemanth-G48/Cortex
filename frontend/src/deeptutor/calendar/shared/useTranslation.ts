// Cortex-written stand-in for react-i18next (not copied from DeepTutor).
// The copied calendar components call `useTranslation()` with English
// keys as the source strings and `{{name}}` interpolation slots. Cortex
// is English-only, so `t` returns the key with slots filled; `i18n`
// carries the fixed `en` locale the date formatters expect.

export type TranslateOptions = Record<string, unknown>

export interface TranslationResult {
  t: (key: string, options?: TranslateOptions) => string
  i18n: { language: string }
}

export function useTranslation(): TranslationResult {
  return {
    t: (key: string, options?: TranslateOptions) => {
      if (!options) return key
      return key.replace(/\{\{\s*(\w+)\s*\}\}/g, (_match, name: string) =>
        options[name] !== undefined ? String(options[name]) : _match
      )
    },
    i18n: { language: 'en' },
  }
}
