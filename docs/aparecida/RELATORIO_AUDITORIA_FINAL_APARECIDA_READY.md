# RELATORIO_AUDITORIA_FINAL_APARECIDA_READY

## Resumo executivo

O provider `aparecida` foi auditado no codigo, validado por typecheck/build, validado por testes automatizados dedicados e aprovado em smoke operacional real e smoke cross-provider dedicado a `aparecida`.

O fluxo padrao de consulta permaneceu `HTTP-first`, com `guide generation` isolada e nao acionada durante consultas normais. O worker resolve `AparecidaProvider`, o seed registra `code=aparecida` e o frontend contem a opcao `Aparecida`.

O smoke de `guide generation` ao vivo nao foi executado nesta auditoria por ausencia das envs reais obrigatorias para DUAM especifico. O status dessa fase foi tratado como `SKIPPED_ENV_MISSING`, sem bloquear a prontidao controlada do provider.

Veredito desta auditoria: `READY_WITH_LIMITATIONS`.

## Escopo validado

- Provider `aparecida` registrado e exportado corretamente.
- Worker resolvendo `AparecidaProvider`.
- Seed com `code=aparecida`.
- Frontend com opcao `Aparecida` no select de consultas.
- `executeConsultation` sem acoplamento com emissao de guia.
- `guide service` mantido como fluxo opcional e isolado.
- Persistencia de `REQUEST` e `RESPONSE` em raw payload.
- Persistencia de `NormalizedDebt` e `ExecutionEvents`.
- Validacao de PDF real por header `%PDF`.
- Protecao contra salvar wrapper HTML como `duam.pdf`.
- Mascaramento de documento e segredos em smokes.
- Smoke operacional real de `aparecida` aprovado.
- Smoke cross-provider de `aparecida` aprovado.

## Arquivos auditados

- `providers/aparecida/src/`
- `providers/aparecida/test/`
- `apps/fiscal-worker/src/domains/providers/provider-bindings.ts`
- `prisma/seed.sql`
- `apps/fiscal-admin/src/components/consultation-form.tsx`
- `.env.example`
- `tools/aparecida-operational-smoke.cjs`
- `tools/cross-provider-operational-smoke.cjs`
- `tools/aparecida-guide-smoke.cjs`
- `docs/aparecida/`
- `tests/helpers/fase02-test-utils.cjs`
- `apps/fiscal-admin/src/components/consultation-details.tsx`

## Testes executados

- `pnpm install`
- `pnpm --filter @fiscal/provider-aparecida typecheck`
- `pnpm --filter @fiscal/provider-aparecida build`
- `node --test providers/aparecida/test/aparecida-taxpayer.service.test.cjs providers/aparecida/test/aparecida-signature.service.test.cjs providers/aparecida/test/aparecida-provider.test.cjs providers/aparecida/test/aparecida-http-client.test.cjs providers/aparecida/test/aparecida-guide.service.test.cjs providers/aparecida/test/aparecida-guide.mapper.test.cjs providers/aparecida/test/aparecida-debt.mapper.test.cjs`
- `pnpm --filter @fiscal/worker typecheck`
- `pnpm --filter @fiscal/gateway-api typecheck`
- `pnpm --filter @fiscal/admin typecheck`
- `node --test tests/unit/execution-core.test.cjs`

## Resultado dos testes

- Todos os comandos acima passaram.
- Suite dedicada de `aparecida`: `24 passed`, `1 skipped`.
- O teste skipped foi o smoke protegido por env de `guide generation`, comportamento esperado.
- Os testes confirmam:
  - `providerCode = aparecida`
  - `executeConsultation` nao chama emissao de guia
  - `%PDF` e o criterio para PDF real
  - wrapper HTML nao e salvo como `duam.pdf`
  - mapper e service de guide preservam o isolamento esperado

## Smoke operacional

Execucao:

- `APARECIDA_OPERATIONAL_SMOKE_ENABLED=true`
- `node tools/aparecida-operational-smoke.cjs`

Resultado:

- `finalStatus=SUCCESS`
- `provider=aparecida`
- `providerPayloadCode=aparecida`
- `rawPayloadRequest=true`
- `rawPayloadResponse=true`
- `normalizedDebtCount=2`
- `executionEventsCount=16`
- `workerProcessed=true`
- `guideGenerationCalled=false`

Artefatos:

- `storage/smokes/aparecida/2026-06-11/105036`
- `consultationId=8bb173d4-657d-4a97-b937-01011c71a025`

## Smoke guide generation

Status: `SKIPPED_ENV_MISSING`

Motivo:

- `APARECIDA_TEST_DUAM` ausente no ambiente local
- `APARECIDA_TEST_PARCELA` ausente no ambiente local
- `APARECIDA_GUIDE_SINGLE_DUAM_ONLY` ausente no ambiente local

