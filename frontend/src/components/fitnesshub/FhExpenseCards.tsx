import type { CSSProperties } from 'react';
import { Badge, EmptyState, IconButton, SectionHeader, useConfirm, type Tone } from '../../design/ui';
import { Trash2 } from '../../design/icons';
import type { Expense, ExpenseSummary } from '../../services/api';

interface Props {
  expenses: Expense[];
  summary: ExpenseSummary;
  /** Resolves once the expense is gone; the card asks for confirmation first. */
  onDelete?: (expense: Expense) => void | Promise<void>;
}

const CATEGORIES = ['Supplement', 'Equipment', 'Gym'] as const;
const CAT_TONE: Record<string, Tone> = { Supplement: 'info', Equipment: 'warning', Gym: 'success' };

/** Expenses: one card per expense plus a donut of spending by category (the legend states each share in words). */
export const FhExpenseCards = ({ expenses, summary, onDelete }: Props) => {
  const confirm = useConfirm();
  const { total, by_category } = summary;
  let acc = 0;
  const ends = CATEGORIES.map((c) => (acc += by_category[c] ?? 0));
  const pct = (v: number) => (total > 0 ? Math.round((v / total) * 100) : 0);
  // Data-driven geometry only: where each donut segment ends.
  const donut = { ['--d1' as string]: `${total > 0 ? (ends[0] / total) * 100 : 0}%`, ['--d2' as string]: `${total > 0 ? (ends[1] / total) * 100 : 0}%` } as CSSProperties;

  const askDelete = async (e: Expense) => {
    if (!onDelete) return;
    const ok = await confirm({ title: `Delete “${e.title}”?`, message: `The $${e.cost.toFixed(2)} expense is removed from your totals.`, confirmLabel: 'Delete', tone: 'danger' });
    if (ok) await onDelete(e);
  };

  return (
    <section className="fh-row" id="expenses" aria-label="Expenses">
      <SectionHeader title="Expenses" level={2} />
      <div className="fh-expense-layout">
        {expenses.length === 0 ? (
          <EmptyState compact title="No expenses yet" description="Add supplements, a gym fee or equipment from Quick actions." />
        ) : (
          <ul className="fh-expense-row">
            {expenses.map((e) => (
              <li key={e.id} className="fh-expense-card">
                <p className="fh-expense-title">{e.title}</p>
                <p className="fh-expense-cost ds-tabular">${e.cost.toFixed(2)}</p>
                <div className="fh-expense-meta">
                  <span className="fh-muted">{e.date}</span>
                  <Badge tone={CAT_TONE[e.category] ?? 'neutral'} icon={false}>{e.category}</Badge>
                </div>
                {onDelete && (
                  <IconButton size="sm" className="fh-expense-delete" aria-label={`Delete ${e.title}`} onClick={() => void askDelete(e)}><Trash2 size={14} /></IconButton>
                )}
              </li>
            ))}
          </ul>
        )}
        {expenses.length > 0 && (
          <div className="fh-donut-card">
            <div className="fh-donut" style={donut} role="img" aria-label={`Total spent $${total.toFixed(0)}`}>
              <div className="fh-donut-label">
                <span className="fh-donut-total ds-tabular">${total.toFixed(0)}</span>
                <span className="fh-muted">total spent</span>
              </div>
            </div>
            <ul className="fh-donut-legend">
              {CATEGORIES.map((c, i) => (
                <li key={c} className="fh-legend-row">
                  <span><span className={`fh-legend-dot dot-${i + 1}`} aria-hidden="true" />{c}</span>
                  <span className="ds-tabular">{pct(by_category[c] ?? 0)}%</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
};
