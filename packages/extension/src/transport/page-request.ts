/**
 * The function every request runs, the browser twin of the desktop app's
 * `web/script.rs`. The engine names a header kind instead of sending script
 * text, because an extension may not evaluate script text, so the one header
 * script a verified service has, ChatGPT's, has its copy here.
 *
 * It is injected into a tab on the service's own origin with
 * `chrome.scripting.executeScript`, in the extension's isolated world, so the
 * request carries the session's cookies as the site's own UI does. A header
 * kind runs first in the same page, so a token it reads stays there. Where no
 * tab is open it runs in the service worker instead, which has the same
 * origin's cookies through its host permission.
 *
 * It must stay self-contained: `executeScript` serializes the function's
 * source, so nothing outside its body is in scope when it runs.
 */
export interface PageRequestSpec {
  url: string;
  origin: string;
  method: "GET" | "POST";
  body: string | null;
  contentType: string | null;
  headers: "chatgpt-bearer" | null;
  binary: boolean;
  anonymous: boolean;
}

export interface PageAnswer {
  status: number;
  body: string;
  retryAfter: number | null;
  contentType: string | null;
}

export async function pageRequest(spec: PageRequestSpec): Promise<PageAnswer> {
  function retryAfter(response: Response): number | null {
    const raw = response.headers.get("retry-after")?.trim();
    if (!raw) return null;
    const seconds = Number(raw);
    if (Number.isFinite(seconds)) return seconds > 0 ? Math.ceil(seconds) : null;
    const date = Date.parse(response.headers.get("date") ?? "");
    const wait = Math.ceil((Date.parse(raw) - (Number.isFinite(date) ? date : Date.now())) / 1000);
    return Number.isFinite(wait) && wait > 0 ? wait : null;
  }
  const failed = (response: Response): PageAnswer =>
    ({ status: response.status, body: "", retryAfter: retryAfter(response), contentType: null });

  /** Reads ChatGPT's access token the way the site does, kept in the page for ten minutes. */
  async function chatgptBearer(): Promise<Record<string, string> | Response | null> {
    const scope = globalThis as unknown as { __memoarChatgpt?: { token: string; at: number } };
    const cache = scope.__memoarChatgpt;
    if (!cache || Date.now() - cache.at > 600_000) {
      const response = await fetch(`${spec.origin}/api/auth/session`, { credentials: "include" });
      if (!response.ok) return response;
      const session = (await response.json()) as { accessToken?: unknown } | null;
      if (!session || typeof session.accessToken !== "string") return null;
      scope.__memoarChatgpt = { token: session.accessToken, at: Date.now() };
    }
    return { Authorization: `Bearer ${scope.__memoarChatgpt?.token ?? ""}` };
  }

  try {
    const extra = spec.headers === "chatgpt-bearer" ? await chatgptBearer() : {};
    if (extra instanceof Response) return failed(extra);
    if (extra === null) return { status: 401, body: "", retryAfter: null, contentType: null };
    const headers: Record<string, string> = { Accept: spec.binary ? "*/*" : "application/json", ...extra };
    if (spec.contentType !== null) headers["Content-Type"] = spec.contentType;
    const init: RequestInit = { method: spec.method, credentials: spec.anonymous ? "omit" : "include", headers };
    if (spec.body !== null) init.body = spec.body;
    const response = await fetch(spec.url, init);
    if (spec.binary && response.ok) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      let raw = "";
      for (let at = 0; at < bytes.length; at += 32768) {
        raw += String.fromCharCode(...bytes.subarray(at, at + 32768));
      }
      return { status: response.status, body: btoa(raw), retryAfter: retryAfter(response), contentType: response.headers.get("content-type") };
    }
    return { status: response.status, body: await response.text(), retryAfter: retryAfter(response), contentType: null };
  } catch {
    return { status: 0, body: "", retryAfter: null, contentType: null };
  }
}
