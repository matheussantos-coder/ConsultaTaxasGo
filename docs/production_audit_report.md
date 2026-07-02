# Auditoria de prontidão para produção

Data: 2026-07-01 (UTC)
Branch: `fix/daily-batch-summary-email-template`
Resultado final: **PARTIALLY_READY**

## Resumo executivo

Os bloqueadores críticos da auditoria anterior foram endereçados com correções mínimas e compatíveis. O sistema deixa de depender de esperas genéricas do Playwright no caminho crítico de Goiânia, passa a registrar respostas relevantes por etapa, recicla o browser compartilhado por limiar operacional, expõe healthcheck real do worker, substitui páginas operacionais placeholder por leituras reais e corrige o seed para execução idempotente dentro e fora do Docker.

O status sobe de `NOT_READY` para `PARTIALLY_READY` porque os principais riscos de runtime agora têm mitigação e testes herméticos reproduzíveis. A aprovação plena ainda depende de nova janela controlada contra o portal real de Goiânia para confirmar emissão/PDF real com cliente autorizado, pois não foram alteradas regras tributárias nem dados reais de clientes. Em 2026-07-01 também foi implementado o scheduler operacional diário às 09:00 America/Sao_Paulo, com execução Aparecida -> Goiânia, revisão manual e reprocessamento.

## Problemas corrigidos nesta etapa

### AUD-023 — resumo diário ilegível e enviado apenas como texto

- Severidade: alta.
- Impacto: o destinatário recebia um bloco textual semelhante a log, com estados técnicos crus, pouca hierarquia visual e baixa capacidade de identificar rapidamente clientes com erro e ações necessárias.
- Causa raiz: o renderer compartilhado produzia somente `bodyText`; o transporte enviava esse conteúdo sem `Content-Type: text/html`. Assunto, estados do lote e referências ausentes também eram apresentados em linguagem técnica.
- Evidência de protocolo: a API SMTP da Locaweb aceita HTML no campo `body` quando o header da mensagem define `Content-Type: text/html`.
- Correção planejada: gerar HTML compatível com Gmail e fallback textual no mesmo renderer compartilhado, normalizar toda linguagem operacional e enviar o HTML com o content type explícito, preservando as proteções de destinatário.
- Correção aplicada: o renderer compartilhado agora entrega HTML com CSS inline, cards, tabelas, badges, resumo por município, próximas ações e fallback textual. API e worker enviam o mesmo `bodyHtml` com `Content-Type: text/html; charset=UTF-8`; estados técnicos foram traduzidos e códigos aparecem somente como referência secundária.

### AUD-022 — resumo diário sem geração, envio ou rastreabilidade

- Severidade: alta.
- Impacto: o lote diário terminava sem comunicar o resultado à operação; não havia registro de geração, destinatários, tentativa ou falha do resumo.
- Causa raiz: `DailyBatchRun` atualizava apenas contadores e não existia um fluxo de e-mail de escopo de lote. O mecanismo anterior de e-mail exigia vínculo com um cliente/consulta e, por isso, não era apropriado para um resumo multi-cliente.
- Risco adicional identificado: API e worker não possuíam um gerador compartilhado; implementar templates independentes criaria divergência entre envio automático e manual.
- Correção planejada: entidade auditável própria, normalizador/renderer compartilhado, envio isolado no término do lote, endpoint manual e estado exposto no frontend. O envio deve respeitar test mode, allowlist e configuração explícita de destinatários.
- Correção aplicada: criada `DailyBatchSummaryEmail`; renderer e normalizador são compartilhados; worker envia automaticamente de forma idempotente e não bloqueante; API oferece envio/reenvio síncrono; frontend mostra o último resultado. Homologação permanece limitada a `matheus.santos@imobi.tech`, e a lista futura de produção não é ativada automaticamente.

### AUD-019 — divergência entre branch local, GitHub e VPS

