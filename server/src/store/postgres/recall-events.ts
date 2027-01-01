import { uuidV7 } from "../../ids.js";
import type { RecallEventInput, RecallEventQuery, RecallEventRecord, RecallEventStore, RecallVerdict } from "../../recall/events.js";
import type { TenantContext } from "../context.js";
import type { TenantRunner } from "./runner.js";

type EventRow = Omit<RecallEventRecord, "createdAt"> & { createdAt: Date };

const COLUMNS = `id, "machineId", agent, workspace, branch, "cueHash", fired, abstain, "firedTier", "triedTiers", "requestedScope",
  decider, items, "injectedTokens", "latencyMs", cache, feedback, "feedbackCandidateId", "createdAt"`;

function toRecord(row: EventRow): RecallEventRecord {
  return { ...row, createdAt: new Date(row.createdAt).toISOString() };
}

/** Recall events under the tenant's row-level policy. */
export class PostgresRecallEventStore implements RecallEventStore {
  constructor(private readonly runner: TenantRunner) {}

  createEvent(context: TenantContext, input: RecallEventInput): Promise<RecallEventRecord> {
    return this.runner.inTenant(context, async (manager) => {
      const rows: EventRow[] = await manager.query(`
        INSERT INTO recall_events (id, "tenantId", "machineId", agent, workspace, branch, "cueHash", fired, abstain, "firedTier",
          "triedTiers", "requestedScope", decider, items, "injectedTokens", "latencyMs", cache)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
        RETURNING ${COLUMNS}
      `, [
        uuidV7(), context.tenantId, input.machineId, input.agent, input.workspace, input.branch, input.cueHash, input.fired,
        input.abstain, input.firedTier, input.triedTiers, input.requestedScope, JSON.stringify(input.decider),
        JSON.stringify(input.items), input.injectedTokens, input.latencyMs, input.cache === null ? null : JSON.stringify(input.cache),
      ]);
      return toRecord(rows[0]!);
    });
  }

  listEvents(context: TenantContext, query: RecallEventQuery): Promise<RecallEventRecord[]> {
    return this.runner.inTenant(context, async (manager) => {
      const rows: EventRow[] = await manager.query(`
        SELECT ${COLUMNS} FROM recall_events
         WHERE "tenantId" = $1
           AND ($2::text IS NULL OR workspace = $2)
           AND ($3::boolean IS NULL OR fired = $3)
           AND ($4::timestamptz IS NULL OR ("createdAt", id) < ($4::timestamptz, $5::uuid))
         ORDER BY "createdAt" DESC, id DESC
         LIMIT $6
      `, [context.tenantId, query.workspace ?? null, query.fired ?? null, query.after?.createdAt ?? null, query.after?.id ?? null, query.limit]);
      return rows.map(toRecord);
    });
  }

  setFeedback(context: TenantContext, eventId: string, verdict: RecallVerdict, candidateId: string | null): Promise<boolean> {
    return this.runner.inTenant(context, async (manager) => {
      const result: [unknown[], number] = await manager.query(`
        UPDATE recall_events SET feedback = $3, "feedbackCandidateId" = $4 WHERE "tenantId" = $1 AND id = $2
      `, [context.tenantId, eventId, verdict, candidateId]);
      return result[1] > 0;
    });
  }
}
