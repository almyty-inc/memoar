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

The default provider remains disabled. Enabling one embeds newly ingested
sessions. Existing sessions need a backfill. The 256-value vectors are
normalized and padded with zeros for the existing vector(768) column.
Never mix vectors from different models in that column. Before switching a
populated archive to another model, disable semantic search, take a backup,
and rebuild its vector index with the new model. A failed embedding leaves
keyword search available.
