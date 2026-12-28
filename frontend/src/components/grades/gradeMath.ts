import type { Grade } from '../../services/api';

/** Percentage of one grade, or null when it has no points possible. */
export const gradePercent = (g: Grade): number | null => (g.points_possible > 0 ? (g.points_earned / g.points_possible) * 100 : null);

export const PASS_PCT = 60;
