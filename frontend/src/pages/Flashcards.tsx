import { useRef, useState } from 'react';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Badge, Button, Dialog, Field, IconButton, Input, Select, Skeleton, Textarea, useConfirm, useToast, type Tone } from '../design/ui';
import { ChevronLeft, Plus, Trash2 } from '../design/icons';
import { Notice } from '../components/shared/practice/Notice';
import { useSession } from '../components/shared/practice/sessionStore';
import { useDrillKeys } from '../components/shared/practice/useDrillKeys';
import { inlineError } from '../components/shared/practice/helpers';
import '../components/shared/practice/practice.css';
import { downloadAsFile, endpoints } from '../services/api';
import { BASE } from '../services/api/core';
import type { FlashcardDeck, Note } from '../services/api';

const DIFFICULTIES = [
  { key: 'easy', label: 'Easy', tone: 'success' },
  { key: 'basic', label: 'Basic', tone: 'info' },
  { key: 'medium', label: 'Medium', tone: 'warning' },
  { key: 'hard', label: 'Hard', tone: 'danger' },
  { key: 'olympic', label: 'Olympic', tone: 'primary' },
] as const;

const diffMeta = (key: string) => DIFFICULTIES.find((d) => d.key === key) ?? DIFFICULTIES[1];

// FSRS grades (vendored py-fsrs): the API takes 0/2/3/5.
const GRADES = [
  { grade: 0, label: 'Again' },
  { grade: 2, label: 'Hard' },
  { grade: 3, label: 'Good' },
  { grade: 5, label: 'Easy' },
] as const;

const GEN_LIMIT = 12;

interface GradeResult {
  correct: boolean;
  explanation: string;
}

/** The deck being studied. Kept in the session store so a hub tab change does not lose your place. */
interface Study {
  deckId: number;
  index: number;
}

const newDeckKey = ['flashcards', 'decks'] as const;

