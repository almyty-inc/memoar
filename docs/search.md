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
3. **Semantic leg.** The nearest passage vectors (pgvector HNSW), each session
   by its nearest passage, with a minimum cosine similarity of 0.3.
4. **Fusion.** Reciprocal rank fusion (Cormack, Clarke and Büttcher 2009) of
   both legs, with the top five lexical hits of a multi-word query kept ahead
   and semantic-only hits at half weight.
5. **Reranking, optional.** With `MEMOAR_RERANKER=mmarco-minilm`, a
   multilingual cross encoder (mMARCO mMiniLMv2, Bonifacio et al. 2021, after
   Nogueira and Cho 2019) reads the query with each of the top 30 results'
   best passage. Its order is fused with the first-stage order by reciprocal
   rank. `MEMOAR_RERANK_BUDGET_MS` caps the call: it scores as many leading
   results as the budget affords and leaves the rest in place. Off by default.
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

## References

- S. Robertson and H. Zaragoza, "The Probabilistic Relevance Framework: BM25
  and Beyond", Foundations and Trends in Information Retrieval, 2009.
- G. Cormack, C. Clarke and S. Büttcher, "Reciprocal Rank Fusion outperforms
  Condorcet and individual Rank Learning Methods", SIGIR 2009.
- R. Nogueira and K. Cho, "Passage Re-ranking with BERT", arXiv:1901.04085, 2019.
- L. Bonifacio et al., "mMARCO: A Multilingual Version of the MS MARCO Passage
  Ranking Dataset", arXiv:2108.13897, 2021. Model:
  cross-encoder/mmarco-mMiniLMv2-L12-H384-v1.
- MinishLab, potion-multilingual-128M, a Model2Vec static embedding model.
