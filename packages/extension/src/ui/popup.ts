/** The popup: renders the background's status and forwards clicks. */
import type { Message, Reply } from "../messages.js";
import { ext } from "../platform.js";
import { SERVICES } from "../services/registry.js";
import { originsFor, request } from "./permissions.js";
import { render } from "./view.js";

const api = ext();
const root = document.getElementById("app");

async function send(message: Message): Promise<void> {
  const reply = await api.runtime.sendMessage<Message, Reply>(message);
  if (root) root.innerHTML = render(reply.status) + (reply.ok ? "" : `<p class="error">${reply.error.replace(/</gu, "&lt;")}</p>`);
}

function endpointInput(): string {
  const self = document.querySelector<HTMLInputElement>('input[name="where"][value="self"]');
  const field = document.querySelector<HTMLInputElement>('input[name="endpoint"]');
  return self?.checked && field ? field.value : "";
}

root?.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-action]");
  if (!button) return;
  const { action, service, paused, url } = button.dataset;
  if (action === "signIn") {
    const endpoint = endpointInput();
    let origins: string[];
    try {
      origins = originsFor({ endpoint });
    } catch (error) {
      void send({ type: "signIn", endpoint }).catch(() => undefined);
      console.warn(error instanceof Error ? error.message : error);
      return;
    }
    // The permission request must come first, inside the click.
    void request(api, origins).then((granted) => (granted ? send({ type: "signIn", endpoint }) : undefined));
  } else if (action === "connect" && service) {
    const origin = SERVICES.find((candidate) => candidate.info.id === service)?.info.origin;
    void request(api, originsFor(origin ? { origin } : {})).then((granted) => (granted ? send({ type: "connect", service }) : undefined));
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
