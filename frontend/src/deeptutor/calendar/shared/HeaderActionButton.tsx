// Copyright 2025 Data Intelligence Lab, The University of Hong Kong
// Licensed under the Apache License, Version 2.0 (see ../LICENSE).
// Source: DeepTutor web/features/chat/components/HeaderActionButton.tsx @ 1961fbe
// Modified for Cortex: Tailwind colour classes replaced by the copied
// calendar stylesheet classes (Cortex has no Tailwind); the Tooltip is
// the copied one beside it.

import { forwardRef } from 'react'
import type { LucideIcon } from 'lucide-react'

import Tooltip from './Tooltip'

/**
 * A bare icon in the calendar header: no shell, a hover fill, its name in
 * the tooltip. ``menuOpen`` marks a button that opens a menu — it then
 * reads as pressed while the menu is up, and its tooltip yields to the menu.
 */
const HeaderActionButton = forwardRef<
  HTMLButtonElement,
  {
    onClick: () => void
    disabled?: boolean
    active?: boolean
    icon: LucideIcon
    label: string
    title?: string
    menuOpen?: boolean
  }
>(function HeaderActionButton(
  { onClick, disabled, active, icon: Icon, label, title, menuOpen },
  ref
) {
  const opensMenu = menuOpen !== undefined
  return (
    <Tooltip label={title ?? label} side="bottom" suppressed={menuOpen}>
      <button
        ref={ref}
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-label={label}
        aria-pressed={opensMenu ? undefined : active}
        aria-haspopup={opensMenu ? 'menu' : undefined}
        aria-expanded={opensMenu ? menuOpen : undefined}
        className={`dt-cal-icon-action${menuOpen ? ' is-open' : ''}${active ? ' is-active' : ''}`}
      >
        <Icon size={16} strokeWidth={1.7} className="shrink-0" />
      </button>
    </Tooltip>
  )
})

export default HeaderActionButton
