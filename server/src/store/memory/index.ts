import type { Annotation, AnnotationKind, MemoryDocument, MemoryRevision, Visibility } from "../../../libs/canonical/src/generated.js";
import type { ArchivedSession, SessionFacetCounts, SessionFilter, SessionHeader, SessionHeaderPage, SessionPage, SessionTurnPage, TenantContext } from "../context.js";
import type { AnnotationStore, ArchiveStore, AttachmentBlock, MemoryCapture, NoteMatch, SessionParse } from "../interfaces.js";
import type {
  CollectionRecord, DistillationSettings, JobRecord, MachineCommandRecord, MachineRecord,
  RawArtifactRecord, RedactionReviewRecord, ShareGrantRecord, ShareTokenLookup,
  TeamInvitation, TeamMember, TeamMemberSummary, TeamRecord, TeamShareOptinRecord, TenantSettingsRecord, TransferRecord,
} from "../records.js";
import { MemoryAnnotationStore, MemoryCollectionStore } from "./curation.js";
import { MemoryMemoryDocumentStore } from "./memory-documents.js";
import { MemoryArtifactStore, MemoryJobStore, MemoryMachineStore, MemorySettingsStore } from "./operations.js";
import type { LineageRow } from "../lineage.js";
import { MemorySessionStore } from "./sessions.js";
import { MemoryAttachmentStore } from "./attachments.js";
import { MemoryCommitLinks } from "./commit-links.js";
import { MemoryProjectStore } from "./projects.js";
import type { ProjectOverrideRecord, ProjectPathRecord } from "../projects.js";
import type { SessionStats } from "../session-stats.js";
import { MemorySharingStore, MemoryTeamStore } from "./sharing.js";
import { MemoryTeamOptinStore } from "./team-optins.js";
import { MemoryTables } from "./tables.js";

/**
 * In-memory ArchiveStore used by unit tests and the no-database dev mode.
 * Behavior lives in the per-domain memory stores; this facade only delegates
 * and exposes the shared tables that tests seed directly.
 */
export class DevArchiveStore implements ArchiveStore {
  private readonly tables = new MemoryTables();
  readonly commitLinks = new MemoryCommitLinks(this.tables);
  readonly privateFiles = this.tables.privateFiles;
  private readonly sessionStore = new MemorySessionStore(this.tables);
  private readonly annotationStore = new MemoryAnnotationStore(this.tables, this.sessionStore);
  private readonly collectionStore = new MemoryCollectionStore(this.tables);
  private readonly sharingStore = new MemorySharingStore(this.tables);
  private readonly teamStore = new MemoryTeamStore(this.tables);
  private readonly teamOptinStore = new MemoryTeamOptinStore(this.tables);
  private readonly artifactStore = new MemoryArtifactStore(this.tables);
  private readonly attachmentStore = new MemoryAttachmentStore(this.tables, this.sessionStore);
  private readonly memoryStore = new MemoryMemoryDocumentStore(this.tables);
  private readonly jobStore = new MemoryJobStore(this.tables);
  private readonly settingsStore = new MemorySettingsStore(this.tables);
  private readonly machineStore = new MemoryMachineStore(this.tables);
  private readonly projectStore = new MemoryProjectStore(this.tables);

  /** Test seam: team membership lookups resolve accounts through this map. */
  get accountsByEmail(): Map<string, TeamMember> { return this.tables.accountsByEmail; }

  getSessionEmbedding(context: TenantContext, sessionId: string): readonly number[] | null { return this.sessionStore.getSessionEmbedding(context, sessionId); }

