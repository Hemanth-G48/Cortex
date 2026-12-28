import { useState } from 'react';
import { FocusBoardSection } from '../components/automation/FocusBoardSection';
import { HealthAuditSection } from '../components/automation/HealthAuditSection';
import { useFocusBoard, useHealthActions, useHealthAudit } from '../components/automation/automationData';
import '../components/automation/automation.css';

/** Automation hub, Data health tab: the study-now board and the vault health audit. Header-less: the hub's Page owns the h1. */
export const Workflows = () => {
  const focus = useFocusBoard();
  const audit = useHealthAudit();
  const actions = useHealthActions();
  const [startingId, setStartingId] = useState<number | null>(null);

  const startFocus = async (topicId: number) => {
    setStartingId(topicId);
    try {
      await actions.startFocus.mutate(topicId);
    } finally {
      setStartingId(null);
    }
  };

  return (
    <div className="au-page">
      <p className="au-intro">
        Read-mostly checks that reuse your existing data. Opening this tab never calls the AI and never re-analyses anything;
        every action below is an explicit button press.
      </p>
      <FocusBoardSection request={focus} startingId={startingId} onStart={(id) => void startFocus(id)} />
      <HealthAuditSection request={audit} actions={actions} />
    </div>
  );
};
