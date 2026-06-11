# Infrastructure

## Containers

- `postgres`: banco principal PostgreSQL
- `redis`: fila, locking e coordenacao
- `api`: gateway NestJS
- `worker`: processamento assíncrono e automacao Playwright
- `frontend`: painel administrativo Next.js

## Rede

- A stack usa a rede `fiscal-network`.
- Os servicos se comunicam internamente por hostname de container.

## Volumes

- `fiscal-postgres-data`: dados do PostgreSQL
- `fiscal-redis-data`: dados do Redis
- `fiscal-evidences-data`: evidencias operacionais do worker
- `fiscal-traces-data`: traces operacionais
- `fiscal-html-data`: HTMLs capturados
- `fiscal-har-data`: HARs de diagnostico

## Dependencias

- PostgreSQL para persistencia e Prisma
- Redis para BullMQ e locks distribuidos
- Playwright no worker para fluxos browser-based

## Responsabilidades

- `api`: autentica, valida requisicoes, consulta estado e enfileira jobs
- `worker`: executa providers, persiste resultados e publica eventos
- `frontend`: consome a API administrativa

## Observacoes operacionais

- `docker-compose.yml` depende do `.env` local para configuracoes sensiveis
- artefatos operacionais sao gravados em volumes e nao devem entrar no Git
- o entrypoint do worker sobe o ambiente grafico e o noVNC antes do processo principal
