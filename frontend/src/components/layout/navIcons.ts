/** One icon per sidebar hub, from the design barrel. */
import {
  BookOpen, Bot, Brain, CalendarDays, ChartColumn, ClipboardCheck, ClipboardList, FileQuestion, FolderKanban,
  GraduationCap, HeartPulse, LayoutDashboard, Layers, Library, Map as MapIcon, Repeat, Settings, SquareCheck, SunMedium, Target, Trophy,
  Workflow, type LucideIcon,
} from '../../design/icons';

// Shell chrome icons re-exported for the top bar and rail.
export { Bell, Download, Keyboard, PanelLeft, Sparkles, WifiOff } from '../../design/icons';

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
  'automation-centre': Bot,
  settings: Settings,
};

/** Fallback so a hub added to nav.ts never renders without an icon. */
export const FALLBACK_ICON: LucideIcon = Layers;
