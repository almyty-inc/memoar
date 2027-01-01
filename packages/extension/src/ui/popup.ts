/**
 * The popup: shows the background's status and forwards clicks. It updates
 * only the sections that changed, so a half-typed address keeps its text and
 * focus while the status refreshes.
 */
import type { Message, Reply } from "../messages.js";
import { ext } from "../platform.js";
import { originsFor, request } from "./permissions.js";
import { patch } from "./view.js";

const api = ext();
const root = document.getElementById("app");

async function send(message: Message): Promise<void> {
  const reply = await api.runtime.sendMessage<Message, Reply>(message);
  if (!root) return;
  root.querySelector("p[data-loading]")?.remove();
  patch(root, reply.status, reply.ok ? undefined : reply.error);
}

function endpointInput(): string {
  const self = document.querySelector<HTMLInputElement>('input[name="where"][value="self"]');
  const field = document.querySelector<HTMLInputElement>('input[name="endpoint"]');
  return self?.checked && field ? field.value : "";
}

root?.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-action]");
  if (!button) return;
  const { action, service, paused, url, origin } = button.dataset;
  if (action === "signIn") {
    const endpoint = endpointInput();
    let origins: string[];
    try {
      origins = originsFor({ endpoint });
    } catch {
      // The background answers with why the address is not one.
      void send({ type: "signIn", endpoint });
      return;
    }
    // The permission request must come first, inside the click.
    void request(api, origins).then((granted) => (granted ? send({ type: "signIn", endpoint }) : undefined));
  } else if (action === "connect" && service && origin) {
    void request(api, originsFor({ origin })).then((granted) => (granted ? send({ type: "connect", service }) : undefined));
  } else if (action === "openSignIn" && url) {
    void api.tabs.create({ url });
  } else if (action === "pause" && service) {
    void send({ type: "pause", service, paused: paused === "true" });
  } else if ((action === "syncNow" || action === "disconnect") && service) {
    void send({ type: action, service });
  } else if (action === "signOut") {
    void send({ type: "signOut" });
  }
});

root?.addEventListener("change", (event) => {
  const box = event.target as HTMLInputElement;
  if (!box.dataset.mask) return;
  const read = (key: string): boolean => document.querySelector<HTMLInputElement>(`input[data-mask="${key}"]`)?.checked === true;
  void send({ type: "setMasks", masks: { secrets: read("secrets"), emailAddresses: read("emailAddresses"), homePaths: read("homePaths") } });
});

void send({ type: "status" });
setInterval(() => void send({ type: "status" }), 3000);
