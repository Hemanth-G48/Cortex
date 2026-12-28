/**
 * One icon per sidebar hub (lucide). Imported here, not from the design barrel, because the barrel (FE-B) has
 * no room for these yet: change request CR-C2-1 asks to move them into `design/icons.ts`.
 */
import {
  BookOpen, Brain, CalendarDays, ChartColumn, ClipboardCheck, ClipboardList, FileQuestion, FolderKanban,
  GraduationCap, HeartPulse, LayoutDashboard, Layers, Library, Map as MapIcon, Repeat, Settings, SquareCheck, SunMedium, Target, Trophy,
  Workflow, type LucideIcon,
} from 'lucide-react';

// Shell chrome icons that are not in the design barrel yet (same change request).
export { Bell, Download, Keyboard, PanelLeft, Sparkles, WifiOff } from 'lucide-react';

export const HUB_ICONS: Record<string, LucideIcon> = {
  overview: LayoutDashboard,
  'my-day': SunMedium,
  life: HeartPulse,
  courses: BookOpen,
  subjects: Library,
  assignments: ClipboardList,
  exams: ClipboardCheck,
  'study-planner': MapIcon,
  tasks: SquareCheck,
  projects: FolderKanban,
  calendar: CalendarDays,
  goals: Target,
  habits: Repeat,
  'quest-centre': Trophy,
  'second-brain': Brain,
  tutor: GraduationCap,
  practice: FileQuestion,
  insights: ChartColumn,
  automation: Workflow,
  settings: Settings,
};

/** Fallback so a hub added to nav.ts never renders without an icon. */
export const FALLBACK_ICON: LucideIcon = Layers;
