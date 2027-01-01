import type { Annotation, AnnotationAuthor, AnnotationKind, MemoryDocument, MemoryRevision, ProvenanceEntry, Visibility } from "../../libs/canonical/src/generated.js";
import type { ArchivedSession, SessionFacetCounts, SessionFilter, SessionHeader, SessionHeaderPage, SessionPage, SessionTurnPage, TenantContext } from "./context.js";
import type { LineageRow } from "./lineage.js";
import type {
  CollectionRecord,
  DistillationSettings,
  JobRecord,
  MachineCommandRecord,
  MachineRecord,
  RawArtifactRecord,
  RedactionReviewRecord,
  ShareGrantRecord,
  ShareTokenLookup,
  TeamInvitation,
  TeamMember,
  TeamMemberSummary,
  TeamRecord,
  TeamShareOptinRecord,
  TenantSettingsRecord,
  TransferRecord,
} from "./records.js";
import type { ProjectStore } from "./projects.js";
import type { SessionStats } from "./session-stats.js";

/** Which parser wrote a session, and on which machine it was captured. */
export interface SessionParse {
  parserVersion: string | null;
  machineId: string | null;
  title: string | null;
  tool: string | null;
}

/** What the passage index needs of an embedding provider. */
export interface PassageEmbedder {
  readonly dimensions: number;
  embed(text: string): Promise<readonly number[]>;
}

/**
 * The passage index, where a store keeps one. Saving a session writes its
 * passages; these embed them and let the backfill find and rebuild the
 * sessions saved before the index existed.
 */
export interface PassageIndexStore {
  /** Embeds the session's passages that have no vector from this provider. Returns how many. */
  embedPassages(context: TenantContext, sessionId: string, embedder: PassageEmbedder): Promise<number>;
  /** Sessions whose passages are missing, outdated, or lack this provider's vectors, newest first. */
  passageBacklog(context: TenantContext, limit: number, embedder: PassageEmbedder | null): Promise<string[]>;
  /** Builds a stored session's passages again from its stored turns. */
  reindexPassages(context: TenantContext, sessionId: string): Promise<void>;
}

export function hasPassageIndex<T extends object>(store: T): store is T & PassageIndexStore {
  return typeof (store as Partial<PassageIndexStore>).embedPassages === "function"
    && typeof (store as Partial<PassageIndexStore>).reindexPassages === "function";
}

export interface SessionStore {
  saveSession(context: TenantContext, session: ArchivedSession): Promise<void>;
  /**
   * The session an identity maps to. A new identity takes the first proposal
   * no other identity holds, so two conversations are never given one session.
   */
  resolveSessionIdentity(
    context: TenantContext,
    identity: { sourceTool: string; sourceVersion: string; nativeSessionId: string },
    proposedSessionIds: string | readonly string[],
  ): Promise<string>;
  saveSessionEmbedding(context: TenantContext, sessionId: string, vector: readonly number[]): Promise<void>;
  updateSessionVisibility(context: TenantContext, sessionId: string, visibility: Visibility): Promise<boolean>;
  listSessions(context: TenantContext, filter: SessionFilter): Promise<SessionPage>;
  /** A page of list rows: the same filter and order, without loading turns. */
  listSessionHeaders(context: TenantContext, filter: SessionFilter): Promise<SessionHeaderPage>;
  /** Every agent and project the tenant has sessions from, counted, without loading sessions. */
  sessionFacets(context: TenantContext): Promise<SessionFacetCounts>;
  getSession(context: TenantContext, sessionId: string): Promise<ArchivedSession | null>;
  /**
   * `limit` turns from `offset`, with the session's header.
   *
   * The detail view reads a session 200 turns at a time. Each page used to
   * load every turn and block of the session and throw all but 200 away, so a
   * 30,000-turn session took longer than the client's timeout to open.
   */
  getSessionPage(context: TenantContext, sessionId: string, offset: number, limit: number): Promise<SessionTurnPage | null>;
  /** Figures about the whole session, from small per-turn digests rather than its text. Null when absent. */
  sessionStats(context: TenantContext, sessionId: string): Promise<SessionStats | null>;
  /**
   * Whether a session exists, without reading it.
   *
   * Accepting a conversion only has to know the session is there. Loading it to
   * find out meant hydrating every turn and block of a long session — for a
   * 2000-turn session, on every request, to answer a yes-or-no question.
   */
  sessionExists(context: TenantContext, sessionId: string): Promise<boolean>;
  /**
   * How many sessions each machine has captured, per source.
   *
   * The machines view is about what each source has produced, and it reported
   * nothing at all: the count was never computed, so every source on every
   * machine read "0 sessions" however much had been archived from it.
   */
  countSessionsByMachineSource(context: TenantContext): Promise<{ machineId: string; tool: string; sessions: number }[]>;
  /**
   * The parser that wrote each session, from its native provenance entry, and
   * the machine that captured it, without reading turns. `reprocess
   * --stale-parser` compares the versions with the ones the deployed parsers
   * stamp, and keeps a run to the machine it acts for.
   */
  sessionParserVersions(context: TenantContext): Promise<Map<string, SessionParse>>;
  /**
   * Hydrates many sessions in one round trip set. Search results are hydrated
   * in bulk; doing it one session at a time is an N+1 inside every query.
   */
  getSessions(context: TenantContext, sessionIds: readonly string[]): Promise<ArchivedSession[]>;
  /** List rows for these sessions, in the order given, without loading turns. */
  getSessionHeaders(context: TenantContext, sessionIds: readonly string[]): Promise<SessionHeader[]>;
  /** What `SessionLineage` needs of every session in the account: ids, dates and the lineage ext. */
  sessionLineageRows(context: TenantContext): Promise<LineageRow[]>;
  deleteSession(context: TenantContext, sessionId: string): Promise<boolean>;
}

