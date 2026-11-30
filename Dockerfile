# Voice Hisaab — standalone image.
# One Bun process serves the built client and the /actions API.
FROM oven/bun:1

WORKDIR /app

# Dependencies first (better layer caching).
COPY package.json bun.lock* ./
RUN bun install

# Source, then build the client bundle into client/dist.
COPY . .
RUN bun run build

ENV PORT=8080
EXPOSE 8080

# Ledger data (SQLite file) — mount a volume here to persist it.
VOLUME ["/app/data"]

CMD ["bun", "server/src/index.ts"]
