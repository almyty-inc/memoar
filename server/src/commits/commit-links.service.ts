import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { ArchiveStore, TenantContext } from "../archive-store.js";
import { sessionSummary } from "../sessions.js";
import { normalizeReviewUrl, type CommitLinkInput, type StoredCommitLink } from "../store/commit-links.js";
import { ARCHIVE_STORE } from "../tokens.js";
import type { CommitLinkQueryDto, CommitLinkUploadDto, CommitLinkUploadItemDto } from "./commit-links.dto.js";

/** The largest Agent Trace record kept with a link. */
const MAX_TRACE_BYTES = 256 * 1024;
const DEFAULT_LIMIT = 30;

export type CommitLinkStore = Pick<ArchiveStore, "commitLinks" | "sessionExists" | "getSessionHeaders">;

export interface CommitLinkMatch {
  link: StoredCommitLink;
  session: Record<string, unknown>;
}

/** A remote without user name, password or token. */
function sanitizeRepository(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    url.username = "";
    url.password = "";
    return url.toString().replace(/\/+$/u, "").replace(/\.git$/u, "");
  } catch {
    return trimmed.replace(/^[^@/]*@/u, "");
  }
}

/** An Agent Trace record is kept as sent, if it is one and names the same commit. */
function checkedTrace(index: number, item: CommitLinkUploadItemDto): Record<string, unknown> | null {
  const trace = item.trace;
  if (!trace) return null;
  const vcs = trace.vcs as { revision?: unknown } | undefined;
  const valid = typeof trace.version === "string" && typeof trace.id === "string"
    && typeof trace.timestamp === "string" && Array.isArray(trace.files)
    && (vcs === undefined || (typeof vcs === "object" && vcs !== null && String(vcs.revision).toLowerCase() === item.commitSha));
  if (!valid) throw new BadRequestException(`links[${index}].trace is not an Agent Trace record for this commit`);
  if (Buffer.byteLength(JSON.stringify(trace)) > MAX_TRACE_BYTES) {
    throw new BadRequestException(`links[${index}].trace is larger than ${MAX_TRACE_BYTES} bytes`);
  }
  return trace;
}

function toInput(index: number, item: CommitLinkUploadItemDto): CommitLinkInput {
  for (const file of item.files) {
    if (file.ranges.some((range) => range.endLine < range.startLine)) {
      throw new BadRequestException(`links[${index}] has a line range that ends before it starts`);
    }
  }
  const turnsFrom = item.turnsFrom ? new Date(item.turnsFrom) : null;
  const turnsTo = item.turnsTo ? new Date(item.turnsTo) : null;
  return {
    commitSha: item.commitSha,
    repository: sanitizeRepository(item.repository),
    committedAt: new Date(item.committedAt),
    turnsFrom: turnsFrom && turnsTo ? turnsFrom : null,
    turnsTo: turnsFrom && turnsTo ? turnsTo : null,
    files: item.files.map((file) => ({ path: file.path, ranges: file.ranges.map(({ startLine, endLine }) => ({ startLine, endLine })) })),
    pullRequests: [...new Set((item.pullRequests ?? []).map(normalizeReviewUrl))],
    origin: item.origin,
    trace: checkedTrace(index, item),
  };
}

/**
 * Links between sessions and the commits they produced.
 *
 * The capture agent sends them. Reads stay inside the caller's archive, the
 * same rule `GET /sessions/{id}` applies.
 */
@Injectable()
export class CommitLinksService {
  constructor(@Inject(ARCHIVE_STORE) private readonly store: CommitLinkStore) {}

  async upload(context: TenantContext, body: CommitLinkUploadDto): Promise<{ accepted: number; unresolved: number[] }> {
    const inputs = body.links.map((item, index) => toInput(index, item));
    const sessions = new Map<string, string | null>();
    const unresolved: number[] = [];
    let accepted = 0;
    for (const [index, item] of body.links.entries()) {
      const identity = `${item.tool}\u0000${item.nativeSessionId}`;
      if (!sessions.has(identity)) {
        sessions.set(identity, await this.store.commitLinks.resolve(context, item.tool, item.nativeSessionId));
      }
      const sessionId = sessions.get(identity);
      if (!sessionId) {
        unresolved.push(index);
        continue;
      }
      await this.store.commitLinks.put(context, sessionId, inputs[index]!);
      accepted += 1;
    }
    return { accepted, unresolved };
  }

  async forSession(context: TenantContext, sessionId: string): Promise<{ items: StoredCommitLink[] }> {
    if (!await this.store.sessionExists(context, sessionId)) throw new NotFoundException("Session not found");
    return { items: await this.store.commitLinks.forSession(context, sessionId) };
  }

  async find(context: TenantContext, query: CommitLinkQueryDto): Promise<{ items: CommitLinkMatch[] }> {
    if (!query.commit && !query.pr) throw new BadRequestException("Name a commit or a pull request URL");
    const repository = sanitizeRepository(query.repository);
    const links = await this.store.commitLinks.find(context, {
      ...(query.commit ? { commit: query.commit.toLowerCase() } : {}),
      ...(query.pr ? { pr: normalizeReviewUrl(query.pr) } : {}),
      ...(repository ? { repository } : {}),
      limit: query.limit ?? DEFAULT_LIMIT,
    });
    const headers = await this.store.getSessionHeaders(context, [...new Set(links.map((link) => link.sessionId))]);
    const byId = new Map(headers.map((header) => [header.id, header]));
    const items: CommitLinkMatch[] = [];
    for (const link of links) {
      const header = byId.get(link.sessionId);
      if (header) items.push({ link, session: sessionSummary(header) });
    }
    return { items };
  }
}
