# Setup

## Requisitos

- Node.js compatível com o workspace PNPM
- PNPM
- Docker e Docker Compose

## Ambiente

1. Copie `.env.example` para `.env`.
2. Preencha apenas os valores necessarios para o seu ambiente local.
3. Nunca versione `.env`.

Variaveis sensiveis esperadas:

- `DATABASE_URL`
- `POSTGRES_PASSWORD`
- `JWT_SECRET`
- `ADMIN_AUTH_PASSWORD`
- `LOCAWEB_SMTP_TOKEN`
- `TWOCAPTCHA_API_KEY`

## Instalacao

```bash
pnpm install
docker compose up -d postgres redis
```

## Aplicacao

Em terminais separados:

```bash
pnpm --filter fiscal-gateway-api dev
pnpm --filter fiscal-worker dev
pnpm --filter fiscal-admin dev
```

## Banco

As migrations ficam em `prisma/migrations`. Ajuste `DATABASE_URL` antes de executar rotinas de banco.
