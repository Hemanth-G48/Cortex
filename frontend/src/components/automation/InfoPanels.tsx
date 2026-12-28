import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { SectionHeader } from '../../design/ui';
import './automation.css';

interface Rule {
  title: string;
  items: ReactNode[];
}

const RuleCard = ({ title, items }: Rule) => (
  <div className="au-panel au-rule">
    <h3 className="ds-title-card">{title}</h3>
    <ul>{items.map((item, i) => <li key={i}>{item}</li>)}</ul>
  </div>
);

/** Plain statement of what auto-run jobs can and cannot do (every line is true of the current backend). */
export function JobRules() {
  return (
    <section className="au-section" aria-label="What auto-run jobs can and cannot do">
      <SectionHeader level={2} title="What auto-run jobs can and cannot do" />
      <div className="au-rules">
        <RuleCard
          title="They can"
          items={[
            'Run when you press Run now, or in the background when the job’s server setting is On.',
            'Prepare suggestions (tags, links, folder moves, flashcard candidates, duplicate pairs) that wait in a review queue.',
            'Write directly only where the job’s description says so (courses from tags, revision tasks, summaries, mind maps, plan estimates).',
            'Spend the daily AI budget, only for jobs that list a budget.',
          ]}
        />
        <RuleCard
          title="They cannot"
          items={[
            'Apply a suggestion without your approval.',
            'Be paused, cancelled or retried once started: the server has no such control yet.',
            'Be turned On or Off from here: that is a server setting, shown on each card.',
            'Run on a schedule you set: the background watcher runs the jobs that are On.',
          ]}
        />
      </div>
    </section>
  );
}

/** Plain statement of what an agent run can and cannot do (read from the agent registry in the backend). */
export function AgentRules() {
  return (
    <section className="au-section" aria-label="What an agent run can and cannot do">
      <SectionHeader level={2} title="What an agent run can and cannot do" />
      <div className="au-rules">
        <RuleCard
          title="An agent run can"
          items={[
            'Read your notes and study data, rank what to study next and recall long-term facts about you.',
            'Answer with a tutor reply grounded in your notes, or summarise a document (the summary is stored).',
            'Generate practice-question candidates for your weakest topic. They stay pending until you approve them.',
            'Spend the daily AI budget; when it is used up a step falls back to a deterministic version and says so.',
          ]}
        />
        <RuleCard
          title="An agent run cannot"
          items={[
            'Edit or delete your notes, tasks or goals.',
            'Run in the background: each run is started by you.',
            'Be stopped or retried from here: the server has no such control yet.',
            <>Be started from this tab: start one from <Link className="au-link" to="/knowledge-base">Second Brain › Library › Agents</Link>.</>,
          ]}
        />
      </div>
    </section>
  );
}

/** Phase 9 capabilities the backend does not have. Plain text only: no control here pretends to work. */
export function NotAvailableYet() {
  return (
    <section className="au-section" aria-label="Not available yet">
      <SectionHeader level={2} title="Not available yet" description="Planned for the Automation Centre. The backend has no support for these today, so there is nothing to click." />
      <ul className="au-panel au-planned">
        <li>
          <strong>Workflow builder, enable or disable per workflow</strong>
          <p>Today the cards above show which jobs are On. Each toggle is a server setting.</p>
        </li>
        <li>
          <strong>Approvals inbox</strong>
          <p>
            Today each feature has its own review queue: <Link className="au-link" to="/practice?tab=review">flashcard candidates</Link>,{' '}
            <Link className="au-link" to="/subjects">subject proposals</Link> and day-plan proposals in <Link className="au-link" to="/today">My Day</Link>.
            The triage queue has no screen yet.
          </p>
        </li>
        <li>
          <strong>Execution history with retry and cancel</strong>
          <p>Today Recent runs is a read-only log. A run cannot be retried or cancelled.</p>
        </li>
        <li>
          <strong>Inbox</strong>
          <p>Today use Quick Capture (Ctrl+Shift+A).</p>
        </li>
      </ul>
    </section>
  );
}
