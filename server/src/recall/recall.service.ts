import { ForbiddenException, HttpStatus, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { SettingsStore } from "../store/interfaces.js";
import type { TenantContext } from "../store/context.js";
import { ARCHIVE_STORE } from "../tokens.js";
import type { RecallEventRecord, RecallEventStore } from "./events.js";
import type { CreateRecallEventDto, ListRecallCandidatesQueryDto, ListRecallEventsQueryDto, RecallFeedbackDto } from "./recall.dto.js";
import { repoKey, startTier, tiersToTry, type ScopeTier } from "./scope.js";
import { DEFAULT_RECALL_SETTINGS, effectiveRecall, type RecallSettingsRecord } from "./settings.js";
import type { CandidateWithText, RecallCandidateStore } from "./store.js";

/** Where the recall endpoints read and write, per tenant. */
export interface RecallStores {
  candidates(context: TenantContext): RecallCandidateStore;
  readonly events: RecallEventStore;
}

export const RECALL_STORES = Symbol("RECALL_STORES");

function problem(status: HttpStatus, code: string, title: string, detail: string): Record<string, unknown> {
  return { type: `https://memoar.dev/problems/${code.replaceAll("_", "-")}`, title, status, code, detail };
}

function disabled(): never {
  throw new ForbiddenException(problem(HttpStatus.FORBIDDEN, "recall_disabled", "Recall is off",
    "This account has recall turned off. Turn it on with PUT /settings { recall: { enabled: true } }."));
}

/** `writtenAt|id`, base64url: the position after the last item of a page. */
export function encodeCursor(at: string, id: string): string {
  return Buffer.from(`${at}|${id}`).toString("base64url");
}

export function decodeCursor(cursor: string | undefined): { at: string; id: string } | undefined {
  if (!cursor) return undefined;
  const [at, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  if (!at || !id || Number.isNaN(Date.parse(at))) return undefined;
  return { at, id };
}

export interface RecallCandidateItem {
  annotation: { id: string; sessionId: string; kind: "candidate"; value: Record<string, unknown>; createdAt: string; updatedAt: string };
  text: string;
  tier: ScopeTier;
}

/** A candidate row as the contract's annotation of kind candidate. */
export function candidateItem(row: CandidateWithText, tier: ScopeTier): RecallCandidateItem {
  const value = {
    span: { sessionId: row.sessionId, turnStart: row.turnStart, turnEnd: row.turnEnd, passageOrdinal: row.passageOrdinal, spanHash: row.spanHash },
    role: row.role, outcome: row.outcome, changingFacts: row.changingFacts, score: row.score, mechanism: row.mechanism,
    modelRevision: row.modelRevision, promptHash: row.promptHash, workspace: row.workspace, repoKey: row.repoKey, branch: row.branch,
    files: [...row.files], writtenAt: row.writtenAt, stale: row.stale, staleBy: row.staleBy,
  };
  return { annotation: { id: row.id, sessionId: row.sessionId, kind: "candidate", value, createdAt: row.createdAt, updatedAt: row.createdAt }, text: row.text, tier };
}

@Injectable()
export class RecallService {
  constructor(
    @Inject(ARCHIVE_STORE) private readonly settings: SettingsStore,
    @Inject(RECALL_STORES) private readonly stores: RecallStores,
  ) {}

  private async recallSettings(context: TenantContext): Promise<RecallSettingsRecord> {
    return (await this.settings.getTenantSettings(context)).recall ?? DEFAULT_RECALL_SETTINGS;
  }

  /** On for the account when the block or any override turns it on. */
  private async requireAnyEnabled(context: TenantContext): Promise<void> {
    const settings = await this.recallSettings(context);
    if (!settings.enabled && !settings.overrides.some((override) => override.enabled === true)) disabled();
  }

  async listCandidates(context: TenantContext, query: ListRecallCandidatesQueryDto): Promise<{ items: RecallCandidateItem[]; scope: ScopeTier; nextCursor: string | null }> {
    const effective = effectiveRecall(await this.recallSettings(context), context.machineId ?? null, query.workspace);
    if (!effective.enabled) disabled();
    const tiers = tiersToTry(effective.scope, startTier(query.workspace), query.scope);
    const granted = tiers.at(-1);
    if (!granted) {
      throw new ForbiddenException(problem(HttpStatus.FORBIDDEN, "recall_scope_not_allowed", "Scope not allowed",
        `Recall for this workspace starts at the ${startTier(query.workspace)} tier, beyond what this account's recall.scope allows.`));
    }
    const store = this.stores.candidates(context);
    const key = await store.latestKey(context);
    if (!key) return { items: [], scope: granted, nextCursor: null };
    const repo = granted === "workspace" ? null : await store.repoKeyFor(context, query.workspace) ?? repoKey({ path: query.workspace });
    const limit = Math.min(500, Number(query.limit ?? 200));
    const cursor = decodeCursor(query.cursor);
    const rows = await store.candidates(context, {
      ...key,
      scope: { tier: granted, workspace: query.workspace, repoKey: repo },
      before: "9999-12-31T00:00:00.000Z",
      after: "1970-01-01T00:00:00.000Z",
      limit,
      includeStale: query.includeStale === "true",
      ...(cursor ? { cursor: { writtenAt: cursor.at, id: cursor.id } } : {}),
    });
    const tierOf = (row: CandidateWithText): ScopeTier => {
      if (tiers[0] === "workspace" && row.workspace === query.workspace) return "workspace";
      if (tiers.includes("related") && repo !== null && row.repoKey === repo) return "related";
      return "archive";
    };
    const last = rows.at(-1);
    return {
      items: rows.map((row) => candidateItem(row, tierOf(row))),
      scope: granted,
      nextCursor: rows.length === limit && last ? encodeCursor(last.writtenAt, last.id) : null,
    };
  }

  async createEvent(context: TenantContext, body: CreateRecallEventDto): Promise<RecallEventRecord> {
    if (context.machineId && context.machineId !== body.machineId) {
      throw new ForbiddenException(problem(HttpStatus.FORBIDDEN, "machine_mismatch", "Wrong machine", "A machine may post recall events only for itself."));
    }
    if (!effectiveRecall(await this.recallSettings(context), body.machineId, body.workspace).enabled) disabled();
    return this.stores.events.createEvent(context, {
      machineId: body.machineId, agent: body.agent, workspace: body.workspace, branch: body.branch ?? null, cueHash: body.cueHash,
      fired: body.fired, abstain: body.abstain ?? null, firedTier: body.firedTier ?? null, triedTiers: body.triedTiers,
      requestedScope: body.requestedScope ?? null, decider: { ...body.decider }, items: body.items.map((item) => ({ ...item })),
      injectedTokens: body.injectedTokens, latencyMs: body.latencyMs, cache: body.cache ? { ...body.cache } : null,
    });
  }

  async listEvents(context: TenantContext, query: ListRecallEventsQueryDto): Promise<{ items: RecallEventRecord[]; nextCursor: string | null }> {
    await this.requireAnyEnabled(context);
    const limit = Math.min(200, Number(query.limit ?? 50));
    const cursor = decodeCursor(query.cursor);
    const items = await this.stores.events.listEvents(context, {
      workspace: query.workspace, fired: query.fired === undefined ? undefined : query.fired === "true", limit,
      ...(cursor ? { after: { createdAt: cursor.at, id: cursor.id } } : {}),
    });
    const last = items.at(-1);
    return { items, nextCursor: items.length === limit && last ? encodeCursor(last.createdAt, last.id) : null };
  }

  async feedback(context: TenantContext, eventId: string, body: RecallFeedbackDto): Promise<void> {
    await this.requireAnyEnabled(context);
    if (!await this.stores.events.setFeedback(context, eventId, body.verdict, body.candidateId ?? null)) {
      throw new NotFoundException(problem(HttpStatus.NOT_FOUND, "recall_event_not_found", "No such recall event", "This account has no recall event with that id."));
    }
  }
}