- Severidade: alta.
- Impacto: a VPS tentou executar `git pull origin fix/goiania-runtime-readiness-20260701`, mas a branch ainda não existia no remoto; além disso, correções de CORS/build frontend existiam apenas como alterações manuais locais.
- Causa raiz: branch de readiness criada localmente sem push correspondente e ajustes operacionais aplicados diretamente na VPS.
- Correção aplicada: branch padronizada como `fix/goiania-runtime-readiness-20260701`; ajustes de CORS, `NEXT_PUBLIC_API_URL` no build Docker e build args do frontend foram incorporados ao código versionado.
- Resultado: deploy da VPS passa a ser reproduzível por `git fetch/reset`, build Docker e compose, sem patch manual.

### AUD-020 — CORS dependia de IP hardcoded

- Severidade: média/alta.
- Impacto: a API aceitava apenas origens fixas no código, exigindo alteração manual para cada host público.
- Causa raiz: lista de CORS definida em `main.ts`.
- Correção aplicada: CORS agora lê `CORS_ORIGINS` como lista separada por vírgula, valida apenas origens HTTP/HTTPS e mantém fallback seguro para `http://localhost:3000`.
- Resultado: VPS pode usar `CORS_ORIGINS=http://localhost:3000,http://192.241.152.36:3000` via `.env`.

### AUD-021 — URL pública do frontend precisava estar disponível no build

- Severidade: alta.
- Impacto: o frontend Next podia ser compilado com `NEXT_PUBLIC_API_URL` incorreto e chamar `localhost:3001` no navegador do usuário público.
- Causa raiz: variável pública do Next não era enviada como build arg na imagem Docker.
- Correção aplicada: `infra/docker/frontend.Dockerfile` declara `ARG NEXT_PUBLIC_API_URL` e exporta `ENV` antes do build; `docker-compose.yml` envia `build.args.NEXT_PUBLIC_API_URL`.
- Resultado: a imagem frontend passa a embutir a URL pública definida no ambiente da VPS.

### AUD-010 — Goiânia aguardava resposta genérica e opaca

- Severidade original: crítica.
- Impacto: retry longo após captcha, sem diagnóstico suficiente do endpoint aguardado.
- Causa raiz: uso de `browserContext.waitForEvent("response")` com predicados amplos e timeout elevado.
- Correção aplicada: as esperas por `DataActionConsultaDebitos` e `ServiceAPIConsultaDebito` agora são específicas, têm timeout configurável por etapa e emitem eventos com URL, método, status, resource type, content-type e duração.
- Resultado: timeout de detalhe de emissão passa a ser identificado como `GOIANIA_DEBT_DETAIL_RESPONSE_TIMEOUT`; quando não há PDF e a resposta auxiliar não chega, a falha é terminal para evitar novo ciclo cego de captcha/protocolo.

### AUD-011 — retenção elevada de recursos Playwright

- Severidade original: crítica.
- Impacto: acúmulo de processos Chromium e RSS alto após job terminal.
- Causa raiz provável: browser compartilhado mantido sem política de reciclagem.
- Correção aplicada: o worker mede processos Chromium antes/depois de cada job e recicla o browser compartilhado por `PLAYWRIGHT_BROWSER_MAX_JOBS` ou `PLAYWRIGHT_BROWSER_MAX_RSS_MIB`.
- Resultado: teste hermético comprova fechamento do browser compartilhado por limiar de jobs; logs de cada job incluem snapshot de processos/RSS.

### AUD-015 — PDF não tinha fluxo reproduzível de validação

- Severidade: alta.
- Impacto: o caminho de persistência de PDF/checksum/interception dependia do portal real.
- Causa raiz: ausência de teste hermético de emissão final com PDF.
- Correção aplicada: teste reproduzível valida geração/persistência de `PDF_CAPTURED`, checksum, MIME `application/pdf` e `PdfInterception` com status `SAVED`.
- Resultado: caminho interno de armazenamento de PDF está comprovado sem depender do portal real.

### AUD-016 — worker sem healthcheck operacional

