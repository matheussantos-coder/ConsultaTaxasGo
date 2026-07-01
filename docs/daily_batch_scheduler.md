# Agendamento diário de consultas

O ConsultaTaxasGo possui um scheduler operacional no worker para criar e executar lotes diários de consultas.

## Configuração

Definir no `.env` da VPS:

```env
DAILY_BATCH_ENABLED=true
DAILY_BATCH_CRON=0 9 * * *
DAILY_BATCH_TIMEZONE=America/Sao_Paulo
```

Variáveis opcionais:

```env
DAILY_BATCH_PROVIDER_WAIT_TIMEOUT_MS=21600000
DAILY_BATCH_PROVIDER_POLL_MS=5000
```

O cron atual suporta minuto e hora explícitos. O padrão `0 9 * * *` executa às 09:00 no timezone configurado.

## Funcionamento

1. O worker verifica periodicamente se o horário diário já venceu no timezone configurado.
2. Ao chegar 09:00 America/Sao_Paulo, ele cria/enfileira um comando na fila `daily-batch`.
3. O processor do lote cria um `DailyBatchRun` idempotente por `tenantId`, `workspaceId` e `scheduledFor`.
4. O processor cria `DailyBatchItem` para contas municipais ativas marcadas com:

```json
{
  "dailyConsultation": {
    "enabled": true,
    "frequency": "daily"
  }
}
```

## Ordem obrigatória

A ordem é fixa no código:

1. `aparecida`
2. `goiania`

O lote enfileira os itens de Aparecida, aguarda os itens de Aparecida chegarem a estado terminal e só depois enfileira Goiânia.

## Política de erro

Erro individual não interrompe o lote.

Status possíveis por item:

- `SUCCESS`
- `FAILED`
- `SKIPPED`
- `TIMEOUT`
- `MANUAL_REVIEW_REQUIRED`
- `PENDING`
- `QUEUED`
- `PROCESSING`

Falhas ao criar/enfileirar consulta de um cliente são marcadas como `MANUAL_REVIEW_REQUIRED`. Falhas terminais da consulta atualizam o item via `consultationId`.

Falha estrutural, como indisponibilidade de banco/Redis, marca o lote como `FAILED`.

## Reprocessamento manual

Endpoints autenticados:

```http
POST /api/v1/operations/daily-batches
POST /api/v1/operations/daily-batch-items/:itemId/reprocess
POST /api/v1/operations/daily-batches/:batchId/reprocess-errors
GET  /api/v1/operations/daily-batches
GET  /api/v1/operations/summary
```

O reprocessamento cria nova tentativa e nova consulta vinculada ao item, sem apagar histórico anterior.

## Frontend

As telas Dashboard/Observabilidade mostram:

- lote diário atual;
- horário previsto e início;
- provider/cidade;
- total, concluídos, sucesso, falha, timeout, pendentes e revisão manual;
- últimos erros;
- botão para reprocessar um cliente;
- botão para reprocessar todos os erros de um lote;
- histórico recente dos lotes.

Documentos e inscrições completas não são exibidos.

## Operação em produção

Após deploy:

```bash
docker compose ps
curl http://localhost:3001/health
curl http://localhost:3001/ready
docker compose exec -T worker wget -qO- http://127.0.0.1:3002
```

Validar no health do worker a fila `dailyBatch` e no frontend a seção “Execução diária”.

Para teste manual controlado, usar o botão “Iniciar lote manual” no dashboard/observabilidade.

## Segurança

- O scheduler não envia e-mail real por conta própria.
- Se `EMAIL_TEST_MODE=true`, o fluxo de e-mail permanece em modo teste/dry-run conforme configuração existente.
- Nenhum dado é excluído.
- Consultas anteriores permanecem preservadas e vinculadas por histórico.
- PDFs, cookies, traces, HARs reais, tokens e `.env` não devem ser versionados.