  saveSession(context: TenantContext, session: ArchivedSession): Promise<void> { return this.sessionStore.saveSession(context, session); }
  resolveSessionIdentity(context: TenantContext, identity: { sourceTool: string; sourceVersion: string; nativeSessionId: string }, proposedSessionIds: string | readonly string[]): Promise<string> { return this.sessionStore.resolveSessionIdentity(context, identity, proposedSessionIds); }
  saveSessionEmbedding(context: TenantContext, sessionId: string, vector: readonly number[]): Promise<void> { return this.sessionStore.saveSessionEmbedding(context, sessionId, vector); }
  updateSessionVisibility(context: TenantContext, sessionId: string, visibility: Visibility): Promise<boolean> { return this.sessionStore.updateSessionVisibility(context, sessionId, visibility); }
  listSessions(context: TenantContext, filter: SessionFilter): Promise<SessionPage> { return this.sessionStore.listSessions(context, filter); }
  listSessionHeaders(context: TenantContext, filter: SessionFilter): Promise<SessionHeaderPage> { return this.sessionStore.listSessionHeaders(context, filter); }
  sessionFacets(context: TenantContext): Promise<SessionFacetCounts> { return this.sessionStore.sessionFacets(context); }
  getSession(context: TenantContext, sessionId: string): Promise<ArchivedSession | null> { return this.sessionStore.getSession(context, sessionId); }
  getSessionPage(context: TenantContext, sessionId: string, offset: number, limit: number): Promise<SessionTurnPage | null> { return this.sessionStore.getSessionPage(context, sessionId, offset, limit); }
  sessionStats(context: TenantContext, sessionId: string): Promise<SessionStats | null> { return this.sessionStore.sessionStats(context, sessionId); }
  sessionExists(context: TenantContext, sessionId: string): Promise<boolean> { return this.sessionStore.sessionExists(context, sessionId); }
  countSessionsByMachineSource(context: TenantContext): Promise<{ machineId: string; tool: string; sessions: number }[]> { return this.sessionStore.countSessionsByMachineSource(context); }
  sessionParserVersions(context: TenantContext): Promise<Map<string, SessionParse>> { return this.sessionStore.sessionParserVersions(context); }
  getSessions(context: TenantContext, sessionIds: readonly string[]): Promise<ArchivedSession[]> { return this.sessionStore.getSessions(context, sessionIds); }
  getSessionHeaders(context: TenantContext, sessionIds: readonly string[]): Promise<SessionHeader[]> { return this.sessionStore.getSessionHeaders(context, sessionIds); }
  sessionLineageRows(context: TenantContext): Promise<LineageRow[]> { return this.sessionStore.sessionLineageRows(context); }
  deleteSession(context: TenantContext, sessionId: string): Promise<boolean> { return this.sessionStore.deleteSession(context, sessionId); }

  listAnnotations(context: TenantContext, sessionId?: string): Promise<Annotation[]> { return this.annotationStore.listAnnotations(context, sessionId); }
  createAnnotation(context: TenantContext, input: Parameters<AnnotationStore["createAnnotation"]>[1]): Promise<Annotation> { return this.annotationStore.createAnnotation(context, input); }
  noteCounts(context: TenantContext, sessionIds: readonly string[]): Promise<Map<string, number>> { return this.annotationStore.noteCounts(context, sessionIds); }
  searchNotes(context: TenantContext, query: string, limit: number): Promise<NoteMatch[]> { return this.annotationStore.searchNotes(context, query, limit); }
  replaceAnnotations(context: TenantContext, sessionId: string, kind: AnnotationKind, values: Record<string, unknown>[], origin?: string): Promise<Annotation[]> { return this.annotationStore.replaceAnnotations(context, sessionId, kind, values, origin); }
  updateAnnotation(context: TenantContext, annotationId: string, value: Record<string, unknown>): Promise<Annotation | null> { return this.annotationStore.updateAnnotation(context, annotationId, value); }
  deleteAnnotation(context: TenantContext, annotationId: string): Promise<boolean> { return this.annotationStore.deleteAnnotation(context, annotationId); }

  listMemoryDocuments(context: TenantContext, filter?: { machineId?: string; scope?: string }): Promise<MemoryDocument[]> { return this.memoryStore.listMemoryDocuments(context, filter); }
  getMemoryDocument(context: TenantContext, documentId: string): Promise<MemoryDocument | null> { return this.memoryStore.getMemoryDocument(context, documentId); }
  listMemoryRevisions(context: TenantContext, documentId: string): Promise<MemoryRevision[]> { return this.memoryStore.listMemoryRevisions(context, documentId); }
  captureMemoryDocument(context: TenantContext, capture: MemoryCapture): Promise<{ document: MemoryDocument; revision: MemoryRevision | null }> { return this.memoryStore.captureMemoryDocument(context, capture); }
  reviewMemoryDocument(context: TenantContext, documentId: string, contentHash: string): Promise<MemoryDocument | null> { return this.memoryStore.reviewMemoryDocument(context, documentId, contentHash); }
  deleteMemoryDocument(context: TenantContext, documentId: string): Promise<boolean> { return this.memoryStore.deleteMemoryDocument(context, documentId); }

  listCollections(context: TenantContext): Promise<CollectionRecord[]> { return this.collectionStore.listCollections(context); }
  saveCollection(context: TenantContext, collection: CollectionRecord): Promise<void> { return this.collectionStore.saveCollection(context, collection); }
  deleteCollection(context: TenantContext, collectionId: string): Promise<boolean> { return this.collectionStore.deleteCollection(context, collectionId); }

  listProjectPaths(context: TenantContext): Promise<ProjectPathRecord[]> { return this.projectStore.listProjectPaths(context); }
  listProjectOverrides(context: TenantContext): Promise<ProjectOverrideRecord[]> { return this.projectStore.listProjectOverrides(context); }
  updateProjectOverride(context: TenantContext, key: string, change: (current: ProjectOverrideRecord | null) => ProjectOverrideRecord): Promise<ProjectOverrideRecord> { return this.projectStore.updateProjectOverride(context, key, change); }