- Severidade: alta.
- Impacto: Docker apenas indicava processo ativo, não prontidão operacional.
- Causa raiz: worker era Nest application context sem endpoint local de saúde.
- Correção aplicada: servidor HTTP interno do worker expõe heartbeat recente, status da fila, DLQ, último job e último erro; `docker-compose.yml` passa a ter healthcheck do worker.
- Resultado: saúde do worker passa a depender de heartbeat fresco e Redis/BullMQ acessível.

### AUD-017 — Dashboard, Providers e Observabilidade eram placeholders

- Severidade: alta.
- Impacto: operação não conseguia visualizar fila, providers, heartbeat e falhas recentes.
- Causa raiz: páginas não conectadas a dados reais.
- Correção aplicada: criada API autenticada `/api/v1/operations/summary` e componente frontend compartilhado para Dashboard, Providers e Observabilidade.
- Resultado: UI lê consultas recentes, providers, worker heartbeat, fila, DLQ e últimas falhas. Inscrições/documentos são mascarados.

### AUD-018 — seed acoplado a Docker

- Severidade: média.
- Impacto: `prisma/seed.cjs` falhava fora do container e dependia de `docker exec`.
- Causa raiz: execução SQL via CLI Docker.
- Correção aplicada: seed reescrito com Prisma Client idempotente; carrega `.env` quando disponível, normaliza `postgres` para host local quando executado fora do Docker e usa fallback local do compose quando `DATABASE_URL` não está exportado.
- Resultado: Tenant, Workspace, providers Goiânia/Aparecida e taxpayer mínimo são criados/atualizados sem exclusão de dados existentes, dentro ou fora do Docker.

### AUD-022 — ausência de scheduler diário operacional

- Severidade: alta.
- Impacto: clientes marcados para consulta diária dependiam de ação manual; falhas individuais poderiam ficar sem visibilidade operacional.
- Causa raiz: não havia cron/lote persistido para orquestrar consultas recorrentes.
- Correção aplicada: criados `DailyBatchRun` e `DailyBatchItem`, fila `daily-batch`, scheduler no worker configurável por `DAILY_BATCH_ENABLED`, `DAILY_BATCH_CRON` e `DAILY_BATCH_TIMEZONE`, endpoints autenticados e UI operacional.
- Resultado: o sistema cria lote diário idempotente às 09:00 America/Sao_Paulo, processa Aparecida antes de Goiânia, isola erros por cliente/provider, envia falhas para revisão manual e permite reprocessamento.

## Arquivos alterados

- `.env.example`
- `prisma/schema.prisma`
- `prisma/migrations/202607010020_daily_batch_scheduler/migration.sql`
- `prisma/migrations/202607010030_daily_batch_summary_email/migration.sql`
- `packages/shared/src/index.ts`
- `packages/shared/src/lib/daily-batch-summary-email.ts`
- `packages/shared/src/lib/constants.ts`
- `packages/shared/src/lib/contracts.ts`
- `apps/fiscal-gateway-api/src/main.ts`
- `package.json`
- `docker-compose.yml`
- `infra/docker/frontend.Dockerfile`
- `prisma/seed.cjs`
- `apps/fiscal-admin/src/app/(protected)/dashboard/page.tsx`
- `apps/fiscal-admin/src/app/(protected)/providers/page.tsx`
- `apps/fiscal-admin/src/app/(protected)/observabilidade/page.tsx`
- `apps/fiscal-admin/src/components/clients-page.tsx`
- `apps/fiscal-admin/src/components/operations-summary.tsx`
- `apps/fiscal-gateway-api/src/modules/operations/daily-batch-operations.service.ts`
- `apps/fiscal-gateway-api/src/modules/operations/daily-batch-summary-email.service.ts`
- `apps/fiscal-gateway-api/src/modules/app.module.ts`
- `apps/fiscal-gateway-api/src/modules/operations/operations.controller.ts`
- `apps/fiscal-gateway-api/src/modules/operations/operations.module.ts`
- `apps/fiscal-gateway-api/src/modules/operations/operations.service.ts`
- `apps/fiscal-gateway-api/src/modules/queue/queue.service.ts`
- `apps/fiscal-worker/src/main.ts`
- `apps/fiscal-worker/src/worker.module.ts`
- `apps/fiscal-worker/src/processors/consultation.processor.ts`
- `apps/fiscal-worker/src/processors/daily-batch.processor.ts`
- `apps/fiscal-worker/src/services/daily-batch/daily-batch-processor.service.ts`
- `apps/fiscal-worker/src/services/daily-batch/daily-batch-schedule.service.ts`
- `apps/fiscal-worker/src/services/daily-batch/daily-batch-scheduler.service.ts`
- `apps/fiscal-worker/src/services/daily-batch/daily-batch-summary-email.service.ts`
- `apps/fiscal-worker/src/services/execution/consultation-queue.service.ts`
- `apps/fiscal-worker/src/services/worker-health-server.service.ts`
- `providers/goiania/src/browser/playwright-browser.service.ts`
- `providers/goiania/src/goiania.provider.ts`
- `providers/goiania/src/portaltributos/goiania-portaltributos-debt.service.ts`
- `providers/goiania/src/portaltributos/goiania-scarr-emission.service.ts`
- `tests/integration/minimum-seed.integration.test.cjs`
- `tests/unit/daily-batch-scheduler.test.cjs`
- `tests/unit/daily-batch-summary-email.test.cjs`
- `tests/unit/goiania-portaltributos-phase17.test.cjs`
- `docs/daily_batch_scheduler.md`
- `docs/production_audit_report.md`

