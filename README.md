# ConsultaTaxasGo

ConsultaTaxasGo e um monorepo para consulta tributaria municipal com API, worker assincrono, painel administrativo e providers desacoplados por municipio.

## Stack

- Node.js + PNPM + Turborepo
- NestJS para a API e o worker
- Next.js para o painel administrativo
- Prisma + PostgreSQL para persistencia
- Redis + BullMQ para filas e coordenacao
- Playwright para automacoes que exigem navegador

## Arquitetura resumida

Fluxo principal:

`fiscal-admin -> fiscal-gateway-api -> Redis/BullMQ -> fiscal-worker -> provider -> persistencia/observabilidade`

Premissas:

- providers municipais ficam isolados em `providers/`
- a API recebe, valida e enfileira
- o worker executa fluxos longos, persistencia e telemetria
- artefatos operacionais ficam fora do Git

## Estrutura do monorepo

```text
apps/
  fiscal-admin
  fiscal-gateway-api
  fiscal-worker
packages/
  configs
  shared
  ui
providers/
  aparecida
  goiania
prisma/
infra/
docs/
tests/
tools/
```

## Instalacao

Requisitos:

- Node.js 22+
- PNPM
- Docker e Docker Compose

Instalacao:

```bash
pnpm install
```

## Configuracao do ambiente

1. Copie `.env.example` para `.env`.
2. Preencha apenas os valores do seu ambiente local.
3. Nunca versione `.env` ou artefatos gerados em `storage/`.

## Subida local

Infraestrutura base:

```bash
docker compose up -d postgres redis
```

Aplicacoes:

```bash
pnpm --filter fiscal-gateway-api dev
pnpm --filter fiscal-worker dev
pnpm --filter fiscal-admin dev
```

Stack completa via Docker:

```bash
docker compose up -d
```

## Documentacao

- [docs/README.md](docs/README.md)
- [docs/SETUP.md](docs/SETUP.md)
- [docs/DEPLOY.md](docs/DEPLOY.md)
- [docs/INFRASTRUCTURE.md](docs/INFRASTRUCTURE.md)
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- [docs/API.md](docs/API.md)
- [docs/RUNBOOK.md](docs/RUNBOOK.md)

## Regras de seguranca

- segredos ficam somente em `.env`
- `storage/`, traces, HARs, screenshots, PDFs e logs nao devem ser versionados
- nao exponha tokens, cookies ou dumps operacionais em documentacao
- revise `docker-compose.yml`, `infra/` e `.env.example` antes de publicar mudancas