  getReview(context: TenantContext, reviewId: string): Promise<RedactionReviewRecord | null> { return this.sharingStore.getReview(context, reviewId); }
  getCurrentReview(context: TenantContext, sessionId: string, contentDigest: string): Promise<RedactionReviewRecord | null> { return this.sharingStore.getCurrentReview(context, sessionId, contentDigest); }
  saveReview(context: TenantContext, review: RedactionReviewRecord): Promise<void> { return this.sharingStore.saveReview(context, review); }
  listShareGrants(context: TenantContext): Promise<ShareGrantRecord[]> { return this.sharingStore.listShareGrants(context); }
  saveShareGrant(context: TenantContext, grant: ShareGrantRecord): Promise<void> { return this.sharingStore.saveShareGrant(context, grant); }
  getShareGrantByTokenHash(tokenHash: string): Promise<ShareTokenLookup | null> { return this.sharingStore.getShareGrantByTokenHash(tokenHash); }
  saveTransfer(context: TenantContext, transfer: TransferRecord): Promise<void> { return this.sharingStore.saveTransfer(context, transfer); }
  listTransfers(context: TenantContext): Promise<TransferRecord[]> { return this.sharingStore.listTransfers(context); }
  getTransfer(context: TenantContext, transferId: string): Promise<TransferRecord | null> { return this.sharingStore.getTransfer(context, transferId); }
  createTransferOffer(context: TenantContext, offer: { id: string; sessionId: string; recipientEmail: string }): Promise<void> { return this.sharingStore.createTransferOffer(context, offer); }
  acceptTransferOffer(context: TenantContext, transferId: string): Promise<ArchivedSession> { return this.sharingStore.acceptTransferOffer(context, transferId); }
  declineTransferOffer(context: TenantContext, transferId: string): Promise<void> { return this.sharingStore.declineTransferOffer(context, transferId); }

  createTeam(input: { name: string; orgId?: string }, creator: TeamMember): Promise<TeamRecord> { return this.teamStore.createTeam(input, creator); }
  listTeamsForUser(userId: string): Promise<TeamRecord[]> { return this.teamStore.listTeamsForUser(userId); }
  isTeamMember(teamId: string, userId: string): Promise<boolean> { return this.teamStore.isTeamMember(teamId, userId); }
  inviteTeamMember(teamId: string, member: TeamMember): Promise<void> { return this.teamStore.inviteTeamMember(teamId, member); }
  listTeamInvitations(userId: string): Promise<TeamInvitation[]> { return this.teamStore.listTeamInvitations(userId); }
  listTeamMembers(teamId: string): Promise<TeamMemberSummary[]> { return this.teamStore.listTeamMembers(teamId); }
  acceptTeamInvitation(teamId: string, userId: string): Promise<boolean> { return this.teamStore.acceptTeamInvitation(teamId, userId); }
  removeTeamMember(teamId: string, userId: string): Promise<boolean> { return this.teamStore.removeTeamMember(teamId, userId); }
  findAccountByEmail(email: string): Promise<TeamMember | null> { return this.teamStore.findAccountByEmail(email); }
  getAccountEmail(userId: string): Promise<string | null> { return this.teamStore.getAccountEmail(userId); }
  listTeamSessions(teamId: string): Promise<ArchivedSession[]> { return this.teamStore.listTeamSessions(teamId); }
  listTeamMemberTenants(teamId: string): Promise<string[]> { return this.teamStore.listTeamMemberTenants(teamId); }
  getTeamSession(teamId: string, sessionId: string): Promise<ArchivedSession | null> { return this.teamStore.getTeamSession(teamId, sessionId); }
  listTeamCollections(teamId: string): Promise<CollectionRecord[]> { return this.teamStore.listTeamCollections(teamId); }

  listTeamOptins(teamId: string, tenantId: string): Promise<TeamShareOptinRecord[]> { return this.teamOptinStore.listTeamOptins(teamId, tenantId); }
  listTenantOptins(tenantId: string): Promise<TeamShareOptinRecord[]> { return this.teamOptinStore.listTenantOptins(tenantId); }
  createTeamOptin(optin: TeamShareOptinRecord): Promise<boolean> { return this.teamOptinStore.createTeamOptin(optin); }
  deleteTeamOptin(teamId: string, tenantId: string, machineId: string | null): Promise<boolean> { return this.teamOptinStore.deleteTeamOptin(teamId, tenantId, machineId); }
  resolveIngestTeam(tenantId: string, machineId?: string): Promise<string | null> { return this.teamOptinStore.resolveIngestTeam(tenantId, machineId); }
  revokeTeamVisibility(context: TenantContext, teamId: string, machineId: string | null): Promise<number> { return this.teamOptinStore.revokeTeamVisibility(context, teamId, machineId); }

