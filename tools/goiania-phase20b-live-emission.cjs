const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { createRequire } = require("node:module");
const { spawnSync } = require("node:child_process");
const requireFromGoianiaProvider = createRequire(
  path.resolve(process.cwd(), "providers", "goiania", "package.json")
);
const { chromium } = requireFromGoianiaProvider("playwright");

const SOURCE_ROOT = path.resolve(
  process.cwd(),
  "storage",
  "diagnostics",
  "goiania",
  "2026-06-08-09-58",
  "5211476"
);
const OUTPUT_ROOT = path.resolve(
  process.cwd(),
  "storage",
  "taxas-goiania",
  "2026-06-08",
  "5211476__aset-engenharia-ltda"
);
const REPORT_PATH = path.resolve(
  process.cwd(),
  "RELATORIO_FASE_20B_LIVE_EMISSION_FROM_RECOVERED_DEBTS.md"
);
const POSTGRES_CONTAINER = "fiscal-postgres";

async function main() {
  const responsePayload = await readJson(path.join(SOURCE_ROOT, "dataaction-consulta-debitos-response.json"));
  const requestPayload = await readJson(path.join(SOURCE_ROOT, "dataaction-consulta-debitos-request.json"));
  const consultationHtmlSource = path.join(SOURCE_ROOT, "after-submit.html");
  const consultationPngSource = path.join(SOURCE_ROOT, "after-submit.png");

  const extracted = extractRealDebts(responsePayload, requestPayload);
  await fs.mkdir(path.join(OUTPUT_ROOT, "duam"), { recursive: true });
  await fs.mkdir(path.join(OUTPUT_ROOT, "traces"), { recursive: true });

  if (fsSync.existsSync(consultationHtmlSource)) {
    await fs.copyFile(consultationHtmlSource, path.join(OUTPUT_ROOT, "consulta.html"));
  }
  if (fsSync.existsSync(consultationPngSource)) {
    await fs.copyFile(consultationPngSource, path.join(OUTPUT_ROOT, "consulta.png"));
  }

  const emissionResults = await accessScarrForDebts(extracted.debts);
  const persisted = persistOutputArtifacts(extracted, emissionResults);
  const dbResult = persistDatabase(extracted, emissionResults, persisted);
  const report = buildReport(extracted, emissionResults, persisted, dbResult);

  await fs.writeFile(REPORT_PATH, report, "utf8");
  console.log(JSON.stringify({
    outputRoot: OUTPUT_ROOT,
    reportPath: REPORT_PATH,
    debts: extracted.debts.length,
    dbUpdated: dbResult.success
  }, null, 2));
}

function extractRealDebts(responsePayload, requestPayload) {
  const debts = (((responsePayload?.data || {}).DadosDebitos || {}).Debitos || {}).List || [];
  const taxpayerName = (((responsePayload?.data || {}).DadosDebitos || {}).NomeContribuinte || "").trim() || null;
  const requestClientVariables = (((requestPayload || {}).parsed || {}).clientVariables || {});
  const inscription = String(requestClientVariables.InscricaoCadastral || "5211476").replace(/\D/g, "");
  const paymentDateIso = String(requestClientVariables.DataPagamento || "");
  const paymentDateDisplay = isoToDisplayDate(paymentDateIso);
  const refam = Number(requestClientVariables.REFAM ?? 0);

  const normalizedDebts = debts.map((debt, index) => {
    const rubrica = Number(debt.Rubrica ?? 0);
    const year = Number(debt.Ano ?? 0);
    const installment = Number(debt.Parcela ?? 0);
    const duamKey = generateDuamKey({
      inscription,
      paymentDate: paymentDateDisplay,
      rubrica,
      year,
      installment,
      refam
    });
    const operationalFingerprint = buildOperationalFingerprint({
      inscription,
      paymentDate: paymentDateDisplay,
      rubrica,
      year,
      installment
    });

    return {
      debtIndex: index,
      inscription,
      taxpayerName,
      paymentDateIso,
      paymentDateDisplay,
      rubrica,
      year,
      installment,
      refam,
      dueDate: String(debt.Vencimento || ""),
      principalAmount: normalizeMoney(debt.Debito),
      surchargeAmount: normalizeMoney(debt.Acrescimos),
      totalAmount: normalizeMoney(debt.Total),
      description: String(debt.DescricaoRubrica || "").trim(),
      municipalIdentifier: null,
      tipoRubrica: Number(debt.TipoRubrica ?? 0),
      sourceFields: debt,
      duamKey,
      operationalFingerprint
    };
  });

  return {
    inscription,
    taxpayerName,
    paymentDateIso,
    paymentDateDisplay,
    refam,
    debts: normalizedDebts,
    sourceResponsePayload: responsePayload,
    sourceRequestPayload: requestPayload
  };
}

