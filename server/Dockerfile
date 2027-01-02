# syntax=docker/dockerfile:1.7
ARG MEMOAR_POTION=1
ARG MEMOAR_LOCAL_MODELS=1
FROM scratch AS potion-0
COPY server/POTION-LICENSE /potion/LICENSE

FROM potion-0 AS potion-1
ADD --chmod=0444 --checksum=sha256:2a6ac0e9aaa356a68a5688070db78fc3a464fefe85d2f06a1905ce3718687553 https://huggingface.co/minishlab/potion-base-8M/resolve/bf8b056651a2c21b8d2565580b8569da283cab23/config.json /potion/config.json
ADD --chmod=0444 --checksum=sha256:f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2 https://huggingface.co/minishlab/potion-base-8M/resolve/bf8b056651a2c21b8d2565580b8569da283cab23/model.safetensors /potion/model.safetensors
ADD --chmod=0444 --checksum=sha256:6725995e3ab3039857ff5bd99178a7cdf42863abb04449e7bb31feb1f55fe567 https://huggingface.co/minishlab/potion-base-8M/resolve/bf8b056651a2c21b8d2565580b8569da283cab23/tokenizer_config.json /potion/tokenizer_config.json
ADD --chmod=0444 --checksum=sha256:e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50 https://huggingface.co/minishlab/potion-base-8M/resolve/bf8b056651a2c21b8d2565580b8569da283cab23/tokenizer.json /potion/tokenizer.json

FROM potion-${MEMOAR_POTION} AS model

# Multilingual embedder and reranker, selected at runtime with
# MEMOAR_EMBEDDINGS_PROVIDER=embeddinggemma and MEMOAR_RERANKER=mmarco-minilm
# or gte-multilingual. Digests match server/src/search/local-models.ts.
# MEMOAR_LOCAL_MODELS=0 builds an image without them (about 700 MB smaller). The ARG is declared at the
# top because FROM lines only see global build arguments.
FROM scratch AS local-models-0
COPY server/LOCAL-MODELS-NOTICE /models/NOTICE

# The notice copies create the model directories with search permission.
# ADD --chmod would create them read-only and unsearchable.
FROM local-models-0 AS local-models-common
COPY server/LOCAL-MODELS-NOTICE /models/embeddinggemma/NOTICE
COPY server/LOCAL-MODELS-NOTICE /models/mmarco-minilm/NOTICE
ARG GEMMA=https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX/resolve/5090578d9565bb06545b4552f76e6bc2c93e4a66
ADD --chmod=0444 --checksum=sha256:ad1dfee81a70f7944b9b9d1cc6e48075b832881cf33fab2f2b248be78f3f0043 ${GEMMA}/onnx/model_q4.onnx /models/embeddinggemma/model_q4.onnx
ADD --chmod=0444 --checksum=sha256:599962c3143b040de2dd05e5975be3e9091dd067cacc6a8f7186e3203bab9e02 ${GEMMA}/onnx/model_q4.onnx_data /models/embeddinggemma/model_q4.onnx_data
ADD --chmod=0444 --checksum=sha256:4dda02faaf32bc91031dc8c88457ac272b00c1016cc679757d1c441b248b9c47 ${GEMMA}/tokenizer.json /models/embeddinggemma/tokenizer.json
ADD --chmod=0444 --checksum=sha256:3ca953eea6c3c9fcda9cf3df22949ff18b216f7c74bd6459230f3f1013953f3a ${GEMMA}/tokenizer_config.json /models/embeddinggemma/tokenizer_config.json
# Static multilingual embedder, MEMOAR_EMBEDDINGS_PROVIDER=potion-multilingual.
# Hundreds of passages per CPU second, so a whole archive is embedded in hours
# on a small worker where EmbeddingGemma would take weeks. MIT.
COPY server/POTION-LICENSE /models/potion-multilingual/LICENSE
ARG POTION_ML=https://huggingface.co/minishlab/potion-multilingual-128M/resolve/73908c3438cf03b6a01bcb9611d62b23d0726f08
ADD --chmod=0444 --checksum=sha256:595e4cab2093732efd5dbe084fd5c1826b5eea693b73b4c1fd971672867d2e54 ${POTION_ML}/config.json /models/potion-multilingual/config.json
ADD --chmod=0444 --checksum=sha256:14b5eb39cb4ce5666da8ad1f3dc6be4346e9b2d601c073302fa0a31bf7943397 ${POTION_ML}/model.safetensors /models/potion-multilingual/model.safetensors
ADD --chmod=0444 --checksum=sha256:19f1909063da3cfe3bd83a782381f040dccea475f4816de11116444a73e1b6a1 ${POTION_ML}/tokenizer.json /models/potion-multilingual/tokenizer.json
ADD --chmod=0444 --checksum=sha256:bd0e8c3a56aeac5078a6445e6b04425cd17b41bcc8d382ae925b5dbca287f8eb ${POTION_ML}/tokenizer_config.json /models/potion-multilingual/tokenizer_config.json
ARG MMARCO=https://huggingface.co/cross-encoder/mmarco-mMiniLMv2-L12-H384-v1/resolve/1427fd652930e4ba29e8149678df786c240d8825
ADD --chmod=0444 --checksum=sha256:62c24cdc13d4c9952d63718d6c9fa4c287974249e16b7ade6d5a85e7bbb75626 ${MMARCO}/tokenizer.json /models/mmarco-minilm/tokenizer.json
ADD --chmod=0444 --checksum=sha256:e7fbfbfa6347b4e414c1cee50d142e2c2f9a895dad68b068ae83a8b564c3837e ${MMARCO}/tokenizer_config.json /models/mmarco-minilm/tokenizer_config.json
# The reranker repository publishes one int8 graph per CPU family.
ADD --chmod=0444 --checksum=sha256:6c2513767fb63d008a4377bef7a7a3555433d9436342bb53e35a3a72ffc52d4b ${MMARCO}/onnx/model_quint8_avx2.onnx /models/mmarco-minilm/model_quint8_avx2.onnx
ADD --chmod=0444 --checksum=sha256:1825907d6c1a9001ff78124780bbde20a614a8c3df3b63409cf3c72c6fe5c8b4 ${MMARCO}/onnx/model_qint8_arm64.onnx /models/mmarco-minilm/model_qint8_arm64.onnx
# Stronger multilingual reranker for pods with two or more CPUs,
# MEMOAR_RERANKER=gte-multilingual. Apache-2.0, int8, 341 MB.
COPY server/LOCAL-MODELS-NOTICE /models/gte-multilingual-reranker/NOTICE
ARG GTE_RERANK=https://huggingface.co/onnx-community/gte-multilingual-reranker-base/resolve/ee64367e35a2db0da46bb6497e13a18f8bd585cb
ADD --chmod=0444 --checksum=sha256:ccf51dba7f8aa9205753761cfaa68c55f741792501463a3bf25d7e5bcdac7c35 ${GTE_RERANK}/onnx/model_quantized.onnx /models/gte-multilingual-reranker/model_quantized.onnx
ADD --chmod=0444 --checksum=sha256:3ffb37461c391f096759f4a9bbbc329da0f36952f88bab061fcf84940c022e98 ${GTE_RERANK}/tokenizer.json /models/gte-multilingual-reranker/tokenizer.json
ADD --chmod=0444 --checksum=sha256:6f00514620aff01ba8b7291b2394e98daca5be264cb743805232d9ae27494b2a ${GTE_RERANK}/tokenizer_config.json /models/gte-multilingual-reranker/tokenizer_config.json

