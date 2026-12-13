// Cortex step 4B — task drag payloads.
//
// Shared by the task lists (drag sources) and the calendar time grid
// (drop target). The payload is JSON: { id, title }. The MIME type is
// Cortex-specific so the grid can distinguish task drops from other
// drags (text, files). Duration: the Phase 0 planner default for a
// task (45 minutes) unless the task carries its own estimate later.

export const TASK_DRAG_TYPE = 'application/x-cortex-task';

export interface DraggedTask {
  id: number;
  title: string;
}

/** Minutes a dragged task block lasts by default (matches day_plan). */
export const TASK_BLOCK_MINUTES = 45;

export function setTaskDragData(dataTransfer: DataTransfer, task: DraggedTask): void {
  try {
    dataTransfer.setData(TASK_DRAG_TYPE, JSON.stringify(task));
    dataTransfer.setData('text/plain', task.title);
  } catch {
    /* drag data unavailable */
  }
}

export function readTaskDragData(dataTransfer: DataTransfer): DraggedTask | null {
  try {
    const raw = dataTransfer.getData(TASK_DRAG_TYPE);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DraggedTask;
    if (typeof parsed.id !== 'number' || typeof parsed.title !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}
