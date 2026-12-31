# Engine image. Bun installs dependencies (D14); Node 22 is the runtime (D7). Runs `aa serve` (API, viewer, MCP).
FROM oven/bun:1.4.3 AS bun

FROM node:22-slim
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY package.json bun.lock ./
COPY packages ./packages
COPY apps ./apps
COPY evals ./evals
RUN bun install --frozen-lockfile
COPY . .
RUN bun run --filter @agentic-analytics/viewer build
# Jobs, logs and downloaded models all live in the volume, so a rebuilt container keeps them.
ENV AA_DATA_DIR=/data AA_JOBS_DIR=/data/jobs AA_MODELS_DIR=/data/models
VOLUME ["/data"]
ENTRYPOINT ["sh", "/app/docker/entrypoint.sh"]
EXPOSE 8080
# Inside the container the API listens on all interfaces; compose publishes it on the host's localhost only.
# 0.0.0.0 inside the container, so the server refuses to start without API_TOKEN. docker-compose sets
# AA_ALLOW_NO_AUTH=1 because it publishes the port on the host's 127.0.0.1 only; a plain `docker run -p` needs a token.
CMD ["node", "apps/cli/bin/aa.js", "serve", "--host", "0.0.0.0", "--port", "8080"]
