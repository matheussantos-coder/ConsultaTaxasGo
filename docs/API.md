# API

## Visao geral

A API principal fica em `apps/fiscal-gateway-api` e atua como gateway administrativo e camada de entrada para consultas tributarias.

## Modulos relevantes

- `auth`: autenticacao JWT, guards e contexto de tenant.
- `consultations`: criacao e acompanhamento de consultas.
- `providers`: visao dos providers disponiveis.
- `health`: health checks do servico.
- `observability`: correlacao e eventos de execucao.
- `queue`: integracao com BullMQ/Redis.

## Fluxo principal

1. O frontend autentica no gateway.
2. A API recebe a requisicao de consulta.
3. A consulta e persistida e enfileirada.
4. O worker processa o job com o provider apropriado.
5. O resultado operacional volta para persistencia e observabilidade.

## Observacoes

- O contrato tecnico detalhado do projeto fica no codigo e nos tipos compartilhados de `packages/shared`.
- Artefatos de captura real, tokens de sessao e contratos extraidos de operacao nao devem ser versionados.
