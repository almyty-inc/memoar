/**
 * The services the engine offers, with what only a browser needs: the
 * origin a tab is looked for on, and which conversation a page shows, so
 * opening one starts a pass soon.
 */
import { services as coreServices, type CoreService } from "./core.js";

export interface BrowserService extends CoreService {
  origin: string;
}

/** The conversation id in a page path, per service. */
const CONVERSATION_PATHS: Record<string, RegExp> = {
  chatgpt: /^\/(?:g\/[^/]+\/)?c\/([A-Za-z0-9-]{8,})/u,
  claude: /^\/chat\/([0-9a-f-]{36})/iu,
};

export function browserServices(): BrowserService[] {
  return coreServices().map((service) => ({ ...service, origin: new URL(service.home).origin }));
}

export function serviceById(id: string): BrowserService | undefined {
  return browserServices().find((service) => service.id === id);
}

/** The service a page belongs to, and the conversation it shows, if any. */
export function serviceForUrl(raw: string): { service: BrowserService; conversation: string | null } | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const service = browserServices().find((candidate) => candidate.origin === url.origin);
  if (!service) return null;
  return { service, conversation: CONVERSATION_PATHS[service.id]?.exec(url.pathname)?.[1] ?? null };
}
