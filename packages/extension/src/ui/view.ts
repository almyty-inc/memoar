/**
 * The popup's markup, and how it is brought up to date without losing what
 * the person is typing: each section is replaced only when its markup
 * changed, and the values, choices and focus of its inputs carry over.
 */
import type { ServiceStatus, Status } from "../status.js";

export function escape(text: string): string {
  return text.replace(/[&<>"']/gu, (char) => `&#${char.charCodeAt(0)};`);
}

function accountView(status: Status): string {
  if (status.account) {
    const who = status.account.email ?? status.account.endpoint;
    return `<div><strong>Signed in</strong> <span class="muted">${escape(who)}</span></div>
<div class="muted">${escape(status.account.endpoint)}</div>
<button data-action="signOut">Sign out</button>`;
  }
  const progress = status.signIn;
  const waiting = progress?.userCode
    ? `<p>Approve the sign-in in the tab that opened. The code there must read <code>${escape(progress.userCode)}</code>.</p>`
    : "";
  const failed = progress?.error ? `<p class="error">${escape(progress.error)}</p>` : "";
  return `<strong>Sign in to memoar</strong>
<label><input type="radio" name="where" value="hosted" checked> memoar.dev</label>
<label><input type="radio" name="where" value="self"> Self-hosted <input name="endpoint" placeholder="https://memoar.example.com"></label>
<button data-action="signIn">Sign in in the browser</button>${waiting}${failed}`;
}

function serviceView(service: ServiceStatus, signedIn: boolean): string {
  const tag = service.verified ? "" : ' <span class="tag">unverified</span>';
  const counts = service.connected
    ? `<div class="muted">${service.conversations} conversations, files ${service.files.fetched} of ${service.files.known}, ${service.waiting} waiting for upload</div>`
    : "";
  const id = escape(service.id);
  const actions = !service.connected
    ? `<button data-action="connect" data-service="${id}" data-origin="${escape(service.origin)}" ${signedIn ? "" : "disabled"}>Switch on</button>`
    : [
        service.needsSignIn ? `<button data-action="openSignIn" data-url="${escape(service.signIn)}">Sign in to ${escape(service.name)}</button>` : "",
        `<button data-action="syncNow" data-service="${id}">Sync now</button>`,
        `<button data-action="pause" data-service="${id}" data-paused="${service.paused ? "false" : "true"}">${service.paused ? "Resume" : "Pause"}</button>`,
        `<button data-action="disconnect" data-service="${id}">Switch off</button>`,
      ].join("");
  return `<li><div><strong>${escape(service.name)}</strong>${tag} <span class="muted">${escape(service.line)}</span></div>${counts}<div class="row">${actions}</div></li>`;
}

function masksView(status: Status): string {
  const box = (key: keyof Status["masks"], label: string): string =>
    `<label><input type="checkbox" data-mask="${key}" ${status.masks[key] ? "checked" : ""}> ${label}</label>`;
  return `<strong>Mask before upload</strong>${box("secrets", "Credentials")}${box("emailAddresses", "Email addresses")}${box("homePaths", "Home folder paths")}`;
}

export type Section = "account" | "services" | "masks" | "error";

export function sections(status: Status, error?: string): Record<Section, string> {
  const signedIn = status.account !== null;
  return {
    account: accountView(status),
    services: `<strong>Chat accounts</strong><p class="muted">Each service is off until you switch it on. Only your own conversations are read, at the desktop app's pace: at most 400 a day per service.</p>
<ul>${status.services.map((service) => serviceView(service, signedIn)).join("")}</ul>`,
    masks: masksView(status),
    error: error ? `<p class="error">${escape(error)}</p>` : "",
  };
}

/** The whole popup at once, for a first paint. */
export function render(status: Status, error?: string): string {
  return Object.entries(sections(status, error)).map(([key, html]) => `<section data-section="${key}">${html}</section>`).join("\n");
}

const shown = new WeakMap<Element, string>();

interface Kept { values: Map<string, string>; checked: Map<string, boolean>; focused: string | null }

function keyOf(input: HTMLInputElement): string {
  return `${input.name}|${input.type === "radio" ? input.value : ""}|${input.dataset.mask ?? ""}`;
}

function keep(section: Element): Kept {
  const kept: Kept = { values: new Map(), checked: new Map(), focused: null };
  for (const input of section.querySelectorAll("input")) {
    const key = keyOf(input);
    if (input.type === "radio") kept.checked.set(key, input.checked);
    else if (input.type !== "checkbox") kept.values.set(key, input.value);
    if (input === section.ownerDocument.activeElement) kept.focused = key;
  }
  return kept;
}

function restore(section: Element, kept: Kept): void {
  for (const input of section.querySelectorAll("input")) {
    const key = keyOf(input);
    const value = kept.values.get(key);
    if (value !== undefined) input.value = value;
    const checked = kept.checked.get(key);
    if (checked !== undefined) input.checked = checked;
    if (kept.focused === key) input.focus();
  }
}

/** Brings the popup up to date, touching only the sections that changed. */
export function patch(root: Element, status: Status, error?: string): void {
  for (const [key, html] of Object.entries(sections(status, error))) {
    let section = root.querySelector(`section[data-section="${key}"]`);
    if (!section) {
      section = root.ownerDocument.createElement("section");
      section.setAttribute("data-section", key);
      root.appendChild(section);
    }
    if (shown.get(section) === html) continue;
    const kept = keep(section);
    section.innerHTML = html;
    shown.set(section, html);
    restore(section, kept);
  }
}