/** A note or summary whose text matched a search, with the text it matched in and the turns it cites. */
export interface NoteMatch {
  annotationId: string;
  sessionId: string;
  kind: "note" | "summary";
  text: string;
  /** The inclusive turn span the note was written from. Absent only on a note stored without one. */
  turnStart?: number;
  turnEnd?: number;
}

export interface AnnotationStore {
  listAnnotations(context: TenantContext, sessionId?: string): Promise<Annotation[]>;
  /** The author is stamped by the caller from the request's credential. Absent, it stays unknown. */
  createAnnotation(
    context: TenantContext,
    input: { sessionId: string; turnId?: string; blockId?: string; kind: AnnotationKind; value: Record<string, unknown>; author?: AnnotationAuthor },
  ): Promise<Annotation>;
  /**
   * Notes and summaries per session, for a page of list rows, in one grouped
   * query. Sessions without any are absent from the map.
   */
  noteCounts(context: TenantContext, sessionIds: readonly string[]): Promise<Map<string, number>>;
  /** Notes and summaries whose text matches the query, newest first. */
  searchNotes(context: TenantContext, query: string, limit: number): Promise<NoteMatch[]>;
  /**
   * Replaces every annotation of one kind on a session.
   *
   * Ingest writes one annotation per secret it finds, and writing them one at a
   * time cost a round trip each: the price of storing a transcript scaled with
   * how leaky it was rather than with how large it was, and a file that
   * mentioned a credential on every line was the worst case for the database
   * rather than merely for the reader.
   *
   * @param origin when given, only rows this producer wrote are replaced, and
   * every written row is stamped with it. The scanner re-runs on every capture
   * of a growing transcript, and replacing the whole kind deleted the masks the
   * user had placed by hand — silently undoing their redaction review each time
   * the agent uploaded another few lines of the same conversation.
   */
  replaceAnnotations(
    context: TenantContext,
    sessionId: string,
    kind: AnnotationKind,
    values: Record<string, unknown>[],
    origin?: string,
  ): Promise<Annotation[]>;
  updateAnnotation(context: TenantContext, annotationId: string, value: Record<string, unknown>): Promise<Annotation | null>;
  deleteAnnotation(context: TenantContext, annotationId: string): Promise<boolean>;
}

