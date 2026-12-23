import { raw, type RequestHandler } from "express";

const MIB = 1024 * 1024;

// Keep large imports opt-in. The regular parser still handles requests with
// unknown or compressed lengths and every other source at its normal limit.
export function artifactBody(normalLimit: number, requested: number): RequestHandler {
  const ordinary = raw({ type: "application/octet-stream", limit: normalLimit });
  const extended = Math.min(requested, 448 * MIB);
  if (!Number.isSafeInteger(extended) || extended <= normalLimit) return ordinary;
  const large = raw({ type: "application/octet-stream", limit: extended, inflate: false });
  let reserved = 0;
  return (req, res, next) => {
    if (req.method !== "PUT") return ordinary(req, res, next);
    const length = Number(req.get("content-length"));
    const plain = !req.get("content-encoding") && Number.isSafeInteger(length) && length > 0;
    const source = req.get("x-memoar-source");
    const eligible = plain && (source === "claude-code" || source === "codex") && length <= extended;
    // A buffered upload briefly holds both the chunks and the merged buffer.
    // Backpressure applies until the storage write has finished or disconnected.
    const bytes = plain ? Math.min(length, extended) : normalLimit;
    if (reserved + bytes > extended + 32 * MIB) {
      res.set("Retry-After", "30").status(429).end();
      return;
    }
    reserved += bytes;
    res.once("close", () => { reserved -= bytes; });
    const parse = eligible && length > normalLimit ? large : ordinary;
    parse(req, res, next);
  };
}