/** Flashcards panel: FSRS spaced-repetition decks (study, written mode, AI generation, Anki export). Header-less hub tab. */
export const Flashcards = () => {
  const [study, setStudy] = useSession<Study>('practice-flashcards');
  const [reviewedThisVisit, setReviewedThisVisit] = useState(0);
  const [showNewDeck, setShowNewDeck] = useState(false);
  const [deckName, setDeckName] = useState('');
  const [ankiError, setAnkiError] = useState<string | null>(null);
  const confirm = useConfirm();
  const { toast } = useToast();

  const decks = useRequest<FlashcardDeck[]>(newDeckKey, () => endpoints.flashcards.list());
  // Due counts are a nicety: if they fail the deck list still works.
  const due = useRequest(['flashcards', 'due-counts'], () => endpoints.flashcards.dueCounts(), { retry: false });
  const dueCounts = due.data?.counts ?? {};

  const createDeck = useMutation(
    (name: string) => endpoints.flashcards.create({ name }),
    { invalidate: [[...newDeckKey]], success: 'Deck created', error: "Couldn't create the deck" },
  );
  const deleteDeck = useMutation(
    (id: number) => endpoints.flashcards.delete(id),
    { invalidate: [[...newDeckKey], ['flashcards', 'due-counts']], success: 'Deck deleted', error: "Couldn't delete the deck" },
  );

  const onCreate = async () => {
    if (!deckName.trim()) return;
    const r = await createDeck.mutate(deckName.trim());
    if (r.ok) {
      setDeckName('');
      setShowNewDeck(false);
    }
  };

  const onDelete = async (d: FlashcardDeck) => {
    const ok = await confirm({
      title: `Delete “${d.name}”?`,
      message: `This deck and its ${d.card_count} card${d.card_count === 1 ? '' : 's'} will be permanently deleted. This can't be undone.`,
      confirmLabel: 'Delete deck',
      tone: 'danger',
    });
    if (!ok) return;
    const r = await deleteDeck.mutate(d.id);
    if (r.ok && study?.deckId === d.id) setStudy(null);
  };

  const onExport = async (deck: FlashcardDeck) => {
    setAnkiError(null);
    try {
      await downloadAsFile(`${BASE}/flashcard-decks/${deck.id}/export`, `cortex-deck-${deck.id}.txt`);
      toast('Deck exported for Anki', 'success');
    } catch (e) {
      setAnkiError(e instanceof Error ? e.message : 'Try again.');
    }
  };

  if (study) {
    return <StudyView study={study} setStudy={setStudy} onReviewed={() => setReviewedThisVisit((x) => x + 1)} />;
  }

  return (
    <div className="pr">
      <div className="pr-row">
        <p className="pr-intro pr-grow">
          Your decks, scheduled with spaced repetition (FSRS). Cards that AI proposes from your notes wait in the
          Review queue tab until you approve them; approved ones land in a deck here.
        </p>
        <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={() => setShowNewDeck(true)}>New deck</Button>
      </div>
      {reviewedThisVisit > 0 && (
        <Notice tone="info" role="status">Cards reviewed this visit: <strong>{reviewedThisVisit}</strong></Notice>
      )}
      {ankiError && <Notice tone="danger" role="alert">Export to Anki failed: {ankiError}</Notice>}

      <PageState
        request={decks}
        what="decks"
        skeleton={<div className="pr-decks"><Skeleton height="7rem" /><Skeleton height="7rem" /></div>}
        empty={{
          title: 'No flashcard decks yet',
          description: 'Create a deck, then generate cards from your notes with AI.',
          action: <Button variant="primary" onClick={() => setShowNewDeck(true)}>Create first deck</Button>,
        }}
      >
        {(data) => (
          <div className="pr-decks">
            {data.map((d) => (
              <div key={d.id} className="pr-card pr-deck">
                <div className="pr-card-head">
                  <h2 className="pr-deck-name pr-grow">{d.name}</h2>
                  {(dueCounts[d.id] ?? 0) > 0 && <Badge tone="info">{dueCounts[d.id]} due</Badge>}
                </div>
                <div className="pr-small">{d.card_count} cards</div>
                <div className="pr-row">
                  <Button variant="primary" size="sm" aria-label={`Study ${d.name}`} onClick={() => setStudy({ deckId: d.id, index: 0 })}>Study</Button>
                  <Button variant="secondary" size="sm" disabled={d.card_count === 0} aria-label={`Export ${d.name} to Anki`} onClick={() => void onExport(d)}>Export to Anki</Button>
                  <IconButton size="sm" className="pr-spacer" aria-label={`Delete ${d.name}`} onClick={() => void onDelete(d)}><Trash2 size={16} /></IconButton>
                </div>
              </div>
            ))}
          </div>
        )}
      </PageState>

      <Dialog
        open={showNewDeck}
        title="New Deck"
        busy={createDeck.isPending}
        onClose={() => setShowNewDeck(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setShowNewDeck(false)} disabled={createDeck.isPending}>Cancel</Button>
            <Button variant="primary" onClick={() => void onCreate()} disabled={!deckName.trim() || createDeck.isPending}>{createDeck.isPending ? 'Creating…' : 'Create Deck'}</Button>
          </>
        }
      >
        <Field label="Deck name">
          <Input
            value={deckName}
            onChange={(e) => setDeckName(e.target.value)}
            aria-label="New deck name"
            placeholder="e.g. Biology Chapter 3"
            autoFocus
            onKeyDown={(e) => e.key === 'Enter' && void onCreate()}
          />
        </Field>
      </Dialog>
    </div>
  );
};

