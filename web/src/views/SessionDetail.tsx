import { useEffect, useRef, useState } from 'react';
import { isTyping } from '../components/Shell';
import { Button } from '../components/ui';
import { memoarApi } from '../lib/api';
import { DEFAULT_PACK_TOKEN_BUDGET } from '../lib/limits';
import type { TurnSpan } from '../lib/turn-span';
import type { Collection as CollectionRecord, ConversionJob, Machine, PackResponse, SessionDetailData } from '../lib/types';
import { CollectionModal } from './session-detail/CollectionModal';
import { handoffText, openCodeFile } from './session-detail/handoff';
import { ConvertModal } from './session-detail/ConvertModal';
import { DeleteSessionModal } from './session-detail/DeleteSessionModal';
import { PackModal } from './session-detail/PackModal';
import { isWritable, resumeTargets } from '../lib/resume-targets';
import { CodingFiles } from './session-detail/CodingFiles';
import { SessionCommits } from './session-detail/SessionCommits';
import { SessionFiles } from './session-detail/SessionFiles';
import { SaveToMemoryModal } from './session-detail/SaveToMemoryModal';
import { SelectionToMemory } from './session-detail/SelectionToMemory';
import { NotesPanel } from './session-detail/NotesPanel';
import { SessionDetails } from './session-detail/SessionDetails';
import { SessionStatsStrip } from './session-detail/SessionStatsStrip';
import { useSessionStats, type LoadStats } from './session-detail/use-session-stats';
import { SessionHeader } from './session-detail/SessionHeader';
import { SessionRelations } from './session-detail/SessionRelations';
import { ShareReviewModal } from './session-detail/ShareReviewModal';
import { Transcript } from './session-detail/Transcript';
import { SESSION_ACTION_EVENT, type SessionAction } from './session-detail/session-actions';
import { useSessionAnnotations } from './session-detail/use-annotations';

const loadRelated = (sessionId: string) => memoarApi.relatedSessions(sessionId);

