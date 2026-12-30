import type { EntityManager, EntitySchema, ObjectLiteral } from "typeorm";
import { ContentBlockEntity, TurnEntity, type ContentBlockRow, type TurnRow } from "../../entities.js";
import type { ArchivedSession } from "../context.js";
import { headerOf } from "../session-header.js";

/**
 * Bind parameters per insert statement.
 *
 * Postgres refuses more than 65535, and TypeORM spreads the parameter list
 * when it builds the statement, so a statement near that ceiling is also one
 * spread away from `Maximum call stack size exceeded`. Twenty thousand keeps
 * well clear of both while still writing about 1,400 blocks or 2,000 turns per
 * round trip.
 */
const PARAMETERS_PER_INSERT = 20_000;

/**
 * Characters of text and JSON per insert statement.
 *
 * Counting rows alone let 1,400 blocks of tool output into one statement, and
 * a transcript whose outputs run to megabytes each put gigabytes into it: the
 * statement text, the bound values and the driver's copy of both were alive at
 * once. Sixteen million keeps one statement to tens of megabytes whatever the
 * blocks hold. A single larger block still goes, alone.
 */
export const CHARACTERS_PER_INSERT = 16 * 1024 * 1024;

const TURN_COLUMNS = 10;
const BLOCK_COLUMNS = 14;

function turnRow(tenantId: string, sessionId: string, turn: ArchivedSession["turns"][number]): TurnRow {
  return {
    id: turn.id,
    tenantId,
    sessionId,
    ordinal: turn.ordinal,
    parentId: turn.parentId,
    role: turn.role,
    capturedAt: new Date(turn.createdAt),
    model: turn.model ?? null,
    tokens: turn.tokens ?? null,
    ext: turn.ext ?? null,
  };
}

/** The turn rows of a session whose ids have already been scoped. */
export function* turnRows(tenantId: string, session: ArchivedSession): Generator<TurnRow> {
  for (const turn of session.turns) yield turnRow(tenantId, session.id, turn);
}

/** The block rows of the same session, numbered within their turn. */
export function* blockRows(tenantId: string, session: ArchivedSession): Generator<ContentBlockRow> {
  for (const turn of session.turns) {
    for (const [ordinal, block] of turn.blocks.entries()) {
      yield {
        id: block.id,
        tenantId,
        sessionId: session.id,
        turnId: turn.id,
        ordinal,
        kind: block.kind,
        text: block.text ?? null,
        name: block.name ?? null,
        callId: block.callId ?? null,
        language: block.language ?? null,
        mimeType: block.mimeType ?? null,
        artifactRef: block.artifactRef ?? null,
        data: block.data ?? null,
        ext: block.ext ?? null,
      };
    }
  }
}

/** Roughly what a row puts into a statement: its text and its JSON. */
function rowCharacters(row: ObjectLiteral): number {
  let characters = 64;
  for (const value of Object.values(row)) {
    if (typeof value === "string") characters += value.length;
    else if (value !== null && typeof value === "object" && !(value instanceof Date)) characters += JSON.stringify(value).length;
  }
  return characters;
}

/**
 * Writes a session's turns, then its blocks, as multi-row inserts.
 *
 * These are plain inserts, not `save()`. The save has just deleted every row
 * this session owned and rescoped every id held anywhere else, so an id that
 * still meets a row here is a fault and has to fail as one. `save()` would
 * instead read each row back by id to choose between INSERT and UPDATE, which
 * cost two round trips per turn and per block, and would turn exactly that
 * fault into an UPDATE that moves another session's row into this one.
 *
 * Rows are made one batch at a time, so a session of a hundred thousand
 * blocks is never also a hundred thousand row objects.
 */
export async function insertSessionRows(manager: EntityManager, tenantId: string, session: ArchivedSession): Promise<void> {
  await insertInBatches(manager, TurnEntity, turnRows(tenantId, session), TURN_COLUMNS);
  await insertInBatches(manager, ContentBlockEntity, blockRows(tenantId, session), BLOCK_COLUMNS);
}

/** The rows in batches held under both the parameter and the character budget. */
export function* batchesOf<T extends ObjectLiteral>(rows: Iterable<T>, columns: number, characters = CHARACTERS_PER_INSERT): Generator<T[]> {
  const most = Math.max(1, Math.floor(PARAMETERS_PER_INSERT / columns));
  let batch: T[] = [];
  let held = 0;
  for (const row of rows) {
    const size = rowCharacters(row);
    if (batch.length > 0 && (batch.length >= most || held + size > characters)) {
      yield batch;
      batch = [];
      held = 0;
    }
    batch.push(row);
    held += size;
  }
  if (batch.length > 0) yield batch;
}

async function insertInBatches<T extends ObjectLiteral>(manager: EntityManager, entity: EntitySchema<T>, rows: Iterable<T>, columns: number): Promise<void> {
  for (const batch of batchesOf(rows, columns)) {
    await manager.createQueryBuilder()
      .insert()
      .into(entity)
      .values(batch)
      .updateEntity(false)
      .execute();
  }
}
/**
 * Stores the numbers a list row shows, computed from the session the save
 * already holds. The list then reads one row per session instead of counting
 * every turn and scanning every block on each request.
 */
export async function storeListStats(manager: EntityManager, tenantId: string, session: ArchivedSession): Promise<void> {
  const header = headerOf(session);
  await manager.query(
    `INSERT INTO session_list_stats ("sessionId", "tenantId", "turnCount", "firstTurnAt", "lastTurnAt", "activeSeconds", "compactions")
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT ("sessionId") DO UPDATE SET "tenantId" = EXCLUDED."tenantId", "turnCount" = EXCLUDED."turnCount",
       "firstTurnAt" = EXCLUDED."firstTurnAt", "lastTurnAt" = EXCLUDED."lastTurnAt",
       "activeSeconds" = EXCLUDED."activeSeconds", "compactions" = EXCLUDED."compactions"`,
    [session.id, tenantId, header.turnCount, header.firstTurnAt, header.lastTurnAt, header.activeSeconds, header.compactions],
  );
}