Também permanecem neste branch as correções da auditoria estrutural anterior que formam a base desta prontidão parcial.

## Evidências dos testes

### Resumo diário por e-mail

- Nova migration `202607010030_daily_batch_summary_email` aplicada; 17/17 migrations em dia.
- Resumo armazena tentativa, geração, destinatários, status, horário, provedor, identificador externo e erro seguro sem persistir credenciais ou payload técnico.
- Testes cobrem sucesso, falha, não consultados, normalização, isolamento de falha automática, serviço do endpoint manual e bloqueio de Wesley fora de `DAILY_BATCH_SUMMARY_EMAIL_TO`.
- Envio real de homologação aceito em 2026-07-01 às 23:11:52 UTC, status `SENT`, somente para `matheus.santos@imobi.tech`; nenhum CC e nenhum envio para Wesley.
- Novo template HTML enviado em homologação em 2026-07-01 às 23:53:50 UTC, status `SENT`, somente para `matheus.santos@imobi.tech`. A consulta ao provedor confirmou mensagem `Enviado`, `Content-Type: text/html; charset=UTF-8`, corpo HTML e aviso de homologação; Wesley permaneceu ausente.
- O corpo de homologação contém a identificação “Ambiente de homologação - teste de recebimento do resumo diário” e usa inscrições mascaradas.
- Frontend expõe status, destinatários, geração/envio, último erro e ações “Enviar resumo agora”/“Reenviar resumo”.
- Template HTML validado com seções independentes para sucesso, erro/revisão e não consultados; assunto recebe “Atenção necessária” quando há ocorrência e lotes em andamento exibem aviso de visão parcial.
- Build Docker final sem cache aprovado; as cinco unidades permaneceram saudáveis, `/health` e `/ready` retornaram HTTP 200 e os logs finais não continham fatal/uncaught/unhandled/panic.

- `git status`, `git branch -a`, `git log --oneline -10`, `git remote -v`: branch local confirmada; remoto ainda não continha `fix/goiania-runtime-readiness-20260701` antes do push.
- `pnpm install`: aprovado.
- `pnpm lint`: aprovado.
- `pnpm typecheck`: aprovado.
- `pnpm build`: aprovado.
- `pnpm test`: aprovado; 58 unitários, 10 integrações + 1 live skip, 5 E2E + 1 timing skip.
- `pnpm run test:unit`: 58/58 aprovados, incluindo:
  - persistência hermética de PDF Goiânia com checksum/interception;
  - reciclagem do browser Playwright por limiar de jobs.
