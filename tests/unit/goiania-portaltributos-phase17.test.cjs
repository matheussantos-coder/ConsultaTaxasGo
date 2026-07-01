const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

const {
  GoianiaDuamKeyService,
  GoianiaFlowModeService,
  GoianiaCaptchaSitekeyService,
  GoianiaScarrEmissionService,
  PlaywrightBrowserService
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
    async recordMetric() {
      return;
    },
    async persistProtocolStep() {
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
      async triggerFirstEmissionAction() {
        setImmediate(() => {
          page.context().emit("response", createResponse({
            url: "https://tributos.goiania.go.gov.br/ServiceAPIConsultaDebito",
            body: JSON.stringify({ data: { Debito: { DebitoCodigo: "1" } } }),
            contentType: "application/json"
          }));
        });
        return {
          triggered: true,
          popupDetected: false
        };
      },
      async selectFirstEnabledDebt() {
        return {
          rubrica: 2119,
          year: 2026,
          installment: 1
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

  const page = {
    _context: new EventEmitter(),
    context() {
      page._context.pages = () => [page];
      page._context.cookies = async () => [];
      page._context.newPage = async () => ({
        async setContent() {},
        async pdf() {
          throw new Error("pdf unavailable");
        },
        async close() {}
      });
      return page._context;
    },
    async waitForLoadState() {},
    async waitForTimeout() {},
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

test("GoianiaScarrEmissionService persists reproducible PDF evidence with checksum", async () => {
  const runtime = createRuntimeStub();
  const pdfBuffer = Buffer.from("%PDF-1.7\nfixture\n%%EOF");
  const page = {
    _context: new EventEmitter(),
    context() {
      page._context.pages = () => [page];
      page._context.cookies = async () => [];
      page._context.newPage = async () => ({
        async setContent() {},
        async pdf() {
          return pdfBuffer;
        },
        async close() {}
      });
      return page._context;
    },
    async waitForLoadState() {},
    async waitForTimeout() {},
    async evaluate() {
      return "text/html";
    },
    async content() {
      return "<html><title>DUAM</title></html>";
    },
    async pdf() {
      return pdfBuffer;
    },
    url() {
      return "https://www11.goiania.go.gov.br/sistemas/scarr/asp/scarr32010s2.asp?chave=abc";
    }
  };
  const service = new GoianiaScarrEmissionService(
    runtime,
    {
      async triggerFirstEmissionAction() {
        setImmediate(() => {
          page.context().emit("response", createResponse({
            url: "https://tributos.goiania.go.gov.br/ServiceAPIConsultaDebito",
            body: JSON.stringify({ data: { Debito: { DebitoCodigo: "1" } } }),
            contentType: "application/json"
          }));
        });
        return {
          triggered: true,
          popupDetected: false
        };
      },
      async selectFirstEnabledDebt() {
        return {
          rubrica: 2119,
          year: 2026,
          installment: 1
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
      async pdfCaptured() {}
    }
  );

  const result = await service.emitFirstDuam(context, page, {
    duamKey: "abc",
    allowRealEmission: true,
    allowRealPdfCapture: true
  });

  const pdfEvidence = runtime.evidences.find((entry) => entry.evidenceType === "PDF_CAPTURED");
  assert.equal(result.finalArtifactType, "PDF");
  assert.ok(pdfEvidence);
  assert.equal(pdfEvidence.mimeType, "application/pdf");
  assert.equal(typeof pdfEvidence.metadata.checksum, "string");
  assert.equal(runtime.pdfs.some((entry) => entry.status === "SAVED"), true);
});

test("PlaywrightBrowserService recycles shared browser by job threshold", async () => {
  const service = new PlaywrightBrowserService();
  let closed = false;
  process.env.PLAYWRIGHT_BROWSER_MAX_JOBS = "1";
  service.browserPromises.set("headless", Promise.resolve({
    async close() {
      closed = true;
    }
  }));

  const result = await service.recycleSharedBrowserIfNeeded("unit-test");

  assert.equal(result.recycled, true);
  assert.equal(closed, true);
  assert.equal(service.browserPromises.size, 0);
  delete process.env.PLAYWRIGHT_BROWSER_MAX_JOBS;
});

function createResponse(input) {
  return {
    url() {
      return input.url;
    },
    status() {
      return input.status ?? 200;
    },
    headers() {
      return {
        "content-type": input.contentType
      };
    },
    request() {
      return {
        method() {
          return input.method ?? "POST";
        },
        resourceType() {
          return "xhr";
        }
      };
    },
    async body() {
      return Buffer.from(input.body);
    }
  };
}
