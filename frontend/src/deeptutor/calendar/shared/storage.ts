// Cortex-written localStorage stand-in for DeepTutor's typed storage
// helper (`@/shared/storage`, not copied): the calendar page only needs
// raw JSON prefs under one key, so this is the smallest honest version.

export const browserStorage = {
  readRaw(scope: 'local' | 'session', key: string): string | null {
    try {
      return (scope === 'local' ? localStorage : sessionStorage).getItem(key)
    } catch {
      return null
    }
  },
  writeRaw(scope: 'local' | 'session', key: string, value: string): void {
    try {
      ;(scope === 'local' ? localStorage : sessionStorage).setItem(key, value)
    } catch {
      /* storage unavailable (private mode, quota) — prefs are best-effort */
    }
  },
}