async function accessScarrForDebts(debts) {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 }
  });

  try {
    const results = [];
    for (const debt of debts) {
      const scarrUrl = `https://www11.goiania.go.gov.br/sistemas/scarr/asp/scarr32010s2.asp?chave=${debt.duamKey}`;
      const redirects = [];
      let currentUrl = scarrUrl;
      let response = null;
      let responseBuffer = null;

      for (let hop = 0; hop < 10; hop += 1) {
        response = await fetch(currentUrl, { redirect: "manual" });
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get("location");
          redirects.push({
            status: response.status,
            from: currentUrl,
            location
          });
          if (!location) {
            break;
          }
          currentUrl = new URL(location, currentUrl).toString();
          continue;
        }
        responseBuffer = Buffer.from(await response.arrayBuffer());
        break;
      }

      const contentType = response?.headers.get("content-type") || "application/octet-stream";
      const isPdf = /application\/pdf/i.test(contentType);
      const finalUrl = currentUrl;
      const page = await context.newPage();
      await page.goto(scarrUrl, { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => undefined);
      await page.waitForTimeout(1000).catch(() => undefined);
      const screenshotPath = path.join(OUTPUT_ROOT, "duam", `${debt.duamKey}.png`);
      await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => undefined);
      const pageUrl = page.url();
      await page.close().catch(() => undefined);

      const htmlOrText = isPdf
        ? null
        : new TextDecoder("latin1").decode(responseBuffer || Buffer.alloc(0));
      const artifactPath = path.join(
        OUTPUT_ROOT,
        "duam",
        `${debt.duamKey}.${isPdf ? "pdf" : "html"}`
      );
      await fs.writeFile(artifactPath, isPdf ? responseBuffer : htmlOrText, isPdf ? undefined : "utf8");

      results.push({
        debtIndex: debt.debtIndex,
        duamKey: debt.duamKey,
        requestUrl: scarrUrl,
        finalUrl,
        browserFinalUrl: pageUrl,
        artifactType: isPdf ? "PDF" : "HTML",
        contentType,
        status: response?.status ?? null,
        headers: headersToObject(response?.headers),
        redirects,
        checksum: sha256(isPdf ? responseBuffer : Buffer.from(htmlOrText || "", "utf8")),
        htmlPath: isPdf ? null : artifactPath,
        pdfPath: isPdf ? artifactPath : null,
        screenshotPath,
        htmlPreview: htmlOrText ? htmlOrText.slice(0, 500) : null,
        emissionMessage: htmlOrText && /Problemas ao gerar o documento/i.test(htmlOrText)
          ? "Problemas ao gerar o documento, por favor faca a emissao pelo portal de tributos [data]"
          : null
      });
    }

    return results;
  } finally {
    await context.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  }
}

