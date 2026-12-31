# Semantic search inside Memoar

Set `MEMOAR_EMBEDDINGS_PROVIDER=potion` on both the API and worker to use
[MinishLab potion-base-8M](https://huggingface.co/minishlab/potion-base-8M).
The English model runs on the CPU. Search queries and session text stay in
the service. It uses the title, summary and up to 8,000 characters in total
from user and assistant prose. It skips thinking and tool blocks. A long
conversation may mention a topic only after this limit. Use lexical search
for literal text and identifiers.

The image build downloads a pinned model and tokenizer with SHA-256 checks.
Use `--build-arg MEMOAR_POTION=0` to omit the downloads. To supply those files
separately, mount the four files listed in server/Dockerfile read-only and
set `MEMOAR_EMBEDDINGS_DIR` to that directory. The default is /app/potion.
Use `MEMOAR_TEST_POTION_DIR` for the optional real-model test in server/test/potion.test.ts.

## Multilingual models

Sessions in other languages, and questions asked in one language about
sessions in another, need a multilingual model. Two run in process on the
CPU through ONNX Runtime:

- `MEMOAR_EMBEDDINGS_PROVIDER=embeddinggemma`: Google EmbeddingGemma 300M with
  4-bit weights, more than 100 languages, 768 dimensions. It also serves
  `MEMOAR_EMBEDDINGS_DIMENSIONS` of 512, 256 or 128. Gemma Terms of Use.
- `MEMOAR_EMBEDDINGS_PROVIDER=arctic-embed-m-v2`: Snowflake Arctic Embed M
  v2.0, int8, 768 dimensions (or 256). Apache-2.0. Recall and speed close to
  EmbeddingGemma, with about twice its memory (1.5 GB peak while batching).
  Not in the image: mount its pinned files.
- `MEMOAR_EMBEDDINGS_PROVIDER=granite-multilingual`: IBM Granite Embedding 107M
  multilingual, 384 dimensions padded to 768. Apache-2.0. About four times
  faster than EmbeddingGemma, with lower recall across languages.
- `MEMOAR_EMBEDDINGS_PROVIDER=potion-multilingual`: MinishLab
  potion-multilingual-128M, a static model like the default with the bge-m3
  vocabulary. Embeds hundreds of passages per second, with clearly lower
  recall than the transformer models. MIT. Not in the image: mount its four
  pinned files (server/src/search/static-provider.ts).

The image includes EmbeddingGemma and the mmarco-minilm reranker under
/app/models. Build with `--build-arg MEMOAR_LOCAL_MODELS=0` to leave them out.
To mount Granite or your own copies, place the files pinned in
server/src/search/local-models.ts in a directory and set
`MEMOAR_EMBEDDINGS_DIR`. Every file is checked against its SHA-256 digest
before use. The ONNX Runtime telemetry upload is switched off in process.

A cross-encoder reranker can reorder the best passages. Set
`MEMOAR_RERANKER=mmarco-minilm` (or `gte-multilingual` from a mounted directory) and, if needed,
`MEMOAR_RERANKER_DIR`. `MEMOAR_RERANK_BUDGET_MS` (default 300) caps each call.
On one CPU the budget covers only a few passages, so the reranker scores as
many of the leading results as fit and leaves the rest in their order. It is
off by default.

Use `MEMOAR_TEST_LOCAL_MODELS` for the optional real-model tests in
server/test/local-models-real.test.ts, and server/test/eval/run-retrieval-eval.ts
to measure candidates on the multilingual evaluation set.

The default provider remains disabled. Enabling one embeds newly ingested
sessions. Existing sessions need a backfill. The 256-value vectors are
normalized and padded with zeros for the existing vector(768) column.
Never mix vectors from different models in that column. Before switching a
populated archive to another model, disable semantic search, take a backup,
and rebuild its vector index with the new model. A failed embedding leaves
keyword search available.
