/** The popup's markup for a status, as a string. Every value from outside is escaped. */
import type { ServiceStatus, Status } from "../status.js";

export function escape(text: string): string {
  return text.replace(/[&<>"']/gu, (char) => `&#${char.charCodeAt(0)};`);
}

function accountView(status: Status): string {
  if (status.account) {
    const who = status.account.email ?? status.account.endpoint;
    return `<section class="account"><div><strong>Signed in</strong> <span class="muted">${escape(who)}</span></div>
<div class="muted">${escape(status.account.endpoint)}</div>
<button data-action="signOut">Sign out</button></section>`;
  }
  const progress = status.signIn;
  const waiting = progress?.userCode
    ? `<p>Approve the sign-in in the tab that opened. The code there must read <code>${escape(progress.userCode)}</code>.</p>`
    : "";
  const failed = progress?.error ? `<p class="error">${escape(progress.error)}</p>` : "";
  return `<section class="account"><strong>Sign in to memoar</strong>
<label><input type="radio" name="where" value="hosted" checked> memoar.dev</label>
<label><input type="radio" name="where" value="self"> Self-hosted <input name="endpoint" placeholder="https://memoar.example.com"></label>
<button data-action="signIn">Sign in in the browser</button>${waiting}${failed}</section>`;
}

function serviceView(service: ServiceStatus, signedIn: boolean): string {
  const tag = service.verified ? "" : ' <span class="tag">unverified</span>';
  const counts = service.connected
    ? `<div class="muted">${service.conversations} conversations, files ${service.files.fetched} of ${service.files.known}, ${service.waiting} waiting for upload</div>`
    : "";
  const actions = !service.connected
    ? `<button data-action="connect" data-service="${escape(service.id)}" ${signedIn ? "" : "disabled"}>Switch on</button>`
    : [
        service.needsSignIn ? `<button data-action="openSignIn" data-url="${escape(service.signIn)}">Sign in to ${escape(service.name)}</button>` : "",
        `<button data-action="syncNow" data-service="${escape(service.id)}">Sync now</button>`,
        `<button data-action="pause" data-service="${escape(service.id)}" data-paused="${service.paused ? "false" : "true"}">${service.paused ? "Resume" : "Pause"}</button>`,
        `<button data-action="disconnect" data-service="${escape(service.id)}">Switch off</button>`,
      ].join("");
  return `<li><div><strong>${escape(service.name)}</strong>${tag} <span class="muted">${escape(service.line)}</span></div>${counts}<div class="row">${actions}</div></li>`;
}

function masksView(status: Status): string {
  const box = (key: keyof Status["masks"], label: string): string =>
    `<label><input type="checkbox" data-mask="${key}" ${status.masks[key] ? "checked" : ""} ${status.masksFromDesktop ? "disabled" : ""}> ${label}</label>`;
  const note = status.masksFromDesktop ? '<p class="muted">Set in the memoar desktop app on this computer.</p>' : "";
  return `<section><strong>Mask before upload</strong>${box("secrets", "Credentials")}${box("emailAddresses", "Email addresses")}${box("homePaths", "Home folder paths")}${note}</section>`;
}

export function render(status: Status): string {
  const signedIn = status.account !== null;
  return `${accountView(status)}
<section><strong>Chat accounts</strong><p class="muted">Each service is off until you switch it on. Only your own conversations are read, at the desktop app's pace: at most 400 a day per service.</p>
<ul>${status.services.map((service) => serviceView(service, signedIn)).join("")}</ul></section>
${masksView(status)}`;
}
