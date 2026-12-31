import { Tokenizer } from "@huggingface/tokenizers";
import type { EmbeddingProvider } from "./embeddings.js";
import { readVerified, readVerifiedJson, type ModelDigests } from "./model-files.js";
import { fitDimensions } from "./onnx-embedding-provider.js";
import { StaticTokenTable } from "./static-embeddings.js";

// MinishLab potion-multilingual-128M, revision 73908c3438cf03b6a01bcb9611d62b23d0726f08,
// MIT. Static like potion-base-8M, with the bge-m3 vocabulary. Not part of the
// image: mount the four files and set MEMOAR_EMBEDDINGS_DIR.
export const POTION_MULTILINGUAL_DIGESTS: ModelDigests = {
  "config.json": "595e4cab2093732efd5dbe084fd5c1826b5eea693b73b4c1fd971672867d2e54",
  "model.safetensors": "14b5eb39cb4ce5666da8ad1f3dc6be4346e9b2d601c073302fa0a31bf7943397",
  "tokenizer.json": "19f1909063da3cfe3bd83a782381f040dccea475f4816de11116444a73e1b6a1",
  "tokenizer_config.json": "bd0e8c3a56aeac5078a6445e6b04425cd17b41bcc8d382ae925b5dbca287f8eb",
};

/** A pinned Model2Vec model, padded with zeros to the column width. */
export class StaticEmbeddingProvider implements EmbeddingProvider {
  private readonly table: StaticTokenTable;

  constructor(dir: string, digests: ModelDigests, readonly dimensions: number) {
    readVerified(dir, "config.json", digests);
    const tokenizerJson = readVerifiedJson(dir, "tokenizer.json", digests);
    const tokenizer = new Tokenizer(tokenizerJson, readVerifiedJson(dir, "tokenizer_config.json", digests));
    this.table = new StaticTokenTable(readVerified(dir, "model.safetensors", digests), tokenizer, tokenizerJson);
    if (this.table.width > dimensions) throw new Error(`static model needs vector(${this.table.width}) or wider`);
  }

  embed(text: string): Promise<readonly number[]> {
    try {
      return Promise.resolve(fitDimensions(this.table.embed(text), this.dimensions, []));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }
}
