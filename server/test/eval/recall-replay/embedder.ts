// The replay's encoder: any local embedding endpoint that takes the common
// /v1/embeddings JSON body ({ model, input[] }), named at run time. Vectors are kept
// in the output directory, so a rerun embeds nothing it has embedded before.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EmbeddingProvider } from "../../../src/search/embeddings.js";

export interface EndpointConfig {
  url: string;
  model: string;
  /** Prepended to cues. Some encoders are trained with task prefixes. */
  queryPrefix: string;
  /** Prepended to everything else: spans and statements. */
  passagePrefix: string;
}

const digest = (text: string): string => createHash("sha1").update(text).digest("hex");

export class ReplayEmbedder implements EmbeddingProvider {
  dimensions = 0;
  private readonly vectors = new Map<string, Float32Array>();
  private dirty = false;

  constructor(private readonly config: EndpointConfig, private readonly dir: string) {
    const index = join(dir, "vectors.json");
    if (!existsSync(index)) return;
    const keys = JSON.parse(readFileSync(index, "utf8")) as { dimensions: number; keys: string[] };
    const data = readFileSync(join(dir, "vectors.bin"));
    const all = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
    this.dimensions = keys.dimensions;
    keys.keys.forEach((key, row) => this.vectors.set(key, all.slice(row * keys.dimensions, (row + 1) * keys.dimensions)));
  }

  /** A cue, marked so it gets the query prefix. */
  cue(text: string): string {
    return this.config.queryPrefix + text;
  }

  private input(text: string): string {
    return this.config.queryPrefix && text.startsWith(this.config.queryPrefix) ? text : this.config.passagePrefix + text;
  }

  /** Embeds every text not yet held, in batches. */
  async warm(texts: readonly string[], batch = 64, onProgress?: (done: number, total: number) => void): Promise<void> {
    const missing = [...new Set(texts)].filter((text) => !this.vectors.has(digest(this.input(text))));
    for (let start = 0; start < missing.length; start += batch) {
      const slice = missing.slice(start, start + batch);
      const vectors = await this.request(slice.map((text) => this.input(text)));
      slice.forEach((text, index) => this.vectors.set(digest(this.input(text)), vectors[index]!));
      this.dirty = true;
      onProgress?.(Math.min(start + batch, missing.length), missing.length);
    }
  }

  async embed(text: string): Promise<readonly number[]> {
    const key = digest(this.input(text));
    let vector = this.vectors.get(key);
    if (!vector) {
      vector = (await this.request([this.input(text)]))[0]!;
      this.vectors.set(key, vector);
      this.dirty = true;
    }
    return Array.from(vector);
  }

  private async request(inputs: readonly string[]): Promise<Float32Array[]> {
    const response = await fetch(this.config.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: this.config.model, input: inputs.map((text) => text.slice(0, 8_000)) }),
    });
    if (!response.ok) throw new Error(`embedding endpoint answered ${response.status}`);
    const payload = await response.json() as { data: { embedding: number[]; index: number }[] };
    const rows = [...payload.data].sort((a, b) => a.index - b.index).map((row) => Float32Array.from(row.embedding));
    if (rows.length !== inputs.length) throw new Error("embedding endpoint returned the wrong number of vectors");
    this.dimensions ||= rows[0]!.length;
    return rows;
  }

  save(): void {
    if (!this.dirty) return;
    const keys = [...this.vectors.keys()];
    const all = new Float32Array(keys.length * this.dimensions);
    keys.forEach((key, row) => all.set(this.vectors.get(key)!, row * this.dimensions));
    writeFileSync(join(this.dir, "vectors.bin"), Buffer.from(all.buffer));
    writeFileSync(join(this.dir, "vectors.json"), JSON.stringify({ dimensions: this.dimensions, keys }));
    this.dirty = false;
  }
}
