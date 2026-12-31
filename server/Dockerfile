# syntax=docker/dockerfile:1.7
ARG MEMOAR_POTION=1
FROM scratch AS potion-0
COPY server/POTION-LICENSE /potion/LICENSE

FROM potion-0 AS potion-1
ADD --chmod=0444 --checksum=sha256:2a6ac0e9aaa356a68a5688070db78fc3a464fefe85d2f06a1905ce3718687553 https://huggingface.co/minishlab/potion-base-8M/resolve/bf8b056651a2c21b8d2565580b8569da283cab23/config.json /potion/config.json
ADD --chmod=0444 --checksum=sha256:f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2 https://huggingface.co/minishlab/potion-base-8M/resolve/bf8b056651a2c21b8d2565580b8569da283cab23/model.safetensors /potion/model.safetensors
ADD --chmod=0444 --checksum=sha256:6725995e3ab3039857ff5bd99178a7cdf42863abb04449e7bb31feb1f55fe567 https://huggingface.co/minishlab/potion-base-8M/resolve/bf8b056651a2c21b8d2565580b8569da283cab23/tokenizer_config.json /potion/tokenizer_config.json
ADD --chmod=0444 --checksum=sha256:e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50 https://huggingface.co/minishlab/potion-base-8M/resolve/bf8b056651a2c21b8d2565580b8569da283cab23/tokenizer.json /potion/tokenizer.json

FROM potion-${MEMOAR_POTION} AS model

# Multilingual embedder and reranker, selected at runtime with
# MEMOAR_EMBEDDINGS_PROVIDER=embeddinggemma and MEMOAR_RERANKER=gte-multilingual.
# Digests match server/src/search/local-models.ts. MEMOAR_LOCAL_MODELS=0 builds
# an image without them (about 550 MB smaller).
ARG MEMOAR_LOCAL_MODELS=1
FROM scratch AS local-models-0
COPY server/LOCAL-MODELS-NOTICE /models/NOTICE

FROM local-models-0 AS local-models-1
ARG GEMMA=https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX/resolve/5090578d9565bb06545b4552f76e6bc2c93e4a66
ADD --chmod=0444 --checksum=sha256:ad1dfee81a70f7944b9b9d1cc6e48075b832881cf33fab2f2b248be78f3f0043 ${GEMMA}/onnx/model_q4.onnx /models/embeddinggemma/model_q4.onnx
ADD --chmod=0444 --checksum=sha256:599962c3143b040de2dd05e5975be3e9091dd067cacc6a8f7186e3203bab9e02 ${GEMMA}/onnx/model_q4.onnx_data /models/embeddinggemma/model_q4.onnx_data
ADD --chmod=0444 --checksum=sha256:4dda02faaf32bc91031dc8c88457ac272b00c1016cc679757d1c441b248b9c47 ${GEMMA}/tokenizer.json /models/embeddinggemma/tokenizer.json
ADD --chmod=0444 --checksum=sha256:3ca953eea6c3c9fcda9cf3df22949ff18b216f7c74bd6459230f3f1013953f3a ${GEMMA}/tokenizer_config.json /models/embeddinggemma/tokenizer_config.json
ARG GTE=https://huggingface.co/onnx-community/gte-multilingual-reranker-base/resolve/ee64367e35a2db0da46bb6497e13a18f8bd585cb
ADD --chmod=0444 --checksum=sha256:ccf51dba7f8aa9205753761cfaa68c55f741792501463a3bf25d7e5bcdac7c35 ${GTE}/onnx/model_quantized.onnx /models/gte-multilingual-reranker/model_quantized.onnx
ADD --chmod=0444 --checksum=sha256:3ffb37461c391f096759f4a9bbbc329da0f36952f88bab061fcf84940c022e98 ${GTE}/tokenizer.json /models/gte-multilingual-reranker/tokenizer.json
ADD --chmod=0444 --checksum=sha256:6f00514620aff01ba8b7291b2394e98daca5be264cb743805232d9ae27494b2a ${GTE}/tokenizer_config.json /models/gte-multilingual-reranker/tokenizer_config.json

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
