import { PacksApi } from './client-packs';
import { mapSession } from './mappers';
import type { WireSessionSummary } from './wire';
import type { SessionSummary, ShareGrant, Transfer } from '../types';
import type { PublicSessionView, PublicShare, PublicShareOptions } from '../public-share';

export class SharingApi extends PacksApi {
  /**
   * Mints a share link. The redaction review id is required by the contract, so
   * a link can only exist for a session whose mask someone approved.
   */
  createShareLink(input: { sessionId: string; permission: ShareGrant['permission']; redactionReviewId: string; expiresAt: string | null }): Promise<ShareGrant> {
    return this.request<ShareGrant>('/sharing/links', { method: 'POST', body: JSON.stringify(input) });
  }

  revokeShareLink(grantId: string): Promise<void> {
    return this.request<void>(`/sharing/grants/${grantId}`, { method: 'DELETE' });
  }

  requestTransfer(input: { sessionId: string; recipientEmail: string; redactionReviewId: string }): Promise<Transfer> {
    return this.request<Transfer>('/sharing/transfers', { method: 'POST', body: JSON.stringify(input) });
  }

  declineTransfer(transferId: string): Promise<void> {
    return this.request<void>(`/sharing/transfers/${transferId}/decline`, { method: 'POST' });
  }

  acceptTransfer(transferId: string): Promise<SessionSummary> {
    return this.request<WireSessionSummary>(`/sharing/transfers/${transferId}/accept`, { method: 'POST' }).then(mapSession);
  }

  listPublicShares(): Promise<PublicShare[]> {
    return this.request<{ items: PublicShare[] }>('/sharing/public').then((response) => response.items);
  }

  /** The page exactly as a visitor would see it with these options. Nothing is stored. */
  previewPublicShare(sessionId: string, options: Partial<PublicShareOptions>): Promise<PublicSessionView> {
    return this.request<PublicSessionView>('/sharing/public/preview', { method: 'POST', body: JSON.stringify({ sessionId, ...options }) });
  }

  publishSession(input: { sessionId: string; redactionReviewId: string; expiresAt: string | null } & PublicShareOptions): Promise<PublicShare> {
    return this.request<PublicShare>('/sharing/public', { method: 'POST', body: JSON.stringify(input) });
  }

  /** Takes the public copy again, so turns added since appear. */
  refreshPublicShare(shareId: string, input: { redactionReviewId: string } & Partial<PublicShareOptions>): Promise<PublicShare> {
    return this.request<PublicShare>(`/sharing/public/${shareId}/snapshot`, { method: 'POST', body: JSON.stringify(input) });
  }

  unpublishPublicShare(shareId: string): Promise<void> {
    return this.request<void>(`/sharing/public/${shareId}`, { method: 'DELETE' });
  }
}