/** One reading of one memory file on one machine. */
export interface MemoryCapture {
  scope: MemoryDocument["scope"];
  machineId: string;
  workspacePath?: string;
  path: string;
  title: string;
  /** The supported tools that read this path — a fact about the file, not its owner. */
  readers: string[];
  contentHash: string;
  text: string;
  capturedAt: string;
  /** The file's own modification time, when the agent sent it. */
  modifiedAt?: string;
  visibility: Visibility;
  provenance?: ProvenanceEntry[];
  /** What the secret scanner made of `text`, decided before the store is called. */
  redactionStatus: Exclude<MemoryDocument["redactionStatus"], "reviewed">;
  redactionFindings: string[];
}

/**
 * The instruction files an agent reads before it does anything.
 *
 * They are not transcripts, but they are the standing context every transcript
 * was produced under: an archived session cannot be read for what it was
 * without knowing what the agent had been told. A document is identified by
 * where it lives, and its history is kept, because how a project's instructions
 * changed is the part worth having.
 */
export interface MemoryStore {
  listMemoryDocuments(context: TenantContext, filter?: { machineId?: string; scope?: string }): Promise<MemoryDocument[]>;
  getMemoryDocument(context: TenantContext, documentId: string): Promise<MemoryDocument | null>;
  listMemoryRevisions(context: TenantContext, documentId: string): Promise<MemoryRevision[]>;
  captureMemoryDocument(context: TenantContext, capture: MemoryCapture): Promise<{ document: MemoryDocument; revision: MemoryRevision | null }>;

  /**
   * Records that a person looked at this document's findings and let it stand.
   *
   * The review names the content it was performed against. A reviewer reading
   * one version while the agent captures the next would otherwise clear a
   * document nobody has seen — the same reason a session's review carries a
   * content digest. Returns null when the document is gone or has moved on,
   * which the caller reports as a conflict rather than a success.
   */
  reviewMemoryDocument(context: TenantContext, documentId: string, contentHash: string): Promise<MemoryDocument | null>;
  deleteMemoryDocument(context: TenantContext, documentId: string): Promise<boolean>;
}

export interface CollectionStore {
  listCollections(context: TenantContext): Promise<CollectionRecord[]>;
  saveCollection(context: TenantContext, collection: CollectionRecord): Promise<void>;
  /** Removes the collection and its memberships. The sessions stay. False when there was none. */
  deleteCollection(context: TenantContext, collectionId: string): Promise<boolean>;
}

export interface SharingStore {
  getReview(context: TenantContext, reviewId: string): Promise<RedactionReviewRecord | null>;
  /**
   * A completed review of this session whose digest still describes the session
   * as it is now, if there is one.
   *
   * The mint-time gate is not the whole gate. A share token names a session,
   * not a snapshot, and a session grows: the agent appends to the transcript it
   * has already uploaded and the archive updates the same row. So every read
   * that leaves the tenant asks this again, against the content it is about to
   * serve, rather than trusting the review that authorized the link last week.
   */
  getCurrentReview(context: TenantContext, sessionId: string, contentDigest: string): Promise<RedactionReviewRecord | null>;
  saveReview(context: TenantContext, review: RedactionReviewRecord): Promise<void>;
  listShareGrants(context: TenantContext): Promise<ShareGrantRecord[]>;
  saveShareGrant(context: TenantContext, grant: ShareGrantRecord): Promise<void>;
  getShareGrantByTokenHash(tokenHash: string): Promise<ShareTokenLookup | null>;
  saveTransfer(context: TenantContext, transfer: TransferRecord): Promise<void>;
  listTransfers(context: TenantContext): Promise<TransferRecord[]>;
  getTransfer(context: TenantContext, transferId: string): Promise<TransferRecord | null>;
  createTransferOffer(context: TenantContext, offer: { id: string; sessionId: string; recipientEmail: string }): Promise<void>;
  acceptTransferOffer(context: TenantContext, transferId: string): Promise<ArchivedSession>;

  /** Refuses a pending transfer without copying the session. */
  declineTransferOffer(context: TenantContext, transferId: string): Promise<void>;
}

