import { useEffect, useRef, useState } from 'react';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { toApiError } from '../../data/errors';
import { Badge, Button, Skeleton, useConfirm, useToast } from '../../design/ui';
import { CircleAlert, Info, RefreshCw } from '../../design/icons';
import { endpoints } from '../../services/api';
import type { CalendarSyncEvent, ClassroomAssignment, ClassroomCourse, GmailMessage, GoogleStatus } from '../../services/api';
import { SettingsSection } from './SettingsUi';

type SyncKind = 'classroom-courses' | 'classroom-assignments' | 'gmail' | 'calendar';

const STATUS_KEY = ['google', 'status'];
const SYNC_LABEL: Record<SyncKind, string> = {
  'classroom-courses': 'Sync Classroom Courses',
  'classroom-assignments': 'Sync Assignments',
  gmail: 'Sync Gmail',
  calendar: 'Sync Calendar',
};

/** Google account link and read-only sync (Classroom, Gmail, Calendar). Every list shown is what the server returned. */
export default function GoogleSyncCard() {
  const confirm = useConfirm();
  const { toast } = useToast();
  const status = useRequest<GoogleStatus>(STATUS_KEY, () => endpoints.google.status());
  const connected = status.data?.connected === true;

  const [note, setNote] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [courses, setCourses] = useState<ClassroomCourse[] | null>(null);
  const [assignments, setAssignments] = useState<ClassroomAssignment[] | null>(null);
  const [messages, setMessages] = useState<GmailMessage[] | null>(null);
  const [events, setEvents] = useState<CalendarSyncEvent[] | null>(null);
  const [unread, setUnread] = useState<number | null>(null);
  const [syncing, setSyncing] = useState<SyncKind | null>(null);
  const [connecting, setConnecting] = useState(false);

  // The OAuth popup is watched for at most 60 s; unmounting stops the watch.
  const stopWatching = useRef<(() => void) | null>(null);
  useEffect(() => () => stopWatching.current?.(), []);

  const connect = async () => {
    setNote(null);
    setConnecting(true);
    try {
      const res = await endpoints.google.connect();
      if (!res.url) {
        setNote({ kind: 'error', text: res.error ?? 'Google OAuth is not configured on this server.' });
        return;
      }
      window.open(res.url, '_google-oauth', 'width=500,height=600');
      const onMessage = (event: MessageEvent) => {
        if (event.data?.type !== 'google-oauth') return;
        stop();
        if (event.data.error) setNote({ kind: 'error', text: String(event.data.error) });
        else if (event.data.connected) status.reload();
      };
      // Some browsers block postMessage from the popup, so the status is also checked every 2 s.
      const poll = window.setInterval(() => {
        endpoints.google.status().then((s) => { if (s.connected) { stop(); status.reload(); } }).catch(() => { /* best-effort: the next tick retries */ });
      }, 2000);
      const timeout = window.setTimeout(() => stop(), 60000);
      function stop() {
        window.clearInterval(poll);
        window.clearTimeout(timeout);
        window.removeEventListener('message', onMessage);
        stopWatching.current = null;
      }
      window.addEventListener('message', onMessage);
      stopWatching.current = stop;
    } catch (e) {
      setNote({ kind: 'error', text: toApiError(e).userMessage });
    } finally {
      setConnecting(false);
    }
  };

  const disconnect = useMutation(() => endpoints.google.disconnect(), {
    invalidate: [STATUS_KEY],
    success: 'Google disconnected',
    error: "Couldn't disconnect Google",
  });
  const onDisconnect = async () => {
    const ok = await confirm({
      title: 'Disconnect Google?',
      message: 'Cortex stops syncing Classroom, Gmail and Calendar. Data already imported stays. You can reconnect any time.',
      confirmLabel: 'Disconnect',
      tone: 'danger',
    });
    if (!ok) return;
    const res = await disconnect.mutate();
    if (res.ok) { setCourses(null); setAssignments(null); setMessages(null); setEvents(null); setUnread(null); }
  };

  const sync = async (kind: SyncKind) => {
    setSyncing(kind);
    setNote(null);
    try {
      switch (kind) {
        case 'classroom-courses': {
          const res = await endpoints.classroom.courses();
          setCourses(res.courses);
          if (res.source === 'mock') setNote({ kind: 'info', text: 'Showing offline demo courses — connect Google for live data.' });
          break;
        }
        case 'classroom-assignments': {
          const res = await endpoints.classroom.assignments();
          setAssignments(res.assignments);
          if (res.source === 'mock') setNote({ kind: 'info', text: 'Showing offline demo assignments — connect Google for live data.' });
          break;
        }
        case 'gmail': {
          const msgs = await endpoints.gmail.messages(5);
          const count = (await endpoints.gmail.unread()).count;
          setMessages(msgs);
          setUnread(count);
          if (!connected) setNote({ kind: 'info', text: 'Google is not connected — no mail to show. Connect Google to sync.' });
          break;
        }
        case 'calendar': {
          setEvents(await endpoints.calendarSync.events());
          if (!connected) setNote({ kind: 'info', text: 'Google is not connected — no calendar events to show. Connect Google to sync.' });
          break;
        }
      }
    } catch (e) {
      const text = toApiError(e).userMessage;
      setNote({ kind: 'error', text });
      toast(`${SYNC_LABEL[kind]} failed: ${text}`, 'error');
    } finally {
      setSyncing(null);
    }
  };

  const badge = status.status === 'loading'
    ? <Skeleton width="7rem" height="1.25rem" />
    : status.status === 'error'
      ? <Badge tone="warning">Status unknown</Badge>
      : <Badge tone={connected ? 'success' : 'neutral'}>{connected ? `Connected${status.data?.email ? ` · ${status.data.email}` : ''}` : 'Not connected'}</Badge>;

  return (
    <SettingsSection
      title="Google Sync"
      description="Import your Google Classroom courses and assignments, Gmail study mail and Calendar events. Read-only scopes; results merge into your local data."
      badges={badge}
    >
      <div className="st-form">
        {status.status === 'error' && (
          <div className="st-result is-fail" role="alert">
            <CircleAlert size={16} aria-hidden="true" />
            <span>Couldn't check the Google connection: {status.error?.userMessage} <Button size="sm" variant="ghost" onClick={status.reload}>Retry</Button></span>
          </div>
        )}
        {note && (
          <div className={`st-result ${note.kind === 'error' ? 'is-fail' : ''}`} role={note.kind === 'error' ? 'alert' : 'status'}>
            {note.kind === 'error' ? <CircleAlert size={16} aria-hidden="true" /> : <Info size={16} aria-hidden="true" />}
            <span>{note.text}</span>
          </div>
        )}

        <div className="st-sync-actions">
          {connected ? (
            <Button variant="ghost" onClick={() => void onDisconnect()} loading={disconnect.isPending}>Disconnect</Button>
          ) : (
            <Button variant="primary" onClick={() => void connect()} loading={connecting} disabled={status.status === 'loading'}>Connect Google</Button>
          )}
          {(Object.keys(SYNC_LABEL) as SyncKind[]).map((k) => (
            <Button key={k} leadingIcon={<RefreshCw size={14} />} onClick={() => void sync(k)} disabled={syncing !== null}>
              {syncing === k ? 'Syncing…' : SYNC_LABEL[k]}
            </Button>
          ))}
        </div>

        {unread !== null && <p className="st-muted" role="status">{unread} unread study-related messages</p>}

        {courses && courses.length > 0 && (
          <div className="st-sync-results">
            <h3 className="ds-title-card">Classroom courses</h3>
            <ul>{courses.map((c) => <li key={c.id}><strong>{c.name}</strong>{c.description ? <span className="st-muted"> — {c.description}</span> : null}</li>)}</ul>
          </div>
        )}
        {assignments && assignments.length > 0 && (
          <div className="st-sync-results">
            <h3 className="ds-title-card">Assignments imported</h3>
            <ul>{assignments.map((a) => <li key={a.id}><strong>{a.title}</strong><span className="st-muted"> · {a.courseName}{a.dueDate ? ` · due ${a.dueDate}` : ''}</span></li>)}</ul>
          </div>
        )}
        {messages && messages.length > 0 && (
          <div className="st-sync-results">
            <h3 className="ds-title-card">Recent mail</h3>
            <ul>{messages.map((m) => <li key={m.id}><strong>{m.subject}</strong><span className="st-muted"> · {m.from}</span></li>)}</ul>
          </div>
        )}
        {events && events.length > 0 && (
          <div className="st-sync-results">
            <h3 className="ds-title-card">Calendar events</h3>
            <ul>{events.map((e) => <li key={e.id}><strong>{e.title}</strong><span className="st-muted"> · {e.start}</span></li>)}</ul>
          </div>
        )}
        {(courses?.length === 0 || assignments?.length === 0 || messages?.length === 0 || events?.length === 0) && (
          <p className="st-muted" role="status">Nothing found{connected ? '.' : ' — try connecting Google first.'}</p>
        )}
      </div>
    </SettingsSection>
  );
}
