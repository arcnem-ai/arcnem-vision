# syntax=docker/dockerfile:1

FROM oven/bun:1.5.0-alpine AS deps

RUN apk add --no-cache python3 make g++

WORKDIR /app

COPY package.json bun.lock ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/db/package.json ./packages/db/
COPY packages/api/package.json ./packages/api/

RUN bun install --frozen-lockfile

FROM deps AS builder

COPY packages/shared ./packages/shared
COPY packages/db ./packages/db
COPY packages/api ./packages/api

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

COPY --from=deps --chown=app:app /app/node_modules ./node_modules
COPY --from=deps --chown=app:app /app/packages/db/node_modules ./packages/db/node_modules
COPY --from=deps --chown=app:app /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=deps --chown=app:app /app/packages/api/node_modules ./packages/api/node_modules
COPY --chown=app:app package.json bun.lock ./
COPY --chown=app:app packages/shared ./packages/shared
COPY --chown=app:app packages/db ./packages/db
COPY --chown=app:app packages/api ./packages/api
COPY --from=builder --chown=app:app /app/server ./server

USER app

WORKDIR /app/packages/api

EXPOSE 3000

CMD ["/app/server"]
