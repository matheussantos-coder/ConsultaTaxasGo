const test = require("node:test");
const assert = require("node:assert/strict");

const fixture = require("./fixtures/no-debts.fixture.json");
const realDebtsFixture = require("./fixtures/real-debts.fixture.json");
const {
  AparecidaProvider,
  AparecidaDebtMapper
} = require("../dist/index.js");

function createProvider() {
  return new AparecidaProvider(
    {
      async bootstrap() {
        return {
          token: "public-token",
          moduleCode: "24",
          login: "$SERVICOSONLINE",
          bootstrapAt: new Date().toISOString()
        };
      }
    },
    {
      async carregarAtributos() {
        return fixture.attributes;
      },
      async pesquisarContribuintes() {
        return fixture.taxpayers;
      }
    },
    {
      async getInscricoesDoContribuinte() {
        return fixture.inscricoes;
      },
      async atualizaDividaContribuinte() {
        return;
      },
      async getDadosRelatorioExtratoDivida() {
        return fixture.reportConfig;
      },
      async pesquisarDebitos() {
        return fixture.debtResponse;
      }
    },
    new AparecidaDebtMapper()
  );
}

test("AparecidaProvider returns non-partial empty debt result for no-debt fixture", async () => {
  const provider = createProvider();
  const result = await provider.executeConsultation({
    consultationId: "consultation-1",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    providerId: "provider-1",
    providerCode: "aparecida",
    municipalRegistration: "53214505000115",
    correlationId: "corr-1",
    retryCount: 0
  });

  assert.equal(result.partial, false);
  assert.equal(result.responsePayload.debts.length, 0);
  assert.equal(result.metadata.logicalStatus, "no_open_debts");
  assert.equal(result.metadata.contractStatus, "CONFIRMED_EMPTY_LIST");
  assert.equal(result.metadata.rawTotals.valor_total, 0);
  assert.equal(result.metadata.capabilities.guideGenerationMode, "browser-assisted");
});

test("AparecidaProvider returns taxpayer_not_found when search is empty", async () => {
  const provider = new AparecidaProvider(
    { async bootstrap() { return { token: "public-token", moduleCode: "24", login: null, bootstrapAt: new Date().toISOString() }; } },
    {
      async carregarAtributos() { return fixture.attributes; },
      async pesquisarContribuintes() { return []; }
    },
    {},
    new AparecidaDebtMapper()
  );

  const result = await provider.executeConsultation({
    consultationId: "consultation-2",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    providerId: "provider-1",
    providerCode: "aparecida",
    municipalRegistration: "00000000000000",
    correlationId: "corr-2",
    retryCount: 0
  });

  assert.equal(result.metadata.logicalStatus, "taxpayer_not_found");
  assert.equal(result.metadata.reason, "taxpayer_not_found");
  assert.deepEqual(result.responsePayload.debts, []);
  assert.equal(result.partial, false);
  assert.equal(result.metadata.contractStatus, "NO_TAXPAYER_FOUND");
});

test("AparecidaProvider propagates confirmed live debt fixture", async () => {
  const provider = new AparecidaProvider(
    {
      async bootstrap() {
        return {
          token: "public-token",
          moduleCode: "24",
          login: "$SERVICOSONLINE",
          bootstrapAt: new Date().toISOString()
        };
      }
    },
    {
      async carregarAtributos() {
        return fixture.attributes;
      },
      async pesquisarContribuintes() {
        return [realDebtsFixture.taxpayer];
      }
    },
    {
      async getInscricoesDoContribuinte() {
        return "3110122302";
      },
      async atualizaDividaContribuinte() {
        return;
      },
      async getDadosRelatorioExtratoDivida() {
        return {
          nomeRelatorio: "divida_aparecida",
          formatoRelatorio: "jasper",
          endereco: realDebtsFixture.taxpayer.endereco
        };
      },
      async pesquisarDebitos() {
        return realDebtsFixture.debtResponse;
      }
    },
    new AparecidaDebtMapper()
  );

  const result = await provider.executeConsultation({
    consultationId: "consultation-3",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    providerId: "provider-1",
    providerCode: "aparecida",
    municipalRegistration: "54067594000187",
    correlationId: "corr-3",
    retryCount: 0
  });

  assert.equal(result.metadata.contractStatus, "CONFIRMED_REAL_ITEMS");
  assert.equal(result.responsePayload.ownerName, "LFS SOLUCOES TECNOLOGICA LTDA");
  assert.equal(result.responsePayload.debts.length, 2);
  assert.equal(result.responsePayload.debts[0].municipalKey, "45282371");
  assert.equal(result.metadata.rawTotals.valor_total, 884.88);
});

test("AparecidaProvider standard consultation does not invoke guide generation", async () => {
  let guideCalled = false;
  const provider = new AparecidaProvider(
    {
      async bootstrap() {
        return {
          token: "public-token",
          moduleCode: "24",
          login: "$SERVICOSONLINE",
          bootstrapAt: new Date().toISOString()
        };
      }
    },
    {
      async carregarAtributos() {
        return fixture.attributes;
      },
      async pesquisarContribuintes() {
        return fixture.taxpayers;
      }
    },
    {
      async getInscricoesDoContribuinte() {
        return fixture.inscricoes;
      },
      async atualizaDividaContribuinte() {
        return;
      },
      async getDadosRelatorioExtratoDivida() {
        return fixture.reportConfig;
      },
      async pesquisarDebitos() {
        return fixture.debtResponse;
      },
      async generateGuide() {
        guideCalled = true;
        throw new Error("guide should stay isolated");
      }
    },
    new AparecidaDebtMapper()
  );

  const result = await provider.executeConsultation({
    consultationId: "consultation-4",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    providerId: "provider-1",
    providerCode: "aparecida",
    municipalRegistration: "53214505000115",
    correlationId: "corr-4",
    retryCount: 0,
    metadata: {
      requestGuideGeneration: true
    }
  });

  assert.equal(guideCalled, false);
  assert.equal(result.partial, false);
  assert.deepEqual(result.responsePayload.debts, []);
});

