/**
 * Drives one pass of the shared engine: asks it for the next action, does
 * the browser's part (a request in the signed-in session, a pause, masking
 * into the outbox, saving the state) and feeds the answer back. The desktop
 * app drives the same engine the same way in `engine::run`.
 *
 * `alive` is asked before every step: once it answers false (the person
 * signed out, or signed in to another account) the pass stops where it is and
 * nothing further is saved or queued.
 */
import { Pass } from "../core.js";
import type { PageAnswer } from "../transport/page-request.js";
import type { FetchRequest } from "../transport/tab-transport.js";
import type { FileRef, OutboxSink, Summary } from "./outbox-sink.js";

export interface PassHost {
  transport: { send(request: FetchRequest): Promise<PageAnswer> };
  sink: Pick<OutboxSink, "store" | "storeFile">;
  saveState(state: string): Promise<void>;
  now(): number;
  sleep(ms: number): Promise<void>;
  alive(): boolean;
}

export interface Outcome {
  fetched: number;
  files: number;
  requests: number;
}

type Action =
  | { kind: "fetch"; request: FetchRequest }
  | { kind: "wait"; ms: number }
  | { kind: "store"; summary: Summary }
  | { kind: "storeFile"; file: FileRef; contentType: string | null }
  | { kind: "stored"; id: string }
  | { kind: "checkpoint"; state: unknown }
  | { kind: "done" };

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function perform(pass: Pass, action: Exclude<Action, { kind: "done" }>, host: PassHost): Promise<void> {
  switch (action.kind) {
    case "fetch":
      try {
        const answer = await host.transport.send(action.request);
        pass.feedResponse(answer.status, answer.body, answer.retryAfter ?? undefined, answer.contentType ?? undefined);
      } catch (error) {
        pass.feedFailure(reason(error));
      }
      return;
    case "wait":
      await host.sleep(action.ms);
      return;
    case "store":
    case "storeFile": {
      const bytes = pass.takePayload();
      try {
        if (action.kind === "store") await host.sink.store(action.summary, bytes);
        else await host.sink.storeFile(action.file, bytes, action.contentType);
        pass.feedKept(undefined);
      } catch (error) {
        pass.feedKept(reason(error));
      }
      return;
    }
    case "stored":
      // Conversations leave this computer once uploaded, so none is kept to read again.
      pass.feedStored(undefined);
      return;
    case "checkpoint":
      await host.saveState(JSON.stringify(action.state));
      pass.feedSaved();
  }
}

/** Runs one pass from `state` (the engine's JSON). Null when it was stopped. */
export async function runPass(
  serviceId: string, state: string, host: PassHost, seed: number, limits?: object,
): Promise<{ state: string; outcome: Outcome } | null> {
  const pass = new Pass(serviceId, state, host.now(), seed, limits === undefined ? undefined : JSON.stringify(limits));
  try {
    for (;;) {
      if (!host.alive()) return null;
      const action = JSON.parse(pass.next(host.now())) as Action;
      if (action.kind === "done") {
        const result = JSON.parse(pass.result()) as { state: unknown; outcome: Outcome };
        return { state: JSON.stringify(result.state), outcome: result.outcome };
      }
      await perform(pass, action, host);
    }
  } finally {
    pass.free();
  }
}
