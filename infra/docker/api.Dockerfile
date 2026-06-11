FROM node:22-alpine AS base
WORKDIR /app
RUN corepack enable

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY packages ./packages
COPY apps/fiscal-gateway-api ./apps/fiscal-gateway-api
COPY prisma ./prisma
COPY providers ./providers
RUN pnpm install --frozen-lockfile --ignore-scripts

FROM deps AS build
RUN pnpm --filter @fiscal/shared build
RUN pnpm prisma:generate
RUN pnpm --filter @fiscal/gateway-api build

FROM node:22-alpine AS runner
WORKDIR /app
RUN corepack enable
COPY --from=build /app /app
CMD ["sh", "-c", "npx prisma migrate deploy --schema=/app/prisma/schema.prisma && node apps/fiscal-gateway-api/dist/main.js"]
