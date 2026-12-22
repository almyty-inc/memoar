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

FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY server/package.json server/package.json
RUN npm ci --workspace @memoar/server --include-workspace-root
COPY server server
COPY contracts contracts
RUN npm run build --workspace @memoar/server

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server/node_modules ./node_modules
COPY --from=build /app/server/package.json ./package.json
COPY --from=build /app/server/dist ./dist
COPY --from=build /app/contracts ./contracts
COPY --from=model /potion ./potion
# Where MEMOAR_ERROR_STATE_PATH points. Created here, owned by the user the
# process runs as: Docker gives a fresh named volume the ownership of the
# directory it is mounted over, and a root-owned one leaves the process unable
# to write its own state — which fails quietly, because a service must not stop
# serving the archive over a statistics file it could not save.
RUN mkdir -p /var/lib/memoar && chown node:node /var/lib/memoar
USER node
EXPOSE 4000
CMD ["node", "dist/main.js"]
