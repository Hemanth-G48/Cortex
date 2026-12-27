import { useRequest } from '../../data/useRequest';
import { invalidate } from '../../data/cache';
import { useProfile } from '../../hooks/useProfile';
import { endpoints } from '../../services/api';
import type { Quest } from '../../services/api';

/** Owner profile id (never a hard-coded 1 where a profile is available). */
export const useOwnerId = (): number => useProfile().profile?.id ?? 1;

export const QUEST_CATEGORIES = ['Work', 'Fitness', 'Personal', 'Learning', 'Social', 'Health'] as const;
export const PRIORITIES = ['High', 'Medium', 'Low'] as const;

export const useQuests = () => useRequest(['quests'], () => endpoints.quests.list());
export const useMissions = () => useRequest(['missions'], () => endpoints.missions.list());
export const useRewardsAvailable = () => useRequest(['rewards', 'available'], () => endpoints.rewards.list(true));
export const useRewardsClaimed = () => useRequest(['rewards', 'claimed'], () => endpoints.rewards.claimed());
/** Account-wide quest/mission counts and XP wallet. Optional: a failure leaves local counts. */
export const useBoard = () => useRequest(['quest-centre', 'board'], () => endpoints.questCentre.board());
export const useCharacter = (userId: number) => useRequest(['character', userId], () => endpoints.characters.get(userId));
export const useLifeAreas = () => useRequest(['life-areas'], () => endpoints.lifeAreas.list());
export const useMastery = () => useRequest(['kb', 'mastery'], () => endpoints.kb.mastery());

/** Everything that depends on XP, quests, missions or rewards: refetch after any award, claim or delete. */
export const XP_KEYS = [['quests'], ['missions'], ['rewards'], ['character'], ['quest-centre'], ['leaderboard'], ['life-areas']] as const;
export const refreshXp = (): void => XP_KEYS.forEach((k) => invalidate(k));

export const statusTone = (status: string): 'success' | 'warning' | 'neutral' =>
  status === 'Completed' ? 'success' : status === 'In progress' ? 'warning' : 'neutral';
export const priorityTone = (p: string): 'danger' | 'warning' | 'neutral' =>
  p === 'High' ? 'danger' : p === 'Medium' ? 'warning' : 'neutral';

export const xpLevel = (xp: number) => ({ into: xp % 1000, toNext: 1000 - (xp % 1000) });

export const REWARD_CATEGORIES = ['Entertainment', 'Food', 'Break', 'Shopping', 'Self Care', 'Other'];

export type TabId = 'inbox' | 'today' | 'in_progress' | 'overdue' | 'completed';

export function filterQuests(quests: Quest[], tab: TabId, today: string): Quest[] {
  switch (tab) {
    case 'inbox': return quests.filter((q) => q.status === 'Not started' && (!q.due_date || q.due_date > today));
    case 'today': return quests.filter((q) => q.due_date === today && q.status !== 'Completed');
    case 'in_progress': return quests.filter((q) => q.status === 'In progress');
    case 'overdue': return quests.filter((q) => q.status !== 'Completed' && q.due_date != null && q.due_date < today);
    case 'completed': return quests.filter((q) => q.status === 'Completed');
  }
}