# Keep the graph for the platform being built. The other one is downloaded
# and verified, but it never reaches the image.
FROM node:24-bookworm-slim AS local-models-1
COPY --from=local-models-common /models /models
RUN case "$(node -p 'process.arch')" in \
      arm64) rm /models/mmarco-minilm/model_quint8_avx2.onnx ;; \
      *) rm /models/mmarco-minilm/model_qint8_arm64.onnx ;; \
    esac

FROM local-models-${MEMOAR_LOCAL_MODELS} AS local-models

# Debian, not Alpine: the ONNX Runtime binaries are linked against glibc and
# do not load on musl, not even with gcompat.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY server/package.json server/package.json
# Skip the optional CUDA download. Inference here is CPU only.
RUN ONNXRUNTIME_NODE_INSTALL=skip npm ci --workspace @memoar/server --include-workspace-root
COPY server server
COPY contracts contracts
RUN npm run build --workspace @memoar/server
# Keep only the ONNX Runtime binary for this platform (about 250 MB of others).
RUN keep="linux/$(node -p 'process.arch')" \
  && for dir in node_modules/onnxruntime-node/bin/napi-v6/*/*; do \
       case "$dir" in *"$keep") ;; *) rm -rf "$dir" ;; esac; \
     done

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
# Official ONNX Runtime builds upload telemetry to Microsoft unless this is
# set before the runtime initializes. The server also forces it in process.
ENV ORT_DISABLE_TELEMETRY=1
# The commit the image was built from, reported by /health next to the product
# version. build-publish passes the Git SHA.
ARG MEMOAR_COMMIT=unknown
ENV MEMOAR_COMMIT=$MEMOAR_COMMIT
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server/node_modules ./node_modules
COPY --from=build /app/server/package.json ./package.json
COPY --from=build /app/server/dist ./dist
COPY --from=build /app/contracts ./contracts
COPY --from=model /potion ./potion
COPY --from=local-models /models ./models
# Where MEMOAR_ERROR_STATE_PATH points. Created here, owned by the user the
# process runs as: Docker gives a fresh named volume the ownership of the
# directory it is mounted over, and a root-owned one leaves the process unable
# to write its own state — which fails quietly, because a service must not stop
# serving the archive over a statistics file it could not save.
RUN mkdir -p /var/lib/memoar && chown node:node /var/lib/memoar
USER node
EXPOSE 4000
CMD ["node", "dist/main.js"]
