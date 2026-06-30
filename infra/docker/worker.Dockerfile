FROM mcr.microsoft.com/playwright:v1.60.0-noble AS base
WORKDIR /app
RUN corepack enable

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY packages ./packages
COPY apps/fiscal-worker ./apps/fiscal-worker
COPY prisma ./prisma
COPY providers ./providers
COPY tools ./tools
RUN pnpm install --frozen-lockfile --ignore-scripts

FROM deps AS build
RUN pnpm --filter @fiscal/shared build
RUN pnpm --filter @fiscal/provider-aparecida build
RUN pnpm --filter @fiscal/provider-goiania build
RUN pnpm prisma:generate
RUN pnpm --filter @fiscal/worker build

FROM mcr.microsoft.com/playwright:v1.60.0-noble AS runner
WORKDIR /app
RUN corepack enable
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends fluxbox novnc websockify x11-utils x11vnc \
  && rm -rf /var/lib/apt/lists/*
ENV DISPLAY=:99
COPY --from=build /app /app
COPY infra/docker/worker-entrypoint.sh /usr/local/bin/worker-entrypoint.sh
RUN chmod +x /usr/local/bin/worker-entrypoint.sh
CMD ["/usr/local/bin/worker-entrypoint.sh"]