export interface TeamStore {
  createTeam(input: { name: string; orgId?: string }, creator: TeamMember): Promise<TeamRecord>;
  listTeamsForUser(userId: string): Promise<TeamRecord[]>;
  /** Accepted membership only: an invitation grants no reads until it is taken up. */
  isTeamMember(teamId: string, userId: string): Promise<boolean>;
  /** Records an invitation. It becomes a membership only when the invitee accepts. */
  inviteTeamMember(teamId: string, member: TeamMember): Promise<void>;
  listTeamInvitations(userId: string): Promise<TeamInvitation[]>;
  /**
   * Everybody on one team's roster, invited and accepted alike, in one list.
   *
   * Both halves, because they are the same question asked from two sides: who
   * is here, and who has been asked. Splitting them would need two routes to
   * answer one screen, and would leave an invitation the caller sent with
   * nowhere to appear — `memberCount` does not move until it is accepted.
   */
  listTeamMembers(teamId: string): Promise<TeamMemberSummary[]>;
  /** @returns false when there is no pending invitation for this person. */
  acceptTeamInvitation(teamId: string, userId: string): Promise<boolean>;
  removeTeamMember(teamId: string, userId: string): Promise<boolean>;
  listTeamSessions(teamId: string): Promise<ArchivedSession[]>;
  listTeamCollections(teamId: string): Promise<CollectionRecord[]>;
  /**
   * The distinct tenants a team request may iterate over: accepted members
   * only. This is the whole of the membership half of the isolation argument —
   * row-level security bounds each query to one tenant, and this bounds which
   * tenants a request may bind into the setting the policy reads.
   */
  listTeamMemberTenants(teamId: string): Promise<string[]>;
  /**
   * One teammate's session, found across member tenants and returned only if
   * its visibility actually names this team. Never a way into a private one.
   */
  getTeamSession(teamId: string, sessionId: string): Promise<ArchivedSession | null>;
}

/**
 * Who has agreed to share into a team, and from which machines.
 *
 * Separate from TeamStore because this is consent, not membership: being in a
 * team and sharing your capture with it are two different decisions, and the
 * second one is never implied by the first.
 */
export interface TeamOptinStore {
  /** The caller's own enrolments for one team. Nobody reads anybody else's. */
  listTeamOptins(teamId: string, tenantId: string): Promise<TeamShareOptinRecord[]>;
  /** Every enrolment this tenant holds, across all teams. At most one team's worth. */
  listTenantOptins(tenantId: string): Promise<TeamShareOptinRecord[]>;
  /** @returns false when an identical enrolment already exists. */
  createTeamOptin(optin: TeamShareOptinRecord): Promise<boolean>;
  deleteTeamOptin(teamId: string, tenantId: string, machineId: string | null): Promise<boolean>;
  /**
   * The team a session captured right now on this machine is widened to, or
   * null. Resolved at ingest and written into `sessions.visibility`, so no read
   * path has to consult this table or change shape.
   */
  resolveIngestTeam(tenantId: string, machineId?: string): Promise<string | null>;
  /**
   * Puts the caller's already-stamped sessions back to private. An ordinary
   * single-tenant write under the caller's own policy — revocation reaches only
   * the sharer's own archive, never a copy somebody already imported.
   */
  revokeTeamVisibility(context: TenantContext, teamId: string, machineId: string | null): Promise<number>;
}

export interface DirectoryStore {
  findAccountByEmail(email: string): Promise<TeamMember | null>;
  getAccountEmail(userId: string): Promise<string | null>;
}

export interface ArtifactStore {
  saveRawArtifact(context: TenantContext, artifact: RawArtifactRecord): Promise<boolean>;
  maskArtifactPaths(context: TenantContext, paths: ReadonlyMap<string, ReadonlySet<string>>): Promise<void>;
  updateRawArtifact(context: TenantContext, artifact: RawArtifactRecord): Promise<void>;
  getRawArtifact(context: TenantContext, sha256: string): Promise<RawArtifactRecord | null>;
  listArtifactHashes(context: TenantContext, hashes: readonly string[]): Promise<Set<string>>;
  /** Artifacts kept but never turned into a session, grouped by the tool they came from. */
  countUnparsedArtifactsBySource(context: TenantContext): Promise<{ source: string; artifacts: number; diagnostic: string | null }[]>;
  listRawArtifacts(context: TenantContext): Promise<RawArtifactRecord[]>;
  /** Whether this session already holds a later parsed capture of the same file. See `IngestPipeline`. */
  hasNewerCapture(context: TenantContext, sessionId: string, artifact: RawArtifactRecord): Promise<boolean>;
}