const StudyView = ({ study, setStudy, onReviewed }: { study: Study; setStudy: (s: Study | null) => void; onReviewed: () => void }) => {
  const deckReq = useRequest<FlashcardDeck>(['flashcards', 'deck', study.deckId], () => endpoints.flashcards.get(study.deckId));
  const health = useRequest(['practice', 'ai-health'], () => endpoints.ai.health(), { retry: false });
  const aiMode = health.data?.available && health.data.model ? `AI · ${health.data.model}` : 'Offline';

  const [flipped, setFlipped] = useState(false);
  const [written, setWritten] = useState(false);
  const [answer, setAnswer] = useState('');
  const [grading, setGrading] = useState(false);
  const [result, setResult] = useState<GradeResult | null>(null);
  const [lastGraded, setLastGraded] = useState<string | null>(null);
  const [gradeError, setGradeError] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [showGen, setShowGen] = useState(false);

  const cards = deckReq.data?.cards ?? [];
  const index = Math.min(study.index, Math.max(0, cards.length - 1));
  const card = cards[index];

  const resetCard = () => {
    setFlipped(false);
    setAnswer('');
    setResult(null);
  };
  const go = (i: number) => {
    setStudy({ ...study, index: Math.max(0, Math.min(cards.length - 1, i)) });
    resetCard();
  };

  const reviewMut = useMutation(
    (v: { cardId: number; grade: number }) => endpoints.flashcards.review(study.deckId, v.cardId, v.grade),
    { invalidate: [['flashcards', 'due-counts']] },
  );
  const grade = async (g: (typeof GRADES)[number]) => {
    if (!card || reviewMut.isPending) return;
    setLastGraded(null);
    const r = await reviewMut.mutate({ cardId: card.id, grade: g.grade });
    if (r.ok) {
      const days = r.data.schedule.interval_days;
      setLastGraded(`${g.label}: next review ${days > 0 ? `in ${days}d` : 'today'}`);
      // The graded card is rescheduled away, so move on (wrapping at the end).
      setStudy({ ...study, index: (index + 1) % cards.length });
      setFlipped(false);
      onReviewed();
      setGradeError(null);
    } else {
      setGradeError('Could not record this review. It was not saved; try again.');
    }
  };

  const submitWritten = async () => {
    if (!answer.trim() || !card) return;
    setGrading(true);
    try {
      const res = await endpoints.ai.gradeAnswer({ question: card.front, expected: card.back, answer });
      setResult({ correct: res.correct, explanation: res.explanation });
      // Best-effort streak bump; the FSRS review above is what schedules the card.
      if (res.correct) await endpoints.flashcards.updateCard(study.deckId, card.id, { streak: card.streak + 1 }).catch(() => undefined);
    } catch {
      const correct = answer.trim().toLowerCase() === (card.back || '').trim().toLowerCase();
      setResult({ correct, explanation: correct ? 'Correct!' : "Couldn't grade automatically. Compare with the answer yourself." });
    }
    setGrading(false);
  };

  useDrillKeys({
    enabled: !!card && !written,
    onFlip: () => setFlipped((f) => !f),
    onChoose: (i) => { if (flipped && i < GRADES.length) void grade(GRADES[i]); },
  });

  const dMeta = card ? diffMeta(card.difficulty) : null;

  return (
    <div className="pr pr-narrow">
      <div className="pr-row">
        <Button variant="ghost" size="sm" leadingIcon={<ChevronLeft size={16} />} onClick={() => setStudy(null)}>Back</Button>
        <h2 className="pr-card-title">{deckReq.data?.name ?? 'Deck'}</h2>
        <span className="pr-small">{cards.length ? `${index + 1} / ${cards.length}` : deckReq.status === 'ready' ? '0 cards' : ''}</span>
        <span className="pr-spacer pr-row">
          <Button variant="secondary" size="sm" leadingIcon={<Plus size={16} />} disabled={!deckReq.data} onClick={() => setShowAdd(true)}>Add card</Button>
          <Button variant="secondary" size="sm" disabled={!deckReq.data} onClick={() => setShowGen(true)}>Generate</Button>
        </span>
      </div>

      <PageState
        request={deckReq}
        what="deck"
        isEmpty={(d) => d.cards.length === 0}
        skeleton={<Skeleton height="14rem" />}
        empty={{
          title: 'No cards in this deck yet',
          description: 'Generate cards from your notes with AI, or add them yourself.',
          action: (
            <span className="pr-row">
              <Button variant="primary" onClick={() => setShowGen(true)}>Generate with AI</Button>
              <Button variant="secondary" onClick={() => setShowAdd(true)}>Add manually</Button>
            </span>
          ),
        }}
      >
        {() => card && (
          <>
            <div className="pr-bar" aria-hidden="true"><span style={{ '--pr-w': `${((index + 1) / cards.length) * 100}%` } as React.CSSProperties} /></div>
            <div className="pr-row">
              {dMeta && <Badge tone={dMeta.tone as Tone}>{dMeta.label}</Badge>}
              <span className="pr-spacer pr-row" role="group" aria-label="Study mode">
                {[{ w: false, label: 'Flip' }, { w: true, label: 'Written' }].map((m) => (
                  <Button key={m.label} variant={written === m.w ? 'secondary' : 'ghost'} size="sm" aria-pressed={written === m.w} onClick={() => { setWritten(m.w); resetCard(); }}>
                    {m.label}
                  </Button>
                ))}
              </span>
            </div>

            {!written ? (
              <>
                <button type="button" className={`pr-flash${flipped ? ' is-flipped' : ''}`} onClick={() => setFlipped((f) => !f)} aria-live="polite">
                  <span className="pr-flash-side">{flipped ? 'Back' : 'Front'} · click to flip</span>
                  <span className="pr-flash-text">{flipped ? card.back : card.front}</span>
                </button>
                <div className="pr-center">
                  <Button variant="ghost" onClick={() => go(index - 1)} disabled={index === 0}>Prev</Button>
                  <Button variant="ghost" onClick={() => setFlipped(false)}>Flip back</Button>
                  <Button variant="primary" onClick={() => go(index + 1)} disabled={index === cards.length - 1}>Next</Button>
                </div>
                {flipped && (
                  <div className="pr-attempts pr-rate-block">
                    <p className="pr-block-title">How well did you know it?</p>
                    <div className="pr-rate">
                      {GRADES.map((g, i) => (
                        <Button key={g.label} variant="secondary" size="sm" disabled={reviewMut.isPending} onClick={() => void grade(g)}>
                          {g.label}
                          <kbd className="pr-kbd" aria-hidden="true">{i + 1}</kbd>
                        </Button>
                      ))}
                    </div>
                    {gradeError && <Notice tone="danger" role="alert">{gradeError}</Notice>}
                  </div>
                )}
                {lastGraded && <p className="pr-small pr-center" role="status">{lastGraded}</p>}
                {!flipped && <p className="pr-hint pr-center">Space flips the card. Once flipped, 1 to 4 rate it: Again, Hard, Good, Easy.</p>}
              </>
            ) : (
              <>
                <div className="pr-flash pr-flash-static">
                  <span className="pr-flash-side">Question</span>
                  <span className="pr-flash-text">{card.front}</span>
                </div>
                {!result ? (
                  <>
                    <Textarea value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="Type your answer…" aria-label="Your answer" rows={3} disabled={grading} />
                    <div className="pr-center">
                      <Button variant="ghost" onClick={() => go(index - 1)} disabled={index === 0}>Prev</Button>
                      <Button variant="primary" onClick={() => void submitWritten()} disabled={!answer.trim() || grading}>{grading ? 'Grading…' : 'Submit Answer'}</Button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className={`pr-result ${result.correct ? 'is-correct' : 'is-wrong'}`} role="status">
                      <p className="pr-verdict">{result.correct ? 'Correct!' : 'Not quite'}</p>
                      <p className="pr-small">{result.explanation}</p>
                    </div>
                    <div className="pr-center">
                      <Button variant="ghost" onClick={() => go(index - 1)} disabled={index === 0}>Prev</Button>
                      <Button variant="primary" onClick={() => go(index + 1)} disabled={index === cards.length - 1}>Next</Button>
                    </div>
                  </>
                )}
              </>
            )}
          </>
        )}
      </PageState>

      <AddCardDialog open={showAdd} deckId={study.deckId} onClose={() => setShowAdd(false)} onDone={() => { setShowAdd(false); deckReq.reload(); }} />
      <GenerateDialog open={showGen} deckId={study.deckId} aiMode={aiMode} onClose={() => setShowGen(false)} onDone={() => { setShowGen(false); deckReq.reload(); }} />
    </div>
  );
};