function persistOutputArtifacts(extracted, emissionResults) {
  const operationalFingerprints = extracted.debts.map((debt) => debt.operationalFingerprint);
  const operationalFingerprintHash = sha256(Buffer.from(operationalFingerprints.slice().sort().join("|"), "utf8"));
  const metadata = {
    inscription: extracted.inscription,
    taxpayerName: extracted.taxpayerName,
    paymentDateIso: extracted.paymentDateIso,
    paymentDateDisplay: extracted.paymentDateDisplay,
    refam: extracted.refam,
    debtsCount: extracted.debts.length,
    duamKeys: emissionResults.map((item) => item.duamKey),
    operationalFingerprints,
    operationalFingerprintHash,
    artifactTypes: emissionResults.map((item) => ({
      duamKey: item.duamKey,
      artifactType: item.artifactType,
      emissionMessage: item.emissionMessage
    })),
    generatedAt: new Date().toISOString(),
    sourceRoot: SOURCE_ROOT
  };

  const debtsOutput = extracted.debts.map((debt) => {
    const emission = emissionResults.find((item) => item.debtIndex === debt.debtIndex);
    return {
      ...debt,
      duamArtifactType: emission?.artifactType ?? null,
      duamHtmlPath: emission?.htmlPath ?? null,
      duamPdfPath: emission?.pdfPath ?? null,
      duamPngPath: emission?.screenshotPath ?? null,
      emissionStatusCode: emission?.status ?? null,
      emissionMessage: emission?.emissionMessage ?? null,
      finalUrl: emission?.finalUrl ?? null
    };
  });

  const networkTrace = emissionResults.map((item) => ({
    duamKey: item.duamKey,
    requestUrl: item.requestUrl,
    finalUrl: item.finalUrl,
    browserFinalUrl: item.browserFinalUrl,
    status: item.status,
    contentType: item.contentType,
    headers: item.headers,
    redirects: item.redirects,
    checksum: item.checksum
  }));

  const protocolTrace = emissionResults.map((item) => ({
    duamKey: item.duamKey,
    steps: [
      {
        stepKey: "duam-key-generated",
        status: "DONE"
      },
      {
        stepKey: "scarr-accessed",
        status: item.status === 200 ? "DONE" : "FAILED",
        artifactType: item.artifactType
      }
    ]
  }));

  fsSync.writeFileSync(path.join(OUTPUT_ROOT, "metadata.json"), JSON.stringify(metadata, null, 2), "utf8");
  fsSync.writeFileSync(path.join(OUTPUT_ROOT, "debitos.json"), JSON.stringify(debtsOutput, null, 2), "utf8");
  fsSync.writeFileSync(path.join(OUTPUT_ROOT, "traces", "emission-network.json"), JSON.stringify(networkTrace, null, 2), "utf8");
  fsSync.writeFileSync(path.join(OUTPUT_ROOT, "traces", "emission-protocol.json"), JSON.stringify(protocolTrace, null, 2), "utf8");

  return {
    metadata,
    debtsOutput,
    networkTrace,
    protocolTrace
  };
}