test("AparecidaProvider emits operational runtime events for bootstrap, taxpayer and debt search", async () => {
  const emittedEvents = [];
  const provider = createProvider();

  const result = await provider.executeConsultation({
    consultationId: "consultation-5",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    providerId: "provider-1",
    providerCode: "aparecida",
    municipalRegistration: "53214505000115",
    correlationId: "corr-5",
    retryCount: 0,
    runtime: {
      async emitOperationalEvent(input) {
        emittedEvents.push(input);
      }
    }
  });

  assert.equal(result.partial, false);
  assert.deepEqual(emittedEvents.map((item) => item.name), [
    "PROVIDER_BOOTSTRAP_STARTED",
    "PROVIDER_BOOTSTRAP_COMPLETED",
    "TAXPAYER_SEARCH_STARTED",
    "TAXPAYER_SEARCH_COMPLETED",
    "DEBT_SEARCH_STARTED",
    "DEBT_SEARCH_COMPLETED"
  ]);
  assert.equal(typeof emittedEvents[1].durationMs, "number");
  assert.equal(typeof emittedEvents[5].debtCount, "number");
});

test("AparecidaProvider classifica fetch failed na captura de guia", async () => {
  const runtimeStub = {
    async emitEvent() {
      return;
    },
    async persistEvidence() {
      return;
    },
    async persistPdfInterception() {
      return;
    },
    async persistProtocolStep() {
      return;
    }
  };
  const provider = new AparecidaProvider(
    {
      async bootstrap() {
        return {
          token: "public-token",
          moduleCode: "24",
          login: "$SERVICOSONLINE",
          bootstrapAt: new Date().toISOString()
        };
      }
    },
    {
      async carregarAtributos() {
        return fixture.attributes;
      },
      async pesquisarContribuintes() {
        return [realDebtsFixture.taxpayer];
      }
    },
    {
      async getInscricoesDoContribuinte() {
        return "3110122302";
      },
      async atualizaDividaContribuinte() {
        return;
      },
      async getDadosRelatorioExtratoDivida() {
        return {
          nomeRelatorio: "divida_aparecida",
          formatoRelatorio: "jasper",
          endereco: realDebtsFixture.taxpayer.endereco
        };
      },
      async pesquisarDebitos() {
        return realDebtsFixture.debtResponse;
      }
    },
    new AparecidaDebtMapper(),
    {
      async generateGuide() {
        throw new Error("fetch failed");
      }
    },
    runtimeStub
  );

  const result = await provider.executeConsultation({
    consultationId: "consultation-fetch-failed",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    providerId: "provider-1",
    providerCode: "aparecida",
    municipalRegistration: "54067594000187",
    correlationId: "corr-fetch",
    retryCount: 0
  });

  assert.equal(
    result.metadata.guideArtifacts.some((item) => item.failureCategory === "APARECIDA_JASPER_FETCH_FAILED"),
    true
  );
});

test("AparecidaProvider classifica timeout na captura de guia", async () => {
  const runtimeStub = {
    async emitEvent() {
      return;
    },
    async persistEvidence() {
      return;
    },
    async persistPdfInterception() {
      return;
    },
    async persistProtocolStep() {
      return;
    }
  };
  const provider = new AparecidaProvider(
    {
      async bootstrap() {
        return {
          token: "public-token",
          moduleCode: "24",
          login: "$SERVICOSONLINE",
          bootstrapAt: new Date().toISOString()
        };
      }
    },
    {
      async carregarAtributos() {
        return fixture.attributes;
      },
      async pesquisarContribuintes() {
        return [realDebtsFixture.taxpayer];
      }
    },
    {
      async getInscricoesDoContribuinte() {
        return "3110122302";
      },
      async atualizaDividaContribuinte() {
        return;
      },
      async getDadosRelatorioExtratoDivida() {
        return {
          nomeRelatorio: "divida_aparecida",
          formatoRelatorio: "jasper",
          endereco: realDebtsFixture.taxpayer.endereco
        };
      },
      async pesquisarDebitos() {
        return realDebtsFixture.debtResponse;
      }
    },
    new AparecidaDebtMapper(),
    {
      async generateGuide() {
        throw new Error("page.goto: Timeout 45000ms exceeded");
      }
    },
    runtimeStub
  );

  const result = await provider.executeConsultation({
    consultationId: "consultation-timeout",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    providerId: "provider-1",
    providerCode: "aparecida",
    municipalRegistration: "54067594000187",
    correlationId: "corr-timeout",
    retryCount: 0
  });

  assert.equal(
    result.metadata.guideArtifacts.some((item) => item.failureCategory === "APARECIDA_TIMEOUT"),
    true
  );
});
