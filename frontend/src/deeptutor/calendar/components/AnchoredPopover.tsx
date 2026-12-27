// Copyright 2025 Data Intelligence Lab, The University of Hong Kong
// Licensed under the Apache License, Version 2.0 (see ../LICENSE).
// Source: DeepTutor web/features/calendar/components/AnchoredPopover.tsx @ 1961fbe
// Modified for Cortex: the floating card itself is gone (the page now uses the
// design Dialog, Drawer and Popover, so there is no overlay of its own). Only the
// geometry helper the grids use to say where a click happened is kept.

export interface Anchor {
  top: number
  left: number
  right: number
  bottom: number
}

export function anchorOf(element: Element | null | undefined): Anchor | null {
  if (!element) return null
  const rect = element.getBoundingClientRect()
  return { top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom }
}