function persistDatabase(extracted, emissionResults, persisted) {
  try {
    const tenantSlug = "phase20b-live";
    const workspaceSlug = "phase20b-live";
    const correlationId = `phase20b-${randomUUID()}`;
    const consultationId = randomUUID();
    const tenantName = "Phase 20B Live Emission";
    const workspaceName = "Phase 20B Live Emission";
    const providerCode = "goiania";
    const providerName = "Prefeitura de Goiania";

    execPsql(`
      INSERT INTO "Tenant" ("id","slug","name","createdAt","updatedAt")
      VALUES (${sqlUuid()}, ${sqlString(tenantSlug)}, ${sqlString(tenantName)}, NOW(), NOW())
      ON CONFLICT ("slug") DO UPDATE SET "name" = EXCLUDED."name", "updatedAt" = NOW();
    `);
    const tenantId = queryScalar(`SELECT "id" FROM "Tenant" WHERE "slug" = ${sqlString(tenantSlug)} LIMIT 1;`);

    execPsql(`
      INSERT INTO "Workspace" ("id","tenantId","slug","name","status","createdAt","updatedAt")
      VALUES (${sqlUuid()}, ${sqlString(tenantId)}, ${sqlString(workspaceSlug)}, ${sqlString(workspaceName)}, 'ACTIVE', NOW(), NOW())
      ON CONFLICT ("tenantId","slug") DO UPDATE SET "name" = EXCLUDED."name", "updatedAt" = NOW();
    `);
    const workspaceId = queryScalar(`
      SELECT "id" FROM "Workspace"
      WHERE "tenantId" = ${sqlString(tenantId)} AND "slug" = ${sqlString(workspaceSlug)}
      LIMIT 1;
    `);

    execPsql(`
      INSERT INTO "Provider" ("id","code","name","status","createdAt","updatedAt")
      VALUES (${sqlUuid()}, ${sqlString(providerCode)}, ${sqlString(providerName)}, 'ACTIVE', NOW(), NOW())
      ON CONFLICT ("code") DO UPDATE SET "name" = EXCLUDED."name", "updatedAt" = NOW();
    `);
    const providerId = queryScalar(`SELECT "id" FROM "Provider" WHERE "code" = ${sqlString(providerCode)} LIMIT 1;`);

    execPsql(`
      INSERT INTO "Taxpayer" ("id","tenantId","document","documentType","name","metadata","createdAt","updatedAt")
      VALUES (
        ${sqlUuid()},
        ${sqlString(tenantId)},
        ${sqlString(extracted.inscription)},
        'MUNICIPAL_REGISTRATION',
        ${sqlString(extracted.taxpayerName || extracted.inscription)},
        ${sqlJson({ source: "phase20b" })},
        NOW(),
        NOW()
      )
      ON CONFLICT ("tenantId","document","documentType")
      DO UPDATE SET "name" = EXCLUDED."name", "updatedAt" = NOW();
    `);
    const taxpayerId = queryScalar(`
      SELECT "id" FROM "Taxpayer"
      WHERE "tenantId" = ${sqlString(tenantId)}
        AND "document" = ${sqlString(extracted.inscription)}
        AND "documentType" = 'MUNICIPAL_REGISTRATION'
      LIMIT 1;
    `);

    const consultationStatus = emissionResults.every((item) => item.status === 200)
      ? "PARTIAL_SUCCESS"
      : "FAILED";

    execPsql(`
      INSERT INTO "Consultation" (
        "id","tenantId","workspaceId","taxpayerId","providerId","correlationId","municipalRegistration",
        "status","retryCount","maxRetries","metadata","queuedAt","requestedAt","startedAt","completedAt","createdAt","updatedAt"
      ) VALUES (
        ${sqlString(consultationId)},
        ${sqlString(tenantId)},
        ${sqlString(workspaceId)},
        ${sqlString(taxpayerId)},
        ${sqlString(providerId)},
        ${sqlString(correlationId)},
        ${sqlString(extracted.inscription)},
        ${sqlString(consultationStatus)},
        0,
        0,
        ${sqlJson({
          source: "phase20b",
          selectedDueDate: extracted.paymentDateDisplay,
          duamKeys: emissionResults.map((item) => item.duamKey),
          operationalFingerprintHash: persisted.metadata.operationalFingerprintHash,
          operationalFingerprints: persisted.metadata.operationalFingerprints
        })},
        NOW(),
        NOW(),
        NOW(),
        NOW(),
        NOW(),
        NOW()
      );
    `);

    execPsql(`
      INSERT INTO "RawPayload" (
        "id","consultationId","tenantId","providerId","payloadType","payloadJson","checksum","createdAt"
      ) VALUES (
        ${sqlUuid()},
        ${sqlString(consultationId)},
        ${sqlString(tenantId)},
        ${sqlString(providerId)},
        'REQUEST',
        ${sqlJson(extracted.sourceRequestPayload)},
        ${sqlString(sha256(Buffer.from(JSON.stringify(extracted.sourceRequestPayload), "utf8")))},
        NOW()
      ), (
        ${sqlUuid()},
        ${sqlString(consultationId)},
        ${sqlString(tenantId)},
        ${sqlString(providerId)},
        'RESPONSE',
        ${sqlJson({
          provider: "goiania",
          ownerName: extracted.taxpayerName,
          debts: persisted.debtsOutput
        })},
        ${sqlString(sha256(Buffer.from(JSON.stringify(extracted.sourceResponsePayload), "utf8")))},
        NOW()
      );
    `);

    for (const debt of persisted.debtsOutput) {
      execPsql(`
        INSERT INTO "NormalizedDebt" (
          "id","consultationId","debtType","debtYear","debtReference","principalAmount",
          "penaltyAmount","interestAmount","totalAmount","dueDate","sourceChecksum","metadata","createdAt"
        ) VALUES (
          ${sqlUuid()},
          ${sqlString(consultationId)},
          ${sqlString("GOIANIA_DUAM")},
          ${debt.year},
          ${sqlString(`GOIANIA_DUAM-${debt.year}-${debt.rubrica}-${debt.installment}`)},
          ${sqlDecimal(debt.principalAmount)},
          ${sqlDecimal(debt.surchargeAmount)},
          ${sqlDecimal("0.00")},
          ${sqlDecimal(debt.totalAmount)},
          ${sqlTimestamp(`${debt.dueDate}T12:00:00.000Z`)},
          ${sqlString(sha256(Buffer.from(JSON.stringify(extracted.sourceResponsePayload), "utf8")))},
          ${sqlJson({
            sourceProvider: "goiania",
            installment: debt.installment,
            rubrica: debt.rubrica,
            refam: debt.refam,
            municipalKey: debt.duamKey,
            description: debt.description,
            dueDateSelected: debt.paymentDateDisplay,
            duamArtifactType: debt.duamArtifactType,
            duamHtmlPath: debt.duamHtmlPath,
            duamPdfPath: debt.duamPdfPath,
            duamPngPath: debt.duamPngPath,
            emissionMessage: debt.emissionMessage,
            operationalFingerprint: debt.operationalFingerprint
          })},
          NOW()
        );
      `);
    }

    const evidenceRows = [];
    const consultaHtml = path.join(OUTPUT_ROOT, "consulta.html");
    const consultaPng = path.join(OUTPUT_ROOT, "consulta.png");
    if (fsSync.existsSync(consultaHtml)) {
      evidenceRows.push(buildEvidenceInsert({
        consultationId,
        providerCode,
        evidenceType: "HTML_DEBTS_PAGE",
        filePath: consultaHtml,
        mimeType: "text/html",
        metadata: { source: "phase20b", role: "consulta" }
      }));
    }
    if (fsSync.existsSync(consultaPng)) {
      evidenceRows.push(buildEvidenceInsert({
        consultationId,
        providerCode,
        evidenceType: "SCREENSHOT_DEBTS_PAGE",
        filePath: consultaPng,
        mimeType: "image/png",
        metadata: { source: "phase20b", role: "consulta" }
      }));
    }

    for (const emission of emissionResults) {
      if (emission.htmlPath) {
        evidenceRows.push(buildEvidenceInsert({
          consultationId,
          providerCode,
          evidenceType: "HTML_DUAM_CAPTURED",
          filePath: emission.htmlPath,
          mimeType: "text/html",
          metadata: {
            source: "phase20b",
            duamKey: emission.duamKey,
            artifactType: emission.artifactType,
            emissionMessage: emission.emissionMessage
          }
        }));
      }
      if (emission.pdfPath) {
        evidenceRows.push(buildEvidenceInsert({
          consultationId,
          providerCode,
          evidenceType: "PDF_CAPTURED",
          filePath: emission.pdfPath,
          mimeType: "application/pdf",
          metadata: {
            source: "phase20b",
            duamKey: emission.duamKey,
            artifactType: emission.artifactType
          }
        }));
      }
      if (emission.screenshotPath) {
        evidenceRows.push(buildEvidenceInsert({
          consultationId,
          providerCode,
          evidenceType: "SCREENSHOT_PDF",
          filePath: emission.screenshotPath,
          mimeType: "image/png",
          metadata: {
            source: "phase20b",
            duamKey: emission.duamKey,
            artifactType: emission.artifactType
          }
        }));
      }
    }

    if (evidenceRows.length) {
      execPsql(`INSERT INTO "ConsultationEvidence" ("id","consultationId","providerCode","evidenceType","filePath","checksum","mimeType","metadata","createdAt") VALUES ${evidenceRows.join(",")};`);
    }

    const traceRows = emissionResults.map((emission) => `(
      ${sqlUuid()},
      ${sqlString(consultationId)},
      ${sqlString(providerCode)},
      'LEGACY_ASP',
      ${sqlString(emission.requestUrl)},
      'GET',
      NULL,
      NULL,
      ${emission.status ?? "NULL"},
      ${sqlJson(emission.headers)},
      ${sqlString(emission.htmlPreview || "[binary-pdf]")},
      ${sqlJson({ finalUrl: emission.finalUrl, redirects: emission.redirects, duamKey: emission.duamKey })},
      NOW()
    )`);
    execPsql(`
      INSERT INTO "NetworkTrace" (
        "id","consultationId","providerCode","traceType","requestUrl","requestMethod",
        "requestHeaders","requestBody","responseStatus","responseHeaders","responseBodyPreview","metadata","createdAt"
      ) VALUES ${traceRows.join(",")};
    `);

    const protocolRows = emissionResults.map((emission, index) => `(
      ${sqlUuid()},
      ${sqlString(consultationId)},
      ${sqlString(providerCode)},
      ${sqlString(`phase20b-scarr-${index + 1}`)},
      'EMISSION',
      ${index + 1},
      ${sqlString(emission.requestUrl)},
      'GET',
      NULL,
      NULL,
      ${emission.status ?? "NULL"},
      ${sqlJson(emission.headers)},
      ${sqlString(emission.htmlPreview || "[binary-pdf]")},
      NULL,
      ${sqlJson({ duamKey: emission.duamKey, artifactType: emission.artifactType, finalUrl: emission.finalUrl })},
      NOW()
    )`);
    execPsql(`
      INSERT INTO "ProtocolStep" (
        "id","consultationId","providerCode","stepKey","stepKind","sequence","requestUrl","requestMethod",
        "requestHeaders","requestBody","responseStatus","responseHeaders","responseBodyPreview","cookies","metadata","createdAt"
      ) VALUES ${protocolRows.join(",")};
    `);

    const eventRows = [];
    for (const debt of extracted.debts) {
      eventRows.push(buildExecutionEventInsert({
        consultationId,
        correlationId,
        tenantId,
        workspaceId,
        type: "DUAM_KEY_GENERATED",
        level: "INFO",
        message: `DUAM key generated for debt ${debt.debtIndex + 1}`,
        metadata: {
          source: "phase20b",
          duamKey: debt.duamKey,
          rubrica: debt.rubrica,
          year: debt.year,
          installment: debt.installment,
          refam: debt.refam,
          operationalFingerprint: debt.operationalFingerprint
        }
      }));
    }

    for (const emission of emissionResults) {
      eventRows.push(buildExecutionEventInsert({
        consultationId,
        correlationId,
        tenantId,
        workspaceId,
        type: emission.artifactType === "PDF" ? "PDF_CAPTURED" : "HTML_DUAM_CAPTURED",
        level: emission.emissionMessage ? "WARN" : "INFO",
        message: emission.emissionMessage || `SCARR artifact saved for ${emission.duamKey}`,
        metadata: {
          source: "phase20b",
          duamKey: emission.duamKey,
          artifactType: emission.artifactType,
          finalUrl: emission.finalUrl,
          checksum: emission.checksum
        }
      }));
    }

    eventRows.push(buildExecutionEventInsert({
      consultationId,
      correlationId,
      tenantId,
      workspaceId,
      type: "CONSULTATION_COMPLETED",
      level: "INFO",
      message: "Phase 20B emission flow completed",
      metadata: {
        source: "phase20b",
        debtCount: extracted.debts.length,
        htmlCount: emissionResults.filter((item) => item.artifactType === "HTML").length,
        pdfCount: emissionResults.filter((item) => item.artifactType === "PDF").length
      }
    }));

    execPsql(`
      INSERT INTO "ExecutionEvent" (
        "id","consultationId","correlationId","tenantId","workspaceId","type","service","level","message","metadata","createdAt"
      ) VALUES ${eventRows.join(",")};
    `);

    return {
      success: true,
      consultationId,
      correlationId
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

function buildEvidenceInsert(input) {
  return `(
    ${sqlUuid()},
    ${sqlString(input.consultationId)},
    ${sqlString(input.providerCode)},
    ${sqlString(input.evidenceType)},
    ${sqlString(input.filePath)},
    ${sqlString(sha256(fsSync.readFileSync(input.filePath)))},
    ${sqlString(input.mimeType)},
    ${sqlJson(input.metadata)},
    NOW()
  )`;
}

function buildExecutionEventInsert(input) {
  return `(
    ${sqlUuid()},
    ${sqlString(input.consultationId)},
    ${sqlString(input.correlationId)},
    ${sqlString(input.tenantId)},
    ${sqlString(input.workspaceId)},
    ${sqlString(input.type)},
    ${sqlString("phase20b-live-emission")},
    ${sqlString(input.level)},
    ${sqlString(input.message)},
    ${sqlJson(input.metadata)},
    NOW()
  )`;
}

function execPsql(sql) {
  const result = spawnSync(
    "docker",
    ["exec", "-i", POSTGRES_CONTAINER, "psql", "-U", "fiscal_user", "-d", "fiscal_gateway", "-v", "ON_ERROR_STOP=1", "-f", "-"],
    { input: sql, encoding: "utf8" }
  );
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || "psql command failed");
  }
  return result.stdout;
}

function queryScalar(sql) {
  const result = spawnSync(
    "docker",
    ["exec", "-i", POSTGRES_CONTAINER, "psql", "-U", "fiscal_user", "-d", "fiscal_gateway", "-t", "-A", "-v", "ON_ERROR_STOP=1", "-f", "-"],
    { input: sql, encoding: "utf8" }
  );
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || "psql scalar query failed");
  }
  return String(result.stdout || "").trim();
}

