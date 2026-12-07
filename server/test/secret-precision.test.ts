import { describe, expect, it } from "vitest";
import { HELD_OUT_BAIT, HELD_OUT_SECRETS } from "./secret-precision/held-out.js";
import { measure } from "./secret-precision/measure.js";

/**
 * Precision and recall of the built-in scanner on a synthetic corpus of
 * coding-agent text: source code, shell sessions, config files, Kubernetes
 * manifests and agent prose, with known fake secrets planted in some of it.
 *
 * Before the value checks the scanner flagged type names, environment
 * references, placeholders and dev connection strings as credentials. On
 * production that was 9,246 credential and 3,875 connection string findings
 * across 321 sessions, and one session with 216.
 */
describe("secret scanner precision", () => {
  const result = measure();

  it("finds every planted secret", () => {
    expect(result.missed).toEqual([]);
    expect(result.recall).toBe(1);
  });

  it("flags nothing in code, config, placeholders or prose", () => {
    expect(result.falsePositives).toEqual([]);
    expect(result.precision).toBe(1);
  });

  it("holds up on a corpus it was not tuned on", () => {
    // Measured when this was written: 10 of 10 found, 11 findings. The one
    // false positive is a timestamp under `password_updated_at`. Before the
    // value checks this corpus drew 25 findings, a precision of 0.4.
    const heldOut = measure(HELD_OUT_SECRETS, HELD_OUT_BAIT);
    expect(heldOut.recall).toBe(1);
    expect(heldOut.precision).toBeGreaterThanOrEqual(0.9);
  });
});
