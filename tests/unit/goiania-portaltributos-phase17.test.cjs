const test = require("node:test");
const assert = require("node:assert/strict");

const {
  GoianiaDuamKeyService,
  GoianiaFlowModeService,
  GoianiaCaptchaSitekeyService,
  GoianiaScarrEmissionService
} = require("../../providers/goiania/dist/index.js");

function createRuntimeStub() {
  return {
    events: [],
    evidences: [],
    pdfs: [],
    async emitEvent(_context, input) {
      this.events.push(input);
    },
    async persistEvidence(_context, input) {
      this.evidences.push(input);
      return {
        id: `evidence-${this.evidences.length}`,
        consultationId: "consultation-1",
        providerCode: "goiania",
        evidenceType: input.evidenceType,
        filePath: input.fileName,
        checksum: "checksum",
        mimeType: input.mimeType,
        metadata: input.metadata ?? null,
        createdAt: new Date().toISOString()
      };
    },
    async persistPdfInterception(_context, input) {
      this.pdfs.push(input);
      return {
        id: `pdf-${this.pdfs.length}`,
        consultationId: "consultation-1",
        providerCode: "goiania",
        createdAt: new Date().toISOString(),
        ...input
      };
    },
    async persistProtocolStep() {
      return;
    },
    async recordMetric() {
      return;
    }
  };
}

const context = {
  consultationId: "consultation-1",
  tenantId: "tenant-1",
  workspaceId: "workspace-1",
  providerId: "provider-1",
  providerCode: "goiania",
  municipalRegistration: "5211476",
  correlationId: "corr-1",
  retryCount: 0
};

test("GoianiaDuamKeyService reproduces the known real DUAM key", () => {
  const service = new GoianiaDuamKeyService();
  const key = service.generate({
    inscription: "5211476",
    paymentDate: "02/06/2026",
    rubrica: 2119,
    year: 2026,
    installment: 3,
    refam: 0
  });

  assert.equal(key, "0000000521147620260602211920260030");
  assert.equal(
    service.validateKnownKey({
      inscription: "5211476",
      paymentDate: "02/06/2026",
      rubrica: 2119,
      year: 2026,
      installment: 3,
      refam: 0
    }, "0000000521147620260602211920260030"),
    true
  );
});

test("GoianiaFlowModeService defaults to portaltributos and rejects invalid mode", () => {
  delete process.env.GOIANIA_FLOW_MODE;
  const service = new GoianiaFlowModeService();
  assert.equal(service.resolveMode(), "portaltributos");

  process.env.GOIANIA_FLOW_MODE = "invalid";
  assert.throws(() => service.resolveMode(), /GOIANIA_FLOW_MODE invalido/);
});

test("GoianiaCaptchaSitekeyService extracts sitekey from recaptcha iframe anchor", () => {
  const service = new GoianiaCaptchaSitekeyService(
    { async sitekeyDetected() {} },
    { async captureScreenshot() {}, async captureHtml() {} }
  );
  const detection = service.extractFromHtml(`
    <div class="g-recaptcha">
      <iframe src="https://www.google.com/recaptcha/api2/anchor?ar=1&amp;k=6LeGdD4eAAAAAOyHvldJdlIh0VIqxjCaosoot2s0&amp;co=test"></iframe>
      <textarea name="g-recaptcha-response"></textarea>
    </div>
  `);

  assert.equal(detection.detected, true);
  assert.equal(detection.siteKey, "6LeGdD4eAAAAAOyHvldJdlIh0VIqxjCaosoot2s0");
  assert.equal(service.validateSiteKey(detection.siteKey), true);
});

test("GoianiaScarrEmissionService persists final DUAM HTML evidence", async () => {
  const runtime = createRuntimeStub();
  const service = new GoianiaScarrEmissionService(
    runtime,
    {
      async selectFirstEnabledDebt() {
        return {
          debtReference: "DUAM-TESTE"
        };
      },
      async triggerFirstEmissionAction() {
        return {
          triggered: true,
          popupDetected: false
        };
      }
    },
    {
      async captureScreenshot() {},
      async persistArtifact(ctx, input) {
        return runtime.persistEvidence(ctx, input);
      }
    },
    {
      async pdfCaptured() {
        throw new Error("should not capture pdf in html scenario");
      }
    }
  );

  const browserContext = {
    on() {},
    off() {},
    async cookies() {
      return [];
    },
    async waitForEvent() {
      throw new Error("no response");
    },
    pages() {
      return [page];
    },
    async newPage() {
      return {
        async setContent() {},
        async pdf() {
          throw new Error("pdf disabled");
        },
        async close() {}
      };
    }
  };
  const page = {
    context() {
      return browserContext;
    },
    async waitForLoadState() {},
    async waitForTimeout() {},
    async pdf() {
      throw new Error("pdf not available");
    },
    async evaluate() {
      return "text/html";
    },
    async content() {
      return "<html><title>DUAM</title></html>";
    },
    url() {
      return "https://www11.goiania.go.gov.br/sistemas/scarr/asp/scarr32010s2.asp?chave=abc";
    }
  };

  const result = await service.emitFirstDuam(context, page, {
    duamKey: "abc",
    allowRealEmission: true,
    allowRealPdfCapture: false
  });

  assert.equal(result.contentType, "text/html");
  assert.equal(runtime.evidences.some((entry) => entry.evidenceType === "HTML_DUAM_CAPTURED"), true);
  assert.equal(runtime.events.some((entry) => entry.type === "HTML_DUAM_CAPTURED"), true);
});

test("GoianiaScarrEmissionService salva html-to-pdf como PDF_PREVIEW quando a pagina final ainda e ListaDebitos", async () => {
  const runtime = createRuntimeStub();
  const service = new GoianiaScarrEmissionService(
    runtime,
    {
      async selectFirstEnabledDebt() {
        return {
          checked: false,
          debtReference: "DUAM-TESTE"
        };
      },
      async triggerFirstEmissionAction() {
        return {
          triggered: true,
          popupDetected: false,
          navigated: false
        };
      }
    },
    {
      async captureScreenshot() {},
      async persistArtifact(ctx, input) {
        return runtime.persistEvidence(ctx, input);
      }
    },
    {
      async pdfCaptured() {
        throw new Error("should not emit operational pdf capture");
      }
    }
  );

  const browserContext = {
    on() {},
    off() {},
    async cookies() {
      return [];
    },
    async waitForEvent() {
      throw new Error("no response");
    },
    pages() {
      return [page];
    },
    async newPage() {
      return {
        async setContent() {},
        async pdf() {
          return Buffer.from("%PDF-1.4\nListaDebitos Selecione um debito");
        },
        async close() {}
      };
    }
  };
  const page = {
    context() {
      return browserContext;
    },
    async waitForLoadState() {},
    async waitForTimeout() {},
    async pdf() {
      throw new Error("pdf not available");
    },
    async evaluate() {
      return "text/html";
    },
    async content() {
      return "<html><title>ListaDebitos</title><body>Selecione um debito</body></html>";
    },
    url() {
      return "https://tributos.goiania.go.gov.br/PortalTributos/ListaDebitos";
    }
  };

  const result = await service.emitFirstDuam(context, page, {
    duamKey: "pending",
    allowRealEmission: true,
    allowRealPdfCapture: false
  });

  assert.equal(result.finalArtifactType, "PDF_PREVIEW");
  assert.equal(runtime.evidences.some((entry) => entry.evidenceType === "PDF_PREVIEW"), true);
  assert.equal(runtime.evidences.some((entry) => entry.evidenceType === "PDF_CAPTURED"), false);
});
