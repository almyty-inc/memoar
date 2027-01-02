# Search inside Memoar

Search ranks and quotes passages, not whole sessions. Each session is cut into
passages of about 1,500 characters that cover all of it, so a decision made
in turn 3,000 of a long agent session is found and quoted from turn 3,000.
Passages hold user and assistant prose, the head of tool output, reasoning
and diffs, and leave out system prompts and injected setup such as
environment preambles and AGENTS.md copies. No session is left out of search
as a whole.

## Words, in every language

Passage text and queries are normalized the same way: NFKC, lowercase, and
accents, Hebrew points and Arabic short vowels removed. Marks that are letters
in their own script, such as Devanagari or Thai vowels, are kept. Chinese,
Japanese, Korean, Thai and their neighbours are indexed as single characters
and character pairs, and a query in those scripts asks for its pairs. A long
word also matches words that begin with its first three quarters, so
inflected forms find each other without a stemmer for any one language.
Code identifiers are indexed whole, joined and as their parts, so
`sessionListStats`, `session_list_stats` and `server/src/search/backends.ts`
match their parts and each other.

A query first asks for every term in one passage. If no passage has them
all, it asks for any term, weighted by how rare each term is in the archive.
If that finds nothing, it tries the archive's words that look like the
query's longest words, for a misspelled query.

## Semantic search

Set `MEMOAR_EMBEDDINGS_PROVIDER=potion` on both the API and worker to use
[MinishLab potion-base-8M](https://huggingface.co/minishlab/potion-base-8M).
This English model runs on the CPU, and its 256-value vectors are padded
with zeros to 768. Search queries and session text stay in the service. Each passage is embedded with a line naming its session (title,
project, source and date), and a session is ranked by its nearest passage.
Matches below a cosine similarity of 0.3 are dropped. Set
`MEMOAR_SEMANTIC_MIN_SIMILARITY` to change that. In hybrid search a session
only the semantic leg found ranks below the keyword hits at the same position.

The image build downloads a pinned model and tokenizer with SHA-256 checks.
Use `--build-arg MEMOAR_POTION=0` to omit the downloads. To supply those files
separately, mount the four files listed in server/Dockerfile read-only and
set `MEMOAR_EMBEDDINGS_DIR` to that directory. The default is /app/potion.
Use `MEMOAR_TEST_POTION_DIR` for the optional real-model test in server/test/potion.test.ts.

The passage vector column has no fixed dimension, and each vector records the
provider that made it. When the provider changes, the backfill embeds every
passage again. The nearest-neighbour index covers one dimension, set by
`MEMOAR_EMBEDDINGS_DIMENSIONS` when the passage migration ran (768 by
default). A provider of another dimension needs a migration that calls
`passageVectorIndexSql` for its dimension. Until then its searches are exact
scans. A failed embedding leaves keyword search available.

## The passage backfill

Sessions saved before the passage index existed get their passages from the
worker. It starts the backfill when it boots and again every hour, newest
sessions first, one session per transaction, and only one worker replica runs
it at a time. It also rebuilds passages after a change of the passage rules
and embeds passages that lack a vector from the current provider. Stopping it
loses nothing. Until a session has passages, search finds it the old way, by
its first megabyte of text.

To run it by hand, for example with `MEMOAR_PASSAGE_BACKFILL=false` set on the
worker:

```sh
node dist/backfill-passages.js [--tenant <tenantId>] [--batch 25]
```

`MEMOAR_PASSAGE_BACKFILL_INTERVAL_MS` and `MEMOAR_PASSAGE_BACKFILL_PAUSE_MS`
set how often the worker runs it and how long it pauses between batches.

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
  recall than the transformer models. MIT. On a shared one-CPU worker
  EmbeddingGemma embeds about 0.1 passages a second, so an archive of a few
  hundred thousand passages takes weeks. This model takes hours and is what
  memoar.dev runs.

The image includes EmbeddingGemma, potion-multilingual and the gte-multilingual and mmarco-minilm rerankers under
/app/models. Build with `--build-arg MEMOAR_LOCAL_MODELS=0` to leave them out.
To mount Granite or your own copies, place the files pinned in
server/src/search/local-models.ts in a directory and set
`MEMOAR_EMBEDDINGS_DIR`. Every file is checked against its SHA-256 digest
before use. The ONNX Runtime telemetry upload is switched off in process.

A cross-encoder reranker can reorder the best passages. Set
`MEMOAR_RERANKER=gte-multilingual` (or the smaller `mmarco-minilm`) and, if
needed, `MEMOAR_RERANKER_DIR`. `MEMOAR_RERANK_BUDGET_MS` (default 300) caps
each call, `MEMOAR_RERANK_DEPTH` (default 10) sets how many leading results it
may reorder, `MEMOAR_RERANK_THREADS` (default 1) its ONNX Runtime threads and
`MEMOAR_RERANK_MAX_TOKENS` (default 512) the length of each query and passage
pair. When the budget runs out the reranker keeps what it scored and leaves
the rest in their order. It is off by default. For gte-multilingual give the
pod two or four CPUs, as many threads, 128 tokens and about 1 GB more memory.
docs/search.md has the measurements.

Use `MEMOAR_TEST_LOCAL_MODELS` for the optional real-model tests in
server/test/local-models-real.test.ts, and server/test/eval/run-retrieval-eval.ts
to measure candidates on the multilingual evaluation set.

Enabling a provider embeds newly ingested sessions, and the passage backfill
below embeds the existing ones. Each passage vector records its provider, so
vectors from different models are never compared. A failed embedding leaves
keyword search available.