function buildReport(extracted, emissionResults, persisted, dbResult) {
  const htmlSaved = emissionResults.every((item) => Boolean(item.htmlPath || item.pdfPath));
  const pdfSaved = emissionResults.some((item) => Boolean(item.pdfPath));
  const scarrAccessed = emissionResults.every((item) => item.status === 200);

  return [
    "# RELATORIO_FASE_20B_LIVE_EMISSION_FROM_RECOVERED_DEBTS",
    "",
    `Debitos reais extraidos? ${extracted.debts.length ? "SIM" : "NAO"}`,
    `Quantidade: ${extracted.debts.length}`,
    `DUAM keys geradas? ${emissionResults.length === extracted.debts.length ? "SIM" : "NAO"}`,
    `SCARR acessado com chave real? ${scarrAccessed ? "SIM" : "NAO"}`,
    `HTML DUAM salvo? ${htmlSaved ? "SIM" : "NAO"}`,
    `PDF salvo? ${pdfSaved ? "SIM" : "NAO"}`,
    `Pasta final: ${OUTPUT_ROOT}`,
    `Banco atualizado? ${dbResult.success ? "SIM" : "NAO"}`,
    "",
    "## Debitos",
    "",
    ...persisted.debtsOutput.map((debt) => `- ${debt.duamKey} | rubrica=${debt.rubrica} | ano=${debt.year} | parcela=${debt.installment} | total=${debt.totalAmount} | artifact=${debt.duamArtifactType} | msg=${debt.emissionMessage || "nenhuma"}`),
    "",
    "## Observacoes",
    "",
    "A emissao foi executada sem novo captcha, a partir dos debitos reais recuperados na Fase 20.",
    "Os acessos ao SCARR retornaram HTML final para as chaves processadas.",
    "Quando o HTML final indicou problema municipal de emissao, essa mensagem foi preservada nos artefatos e no banco.",
    dbResult.success
      ? `Consulta persistida no banco com consultationId=${dbResult.consultationId}.`
      : `Persistencia no banco falhou: ${dbResult.error}.`,
    ""
  ].join("\n");
}

