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

- O scheduler pode enviar o resumo operacional ao terminar, sem alterar o resultado do lote se o provedor de e-mail falhar.
- Se `EMAIL_TEST_MODE=true`, o destinatário efetivo é somente `EMAIL_TEST_RECIPIENT`, que também precisa constar explicitamente em `DAILY_BATCH_SUMMARY_EMAIL_TO`.
- Com `EMAIL_ALLOW_REAL_RECIPIENTS=false`, destinatários reais fora do modo de teste são bloqueados.
- Nenhum dado é excluído.
- Consultas anteriores permanecem preservadas e vinculadas por histórico.
- PDFs, cookies, traces, HARs reais, tokens e `.env` não devem ser versionados.

## Resumo diário por e-mail

Configuração de homologação:

```env
DAILY_BATCH_SUMMARY_EMAIL_ENABLED=true
DAILY_BATCH_SUMMARY_EMAIL_TO=matheus.santos@imobi.tech
DAILY_BATCH_SUMMARY_EMAIL_CC=
DAILY_BATCH_SUMMARY_EMAIL_INCLUDE_SUCCESS=true
DAILY_BATCH_SUMMARY_EMAIL_INCLUDE_ERRORS=true
DAILY_BATCH_SUMMARY_EMAIL_INCLUDE_SKIPPED=true
EMAIL_TEST_MODE=true
EMAIL_TEST_RECIPIENT=matheus.santos@imobi.tech
EMAIL_ALLOW_REAL_RECIPIENTS=false
```

A lista futura de produção pode ser preparada sem ser ativada:

```env
DAILY_BATCH_SUMMARY_EMAIL_PRODUCTION_TO=wesley.rodrigues@imobi.tech,matheus.santos@imobi.tech
```

`DAILY_BATCH_SUMMARY_EMAIL_PRODUCTION_TO` é apenas referência operacional e nunca substitui automaticamente `DAILY_BATCH_SUMMARY_EMAIL_TO`. Wesley somente receberá quando seu endereço for adicionado explicitamente a `DAILY_BATCH_SUMMARY_EMAIL_TO`, o modo de teste for desativado e destinatários reais forem liberados.

Ao terminar o lote, o worker gera uma tentativa idempotente automática e registra status, destinatários, horários, identificador do provedor e erro seguro na tabela `DailyBatchSummaryEmail`. Uma falha de e-mail não altera o status nem interrompe o lote.

O resumo contém contadores, sucessos, falhas/revisão manual e itens não consultados. Inscrições municipais são mascaradas. Erros técnicos são traduzidos para mensagem humana e ação recomendada; tokens, cookies, HARs, traces e payloads técnicos não são incluídos.

O conteúdo principal é HTML compatível com Gmail, sem CSS externo: cabeçalho, seis cards, tabelas separadas, badges discretos, resumo por município e próximas ações. O mesmo renderer mantém uma versão em texto simples para fallback e testes. Códigos técnicos, quando necessários, aparecem apenas em tamanho reduzido como referência de suporte; estados como `MANUAL_REVIEW_REQUIRED`, `TIMEOUT` e `SKIPPED` nunca são apresentados como mensagem principal.

Quando o lote ainda está em andamento, o cabeçalho informa explicitamente que se trata de uma visão parcial. Quando há falha, timeout ou revisão manual, o assunto recebe o sufixo “Atenção necessária”.

### Envio e reenvio manual

Na tela Dashboard/Observabilidade, usar “Enviar resumo agora” ou “Reenviar resumo”. O resultado mais recente, destinatários e horário ficam visíveis no painel.

Endpoint autenticado equivalente:

```http
POST /api/v1/operations/daily-batches/:batchId/send-summary-email
```

Resposta bem-sucedida em homologação/dry-run:

```json
{
  "success": true,
  "status": "DRY_RUN"
}
```

Em envio real aceito pelo provedor, o status é `SENT`. Falhas retornam `success: false`, ficam persistidas com status `FAILED` e aparecem no frontend. Para conferir a operação:

```bash
docker compose logs worker | grep "Daily batch summary email"
docker compose logs api | grep "Daily batch summary email"
```

## Ativação VPS 2026-07-02

- Scheduler diário habilitado em produção para `0 9 * * *` com timezone `America/Sao_Paulo`.
- Resumo operacional real habilitado para `wesley.rodrigues@imobi.tech` e `matheus.santos@imobi.tech`.
- `EMAIL_TEST_MODE=false` e `EMAIL_ALLOW_REAL_RECIPIENTS=true` liberam o envio real operacional.
- Após validação humana dos 164 cadastros aptos, o envio real para clientes foi liberado por escopo separado: `CLIENT_EMAIL_SENDING_ENABLED=true`, `CLIENT_EMAIL_ALLOW_REAL_RECIPIENTS=true`, `CLIENT_EMAIL_DRY_RUN=false`.
- `DAILY_BATCH_MAX_CLIENTS_PER_CITY=0` em operação normal significa sem limite artificial no lote diário; valores positivos devem ser usados apenas em teste manual controlado e revertidos antes da janela diária.
- Um resumo operacional real foi enviado em 2026-07-02T00:21:47Z, status `SENT`, provedor `locaweb`, para Wesley e Matheus.
- O teste manual controlado validou isolamento de falha por item, mas foi encerrado operacionalmente após expansão indevida do lote ao restaurar o limite. O lote manual ficou registrado como `COMPLETED_WITH_ERRORS`; jobs remanescentes foram removidos da fila e itens não executados foram marcados como `SKIPPED` com motivo operacional.
- A liberação final foi aplicada em 2026-07-02T01:06:41Z. O resumo operacional final foi enviado para Wesley e Matheus, status `SENT`, provedor `locaweb`, `providerMessageId=143`, confirmando scheduler ativo, envio real para clientes liberado, 164 clientes aptos e serviços saudáveis.
- Nenhum lote geral manual foi disparado na liberação final; a próxima execução geral deve ocorrer automaticamente às 09:00 `America/Sao_Paulo`.