/** The parts of a content block an attachment download needs. */
export interface AttachmentBlock {
  kind: string;
  artifactRef: string | null;
  name: string | null;
  mimeType: string | null;
}

/** From a session's attachment block to the file a `<service>-file` upload kept. */
export interface AttachmentStore {
  /**
   * One block of a session, and the tool that captured the session.
   *
   * Resolves a session link the way `getSessionPage` does, so a block is found
   * under every id the session can be read by. Null when either is absent.
   */
  findSessionBlock(context: TenantContext, sessionId: string, blockId: string): Promise<{ sessionId: string; tool: string; block: AttachmentBlock } | null>;
  /**
   * The newest `stored_attachment` artifact for each file id, among this
   * tenant's uploads under `source` (with or without an `@version`) whose
   * source path ends in `/files/<file id>`. One query for every id asked about.
   */
  findAttachmentFiles(context: TenantContext, source: string, fileIds: readonly string[]): Promise<Map<string, RawArtifactRecord>>;
}

export interface JobStore {
  saveJob(context: TenantContext, job: JobRecord): Promise<void>;
  getJob(context: TenantContext, jobId: string): Promise<JobRecord | null>;
}

export interface SettingsStore {
  getTenantSettings(context: TenantContext): Promise<TenantSettingsRecord>;
  saveTenantSettings(context: TenantContext, settings: TenantSettingsRecord): Promise<void>;
  getDistillationSettings(context: TenantContext): Promise<DistillationSettings>;
  saveDistillationSettings(context: TenantContext, settings: DistillationSettings): Promise<void>;
  reserveDistillationBudget(context: TenantContext, costCents: number): Promise<{ reserved: boolean; remainingCents: number }>;
  settleDistillationSpend(context: TenantContext, deltaCents: number): Promise<void>;
}

export interface RetentionStore {
  listTenantIds(): Promise<string[]>;
  applyRetention(context: TenantContext, cutoffIso: string, exemptCollected: boolean): Promise<{ deletedSessions: number; deletedArtifacts: number }>;
}

export interface MachineStore {
  listMachines(context: TenantContext): Promise<MachineRecord[]>;
  getMachine(context: TenantContext, machineId: string): Promise<MachineRecord | null>;
  /**
   * The machine this agent installation already enrolled, if it has one.
   *
   * Scoped to the tenant like every other lookup: one account's installation id
   * must never resolve to another account's machine, or registering would hand
   * the caller a machine it does not own.
   */
  findMachineByInstallation(context: TenantContext, installationId: string): Promise<MachineRecord | null>;
  saveMachine(context: TenantContext, machine: MachineRecord): Promise<void>;
  /**
   * Deregisters a machine, keeping the row the archive still names. Every other
   * read here then treats it as absent. False when there was no live machine.
   */
  retireMachine(context: TenantContext, machineId: string): Promise<boolean>;
  createMachineCommand(context: TenantContext, input: { machineId: string; kind: string; payload: Record<string, unknown> }): Promise<MachineCommandRecord>;
  listUnackedMachineCommands(context: TenantContext, machineId: string): Promise<MachineCommandRecord[]>;
  markMachineCommandsDelivered(context: TenantContext, commandIds: readonly string[]): Promise<void>;
  ackMachineCommand(context: TenantContext, machineId: string, commandId: string, outcome: { status: "completed" | "failed"; error?: string }): Promise<boolean>;
}

/**
 * The full persistence surface. Services should depend on the narrowest
 * domain interface(s) they actually use; only wiring code (module providers,
 * store implementations) should reference the composed interface.
 */
export interface ArchiveStore extends
  SessionStore,
  AnnotationStore,
  CollectionStore,
  SharingStore,
  TeamStore,
  TeamOptinStore,
  DirectoryStore,
  ArtifactStore,
  AttachmentStore,
  JobStore,
  SettingsStore,
  RetentionStore,
  MachineStore,
  MemoryStore,
  ProjectStore {
  readonly privateFiles: import("./private-files.js").PrivateFiles;
  readonly commitLinks: import("./commit-links.js").CommitLinks;
}
