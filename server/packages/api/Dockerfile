# syntax=docker/dockerfile:1

FROM oven/bun:1.5.0-alpine AS deps

RUN apk add --no-cache python3 make g++

WORKDIR /app

COPY package.json bun.lock ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/db/package.json ./packages/db/
COPY packages/api/package.json ./packages/api/

RUN bun install --frozen-lockfile --production

FROM deps AS builder

COPY packages/shared ./packages/shared
COPY packages/db ./packages/db
COPY packages/api ./packages/api

# The seed and the schema snapshots are for development. Migrating needs only the
# SQL files and their journal.
RUN rm -r packages/db/seed.ts packages/db/seed-images packages/db/src/migrations/meta/*_snapshot.json

WORKDIR /app/packages/api

# Compile the server ahead of time into one executable.
RUN bun compile ./src/index.ts --outfile /app/server

# The runner keeps Bun, the sources, and node_modules because the Railway
# pre-deploy command (`bun run deploy:prepare`) runs migrations and bootstrap
# in this image. Only the server itself runs from the compiled executable.
FROM oven/bun:1.5.0-alpine AS runner

RUN apk add --no-cache ca-certificates \
	&& addgroup -S app \
	&& adduser -S app -G app

WORKDIR /app

ENV NODE_ENV=production

COPY --from=builder --chown=app:app /app/node_modules ./node_modules
COPY --chown=app:app package.json bun.lock ./
COPY --from=builder --chown=app:app /app/packages ./packages
COPY --from=builder --chown=app:app /app/server ./server

USER app

WORKDIR /app/packages/api

EXPOSE 3000

CMD ["/app/server"]
