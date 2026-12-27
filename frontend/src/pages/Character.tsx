import { useState } from 'react';
import { Badge, Button } from '../design/ui';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { endpoints } from '../services/api';
import type { KbMastery, LifeArea } from '../services/api';
import { QcProgress } from '../components/questcentre/Progress';
import { XP_KEYS, useCharacter, useLifeAreas, useMastery, useOwnerId } from '../components/questcentre/qcData';
import '../components/questcentre/quest-centre.css';

/**
 * Defect #82: the stat radar is fed from three live sources — the character row, the life-area
 * progress rows, and the vault mastery aggregate. Life areas are matched to an axis by keyword,
 * falling back to the average area progress when no area maps.
 */
const AREA_AXIS: Record<string, RegExp> = {
  STR: /fit|gym|health|sport|body/i,
  AGI: /career|work|social|finance|money/i,
  END: /habit|health|discipline|routine/i,
};

function vaultAxis(areas: LifeArea[], mastery: KbMastery | null, axis: string): number | null {
  const matcher = AREA_AXIS[axis];
  if (matcher) {
    const matched = areas.filter((a) => matcher.test(a.name));
    if (matched.length > 0) return ((matched.reduce((s, a) => s + (a.progress_percent ?? 0), 0) / matched.length) / 100) * 20;
  }
  if (axis === 'INT') return mastery && mastery.topics_total > 0 ? (mastery.score_pct / 100) * 20 : null;
  if (areas.length > 0) return ((areas.reduce((s, a) => s + (a.progress_percent ?? 0), 0) / areas.length) / 100) * 20;
  return null;
}

const STATS = [
  { label: 'STR', name: 'Strength', key: 'strength' },
  { label: 'AGI', name: 'Agility', key: 'agility' },
  { label: 'INT', name: 'Intelligence', key: 'intelligence' },
  { label: 'END', name: 'Endurance', key: 'endurance' },
] as const;

/** Character tab: level, XP progress, the four stats, and manual XP grants (hidden by default). */
export const Character = () => {
  const ownerId = useOwnerId();
  const character = useCharacter(ownerId);
  // Vault signals are optional: if they fail the stats fall back to the character row alone.
  const areas = useLifeAreas();
  const mastery = useMastery();
  const [showManualXp, setShowManualXp] = useState(false);
  const [xpError, setXpError] = useState<string | null>(null);

  const addXp = useMutation((amount: number) => endpoints.characters.addXp(ownerId, amount), {
    invalidate: [...XP_KEYS],
    success: (c) => `XP added. You now have ${c.xp} XP.`,
  });
  const grant = async (amount: number) => {
    setXpError(null);
    const res = await addXp.mutate(amount);
    if (!res.ok) setXpError('XP was not added. Try again.');
  };

  return (
    <div className="qc-page">
      <PageState request={character} what="your character" empty={{ title: 'No character yet', description: 'Seed the RPG module to create one.' }} isEmpty={(c) => !c}>
        {(char) => {
          const into = char.xp - (char.level - 1) * 1000;
          const stats = STATS.map((s) => {
            const base = char[s.key];
            const vault = vaultAxis(areas.data ?? [], mastery.data ?? null, s.label);
            // Blended radar: 60% character row, 40% vault-derived signals.
            return vault === null ? { ...s, value: base, vault: null } : { ...s, value: Math.min(20, Math.round(base * 0.6 + vault * 0.4)), vault: Math.round(vault) };
          });
          return (
            <div className="qc-sheet">
              <section className="qc-card" aria-label="Character">
                <div className="qc-hero">
                  <div className="qc-hero-id">
                    <h2 className="qc-hero-name">{char.name}</h2>
                    <div className="qc-hero-sub">
                      <Badge tone="info">{char.class_name}</Badge>
                      <span>Level {char.level}</span>
                    </div>
                  </div>
                </div>
                <div className="qc-xp">
                  <div className="qc-xp-row"><span className="qc-xp-total">{char.xp} XP</span><span>{into} / 1000 to level {char.level + 1}</span></div>
                  <QcProgress value={Math.min(1000, Math.max(0, into))} max={1000} label="XP to next level" valueText={`${into} of 1000 XP towards level ${char.level + 1}`} />
                </div>
              </section>

              <div className="qc-col">
                <section className="qc-card" aria-label="Stats">
                  <h2 className="qc-card-title">Stats</h2>
                  <div className="qc-stat-rows">
                    {stats.map((s) => (
                      <div key={s.label}>
                        <QcProgress value={s.value} max={20} label={`${s.name} (${s.label})`} valueText={`${s.value} of 20`} showLabel />
                        {s.vault !== null && <span className="qc-stat-hint">Includes {s.vault} from your life areas and vault mastery</span>}
                      </div>
                    ))}
                  </div>
                </section>

                <section className="qc-card" aria-label="Manual XP">
                  <h2 className="qc-card-title">Add XP</h2>
                  <p className="qc-note">Manual grants are hidden by default; quests, missions and habits award XP for you.</p>
                  <Button variant="secondary" onClick={() => setShowManualXp((v) => !v)}>{showManualXp ? 'Hide manual XP' : 'Show manual XP'}</Button>
                  {showManualXp && (
                    <div className="qc-xp-grants">
                      {[10, 50, 100].map((n) => <Button key={n} variant="secondary" disabled={addXp.isPending} onClick={() => void grant(n)}>{`+${n} XP`}</Button>)}
                    </div>
                  )}
                  {xpError && <p role="alert" className="qc-note">{xpError}</p>}
                </section>
              </div>
            </div>
          );
        }}
      </PageState>
    </div>
  );
};
