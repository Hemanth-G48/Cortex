/**
 * The ONE icon set: lucide-react (already a dependency, tree-shaken, MIT/ISC). Import icons from here, not
 * from 'lucide-react' directly, so the vocabulary stays small and a rename is one edit. Add an icon only
 * when a page needs it. Rules: DESIGN_SYSTEM.md §8. Sizes: 14 (inline/dense), 16 (default), 20 (headers).
 * lucide marks icons aria-hidden unless given a label: pair icons with visible text or an aria-label on the control.
 */
export {
  ArrowDown,
  ArrowUp,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronsUpDown,
  CircleAlert,
  CircleCheck,
  CircleX,
  Clock,
  Ellipsis,
  Filter,
  Inbox,
  Info,
  LoaderCircle,
  Minus,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Sun,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react';

export const ICON_SIZE = { sm: 14, md: 16, lg: 20 } as const;
