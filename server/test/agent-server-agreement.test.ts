import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ParserRegistry } from "../libs/parsers/src/index.js";
import { connectorTable } from "./helpers/connector-table.js";

/**
 * The chat services the desktop app reads through account sync: the `source`
 * of each `ServiceInfo` in `agent/crates/memoar-desktop/src/account_sync` and
 * in the shared engine `agent/crates/memoar-account-sync/src`, which holds
 * the services the browser extension reads too.
 */
const ACCOUNT_SYNC_DIRECTORIES = ["../agent/crates/memoar-desktop/src/account_sync", "../agent/crates/memoar-account-sync/src"];

async function accountSyncSources(): Promise<string[]> {
  const texts = await Promise.all(ACCOUNT_SYNC_DIRECTORIES.map(async (relative) => {
    const directory = resolve(process.cwd(), relative);
    const files = (await readdir(directory)).filter((name) => name.endsWith(".rs"));
    return Promise.all(files.map((name) => readFile(resolve(directory, name), "utf8")));
  }));
  return texts.flat().flatMap((text) => [...text.matchAll(/^\s*source: "([a-z0-9-]+-web)",$/gmu)].map((match) => match[1]!));
}

/**
 * Formats the server can import but no agent captures: they arrive as an upload
 * the user chose, not as a file found on a machine.
 */
const IMPORT_ONLY = new Set(["canonical-bundle", "cass-export", "chatgpt-export"]);

/**
 * The capture agent and the parser registry are two halves of one product, and
 * nothing connected them. Each was written from the same wish-list of tools and
 * they drifted: the agent collected files from twenty-three tools while the
 * server could parse eleven of them. Every file from the other twelve was
 * uploaded, stored, and marked unknown_format — work done on the user's machine
 * and bandwidth for an artifact that could never become a session.
 *
 * Reading the agent's own source table is blunt, but it is the only thing that
 * makes the two halves disagree loudly instead of silently.
 */
describe("the agent and the server agree on what is supported", () => {
  it("captures nothing the server cannot parse", async () => {
    const connectors = await connectorTable();
    const captured = [...connectors.matchAll(/^\s*id: "([a-z0-9-]+)",$/gmu)].map((match) => match[1]!);
    expect(captured.length, "no capture sources were found; has the table moved?").toBeGreaterThan(0);

    const parsable = new Set(Object.keys(new ParserRegistry().capabilities()));
    const uncapturable = captured.filter((source) => !parsable.has(source));
    expect(uncapturable, "the agent collects these but the server cannot parse them").toEqual([]);
  });

  it("parses nothing that no agent captures and no user can upload", async () => {
    const connectors = await connectorTable();
    const captured = new Set([...connectors.matchAll(/^\s*id: "([a-z0-9-]+)",$/gmu)].map((match) => match[1]!));
    const synced = new Set(await accountSyncSources());
    const orphaned = Object.keys(new ParserRegistry().capabilities())
      .filter((source) => !captured.has(source) && !synced.has(source) && !IMPORT_ONLY.has(source));
    expect(orphaned, "these parsers have no source: either capture them or drop them").toEqual([]);
  });

  it("reads every chat service the desktop app syncs, and only those", async () => {
    const synced = await accountSyncSources();
    expect(synced.length, "no account-sync services were found; has the table moved?").toBeGreaterThan(0);
    expect([...new Set(synced)].sort()).toEqual(new ParserRegistry().accountFormats());
  });
});
