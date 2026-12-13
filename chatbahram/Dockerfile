# Single service: builds the chat app and the API, then runs both on one port.
FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
RUN corepack enable

WORKDIR /app
COPY . .

RUN corepack pnpm install --frozen-lockfile
RUN PORT=8080 BASE_PATH=/ corepack pnpm --filter @workspace/chat-bhrm run build \
 && corepack pnpm --filter @workspace/api-server run build

ENV NODE_ENV=production
ENV PORT=10000
ENV BASE_PATH=/
EXPOSE 10000
CMD ["sh", "-c", "corepack pnpm --filter @workspace/db run push-force && node artifacts/api-server/dist/index.mjs"]
