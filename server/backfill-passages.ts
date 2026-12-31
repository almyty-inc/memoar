import { exitAfterFlush } from "./src/exit-after-flush.js";
import { runPassageBackfillCommand } from "./src/search/passages/backfill-command.js";

await runPassageBackfillCommand();
// Queue and database clients keep handles open, so exit explicitly for callers
// to get EOF, but only once the report has been written in full.
await exitAfterFlush(process.exitCode ?? 0);
