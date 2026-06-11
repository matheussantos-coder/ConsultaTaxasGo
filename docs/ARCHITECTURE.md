# Architecture

## Visao geral

`ConsultaTaxasGo` e um monorepo para consulta tributaria municipal com API, worker assíncrono, painel administrativo e providers desacoplados.

Fluxo principal:

`fiscal-admin -> fiscal-gateway-api -> BullMQ/Redis -> fiscal-worker -> provider -> persistencia/observabilidade`

## Componentes

- `apps/fiscal-admin`: interface administrativa em Next.js.
- `apps/fiscal-gateway-api`: API NestJS com auth, health, providers, consultations e observability.
- `apps/fiscal-worker`: processamento assíncrono e politicas de execucao.
- `providers/`: implementacoes municipais isoladas, hoje com foco em Goiania e Aparecida.
- `packages/shared`: contratos, tipos e constantes compartilhadas.
- `packages/ui`: componentes reutilizaveis.
- `prisma/`: schema e migrations do banco.
- `infra/docker`: Dockerfiles e configuracoes da stack local.

## Decisoes principais

- Controllers nao executam consulta direta; apenas validam, persistem e enfileiram.
- Providers ficam isolados do core para permitir expansao municipal.
- PostgreSQL armazena estado operacional e persistencia de consultas.
- Redis sustenta fila, locking e coordenacao.
- O worker concentra execucao, recuperacao, persistencia e telemetria.

## Dados e seguranca

- O projeto usa contexto de tenant/workspace no backend administrativo.
- Segredos e tokens ficam fora do repositório via `.env`.
- Evidencias, traces e arquivos operacionais ficam em `storage/`, que nao deve ser versionado.
