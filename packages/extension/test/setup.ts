/** Loads the shared engine's WebAssembly build from disk, as the background loads the packaged copy. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCore } from "../src/core.js";

await loadCore(readFileSync(join(import.meta.dirname, "../generated/memoar_account_sync_wasm_bg.wasm")));
