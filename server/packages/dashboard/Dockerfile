# syntax=docker/dockerfile:1

FROM oven/bun:1.5.0-alpine AS base

RUN apk add --no-cache python3 make g++

WORKDIR /app

FROM base AS deps

COPY package.json bun.lock ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/db/package.json ./packages/db/
COPY packages/dashboard/package.json ./packages/dashboard/

RUN bun install --frozen-lockfile

FROM base AS builder

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/packages/db/node_modules ./packages/db/node_modules
COPY --from=deps /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=deps /app/packages/dashboard/node_modules ./packages/dashboard/node_modules
COPY package.json bun.lock ./
COPY packages/shared ./packages/shared
COPY packages/db ./packages/db
COPY packages/dashboard ./packages/dashboard

WORKDIR /app/packages/dashboard

ARG API_URL

RUN test -n "$API_URL"
RUN API_URL="$API_URL" bun run build

# Compile the server, its bundle, and the client files into one executable.
RUN bun compile ./server.prod.ts --asset dist/client --outfile /app/server

# Alpine 3.24 is the base of the official oven/bun Alpine image. The executable
# carries the Bun runtime, so the runner needs only its C++ runtime libraries.
FROM alpine:3.24 AS runner

RUN apk add --no-cache ca-certificates libgcc libstdc++ \
	&& addgroup -S app \
	&& adduser -S app -G app

WORKDIR /app

ENV NODE_ENV=production

COPY --from=builder --chown=app:app /app/server ./server

USER app

EXPOSE 3001

CMD ["./server"]
