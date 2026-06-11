# Runbook

## Objetivo

Orientar a operacao local e a validacao basica do provider de Goiania no fluxo oficial `PortalTributos`.

## Pre-requisitos

- provider `goiania` habilitado
- acesso ao `PortalTributos`
- solver de captcha configurado, quando aplicavel

## Fluxo esperado

1. abrir o portal oficial
2. selecionar a data de pagamento valida
3. resolver captcha
4. submeter a consulta
5. validar a chegada em `ListaDebitos`
6. capturar debitos e emitir DUAM quando aplicavel
7. validar o resultado no painel administrativo e nos logs locais

## Sinais de validacao

- `goianiaFlowMode`
- `captchaMode`
- `captchaProviderPrimary`
- `selectedDueDate`
- `dueDateSource`
- `duamFinalArtifactType`

## Falhas comuns

- sessao expirada: repetir a consulta com nova autenticacao
- captcha indisponivel: revisar configuracao do provedor de captcha
- bloqueio de concorrencia: aguardar a conclusao da execucao em andamento
- emissao sem DUAM: revisar o retorno do servico oficial e os debitos elegiveis