const AddCardDialog = ({ open, deckId, onClose, onDone }: { open: boolean; deckId: number; onClose: () => void; onDone: () => void }) => {
  const [front, setFront] = useState('');
  const [back, setBack] = useState('');
  const add = useMutation(
    (v: { front: string; back: string }) => endpoints.flashcards.addCard(deckId, { front: v.front, back: v.back, difficulty: 'basic' }),
    { invalidate: [[...newDeckKey]], success: 'Card added', error: "Couldn't add the card" },
  );
  const submit = async () => {
    if (!front.trim() || !back.trim()) return;
    const r = await add.mutate({ front: front.trim(), back: back.trim() });
    if (r.ok) {
      setFront('');
      setBack('');
      onDone();
    }
  };
  return (
    <Dialog
      open={open}
      title="Add Card"
      busy={add.isPending}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={add.isPending}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} disabled={!front.trim() || !back.trim() || add.isPending}>{add.isPending ? 'Adding…' : 'Add Card'}</Button>
        </>
      }
    >
      <Field label="Front (question)"><Textarea value={front} onChange={(e) => setFront(e.target.value)} rows={2} /></Field>
      <Field label="Back (answer)"><Textarea value={back} onChange={(e) => setBack(e.target.value)} rows={2} /></Field>
    </Dialog>
  );
};

