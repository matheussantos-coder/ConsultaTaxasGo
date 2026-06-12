# Relatorio de Auditoria Final do Front Operacional

## Escopo da auditoria

Validacao completa do front operacional em `http://localhost:3000/operacao`, incluindo autenticacao, build efetivamente carregada, rotas protegidas, erros de navegador/API e comparacao contra o escopo aprovado.

Data da auditoria: `2026-06-12`

## Fase 1 - Diagnostico de autenticacao

### Resultado

- Autenticacao atual: JWT via backend
- Front protegido: sim
- Rota sem sessao: redireciona para `/login?next=%2Foperacao`
- Endpoint de login: `POST /api/v1/auth/login`
- Controller: `apps/fiscal-gateway-api/src/modules/auth/auth.controller.ts`
- Service que gera JWT: `apps/fiscal-gateway-api/src/modules/auth/auth.service.ts`
- Geracao de token: `JwtService.sign(...)` em `signDemoToken`
- Guardas das rotas operacionais: `JwtAuthGuard`, `TenantGuard`, `RolesGuard`

### Observacao estrutural importante

Nao existe tabela de usuarios administrativos no banco atual.

Evidencias:

- `prisma/schema.prisma` nao define `User`, `AdminUser` ou equivalente
- o banco possui `Tenant`, `Workspace`, `Client`, `Consultation`, `ExecutionEvent` etc., mas nao possui tabela de usuarios
- a seed (`prisma/seed.sql`) cria `Tenant`, `Workspace`, `Provider` e `Taxpayer`, nao cria usuarios

Portanto, a autenticacao operacional atual e baseada em variaveis de ambiente, nao em usuarios persistidos no banco.

### Roles existentes

Enum `UserRole` confirmada no banco:

- `ADMIN`
- `OPERATOR`
- `ANALYST`
- `SUPPORT`
- `SYSTEM`

### Usuario administrativo encontrado ou criado

Nao havia usuario operacional persistido em banco.

Foi provisionada credencial operacional local baseada em ambiente para a auditoria:

- email/username: `admin@local`
- senha: `Admin@123456`
- role efetiva no JWT: `ADMIN`

### Validacao real do login

Login validado com sucesso via endpoint real:

- request: `POST http://localhost:3001/api/v1/auth/login`
- payload: `{"username":"admin@local","password":"Admin@123456"}`
- resposta: `201`
- retorno: `accessToken`, `tenantId`, `workspaceId`

### Credencial operacional valida

- email: `admin@local`
- senha: `Admin@123456`
- role: `ADMIN`
- endpoint correto: `POST /api/v1/auth/login`

## Fase 2 - Validacao da build do frontend

### Git local

- branch atual: `audit/aparecida-readiness`
- commit atual esperado: `acc13c2858891e915bfd05e04667ecaf39281411`

### Containers e imagens em execucao

- frontend container: `fiscal-admin`
- frontend image: `sistemaconsultataxas-frontend:latest`
- frontend image id: `sha256:38fb58983e78e2d2ec208e89c1159eb4c580c8e27d05d5e7e1f1918935752c71`
- frontend created: `2026-06-12T15:53:02.545413061Z`

- api container: `fiscal-gateway-api`
- api image: `sistemaconsultataxas-api:latest`
- api image id: `sha256:e025930ff964e7427ad0cd3aef27f294c4e8e04ace00322fd933c8cf6c50a464`
- api created: `2026-06-12T15:52:50.819428094Z`

### Cache, volume e divergencias

- o frontend nao possui volumes montados sobrescrevendo `/app`
- a API possui apenas volumes de storage
- nao foi encontrada evidencia de cache antigo servindo build anterior
- o frontend em execucao e uma build local recente do workspace atual

### Commit carregado pelo frontend

O artefato do frontend nao embute hash de commit em metadata exposta pelo app, entao nao existe um `commit carregado` legivel na interface ou no container para confronto direto.

Conclusao auditavel:

- commit esperado: `acc13c2858891e915bfd05e04667ecaf39281411`
- commit carregado pelo frontend: nao exposto pelo artefato
- evidencia de aderencia: container sem volume de source, imagem recriada localmente na data da auditoria, e telas renderizando exatamente os componentes operacionais esperados

## Fase 3 - Validacao das rotas operacionais

### Comportamento real sem autenticacao

