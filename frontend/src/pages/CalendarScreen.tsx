// Cortex page wrapper for the adapted DeepTutor calendar screen
// (frontend/src/deeptutor/calendar/). The hub (pages/hubs/Calendar.tsx) renders the
// Page header (title + New task / New event); CalendarPage is the header-less content.
import CalendarPage from '../deeptutor/calendar/components/CalendarPage';

export const CalendarScreen = () => <CalendarPage />;
