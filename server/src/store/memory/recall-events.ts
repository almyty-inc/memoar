import { uuidV7 } from "../../ids.js";
import { newestFirst, type RecallEventInput, type RecallEventQuery, type RecallEventRecord, type RecallEventStore, type RecallVerdict } from "../../recall/events.js";
import type { TenantContext } from "../context.js";

/** Recall events in memory, per tenant, for the archive without Postgres. */
export class MemoryRecallEventStore implements RecallEventStore {
  private readonly events = new Map<string, RecallEventRecord[]>();

  private of(context: TenantContext): RecallEventRecord[] {
    let list = this.events.get(context.tenantId);
    if (!list) this.events.set(context.tenantId, list = []);
    return list;
  }

  createEvent(context: TenantContext, input: RecallEventInput): Promise<RecallEventRecord> {
    const event: RecallEventRecord = { ...structuredClone(input), id: uuidV7(), feedback: null, feedbackCandidateId: null, createdAt: new Date().toISOString() };
    this.of(context).push(event);
    return Promise.resolve(structuredClone(event));
  }

  listEvents(context: TenantContext, query: RecallEventQuery): Promise<RecallEventRecord[]> {
    const after = query.after;
    return Promise.resolve(this.of(context)
      .filter((event) => (query.workspace === undefined || event.workspace === query.workspace)
        && (query.fired === undefined || event.fired === query.fired)
        && (!after || event.createdAt < after.createdAt || (event.createdAt === after.createdAt && event.id < after.id)))
      .sort(newestFirst)
      .slice(0, query.limit)
      .map((event) => structuredClone(event)));
  }

  setFeedback(context: TenantContext, eventId: string, verdict: RecallVerdict, candidateId: string | null): Promise<boolean> {
    const event = this.of(context).find((entry) => entry.id === eventId);
    if (!event) return Promise.resolve(false);
    event.feedback = verdict;
    event.feedbackCandidateId = candidateId;
    return Promise.resolve(true);
  }
}
