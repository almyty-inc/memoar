import { Module } from "@nestjs/common";
import { DataSource } from "typeorm";
import { MemoryRecallEventStore } from "../store/memory/recall-events.js";
import { TenantMemoryRecallStores } from "../store/memory/recall-candidates.js";
import { PostgresRecallCandidateStore } from "../store/postgres/recall-candidates.js";
import { PostgresRecallEventStore } from "../store/postgres/recall-events.js";
import { TenantRunner } from "../store/postgres/runner.js";
import { RecallController } from "./recall.controller.js";
import { RECALL_STORES, RecallService, type RecallStores } from "./recall.service.js";

/** Postgres when the archive has it, memory otherwise, as the other stores do. */
export function recallStores(dataSource: DataSource | null): RecallStores {
  if (dataSource) {
    const runner = new TenantRunner(dataSource);
    const candidates = new PostgresRecallCandidateStore(runner);
    return { candidates: () => candidates, events: new PostgresRecallEventStore(runner) };
  }
  const memory = new TenantMemoryRecallStores();
  return { candidates: (context) => memory.for(context), events: new MemoryRecallEventStore() };
}

@Module({
  controllers: [RecallController],
  providers: [RecallService, { provide: RECALL_STORES, inject: [DataSource], useFactory: recallStores }],
})
export class RecallModule {}
