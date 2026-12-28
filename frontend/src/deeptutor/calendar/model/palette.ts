// Cortex file (not from DeepTutor).
//
// The one place calendar colours exist as literals. They are DATA, not styling:
// the backend stores a calendar's or event's colour as `#RRGGBB` and rejects anything
// else (services/deeptutor/calendar/models.py `CalendarColor`), so a design token such
// as `var(--ds-chart-1)` cannot be saved. Every other calendar colour comes from
// `--ds-*` tokens. Chips render these through `--ev` blended over the surface
// (`color-mix`), so they read in light and dark. Change request CR-D4-1 asks the
// owner whether the backend should accept token names instead.

/** Choices offered for a calendar or an event. */
export const CALENDAR_COLORS = [
  '#2f6fde',
  '#0f8b6c',
  '#d9730d',
  '#e03e3e',
  '#8a5cc2',
  '#c14c8a',
  '#2b8bb3',
  '#c29318',
  '#787774',
]

/** Colour of an event whose calendar is unknown (also the default calendar's colour). */
export const DEFAULT_EVENT_COLOR = CALENDAR_COLORS[0]