const GenerateDialog = ({ open, deckId, aiMode, onClose, onDone }: { open: boolean; deckId: number; aiMode: string; onClose: () => void; onDone: () => void }) => {
  const [difficulty, setDifficulty] = useState('basic');
  const [noteId, setNoteId] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [waiting, setWaiting] = useState(false);
  // The AI call cannot be aborted (the endpoint takes no signal), so "Stop waiting" discards its answer instead.
  const run = useRef(0);

  const notes = useRequest<Note[]>(['flashcards', 'notes'], () => endpoints.notes.list(), { enabled: open, retry: false });
  const list = notes.data ?? [];

  const gen = useMutation(
    async (v: { source: string; difficulty: string; token: number }) => {
      const res = await endpoints.ai.flashcards({ content: v.source, difficulty: v.difficulty });
      if (run.current !== v.token) return 0;
      const cards = res.cards;
      if (!Array.isArray(cards) || cards.length === 0) throw new Error('AI returned no usable cards');
      const batch = cards.slice(0, GEN_LIMIT);
      for (const c of batch) await endpoints.flashcards.addCard(deckId, { front: c.front, back: c.back, difficulty: v.difficulty });
      return batch.length;
    },
    { invalidate: [[...newDeckKey]], error: "Couldn't generate cards" },
  );

  const close = () => {
    run.current += 1; // abandon any pending generation
    setWaiting(false);
    onClose();
  };

  const submit = async () => {
    const source = (text.trim() || list.find((n) => String(n.id) === noteId)?.content || '').trim();
    if (!source) {
      setError('Paste some text or pick a note first.');
      return;
    }
    // Offline output is a sample: never inserted into the user's deck (default applied by the orchestrator, owner not yet decided: D-P7-11).
    if (aiMode === 'Offline') {
      setError('AI is offline, so no cards were generated and no cards were added. Add cards by hand.');
      return;
    }
    setError('');
    setWaiting(true);
    const token = ++run.current;
    const r = await gen.mutate({ source, difficulty, token });
    if (run.current !== token) return; // stopped waiting
    setWaiting(false);
    if (r.ok) {
      setText('');
      setNoteId('');
      onDone();
    } else {
      setError(inlineError(r.error));
    }
  };

  return (
    <Dialog
      open={open}
      title="Generate with AI"
      description={aiMode !== 'Offline' ? `Using ${aiMode}. Paste notes or pick one below.` : 'AI is offline, so cards cannot be generated right now.'}
      onClose={close}
      footer={
        <>
          <Button variant="ghost" onClick={close}>{waiting ? 'Stop waiting' : 'Cancel'}</Button>
          <Button variant="primary" onClick={() => void submit()} disabled={waiting}>{waiting ? 'Generating…' : 'Generate 8 Cards'}</Button>
        </>
      }
    >
      <div className="pr-diff" role="group" aria-label="Difficulty">
        {DIFFICULTIES.map((d) => (
          <button key={d.key} type="button" className="pr-diff-chip" aria-pressed={difficulty === d.key} onClick={() => setDifficulty(d.key)}>{d.label}</button>
        ))}
      </div>
      {list.length > 0 && (
        <Field label="From a note (optional)">
          <Select value={noteId} onChange={(e) => setNoteId(e.target.value)}>
            <option value="">Paste text instead</option>
            {list.map((n) => <option key={n.id} value={n.id}>{n.title || 'Untitled'}</option>)}
          </Select>
        </Field>
      )}
      {notes.status === 'error' && <p className="pr-small">Your notes did not load. You can still paste text.</p>}
      {!noteId && (
        <Field label="Study material">
          <Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste study material to generate cards from…" rows={5} />
        </Field>
      )}
      {waiting
        ? <Notice tone="info" role="status">Generating can take up to a minute. Stop waiting discards the result and adds nothing.</Notice>
        : <p className="pr-hint">AI generation can take up to a minute and uses your daily AI budget.</p>}
      {error && <Notice tone="danger" role="alert">{error}</Notice>}
    </Dialog>
  );
};

export default Flashcards;