export function SessionDetailView({ userId, detail, collections, machines, onBack, onBuildPack, onConvert, onConversionStatus, onDeleted, onArchiveChanged, onLoadMore, onOpenSession, focusTurns, loadStats }: {
  userId?: string | undefined;
  detail: SessionDetailData;
  /** Where the whole-session figures come from. The archive by default. */
  loadStats?: LoadStats | undefined;
  collections: CollectionRecord[];
  machines: Machine[];
  onBack: () => void;
  onBuildPack: (query: string, budget: number, freshness: 'strict' | 'mixed') => Promise<PackResponse>;
  onConvert: (target: ConversionJob['target'], workspacePath?: string) => Promise<ConversionJob>;
  onConversionStatus: (jobId: string) => Promise<ConversionJob>;
  onDeleted: () => void;
  /** Something durable changed; the dashboard's copy is now stale. */
  onArchiveChanged: () => void;
  /** Fetches the next page of turns, while `detail.nextCursor` says there is one. */
  onLoadMore?: (() => Promise<void>) | undefined;
  /** Opens a related session: the one that ran this, another part of it, or a subagent. */
  onOpenSession?: ((sessionId: string) => void) | undefined;
  /** Turns to highlight and scroll to on open: the span a note or fact cites. */
  focusTurns?: TurnSpan | undefined;
}) {
  const [focus, setFocus] = useState(focusTurns);
  const [showThinking, setShowThinking] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [convertOpen, setConvertOpen] = useState(false);
  const [packOpen, setPackOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [collectionOpen, setCollectionOpen] = useState(false);
  // Save to memory, with the passage selected in the transcript when there was one.
  const [memoryDraft, setMemoryDraft] = useState<{ text?: string } | null>(null);
  // The review id, not just the fact of approval: the contract requires it to
  // create a link, so a link can only exist for an approved mask.
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  // The first agent memoar can write that the first machine has.
  const [target, setTarget] = useState<ConversionJob['target']>(() => {
    const first = resumeTargets(machines[0])[0]?.id;
    return first && isWritable(first) ? first : 'codex';
  });
  const stats = useSessionStats(detail, loadStats);
  const [pack, setPack] = useState<PackResponse | null>(null);
  const [packLoading, setPackLoading] = useState(false);
  const [conversion, setConversion] = useState<ConversionJob | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [packBudget, setPackBudget] = useState(DEFAULT_PACK_TOKEN_BUDGET);
  const [packFreshness, setPackFreshness] = useState<'strict' | 'mixed'>('mixed');
  const [machineId, setMachineId] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const session = detail.session;
  const machineName = machines.find((machine) => machine.id === session.machineId)?.name ?? null;
  const { pinId, tags, notes, loadFailed, reload: reloadNotes, togglePin } = useSessionAnnotations(session.id, setBusyAction, setActionError);

  const exportSession = async (mode: 'archive' | 'copy' | 'review' | 'download' | 'opencode' = 'archive') => {
    setBusyAction('export');
    setActionError(null);
    try {
      const exported = await memoarApi.exportSession(session.id);
      const body = mode === 'archive' ? exported.body : mode === 'opencode' ? openCodeFile(exported.body, session.id) : handoffText(exported.body, session.id);
      if (mode === 'review' || mode === 'copy') return body;
      const url = URL.createObjectURL(new Blob([body], { type: mode === 'archive' ? exported.contentType : mode === 'opencode' ? 'application/json' : 'text/markdown;charset=utf-8' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = mode === 'archive' ? exported.filename : mode === 'opencode' ? 'memoar-opencode.json' : `memoar-${session.id}.md`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Export failed');
    } finally {
      setBusyAction(null);
    }
  };

  const copyId = () => {
    void navigator.clipboard?.writeText(session.id).then(() => setNotice('Session id copied.')).catch(() => setNotice(null));
  };

  const addToCollection = async (collectionId: string) => {
    setBusyAction('collection');
    setActionError(null);
    try {
      await memoarApi.addSessionToCollection(collectionId, session.id);
      setCollectionOpen(false);
      onArchiveChanged();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Session could not be added');
    } finally {
      setBusyAction(null);
    }
  };

  const openPack = async () => {
    setPackOpen(true);
    setPackLoading(true);
    setActionError(null);
    try {
      setPack(await onBuildPack(session.title, packBudget, packFreshness));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Pack request failed');
    } finally {
      setPackLoading(false);
    }
  };

  // Pin the destination at click time. A refreshed machine list must never
  // redirect a pending write to a different computer.
  const [deliveredTo, setDeliveredTo] = useState<Machine | null>(null);
  const pendingWrite = useRef<AbortController | null>(null);
  useEffect(() => () => pendingWrite.current?.abort(), []);
  const queueConversion = async (machine: Machine, workspacePath?: string) => {
    if (pendingWrite.current) return;
    const controller = new AbortController();
    pendingWrite.current = controller;
    setBusyAction('convert');
    setMachineId(machine.id);
    setConversion(null);
    setDeliveredTo(null);
    setActionError(null);
    try {
      let job = await onConvert(target, workspacePath);
      const jobId = job.id;
      const deadline = Date.now() + 180_000;
      while (!controller.signal.aborted) {
        if (job.id !== jobId || job.sessionId !== session.id || job.target !== target) {
          throw new Error('The conversion did not match this session and agent.');
        }
        setConversion(job);
        if (job.status === 'failed') throw new Error('Conversion failed. No session was sent.');
        if (job.status === 'ready') {
          await memoarApi.materializeConversion(jobId, machine.id);
          setDeliveredTo(machine);
          return;
        }
        if (Date.now() >= deadline) throw new Error('Conversion timed out. No session was sent.');
        await new Promise((resolve) => window.setTimeout(resolve, 1200));
        if (controller.signal.aborted) return;
        job = await onConversionStatus(jobId);
      }
    } catch (error) {
      setConversion(null);
      setActionError(error instanceof Error ? error.message : 'Conversion request failed');
    } finally {
      pendingWrite.current = null;
      setBusyAction(null);
    }
  };

  // Single keys act on the open session, and the command palette sends the
  // same actions as an event. Both are ignored while a dialog is up.
  const run = (action: SessionAction, convertTo?: ConversionJob['target']) => {
    if (action === 'convert') { if (convertTo) setTarget(convertTo); setConvertOpen(true); }
    if (action === 'export') void exportSession();
    if (action === 'share') setShareOpen(true);
    if (action === 'copy-id') copyId();
    if (action === 'pin') void togglePin();
    if (action === 'pack') void openPack();
    if (action === 'thinking') setShowThinking((current) => !current);
    if (action === 'memory') setMemoryDraft({});
  };
  const runRef = useRef(run);
  useEffect(() => { runRef.current = run; });
  useEffect(() => {
    const keys: Record<string, SessionAction> = { c: 'convert', e: 'export', s: 'share', y: 'copy-id', t: 'thinking', m: 'memory' };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
      if (document.querySelector('[aria-modal="true"], [role="menu"]')) return;
      if (event.key === 'Escape') { onBack(); return; }
      const action = keys[event.key];
      if (!action) return;
      event.preventDefault();
      runRef.current(action);
    };
    const onAction = (event: Event) => {
      const { action, target: convertTo } = (event as CustomEvent<{ action: SessionAction; target?: ConversionJob['target'] }>).detail;
      runRef.current(action, convertTo);
    };
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener(SESSION_ACTION_EVENT, onAction);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener(SESSION_ACTION_EVENT, onAction);
    };
  }, [onBack]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(null), 1600);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return (
    <div className="session-pane">
      <SessionHeader
        session={session}
        stats={stats}
        busyAction={busyAction}
        pinned={pinId !== null}
        collectionsAvailable={collections.length > 0}
        showThinking={showThinking}
        onShowThinking={setShowThinking}
        onBack={onBack}
        onShare={() => { setActionError(null); setShareOpen(true); }}
        onExport={() => void exportSession()}
        onConvert={() => setConvertOpen(true)}
        onPack={() => void openPack()}
        onCollection={() => setCollectionOpen(true)}
        onPin={() => void togglePin()}
        onCopyId={copyId}
        onDelete={() => setDeleteOpen(true)}
        onSaveToMemory={() => setMemoryDraft({})}
      />

      <div className="session-body">
        <SessionStatsStrip stats={stats} session={session} loadedTurns={detail.turns.length} />
        {onOpenSession ? <SessionRelations session={session} load={loadRelated} onOpen={onOpenSession} /> : null}
        <SessionDetails detail={detail} tags={tags} machineName={machineName} models={stats.models} notes={notes} />
        {userId ? <CodingFiles key={userId + ':' + session.id} userId={userId} detail={detail} archive={memoarApi.privateFiles} /> : null}
        <SessionCommits sessionId={session.id} archive={memoarApi.commitLinks} onOpen={onOpenSession} />
        <SessionFiles turns={detail.turns} more={detail.nextCursor !== null} />
        {loadFailed && !shareOpen ? (
          <div className="notice notice-error" role="alert">
            <p>Notes, tags and pins could not be loaded.</p>
            <Button size="sm" onClick={reloadNotes}>Retry</Button>
          </div>
        ) : null}
        <NotesPanel notes={notes} onShowTurns={setFocus} />

        {/* Pinning and exporting happen with every dialog closed, so their
            failures are said here, on the page. */}
        {actionError && !shareOpen && !convertOpen && !packOpen && !collectionOpen && !deleteOpen ? (
          <div className="notice notice-error" role="alert"><p><strong>That did not go through.</strong> {actionError}</p></div>
        ) : null}
        {notice ? <p className="toast" role="status">{notice}</p> : null}

        <Transcript detail={detail} notes={notes} focus={focus} showThinking={showThinking} setShowThinking={setShowThinking} onLoadMore={onLoadMore} />
      </div>

      {shareOpen ? (
        <ShareReviewModal
          open
          sessionId={session.id}
          approved={reviewId !== null}
          error={actionError}
          onApprove={() => {
            setActionError(null);
            void memoarApi.completeRedactionReview(session.id)
              .then((review) => setReviewId(review.id))
              .catch((error: unknown) => setActionError(error instanceof Error ? error.message : 'Redaction review failed'));
          }}
          onClose={() => { setShareOpen(false); setReviewId(null); }}
        />
      ) : null}
      {convertOpen ? <ConvertModal key={session.id} source={session.source} workspace={session.workspace} deliveredTo={deliveredTo} busy={busyAction !== null} onHandoff={exportSession} convertOpen={convertOpen} setConvertOpen={setConvertOpen} target={target} setTarget={setTarget} machines={machines} machineId={machineId} setMachineId={setMachineId} conversion={conversion} actionError={actionError} queueConversion={queueConversion} /> : null}
      <PackModal packOpen={packOpen} setPackOpen={setPackOpen} setConvertOpen={setConvertOpen} packBudget={packBudget} setPackBudget={setPackBudget} packFreshness={packFreshness} setPackFreshness={setPackFreshness} packLoading={packLoading} openPack={openPack} pack={pack} actionError={actionError} />
      <CollectionModal collectionOpen={collectionOpen} setCollectionOpen={setCollectionOpen} collections={collections} busyAction={busyAction} addToCollection={addToCollection} actionError={actionError} />
      <SaveToMemoryModal
        open={memoryDraft !== null}
        sessionId={session.id}
        initialText={memoryDraft?.text}
        onClose={() => setMemoryDraft(null)}
        onSaved={(facts) => { setMemoryDraft(null); reloadNotes(); setNotice(facts.length === 1 ? 'Saved to memory.' : `Saved ${facts.length} facts to memory.`); }}
      />
      {memoryDraft === null ? <SelectionToMemory container=".session-body" onSave={(text) => setMemoryDraft({ text })} /> : null}
      <DeleteSessionModal deleteOpen={deleteOpen} setDeleteOpen={setDeleteOpen} deleting={deleting} setDeleting={setDeleting} setActionError={setActionError} session={session} onDeleted={onDeleted} />
    </div>
  );
}
