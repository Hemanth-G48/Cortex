// Copyright 2025 Data Intelligence Lab, The University of Hong Kong
// Licensed under the Apache License, Version 2.0 (see ../LICENSE).
// Source: DeepTutor web/lib/shortcuts.ts @ 1961fbe (the two exports the
// copied Tooltip stack uses)
// Modified for Cortex: only Shortcut/shortcutKeys kept; Cortex has its
// own global shortcut system and none of them render in a tooltip here.

export interface Shortcut {
  key: string
  mod?: boolean
  alt?: boolean
  shift?: boolean
}

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent)
}

/** The keys as printed: ⌘ ⌥ ⇧ K on macOS, Ctrl Alt Shift K elsewhere. */
export function shortcutKeys(shortcut: Shortcut, mac = isMacPlatform()): string[] {
  const keys: string[] = []
  if (shortcut.mod) keys.push(mac ? '⌘' : 'Ctrl')
  if (shortcut.alt) keys.push(mac ? '⌥' : 'Alt')
  if (shortcut.shift) keys.push(mac ? '⇧' : 'Shift')
  keys.push(shortcut.key.toUpperCase())
  return keys
}
