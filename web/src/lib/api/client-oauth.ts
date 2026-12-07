import { DeviceApi } from './client-device';
import type { ConnectedApp, OAuthConsentRequest } from './contracts';

/** Approving MCP connectors (OAuth 2.1) and managing them in Settings. */
export class OAuthApi extends DeviceApi {
  describeOAuthRequest(handle: string): Promise<OAuthConsentRequest> {
    return this.request<OAuthConsentRequest>(`/oauth/requests/${encodeURIComponent(handle)}`);
  }

  /** Records the answer. The result is where to send the browser: back to the app that asked. */
  decideOAuthRequest(handle: string, approve: boolean): Promise<{ redirectTo: string }> {
    return this.request<{ redirectTo: string }>(`/oauth/requests/${encodeURIComponent(handle)}/decision`, {
      method: 'POST',
      body: JSON.stringify({ approve }),
    });
  }

  listConnectedApps(): Promise<{ items: ConnectedApp[] }> {
    return this.request<{ items: ConnectedApp[] }>('/oauth/apps');
  }

  revokeConnectedApp(appId: string): Promise<void> {
    return this.request<undefined>(`/oauth/apps/${encodeURIComponent(appId)}`, { method: 'DELETE' });
  }
}
