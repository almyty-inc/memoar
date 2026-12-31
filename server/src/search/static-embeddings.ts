import { endianness } from "node:os";
import { Tokenizer } from "@huggingface/tokenizers";

interface TensorHeader {
  dtype: string;
  shape: [number, number];
  data_offsets: [number, number];
}

/**
 * A Model2Vec static model: one F32 embedding row per token, averaged and
 * normalized. Reads the safetensors header instead of assuming offsets, so
 * the same code serves potion models of any vocabulary and width.
 */
export class StaticTokenTable {
  readonly width: number;
  private readonly rows: number;
  private readonly table: Float32Array;
  private readonly skip: ReadonlySet<number>;

  constructor(weights: Buffer, private readonly tokenizer: Tokenizer, tokenizerJson: object) {
    if (endianness() !== "LE") throw new Error("static_embeddings_require_little_endian");
    const headerLength = Number(weights.readBigUInt64LE(0));
    const header = JSON.parse(weights.subarray(8, 8 + headerLength).toString("utf8")) as Record<string, TensorHeader>;
    const tensor = header.embeddings;
    if (tensor?.dtype !== "F32" || tensor.shape.length !== 2) throw new Error("static_embeddings_unsupported_tensor");
    const [rows, width] = tensor.shape;
    const start = 8 + headerLength + tensor.data_offsets[0];
    if (tensor.data_offsets[1] - tensor.data_offsets[0] !== rows * width * 4 || start + rows * width * 4 > weights.length) {
      throw new Error("static_embeddings_bad_layout");
    }
    // Copy when the tensor is not 4-byte aligned inside the buffer.
    const aligned = (weights.byteOffset + start) % 4 === 0
      ? weights
      : Buffer.from(weights.subarray(start, start + rows * width * 4));
    const offset = aligned === weights ? weights.byteOffset + start : aligned.byteOffset;
    this.table = new Float32Array(aligned.buffer, offset, rows * width);
    this.rows = rows;
    this.width = width;
    const added = (tokenizerJson as { added_tokens?: { id: number; special?: boolean }[] }).added_tokens ?? [];
    this.skip = new Set(added.filter((token) => token.special).map((token) => token.id));
  }

  /** Mean of the token rows, unit length. Rejects text with no usable token. */
  embed(text: string): Float32Array {
    const { ids } = this.tokenizer.encode(text.slice(0, 8000), { add_special_tokens: false });
    const vector = new Float32Array(this.width);
    let used = 0;
    for (const id of ids) {
      if (this.skip.has(id) || id >= this.rows) continue;
      const start = id * this.width;
      for (let i = 0; i < this.width; i++) vector[i] = vector[i]! + this.table[start + i]!;
      used += 1;
    }
    let squares = 0;
    for (const value of vector) squares += value * value;
    const norm = Math.sqrt(squares);
    if (!used || !norm || !Number.isFinite(norm)) throw new Error("static_no_usable_tokens");
    for (let i = 0; i < this.width; i++) vector[i] = vector[i]! / norm;
    return vector;
  }
}