  saveRawArtifact(context: TenantContext, artifact: RawArtifactRecord): Promise<boolean> { return this.artifactStore.saveRawArtifact(context, artifact); }
  maskArtifactPaths(context: TenantContext, paths: ReadonlyMap<string, ReadonlySet<string>>): Promise<void> { return this.artifactStore.maskArtifactPaths(context, paths); }
  updateRawArtifact(context: TenantContext, artifact: RawArtifactRecord): Promise<void> { return this.artifactStore.updateRawArtifact(context, artifact); }
  getRawArtifact(context: TenantContext, sha256: string): Promise<RawArtifactRecord | null> { return this.artifactStore.getRawArtifact(context, sha256); }
  listArtifactHashes(context: TenantContext, hashes: readonly string[]): Promise<Set<string>> { return this.artifactStore.listArtifactHashes(context, hashes); }
  listRawArtifacts(context: TenantContext): Promise<RawArtifactRecord[]> { return this.artifactStore.listRawArtifacts(context); }
  hasNewerCapture(context: TenantContext, sessionId: string, artifact: RawArtifactRecord): Promise<boolean> { return this.artifactStore.hasNewerCapture(context, sessionId, artifact); }
  countUnparsedArtifactsBySource(context: TenantContext) { return this.artifactStore.countUnparsedArtifactsBySource(context); }
  findSessionBlock(context: TenantContext, sessionId: string, blockId: string): Promise<{ sessionId: string; tool: string; block: AttachmentBlock } | null> { return this.attachmentStore.findSessionBlock(context, sessionId, blockId); }
  findAttachmentFiles(context: TenantContext, source: string, fileIds: readonly string[]): Promise<Map<string, RawArtifactRecord>> { return this.attachmentStore.findAttachmentFiles(context, source, fileIds); }

  saveJob(context: TenantContext, job: JobRecord): Promise<void> { return this.jobStore.saveJob(context, job); }
  getJob(context: TenantContext, jobId: string): Promise<JobRecord | null> { return this.jobStore.getJob(context, jobId); }

  getTenantSettings(context: TenantContext): Promise<TenantSettingsRecord> { return this.settingsStore.getTenantSettings(context); }
  saveTenantSettings(context: TenantContext, settings: TenantSettingsRecord): Promise<void> { return this.settingsStore.saveTenantSettings(context, settings); }
  getDistillationSettings(context: TenantContext): Promise<DistillationSettings> { return this.settingsStore.getDistillationSettings(context); }
  saveDistillationSettings(context: TenantContext, settings: DistillationSettings): Promise<void> { return this.settingsStore.saveDistillationSettings(context, settings); }
  reserveDistillationBudget(context: TenantContext, costCents: number): Promise<{ reserved: boolean; remainingCents: number }> { return this.settingsStore.reserveDistillationBudget(context, costCents); }
  settleDistillationSpend(context: TenantContext, deltaCents: number): Promise<void> { return this.settingsStore.settleDistillationSpend(context, deltaCents); }
  listTenantIds(): Promise<string[]> { return this.settingsStore.listTenantIds(); }
  applyRetention(context: TenantContext, cutoffIso: string, exemptCollected: boolean): Promise<{ deletedSessions: number; deletedArtifacts: number }> { return this.settingsStore.applyRetention(context, cutoffIso, exemptCollected); }

  listMachines(context: TenantContext): Promise<MachineRecord[]> { return this.machineStore.listMachines(context); }
  getMachine(context: TenantContext, machineId: string): Promise<MachineRecord | null> { return this.machineStore.getMachine(context, machineId); }
  findMachineByInstallation(context: TenantContext, installationId: string): Promise<MachineRecord | null> { return this.machineStore.findMachineByInstallation(context, installationId); }
  saveMachine(context: TenantContext, machine: MachineRecord): Promise<void> { return this.machineStore.saveMachine(context, machine); }
  retireMachine(context: TenantContext, machineId: string): Promise<boolean> { return this.machineStore.retireMachine(context, machineId); }
  createMachineCommand(context: TenantContext, input: { machineId: string; kind: string; payload: Record<string, unknown> }): Promise<MachineCommandRecord> { return this.machineStore.createMachineCommand(context, input); }
  listUnackedMachineCommands(context: TenantContext, machineId: string): Promise<MachineCommandRecord[]> { return this.machineStore.listUnackedMachineCommands(context, machineId); }
  markMachineCommandsDelivered(context: TenantContext, commandIds: readonly string[]): Promise<void> { return this.machineStore.markMachineCommandsDelivered(context, commandIds); }
  ackMachineCommand(context: TenantContext, machineId: string, commandId: string, outcome: { status: "completed" | "failed"; error?: string }): Promise<boolean> { return this.machineStore.ackMachineCommand(context, machineId, commandId, outcome); }
}