- `docker compose config --quiet`: aprovado.
- `CORS_ORIGINS=http://localhost:3000,http://192.241.152.36:3000 NEXT_PUBLIC_API_URL=http://192.241.152.36:3001 docker compose build --no-cache --quiet api worker frontend`: aprovado.
- `CORS_ORIGINS=http://localhost:3000,http://192.241.152.36:3000 NEXT_PUBLIC_API_URL=http://192.241.152.36:3001 docker compose up -d`: aprovado.
- `docker compose ps`: API, frontend, worker, PostgreSQL e Redis saudáveis.
- `curl /health`: HTTP 200, `{"status":"ok","service":"fiscal-gateway-api"}`.
- `curl /ready`: HTTP 200, PostgreSQL/Redis/BullMQ `up`.
- CORS público: `Origin: http://192.241.152.36:3000` retornou `Access-Control-Allow-Origin: http://192.241.152.36:3000`.
- Bundle frontend Docker: não contém `localhost:3001` e contém `192.241.152.36:3001` quando buildado com `NEXT_PUBLIC_API_URL` da VPS.
- Worker health interno: HTTP 200, heartbeat fresco, fila principal vazia e DLQ visível.
- `docker stats --no-stream`: worker em ~201 MiB logo após subida, sem Chromium acumulado em idle.
- Logs `api`/`worker`: nenhum fatal/error/unhandled/panic encontrado na janela validada.
- `pnpm prisma:seed`: aprovado fora do Docker, idempotente, com Tenant, Workspace e providers `goiania`/`aparecida` ativos.
- Teste de seed mínimo: valida Tenant, Workspace e providers `goiania`/`aparecida` ativos.
- PDF reproduzível: validado em mock hermético, sem acionar portal real.
- API operacional `/api/v1/operations/summary`: validada com autenticação real; retornou providers, worker saudável, consultas recentes e inscrições mascaradas.
- Scheduler diário: testes unitários validam 09:00 America/Sao_Paulo, idempotência do lote, ordem Aparecida -> Goiânia, isolamento de erro por cliente/provider, revisão manual e reprocessamento de item.
- Operations summary: teste de integração valida exposição de lote diário e itens em revisão manual.
- Worker health interno passa a expor também a fila `dailyBatch`.

## Deploy reproduzível na VPS

Configurar no `.env` da VPS, sem versionar segredos:

```env
CORS_ORIGINS=http://localhost:3000,http://192.241.152.36:3000
NEXT_PUBLIC_API_URL=http://192.241.152.36:3001
DAILY_BATCH_ENABLED=true
DAILY_BATCH_CRON=0 9 * * *
DAILY_BATCH_TIMEZONE=America/Sao_Paulo
```

Atualizar a VPS apenas por Git/Docker:

```bash
cd /root/ConsultaTaxasGo
git fetch origin
git reset --hard origin/fix/goiania-runtime-readiness-20260701
git clean -fd
docker compose down
docker compose build --no-cache api worker frontend
docker compose up -d
docker compose ps
curl http://localhost:3001/health
curl http://localhost:3001/ready
```

## Riscos remanescentes

- Fluxo real de Goiânia ainda exige nova execução controlada contra o portal para comprovar PDF real em janela estável.
- O endpoint `ServiceAPIConsultaDebito` foi mapeado e instrumentado, mas sua indisponibilidade/ausência no portal real ainda pode bloquear emissão.
- A reciclagem por RSS/jobs mitiga acúmulo de Chromium; ainda é recomendável observar RSS por várias horas em produção controlada.
- Worker healthcheck Docker validado como saudável na imagem final.
- Frontend operacional é leitura mínima, ainda sem drill-down completo de HAR/screenshots/traces na própria tela.
- O scheduler diário está implementado, mas deve ser acompanhado nos primeiros dias para calibrar tempo máximo por provider e concorrência real.
- O aceite `SENT` do provedor não comprova entrega na caixa postal; acompanhar eventual bounce/delivery no provedor de e-mail.

## Recomendação de prontidão

**PARTIALLY_READY** — pronto para nova homologação controlada com poucos clientes autorizados, monitoramento de RSS/Chromium e validação real do portal Goiânia. Ainda não é `PRODUCTION_READY` porque a emissão/PDF real de Goiânia precisa ser reconfirmada externamente.

