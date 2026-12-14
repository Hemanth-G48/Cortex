// Sleep tracker types — mirror backend/app/schemas/sleep.py.

export interface SleepDayPoint {
  date: string;
  hours: number | null;
  quality: number | null;
}

export interface SleepSummary {
  target_hours: number;
  last_night: SleepDayPoint | null;
  week: SleepDayPoint[];
  avg_hours: number | null;
  nights_under_target: number;
}

export interface SleepLog {
  id: number;
  date: string;
  bedtime: string;
  wake_time: string;
  quality: number;
  notes: string | null;
}

export interface SleepAnalytics {
  nights_logged: number;
  avg_hours: number | null;
  consistency_hours: number | null;
  deviation_hours: number | null;
  nights_under_target: number;
  target_hours: number;
}

export interface SleepCreateInput {
  date: string;
  bedtime: string;
  wake_time: string;
  quality?: number;
  notes?: string | null;
}

export interface SleepRecommendation {
  target_hours: number;
  wake_time: string;
  recommended_bedtime: string | null;
  alert: string | null;
  tips: string[];
  schedule_hints: string[];
}
