import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestApi, type TestApi } from "./helpers/http-app.js";

/**
 * Starting a device sign-in is unauthenticated and writes a row each time, so
 * every call counts, not only the ones that fail.
 */
let api: TestApi;

beforeAll(async () => { api = await startTestApi({ MEMOAR_DEVICE_RATE_LIMIT: "3/60" }); }, 30_000);
afterAll(async () => {
  delete process.env.MEMOAR_DEVICE_RATE_LIMIT;
  if (api) await api.close();
});

describe("starting device sign-ins", () => {
  it("stops after the budget and says how long to wait", async () => {
    const start = () => api.request("POST", "/auth/device", { token: null, body: { clientName: "laptop" } });
    for (let index = 0; index < 3; index += 1) expect((await start()).status).toBe(201);
    const refused = await start();
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
  });

  it("leaves polling for the token on the ordinary budget", async () => {
    const polled = await api.request("POST", "/auth/device/token", { token: null, body: { deviceCode: "unknown" } });
    expect(polled.status).toBe(400);
  });
});