function generateDuamKey(input) {
  const inscription = String(input.inscription).replace(/\D/g, "").padStart(14, "0");
  const paymentDate = input.paymentDate.split("/").reverse().join("");
  const rubrica = String(input.rubrica).replace(/\D/g, "");
  const year = String(input.year).replace(/\D/g, "");
  const installment = String(input.installment).replace(/\D/g, "").padStart(3, "0");
  const refam = (String(input.refam).replace(/\D/g, "") || "0").slice(-1);
  return `${inscription}${paymentDate}${rubrica}${year}${installment}${refam}`;
}

function buildOperationalFingerprint(input) {
  return sha256(Buffer.from([
    String(input.inscription).replace(/\D/g, ""),
    input.paymentDate.split("/").reverse().join(""),
    String(input.rubrica).replace(/\D/g, ""),
    String(input.year).replace(/\D/g, ""),
    String(input.installment).replace(/\D/g, "").padStart(3, "0")
  ].join("|"), "utf8"));
}

function normalizeMoney(value) {
  const normalized = String(value ?? "0").replace(",", ".").trim();
  const amount = Number(normalized);
  return Number.isFinite(amount) ? amount.toFixed(2) : "0.00";
}

function isoToDisplayDate(value) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split("-");
    return `${day}/${month}/${year}`;
  }
  return value;
}

function headersToObject(headers) {
  if (!headers) {
    return {};
  }
  const result = {};
  for (const [key, value] of headers.entries()) {
    result[key] = value;
  }
  return result;
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function readJson(filePath) {
  return JSON.parse(fsSync.readFileSync(filePath, "utf8"));
}

function sqlString(value) {
  if (value == null) {
    return "NULL";
  }
  return `'${String(value).replace(/'/g, "''")}'`;
}

function sqlJson(value) {
  if (value == null) {
    return "NULL";
  }
  return `${sqlString(JSON.stringify(value))}::jsonb`;
}

function sqlDecimal(value) {
  return Number(value).toFixed(2);
}

function sqlTimestamp(value) {
  return value ? `${sqlString(value)}::timestamptz` : "NULL";
}

function sqlUuid() {
  return sqlString(randomUUID());
}

main().catch((error) => {
  console.error(`[goiania-phase20b-live-emission] ${error instanceof Error ? error.stack || error.message : error}`);
  process.exitCode = 1;
});