## Atualização operacional 2026-07-02

- Backup PostgreSQL criado antes de alterações de produção: `/root/backups/consulta-taxas/fiscal_gateway_before_prod_20260702_000821.sql` com 4.0 MiB.
- VPS atualizada para `origin/fix/daily-batch-summary-email-template` no commit `acaa265`.
- `.env` local preservado e configurado para scheduler real diário às 09:00 `America/Sao_Paulo`.
- Código separou flags de envio para clientes (`CLIENT_EMAIL_*`) do resumo operacional (`DAILY_BATCH_SUMMARY_EMAIL_*` + `EMAIL_*`), evitando que `EMAIL_TEST_MODE=false` libere clientes.
- 165 e-mails de clientes importados por matching exato de nome/razão social; 0 inválidos, 0 ambíguos, 0 não encontrados, 0 conflitos.
- Prontidão cadastral após importação: 164 clientes aptos para consulta diária e envio de e-mail; 1 pendente (`Usuário Padrão`, sem inscrição municipal).
- Dry-run cadastral de e-mail para clientes: 164 destinatários candidatos, 0 duplicidades, 0 e-mails de teste/suspeitos. Envio real aos clientes permanece bloqueado por pendência cadastral e validação humana.
- Resumo operacional real enviado em 2026-07-02T00:21:47Z para Wesley/Matheus, status `SENT`, provider message id registrado no banco.
- Teste manual controlado: limitador `DAILY_BATCH_MAX_CLIENTS_PER_CITY` implementado e testado. O teste confirmou isolamento de erro por item em Aparecida, mas uma retomada com limite restaurado expandiu o batch manual; a execução foi contida, jobs do batch foram removidos da fila e o batch manual foi encerrado como `COMPLETED_WITH_ERRORS` sem apagar dados.
- Sete lotes sintéticos antigos com prefixo `batch-summary-*` estavam com cabeçalho `RUNNING` embora seus itens já estivessem em revisão manual; os cabeçalhos foram fechados como `COMPLETED_WITH_ERRORS` com motivo `STALE_TEST_RUN_CLOSED` para remover execução fantasma do painel operacional.

## Liberação final de produção 2026-07-02

- Usuário confirmou validação manual dos 164 clientes aptos e aprovou os cadastros/e-mails para produção.
- Branch `release/production-daily-run-readiness` publicada no GitHub via SSH; commit base publicado: `4deac9c chore: prepare daily production run and client email readiness`.
- `.env` local preservado e atualizado para produção total: `CLIENT_EMAIL_SENDING_ENABLED=true`, `CLIENT_EMAIL_ALLOW_REAL_RECIPIENTS=true`, `CLIENT_EMAIL_DRY_RUN=false`.
- Scheduler diário confirmado ativo em `0 9 * * *`, timezone `America/Sao_Paulo`, com resumo operacional real para Wesley/Matheus.
- Stack Docker recriada com build, migrations sem pendências e seed executado com sucesso.
- Validação final: API, frontend, worker, PostgreSQL e Redis saudáveis; `/health` e `/ready` HTTP 200; worker health saudável, heartbeat fresco, `consultation.active=0`, `consultation.waiting=0`, `dailyBatch.active=0`, `dailyBatch.waiting=0` e DLQ visível.
- Frontend validado com Dashboard e Observabilidade HTTP 200; seções operacionais `Execucao diaria` e `Resumo por e-mail` presentes no componente operacional.
- Resumo operacional final enviado em 2026-07-02T01:06:41Z para Wesley/Matheus, status `SENT`, provedor `locaweb`, `providerMessageId=143`, confirmando scheduler ativo, envio real de clientes liberado, 164 clientes aptos e serviços saudáveis.
- Nenhum lote geral manual foi disparado na liberação final; a execução geral permanece automática às 09:00 `America/Sao_Paulo`.
- Status final: **PRODUCTION_READY_WITH_MONITORING**. Recomenda-se acompanhar a primeira execução diária real e eventuais bounces do provedor de e-mail.