Observacoes:

- O fluxo live de guide nao foi executado nesta auditoria.
- A logica continua coberta por testes automatizados de mapper/service.
- O contrato de PDF real por `%PDF` foi validado nos testes automatizados.

## Smoke cross-provider

Execucao final valida:

- `CROSS_PROVIDER_SMOKE_ENABLED=true`
- `CROSS_PROVIDER_SMOKE_PROVIDERS=aparecida`
- `node tools/cross-provider-operational-smoke.cjs`

Resultado:

- `success=true`
- `providerCode=aparecida`
- `finalStatus=SUCCESS`
- `responseProvider=aparecida`
- `rawPayloadRequest=true`
- `rawPayloadResponse=true`
- `workerProcessed=true`
- `guideGenerationCalled=false`
- `guideArtifactsCreated=false`

Artefatos:

- `storage/smokes/cross-provider/2026-06-11/105751`
- `consultationId=f2a2a080-d684-49e7-b0b1-1ee0f2564392`

Observacao operacional:

- Uma tentativa inicial em paralelo com o smoke operacional gerou uma consulta orfa em `QUEUED` por deduplicacao da fila para o mesmo `provider + inscricao`.
- Esse comportamento nao alterou o provider `aparecida` e nao ocorreu na execucao correta e isolada do cross-provider.

## Frontend/admin

Validacoes confirmadas:

- `docker compose up -d --build api worker frontend` executado com sucesso.
- `http://localhost:3000/consultas` respondeu `HTTP 200`.
- `apps/fiscal-admin/src/components/consultation-form.tsx` contem a opcao `value=\"aparecida\"`.
- `apps/fiscal-admin/src/components/consultation-details.tsx` renderiza status, timeline e detalhes de consulta.

Limitacao desta fase:

- A validacao visual automatizada nao foi concluida porque o Browser plugin falhou ao iniciar o runtime (`failed to write kernel assets`) e `playwright` nao estava disponivel no host nem no runtime do container para fallback rapido.
- Assim, a presenca da opcao `Aparecida` e da tela de detalhes foi confirmada por build, rota ativa e auditoria de codigo, nao por clique visual automatizado fim a fim.

## PDF binario real

- O criterio para PDF binario real continua sendo `header %PDF`.
- `AparecidaGuideMapper.isPdfBuffer()` valida esse criterio.
- Os testes automatizados cobriram:
  - PDF real com `%PDF`
  - fallback para HTML quando o artefato nao e PDF real
  - rejeicao de wrapper HTML salvo indevidamente como PDF

## Guide generation opcional

- O fluxo de emissao de guia permanece opcional e desacoplado.
- `AparecidaProvider.executeConsultation()` nao chama `generateGuide()`.
- O teste `AparecidaProvider standard consultation does not invoke guide generation` passou.
- Os smokes operacional e cross-provider confirmaram `guideGenerationCalled=false`.

## Seguranca e mascaramento

- Documento mascarado em smokes e relatorios.
- `x-auth-token`, `authorization`, `cookie` e `signature` mascarados nos artefatos sanitizados dos smokes.
- Nenhum CNPJ completo, token, cookie, assinatura, payload PIX completo ou PDF real foi incluído neste relatorio.

## Correcoes aplicadas

- `tests/helpers/fase02-test-utils.cjs`
  - adicionado fallback de autenticacao para `/api/v1/auth/login` quando `/api/v1/auth/token` retorna `401` em ambientes com auth administrativa ativa.
- `.env.example`
  - adicionadas envs ausentes usadas pelos smokes de `aparecida` e `cross-provider`.
- `prisma/seed.sql`
  - corrigido nome do provider `aparecida` para remover valor corrompido por encoding.

## Riscos remanescentes

- `guide generation` live permanece sem validacao operacional nesta auditoria por falta das envs reais de DUAM alvo.
- A validacao visual automatizada do frontend ficou limitada por indisponibilidade do runtime de browser neste ambiente.
- Existe um comportamento sistemico de deduplicacao de fila que pode deixar consulta de smoke paralela do mesmo `provider + inscricao` em `QUEUED` sem processamento; isso nao afetou a execucao correta e isolada exigida para `aparecida`, mas deve ser acompanhado fora do escopo desta auditoria final do provider.

## Veredito final

`READY_WITH_LIMITATIONS`

Justificativa:

- O provider `aparecida` passou nos testes automatizados, no smoke operacional real e no smoke cross-provider real, com `guide generation` isolada e persistencia correta.
- As limitacoes remanescentes estao fora do fluxo padrao obrigatorio de consulta ou dependem de ambiente local para emissao de guia/validacao visual automatizada.
