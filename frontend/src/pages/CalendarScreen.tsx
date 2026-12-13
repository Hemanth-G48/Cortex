// Cortex page wrapper for the adapted DeepTutor calendar screen
// (frontend/src/deeptutor/calendar/). The copied CalendarPage owns the
// whole screen (toolbar, views, editor); this wrapper only gives it the
// page-section shell Cortex routes expect.
import CalendarPage from '../deeptutor/calendar/components/CalendarPage';

export const CalendarScreen = () => (
  <div className="page-section" style={{ height: '100%', minHeight: 0 }}>
    <CalendarPage />
  </div>
);
