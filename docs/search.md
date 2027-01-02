# Search

How Memoar ranks sessions for a query, why, and what it was measured on.
Everything runs in process on the CPU, with no external service and no model
download at runtime, in every language and script.

## Pipeline

1. **Passages.** Each session is cut into passages of about 1,500 characters
   (see `server/src/search/passages/build.ts`), indexed with the
   language-neutral `simple` text search configuration after the same
   normalization on both sides: NFKC, lowercase, optional marks removed, code
   identifiers split, and Chinese, Japanese, Korean and Thai runs indexed as
   characters and character pairs.
2. **Lexical leg, BM25.** Every query term is weighted by its BM25 inverse
   document frequency over the archive's passages (Robertson and Zaragoza
   2009), with length normalization (k1 = 1.2, b = 0.75). Term frequency is
   taken as one, because a passage is short and Postgres would otherwise have
   to unpack every matching passage's positions. Passages are found by the
   rarest terms (at most six, none below 35 % of the rarest term's weight), in
   rounds: first the passages holding most of them together, then fewer,
   until a page is full. Every round scores with all terms, so common words
   add their small weight and the rounds merge into one ranking. A session
   ranks by its best passage, plus a small bonus for further matching
   passages and for a title that resembles the query.
   Where Postgres can use the full-text index for the app role, the rounds
   run one after another, each a quick index lookup. Under forced row-level
   security that needs `ts_match_vq` marked leakproof, which only a superuser
   can do (migration `FullTextUnderRls`). Without it every round read the
   whole archive, so search counts each passage's retrieval terms in one
   reading and applies the rounds' threshold to the counts, with the same
   ranking. Check a database with
   `SELECT proleakproof FROM pg_proc WHERE oid = 'ts_match_vq(tsvector, tsquery)'::regprocedure`.
3. **Semantic leg.** The nearest passage vectors (pgvector HNSW), each session
   by its nearest passage, with a minimum cosine similarity of 0.3.
4. **Fusion.** Reciprocal rank fusion (Cormack, Clarke and Büttcher 2009) of
   both legs, with semantic-only hits at half weight. A session both legs
   found ranks above one only a single leg found. Up to 0.7.0 the top five
   lexical hits of a multi-word query were kept ahead of the fusion, which
   cost ranking quality on keyword queries and questions alike (see below).
5. **Reranking, optional.** With `MEMOAR_RERANKER=gte-multilingual` (or the
   weaker `mmarco-minilm`), a multilingual cross encoder (after Nogueira and
   Cho 2019) reads the query with each of the top 10 results' best passage.
   Its order is fused with the first-stage order by reciprocal rank.
   `MEMOAR_RERANK_BUDGET_MS` caps the call: it scores as many leading results
   as the budget affords and leaves the rest in place.
   `MEMOAR_RERANK_DEPTH` (default 10), `MEMOAR_RERANK_THREADS` (default 1)
   and `MEMOAR_RERANK_MAX_TOKENS` (default 512) tune it. Off by default, and
   it needs two or more cores to score ten results in well under a second
   (see "Choosing the reranker" below).
   `memoar_search_rerank_total` counts calls by outcome (full, partial,
   budget, busy, error) and `memoar_search_stage_duration_seconds` times each
   stage.
6. **Highlight.** The window of the best passage where the query's rarest
   terms stand closest together. `pack` quotes the turns of the same passage.

No word list of any language decides what is searched. Words like "the",
"der", "и" or "的" weigh almost nothing because they are in most passages.

## Term statistics

`passage_term_stats` holds, per archive, how many passages contain each lexeme
(lexemes in at least two passages, at most 64 characters), and `passage_stats`
the number of passages and their average length. Both tables force row-level
security like every other table. The worker rebuilds an archive's snapshot
after each passage backfill run when the passage count has moved by more than
a tenth, in one transaction, so searches read the old snapshot until the new
one is complete. A lexeme missing from the snapshot counts as rare. Until the
first snapshot exists, search estimates the same numbers from capped counts
over the passages.

A counter per word maintained on every save was rejected: concurrent saves of
one archive would queue on the rows of common words. Extensions with native
BM25 indexes (ParadeDB `pg_search`, VectorChord-bm25, Timescale
`pg_textsearch`) are not in the `pgvector/pgvector` image and would add a
second index to every self-hosted database, so they were not used.

## Measurements

Two evaluations, both outside the repository because they contain real
archive content:

- **Production archive** (3,101 sessions), through the MCP tool, v0.6.0: 25
  keyword queries and 22 natural-language questions in German, English,
  French, Spanish, Italian, Polish, Russian, Japanese, Chinese, Korean, Arabic
  and Turkish, each with its known session.
- **Local replica** of one laptop's Claude Code and Codex transcripts: 1,538
  sessions, 155,000 passages, Postgres limited to one CPU, potion-multilingual
  vectors, 22 questions in seven languages and 8 keyword queries.

Production, v0.6.0 (before this ranking): keyword queries recall@5 0.92, MRR
0.76, nDCG@10 0.80. Questions recall@5 0.45, MRR 0.41, nDCG@10 0.44. Server
time p50 1.7 s, p95 8.6 s, 18.5 kB per ten-row MCP answer.

Local replica, hybrid, same queries for every row. Latency is over all 30
queries, warm, Postgres on one CPU, the reranker on one thread:

| Stage | Questions MRR | Questions recall@5 | Keywords MRR | Highlight holds the answer | p50 | p95 |
| --- | --- | --- | --- | --- | --- | --- |
| v0.6.0 | 0.58 | 0.73 | 0.90 | 9 of 20 | 198 ms | 669 ms |
| BM25 rounds, best-passage highlight | 0.51 | 0.64 | 0.94 | 15 of 20 | 98 ms | 278 ms |
| + reranker, 300 ms budget | 0.62 | 0.68 | 0.92 | 17 of 22 | 432 ms | 824 ms |
| + reranker, 600 ms budget | 0.64 | 0.73 | 0.92 | 17 of 22 | 747 ms | 1,065 ms |
| + reranker, all 30 scored, rank fusion | 0.66 | 0.77 | 0.92 | 17 of 22 | 1,164 ms | 1,425 ms |
| + reranker, all 30 scored, its order alone | 0.75 | 0.77 | 0.81 | 17 of 22 | 1,127 ms | 1,593 ms |

The semantic leg alone (potion-multilingual) reached MRR 0.33 on the
questions and 0.23 on keywords. Questions that share no words with the answer
(a Japanese or Russian question about an English passage) are still missed:
the static embedder is too weak for them, which is what a stronger dense
model would address. The ranking alone trades a little question MRR for
keyword precision, speed and correct highlights, and the reranker more than
recovers it. Rank fusion keeps keyword precision that the cross encoder's own
order loses.

Building the statistics snapshot of the replica took 12.6 s and 42 MB (326,000
lexemes for 155,000 passages, whose table and indexes take 874 MB).

The repository carries a synthetic multilingual question fixture
(`server/test/fixtures/nl-questions.ts`) that the v0.6.0 ranking fails and
this one passes, with and without a statistics snapshot.

### After 0.7.0: a replica of the production archive

Production search got worse after 0.7.0: MRR over the 47 production queries
fell from 0.60 to 0.54 and server p50 rose from 1.7 s to 2.6 s. The local
replica above did not show it, because it held only one laptop's coding
sessions, none of the web chats most questions are about, and its database
had the leakproof `@@` that production lacks.

A second replica holds the production archive's 2,992 web chats and 109 of its
116 coding sessions, read through the API, plus 1,390 sub-agent transcripts
from the same laptop in place of the sub-agent sessions that `list_sessions`
does not return: 4,491 sessions and 150,523 passages. The same 47 queries
with their known sessions (25 keyword queries, 22 questions in 12 languages),
Postgres on one CPU without the leakproof `@@`, the reranker on one thread.
v0.6.0 on it gives keyword recall@5 0.88 as in production.

| Version | All recall@5 / MRR / nDCG@10 | Keywords recall@5 / MRR | Questions recall@5 / MRR |
| --- | --- | --- | --- |
| v0.6.0 | 0.66 / 0.51 / 0.56 | 0.88 / 0.67 | 0.41 / 0.32 |
| v0.7.0 | 0.72 / 0.51 / 0.58 | 0.92 / 0.64 | 0.50 / 0.36 |
| v0.7.0, reranker 300 ms | 0.74 / 0.54 / 0.59 | 0.96 / 0.65 | 0.50 / 0.41 |
| plain fusion, rounds in one reading | 0.74 / 0.59 / 0.63 | 0.96 / 0.71 | 0.50 / 0.45 |
| the same, reranker 300 ms | 0.70 / 0.60 / 0.64 | 0.88 / 0.73 | 0.50 / 0.46 |

Latency of hybrid search, the three versions run in turn on every query,
three times, median per query, on a machine busy with other work: v0.6.0
p50 1,129 ms, p95 13,413 ms, mean 4,115 ms. v0.7.0 p50 2,716 ms, p95
5,486 ms, mean 2,865 ms. Plain fusion with the rounds in one reading p50
1,386 ms, p95 2,108 ms, mean 1,382 ms. With the leakproof `@@` the same three
take 78, 147 and 171 ms at p50. What each change did:

- Holding the top five lexical hits ahead of the fusion cost the most: plain
  fusion alone took 0.7.0 from MRR 0.51 to 0.59.
- Without a leakproof `@@` every BM25 round read the whole archive, about a
  second each. Counting the retrieval terms in one reading gives the same
  ranking, p50 close to 0.6.0 and p95 down from 5.5 s to 2.1 s.
- A Korean question found nothing lexically in 0.7.0: its rarest terms were
  character pairs no passage holds, which the statistics count as rare.
  When the rarest terms find nothing and no spelling correction does, the
  next rarest are tried.
- The reranker with a 300 ms budget scored 6 of 30 candidates on one core
  and never all of them. It added 0.01 MRR, lost two keyword queries from
  the top five and 70 to 250 ms. Scoring all 30 took 1.3 s for 0.03 MRR.
- Fewer bonus points for sessions with many matching passages, or weaker
  length normalization, did not help.

### Choosing the reranker

gte-multilingual on the top 10, fused by rank, is the only variant that
clearly improved questions without losing keyword queries. It needs two or
more cores. On the same replica and 47 queries, with the first stage of the
current ranking, each model scored every candidate offline, one thread, pairs
capped at 128 tokens. The cost per pair was measured on an Apple M2 Pro core
while the machine ran other work, so read it as relative.

| Variant | All R@5 / MRR / nDCG@10 | Keywords R@5 / MRR | Questions R@5 / MRR | ms per pair |
| --- | --- | --- | --- | --- |
| no reranker | 0.74 / 0.59 / 0.64 | 0.96 / 0.72 | 0.50 / 0.45 | |
| mmarco-minilm, top 10 | 0.77 / 0.60 / 0.64 | 0.96 / 0.76 | 0.55 / 0.41 | 33 |
| gte-multilingual, top 10 | 0.77 / 0.65 / 0.68 | 0.96 / 0.77 | 0.55 / 0.52 | 116 |
| gte-multilingual, top 10, its order alone | 0.74 / 0.60 / 0.64 | 0.92 / 0.69 | 0.55 / 0.49 | 116 |
| bge-reranker-v2-m3, top 10 | 0.77 / 0.59 / 0.63 | 0.96 / 0.70 | 0.55 / 0.47 | 300 |
| jina-reranker-v2-base-multilingual, top 10 | 0.77 / 0.58 / 0.63 | 0.96 / 0.73 | 0.55 / 0.41 | 101 |
| hs-rerank-1, top 10 | 0.77 / 0.60 / 0.65 | 0.96 / 0.72 | 0.55 / 0.47 | 47 |
| 30 per leg, no reranker | 0.70 / 0.57 / 0.62 | 0.88 / 0.68 | 0.50 / 0.45 | |
| 30 per leg, mmarco-minilm, all 30 | 0.81 / 0.59 / 0.65 | 0.96 / 0.71 | 0.64 / 0.46 | 33 |
| 30 per leg, gte-multilingual, all 30 | 0.77 / 0.66 / 0.70 | 0.92 / 0.77 | 0.59 / 0.53 | 116 |

The server code with its budget, end to end on the same queries, pairs
capped at 128 tokens, on the same busy machine (load average 50 to 120 on 10
cores):

| Setting | All R@5 / MRR / nDCG@10 | Keywords R@5 / MRR | Questions R@5 / MRR | Scored, p50 | Rerank p50 / p95 |
| --- | --- | --- | --- | --- | --- |
| no reranker | 0.74 / 0.59 / 0.63 | 0.96 / 0.71 | 0.50 / 0.45 | | |
| mmarco-minilm, 1 thread, 400 ms | 0.77 / 0.59 / 0.64 | 0.96 / 0.76 | 0.55 / 0.41 | 10 | 316 / 424 ms |
| gte-multilingual, 1 thread, 800 ms | 0.74 / 0.64 / 0.67 | 0.96 / 0.79 | 0.50 / 0.48 | 5 | 720 / 1,083 ms |
| gte-multilingual, 2 threads, 900 ms | 0.77 / 0.65 / 0.68 | 0.96 / 0.77 | 0.55 / 0.52 | 10 | 664 / 923 ms |
| gte-multilingual, 4 threads, 600 ms | 0.74 / 0.64 / 0.67 | 0.96 / 0.79 | 0.50 / 0.48 | 6 | 525 / 1,093 ms |

The four-thread run met a load average above 85 and got no more done than
two threads. Its per-pair cost offline was 39 ms, which fits all ten in about
400 ms on free cores.

gte-multilingual moved 9 queries up and 3 down, mmarco-minilm 7 up and 6
down. The questions it cannot help have no known session in the top 10 at all
(Arabic, Spanish, French, Italian, Polish and Russian here). That is a recall
problem of the first stage.

- **Depth.** The old default fetched 30 results per leg for the reranker. The
  deeper lists alone changed the fused top 10 and cost keyword recall@5 0.96
  to 0.88, which is most of the loss measured in 0.7.0. At depth 10 the first
  stage is the same as without a reranker.
- **Pair length.** Titles plus best-passage excerpts are 101 tokens at the
  median and 183 at most. 128 tokens saves about 10 to 25 percent, because
  batches pad to their longest pair, and left quality within one query.
- **Threads.** gte-multilingual per pair: 116 ms on one thread, 63 ms on two,
  39 ms on four. mmarco-minilm: 33, 21 and 16 ms. CPU time per pair grows
  with threads (gte 108, 118, 137 ms), so a thread only pays with a free core.
- **Quantization.** All candidates are already int8 ONNX graphs.
- **Memory.** Loading adds about 1 GB of resident memory for gte-multilingual
  and 0.55 GB for mmarco-minilm, more than the files (341 and 118 MB): ONNX
  Runtime keeps the 250,000-token embedding table as 32-bit floats.
- **Licences.** gte-multilingual, bge-reranker-v2-m3 and mmarco-minilm are
  Apache-2.0, hs-rerank-1 is MIT. jina-reranker-v2-base-multilingual is
  CC-BY-NC-4.0, which rules out commercial use, so it is not offered.

## References

- S. Robertson and H. Zaragoza, "The Probabilistic Relevance Framework: BM25
  and Beyond", Foundations and Trends in Information Retrieval, 2009.
- G. Cormack, C. Clarke and S. Büttcher, "Reciprocal Rank Fusion outperforms
  Condorcet and individual Rank Learning Methods", SIGIR 2009.
- R. Nogueira and K. Cho, "Passage Re-ranking with BERT", arXiv:1901.04085, 2019.
- L. Bonifacio et al., "mMARCO: A Multilingual Version of the MS MARCO Passage
  Ranking Dataset", arXiv:2108.13897, 2021. Model:
  cross-encoder/mmarco-mMiniLMv2-L12-H384-v1.
- X. Zhang et al., "mGTE: Generalized Long-Context Text Representation and
  Reranking Models for Multilingual Text Retrieval", arXiv:2407.19669, 2024.
  Model: Alibaba-NLP/gte-multilingual-reranker-base.
- MinishLab, potion-multilingual-128M, a Model2Vec static embedding model.