Ao acessar `http://localhost:3000/operacao` sem sessao, o sistema mostra a tela:

- `Autenticacao operacional`
- `O admin exige token JWT emitido pelo backend`

Isso foi confirmado por screenshot e e o comportamento correto do front protegido, nao uma prova de build errada.

### Comportamento real apos autenticacao

Apos login com `admin@local / Admin@123456`, as rotas abaixo carregaram com sucesso:

- `/operacao`
- `/operacao/clientes`
- `/operacao/clientes/novo`
- `/operacao/execucoes`
- `/operacao/execucoes/[id]`
- `/operacao/resultados-diarios`
- `/operacao/alertas`

### Erros de navegador e API

Resultado da navegacao autenticada:

- erros JS: nenhum
- erros console: nenhum
- requests 4xx: nenhum
- requests 5xx: nenhum

## Fase 4 - Comparacao contra o escopo aprovado

### Dashboard

- cards operacionais: `OK`
- status BullMQ: `OK`
- Redis: `OK`
- ultimas execucoes: `OK`
- alertas recentes: `OK`

### Clientes

- documento mascarado: `OK`
- ativar/desativar: `OK`
- providers vinculados: `OK`

### Cadastro de clientes

- formulario unico: `OK`
- providers no mesmo formulario: `OK`
- inputs especificos por provider: `OK`

### Execucoes

- filtros visiveis: `OK`
- detalhe da execucao: `OK`
- eventos: `OK`
- debitos: `OK`

### Resultados diarios

- metricas: `OK`
- relatorios: `PARCIAL`

Motivo do `PARCIAL`:

- a tela mostra `dailyReportPath` e `logPath`, mas como texto bruto; nao ha acao clara de abrir o relatorio diretamente pela interface

### Alertas

- severidade: `OK`
- provider: `OK`
- erro: `OK`
- acao recomendada: `OK`

## Divergencias entre relatorio anterior e execucao real

### Confirmado como verdadeiro

- o front operacional completo existe
- dashboard operacional existe
- gestao de clientes existe
- cadastro de clientes existe
- execucoes existem
- resultados diarios existem
- alertas existem
- metricas BullMQ/Redis/scheduler aparecem no dashboard

### Divergencia real identificada

O acesso direto em `/operacao` sem sessao leva a conclusao errada de que existe apenas uma tela de login.

Na pratica:

- o front existe
- esta protegido por autenticacao
- a credencial operacional local nao estava documentada de forma obvia
- nao havia usuario em banco porque o modelo atual usa autenticacao por ambiente

## Screenshots geradas

Diretorio:

- `storage/screenshots/front-operacional-auditoria`

Arquivos principais:

- `00-operacao-sem-auth.png`
- `dashboard.png`
- `clientes.png`
- `clientes-novo.png`
- `execucoes.png`
- `execucao-detalhe.png`
- `resultados-diarios.png`
- `alertas.png`
- `auditoria-front-summary.json`

## Correcoes aplicadas durante a auditoria

### Aplicadas

1. Provisionada credencial operacional local por ambiente:
   - `ADMIN_AUTH_USERNAME=admin@local`
   - `ADMIN_AUTH_PASSWORD=Admin@123456`
   - `ADMIN_AUTH_EMAIL=admin@local`

2. Atualizado `.env.example` para refletir a credencial operacional local padrao da auditoria.

### Nao aplicadas por nao serem falha bloqueante

- nao foi criada tabela de usuarios, porque a autenticacao implementada atualmente nao usa persistencia de usuarios
- nao foi alterado o modelo de auth para banco, porque isso seria mudanca arquitetural fora de uma correcao simples

## Veredito

- autenticacao: `OK`, com a ressalva de que e baseada em ambiente e nao em usuario persistido
- usuario admin encontrado ou criado: `CRIADO`, como credencial local por ambiente
- login funcional: `OK`
- front operacional encontrado: `OK`
- divergencias graves entre relatorio e execucao: `NAO`

## Conclusao final

`FRONT_APROVADO`

O front operacional aprovado realmente existe e esta disponivel na build atual. O motivo de parecer que havia apenas uma tela de login era a ausencia de sessao autenticada e a falta de uma credencial local operacional evidente. A interface operacional, apos autenticacao, corresponde substancialmente ao escopo aprovado, com unica ressalva parcial na navegacao direta de relatorios diarios.
