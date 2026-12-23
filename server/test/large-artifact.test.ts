import express from "express";
import { once } from "node:events";
import { expect, it } from "vitest";
import { artifactBody } from "../src/ingest/artifact-body.js";
import { SecretScanner } from "../src/ingest/detection.js";
import { SECRET_PATTERNS } from "../src/redaction.js";

it.each(["\n", "\r\n"])("keeps Unicode offsets, masks and custom matches across JSONL chunks (%j)", (newline) => {
  const key = ["sk", "live", "abcdefghijklmnopqrstuvwx"].join("_");
  const rows = [
    { text: "📂" + key },
    { text: "x".repeat(2 * 1024 * 1024) + " end" },
    { text: "start " + key },
  ];
  const bytes = Buffer.from(rows.map((row) => JSON.stringify(row)).join(newline));
  const scanner = new SecretScanner();
  const whole = scanner.scan(bytes);
  expect(whole).toHaveLength(2);
  expect(scanner.scanJsonLines(bytes, SECRET_PATTERNS)).toEqual(whole);
  const hits = scanner.scanJsonLines(bytes, [{ kind: "custom", expression: /end.*\r?\n.*start/g }]);
  expect(hits).toHaveLength(1);
});

it("extends only uncompressed coding uploads and honors both ceilings", async () => {
  const app = express();
  app.use(artifactBody(8, 16));
  app.put("/", (_req, res) => { res.sendStatus(201); });
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const send = async (source: string, count: number) => {
      const result = await fetch("http://127.0.0.1:" + address.port, {
        method: "PUT",
        headers: { "content-type": "application/octet-stream", "x-memoar-source": source },
        body: "a".repeat(count),
      });
      await result.text();
      return result.status;
    };
    expect(await send("other", 8)).toBe(201);
    expect(await send("other", 9)).toBe(413);
    expect(await send("codex", 16)).toBe(201);
    expect(await send("claude-code", 16)).toBe(201);
    expect(await send("codex", 17)).toBe(413);
  } finally {
    server.close();
  }
});
