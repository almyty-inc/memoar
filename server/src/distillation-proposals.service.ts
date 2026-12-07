// Draft facts from one session, for a person to review before anything is saved.

import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { ArchivedSession, JobStore, SessionStore, SettingsStore, TenantContext } from "./archive-store.js";
import { isProviderConfigured, providerForSettings } from "./distillation-provider-for.js";
import type { DistillationProvider, DistilledNoteDraft } from "./distillation.types.js";
import { ARCHIVE_STORE, DISTILLATION_PROVIDER } from "./tokens.js";

export interface DistillationProposal {
  sessionId: string;
  facts: DistilledNoteDraft[];
  costCents: number;
  remainingCents: number;
}

function problem(code: string, title: string, detail: string, extra: Record<string, unknown> = {}): ConflictException {
  return new ConflictException({ type: `https://memoar.dev/problems/${code.replaceAll("_", "-")}`, title, status: 409, code, detail, ...extra });
}

/** The turns in [start, end], numbered as the transcript numbers them. */
function sliceTurns(session: ArchivedSession, start?: number, end?: number): ArchivedSession {
  if (start === undefined && end === undefined) return session;
  const from = start ?? 0;
  const to = end ?? session.turns.length - 1;
  return { ...session, turns: session.turns.filter((turn) => turn.ordinal >= from && turn.ordinal <= to) };
}

/**
 * Runs the account's provider on one session and hands back what it found,
 * saving nothing.
 *
 * `runDistillation` writes every note it gets straight onto the session. That
 * suits a batch, not a person who wants to read the facts, fix the wording and
 * keep three of five. The budget is spent the same way: estimated and
 * reserved before the call, settled after it.
 */
@Injectable()
export class DistillationProposalsService {
  constructor(
    @Inject(ARCHIVE_STORE) private readonly store: SessionStore & SettingsStore & JobStore,
    @Inject(DISTILLATION_PROVIDER) private readonly shared: DistillationProvider,
  ) {}

  async propose(context: TenantContext, sessionId: string, range: { turnStart?: number; turnEnd?: number }): Promise<DistillationProposal> {
    const [settings, stored] = await Promise.all([
      this.store.getDistillationSettings(context),
      this.store.getSession(context, sessionId),
    ]);
    if (!stored) throw new NotFoundException("Session not found");
    if (!settings.enabled) {
      throw problem("distillation_not_opted_in", "Distillation is not opted in",
        "Turn on distillation in Settings to have facts proposed. You can still write facts by hand.");
    }
    // Any provider the account set up in Settings, or the operator's shared one when allowed.
    const provider = await providerForSettings(settings, this.shared);
    if (!isProviderConfigured(provider)) {
      throw problem("distillation_provider_unconfigured", "No distillation provider is configured",
        settings.provider === "none"
          ? "Choose a provider in Settings to have facts proposed. You can still write facts by hand."
          : `The ${settings.provider} provider in Settings cannot be used: check its key and address. You can still write facts by hand.`);
    }
    const session = sliceTurns(stored, range.turnStart, range.turnEnd);
    const estimate = Math.min(provider.estimateCostCents(session), 1_000_000_000);
    const reservation = await this.store.reserveDistillationBudget(context, estimate);
    if (!reservation.reserved) {
      throw problem("distillation_cost_cap_exceeded", "Estimated cost exceeds the remaining monthly distillation budget",
        "Raise the monthly budget in Settings, pick fewer turns, or write facts by hand.",
        { estimatedCents: estimate, remainingCents: reservation.remainingCents });
    }
    try {
      const result = await provider.distill(session, reservation.remainingCents);
      await this.store.settleDistillationSpend(context, result.costCents - estimate);
      const after = await this.store.getDistillationSettings(context);
      return {
        sessionId,
        facts: result.notes,
        costCents: result.costCents,
        remainingCents: Math.max(0, after.monthlyBudgetCents - after.monthlySpentCents),
      };
    } catch (error) {
      await this.store.settleDistillationSpend(context, -estimate);
      throw problem("distillation_failed", "The provider did not return facts",
        error instanceof Error ? error.message : "distillation_failed");
    }
  }
}
