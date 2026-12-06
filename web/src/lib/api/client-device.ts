import { TeamsApi } from './client-teams';
import type { DeviceSignIn } from './contracts';

/** Approving a `memoar login` started in a terminal (RFC 8628). */
export class DeviceApi extends TeamsApi {
  /** What is asking to be signed in. The server forgives case, spaces and dashes in the code. */
  describeDeviceSignIn(userCode: string): Promise<DeviceSignIn> {
    return this.request<DeviceSignIn>(`/auth/device/${encodeURIComponent(userCode.trim())}`);
  }

  decideDeviceSignIn(userCode: string, approve: boolean): Promise<void> {
    return this.request<undefined>('/auth/device/approve', {
      method: 'POST',
      body: JSON.stringify({ userCode, approve }),
    });
  }
}
