import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { endianness } from "node:os";
import { join } from "node:path";
import { Tokenizer } from "@huggingface/tokenizers";
import type { EmbeddingProvider } from "./embeddings.js";

// MinishLab potion-base-8M, revision bf8b056651a2c21b8d2565580b8569da283cab23.
// Pin the tokenizer and the exact tensor layout together, including for
// mounted model directories. No inference requests leave the process.
const digests = {
  "config.json": "2a6ac0e9aaa356a68a5688070db78fc3a464fefe85d2f06a1905ce3718687553",
  "model.safetensors": "f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2",
  "tokenizer_config.json": "6725995e3ab3039857ff5bd99178a7cdf42863abb04449e7bb31feb1f55fe567",
  "tokenizer.json": "e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50"
} as const;

function verified(dir: string, name: keyof typeof digests): Buffer {
  const bytes = readFileSync(join(dir, name));
  if (createHash("sha256").update(bytes).digest("hex") !== digests[name]) {
    throw new Error("potion_model_checksum_mismatch: " + name);
  }
  return bytes;
}

export class PotionEmbeddingProvider implements EmbeddingProvider {
  readonly dimensions = 768;
  private readonly table: Float32Array;
  private readonly tokenizer: Tokenizer;

  constructor(dir: string) {
    if (endianness() !== "LE") throw new Error("potion_requires_little_endian");
    verified(dir, "config.json");
    const weights = verified(dir, "model.safetensors");
    // The pinned file contains one [29528,256] F32 tensor after an 8-byte
    // length and 80-byte header. Zero padding preserves cosine in vector(768).
    this.table = new Float32Array(weights.buffer, weights.byteOffset + 88, 29528 * 256);
    this.tokenizer = new Tokenizer(
      JSON.parse(verified(dir, "tokenizer.json").toString("utf8")) as object,
      JSON.parse(verified(dir, "tokenizer_config.json").toString("utf8")) as object,
    );
  }

  embed(text: string): Promise<readonly number[]> {
    const { ids } = this.tokenizer.encode(text.slice(0, 8000), { add_special_tokens: false });
    const vector = new Array<number>(this.dimensions).fill(0);
    for (const id of ids) {
      if (id < 5) continue; // pad, unknown, cls, sep, mask
      const start = id * 256;
      for (let i = 0; i < 256; i++) vector[i] = vector[i]! + this.table[start + i]!;
    }
    const norm = Math.hypot(...vector);
    if (!norm || !Number.isFinite(norm)) return Promise.reject(new Error("potion_no_usable_tokens"));
    return Promise.resolve(vector.map((value) => value / norm));
  }
}
