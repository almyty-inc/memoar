import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { randomBytes } from "node:crypto";
import type { AnnotationStore, ArchivedSession, SessionStore, SettingsStore, SharingStore, TenantContext } from "../archive-store.js";
import { uuidV7 } from "../ids.js";
import { applyRedactionProjection, redactionPatterns, reviewedMasks } from "../redaction.js";
import { sessionContentDigest } from "../store/review-digest.js";
import { ARCHIVE_STORE } from "../tokens.js";
import type { PreviewPublicShareDto, PublicShareOptionsDto, PublishSessionDto, RefreshPublicShareDto } from "./public-share.dto.js";
import { DEFAULT_PUBLIC_OPTIONS, type PublicSessionView, type PublicShareOptions, type PublicShareRecord } from "./public-share.records.js";
import { PUBLIC_SHARE_STORE, type PublicShareStore } from "./public-share.store.js";
import { buildPublicSnapshot, projectName } from "./public-snapshot.js";

type Store = SessionStore & AnnotationStore & SharingStore & SettingsStore;

/** What the owner sees about one of their public pages. Never the snapshot. */
export interface PublicShareSummary {
  id: string;
  sessionId: string;
  slug: string;
  status: "active" | "unpublished" | "expired";
  options: PublicShareOptions;
  title: string | null;
  createdAt: string;
  publishedAt: string;
  expiresAt: string | null;
  viewCount: number;
}

function optionsFrom(input: PublicShareOptionsDto, base: PublicShareOptions = DEFAULT_PUBLIC_OPTIONS): PublicShareOptions {
  return {
    hideThinking: input.hideThinking ?? base.hideThinking,
    hideToolOutputs: input.hideToolOutputs ?? base.hideToolOutputs,
    hiddenTurnIds: input.hiddenTurnIds ?? base.hiddenTurnIds,
    hiddenBlockIds: input.hiddenBlockIds ?? base.hiddenBlockIds,
    allowIndexing: input.allowIndexing ?? base.allowIndexing,
  };
}

/** By instant, not by string, for the reason SharingService gives. Unparseable means expired. */
export function isExpired(expiresAt: string | null, now = Date.now()): boolean {
  return expiresAt !== null && !(Date.parse(expiresAt) > now);
}

function summary(share: PublicShareRecord): PublicShareSummary {
  const status = share.status === "active" && isExpired(share.expiresAt) ? "expired" : share.status;
  return {
    id: share.id, sessionId: share.sessionId, slug: share.slug, status, options: share.options,
    title: share.snapshot?.title ?? null, createdAt: share.createdAt, publishedAt: share.publishedAt,
    expiresAt: share.expiresAt, viewCount: share.viewCount,
  };
}

@Injectable()
export class PublicShareService {
  constructor(
    @Inject(ARCHIVE_STORE) private readonly store: Store,
    @Inject(PUBLIC_SHARE_STORE) private readonly shares: PublicShareStore,
  ) {}

  /**
   * The page as anyone with the link would see it: masked by the owner's
   * review and their tenant's patterns, then filtered by their choices.
   */
  private async snapshot(context: TenantContext, session: ArchivedSession, options: PublicShareOptions): Promise<PublicSessionView> {
    const [settings, annotations] = await Promise.all([
      this.store.getTenantSettings(context),
      this.store.listAnnotations(context, session.id),
    ]);
    const patterns = redactionPatterns(settings.redaction);
    const projected = applyRedactionProjection(session, { patterns, masks: reviewedMasks(annotations) });
    return buildPublicSnapshot(projected, options, projectName(session, patterns));
  }

  private async requireSession(context: TenantContext, sessionId: string): Promise<ArchivedSession> {
    const session = await this.store.getSession(context, sessionId);
    if (!session) throw new NotFoundException("Session not found");
    return session;
  }

  /** The same gate a share link has: a completed review of the session as it is now. */
  private async requireReview(context: TenantContext, session: ArchivedSession, reviewId: string): Promise<void> {
    const review = await this.store.getReview(context, reviewId);
    if (!review || review.sessionId !== session.id || review.status !== "completed" || review.contentDigest !== sessionContentDigest(session)) {
      throw new ConflictException({
        type: "https://memoar.dev/problems/redaction-review-required", title: "Redaction review required",
        status: 409, code: "redaction_review_required", reviewId,
      });
    }
  }

  async preview(context: TenantContext, body: PreviewPublicShareDto): Promise<PublicSessionView> {
    return this.snapshot(context, await this.requireSession(context, body.sessionId), optionsFrom(body));
  }

  async publish(context: TenantContext, body: PublishSessionDto): Promise<PublicShareSummary> {
    const session = await this.requireSession(context, body.sessionId);
    await this.requireReview(context, session, body.redactionReviewId);
    const options = optionsFrom(body);
    const now = new Date().toISOString();
    const share: PublicShareRecord = {
      id: uuidV7(), tenantId: context.tenantId, sessionId: session.id,
      // 128 bits: the address is the only thing between a page and a stranger
      // until the owner chooses to post it.
      slug: randomBytes(16).toString("base64url"),
      status: "active", options, snapshot: await this.snapshot(context, session, options),
      createdAt: now, publishedAt: now, expiresAt: body.expiresAt ?? null, viewCount: 0,
    };
    await this.shares.save(context, share);
    return summary(share);
  }

  async list(context: TenantContext): Promise<{ items: PublicShareSummary[] }> {
    const shares = await this.shares.list(context);
    return { items: shares.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(summary) };
  }

  private async owned(context: TenantContext, id: string): Promise<PublicShareRecord> {
    const share = await this.shares.get(context, id);
    if (!share) throw new NotFoundException("Public page not found");
    return share;
  }

  /** Takes the snapshot again: turns added since appear, and the new options apply. */
  async refresh(context: TenantContext, id: string, body: RefreshPublicShareDto): Promise<PublicShareSummary> {
    const share = await this.owned(context, id);
    const session = await this.requireSession(context, share.sessionId);
    await this.requireReview(context, session, body.redactionReviewId);
    const options = optionsFrom(body, share.options);
    const updated: PublicShareRecord = {
      ...share, status: "active", options, snapshot: await this.snapshot(context, session, options),
      publishedAt: new Date().toISOString(),
      expiresAt: body.expiresAt === undefined ? share.expiresAt : body.expiresAt,
    };
    await this.shares.save(context, updated);
    return summary(updated);
  }

  /** The link stops working at once, and the snapshot is deleted with it. */
  async unpublish(context: TenantContext, id: string): Promise<void> {
    const share = await this.owned(context, id);
    await this.shares.save(context, { ...share, status: "unpublished", snapshot: null });
  }

  /**
   * One public read. Unknown, unpublished and expired pages are the same 404,
   * so a visitor learns nothing about a slug that is not live.
   */
  async read(slug: string): Promise<{ view: PublicSessionView; allowIndexing: boolean; publishedAt: string }> {
    const share = await this.shares.findBySlug(slug);
    if (!share || share.status !== "active" || !share.snapshot || isExpired(share.expiresAt)) {
      throw new NotFoundException("Public page not found");
    }
    await this.shares.recordView(share);
    return { view: share.snapshot, allowIndexing: share.options.allowIndexing, publishedAt: share.publishedAt };
  }
}
