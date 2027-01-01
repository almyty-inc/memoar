/**
 * Every service the extension can read, in the order the popup lists them.
 *
 * Only the services checked against a real account on the desktop are here.
 * The desktop app's ten unverified adapters (Gemini, Copilot, Microsoft 365
 * Copilot, Perplexity, Grok, Le Chat, DeepSeek, Qwen, Kimi, Z.ai) are added
 * one file each, implementing `Service` with the desktop adapter's ids,
 * sources and endpoints, and `verified: false` until a real account synced.
 */
import { chatgpt } from "./chatgpt.js";
import { claude } from "./claude.js";
import type { Service } from "./types.js";

export const SERVICES: readonly Service[] = [chatgpt, claude];

export function serviceById(id: string): Service | undefined {
  return SERVICES.find((service) => service.info.id === id);
}

/** The service a page belongs to, and the conversation it shows, if any. */
export function serviceForUrl(raw: string): { service: Service; conversation: string | null } | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const service = SERVICES.find((candidate) => candidate.info.origin === url.origin);
  return service ? { service, conversation: service.info.conversationIn(url.pathname) } : null;
}

/** The host permission pattern a service needs, asked for when it is switched on. */
export function originPattern(service: Service): string {
  return `${service.info.origin}/*`;
}
