const test = require("node:test");
const assert = require("node:assert/strict");

const {
  GoianiaCaptchaModeService,
  GoianiaCaptchaEventsService,
  GoianiaManualCaptchaWaitService,
  GoianiaNavigationService,
  CaptchaProviderSelectorService,
  GoianiaDueDateResolverService
} = require("../../providers/goiania/dist/index.js");

function createRuntimeStub() {
  return {
    events: [],
    metrics: [],
    async emitEvent(_context, input) {
      this.events.push(input);
    },
    async recordMetric(metricName) {
      this.metrics.push(metricName);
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

test("GoianiaManualCaptchaWaitService validates allowed captcha modes", () => {
  process.env.GOIANIA_CAPTCHA_MODE = "manual_assisted";
  const service = new GoianiaManualCaptchaWaitService(
    new GoianiaCaptchaEventsService(createRuntimeStub()),
    { async captureReconSnapshot() {} },
    new GoianiaCaptchaModeService()
  );

  assert.equal(service.resolveMode(), "manual_assisted");

  process.env.GOIANIA_CAPTCHA_MODE = "invalid_mode";
  assert.throws(() => service.resolveMode(), /GOIANIA_CAPTCHA_MODE invalido/);
});

test("CaptchaProviderSelectorService aborts invalid provider bootstrap", () => {
  process.env.CAPTCHA_PROVIDER_PRIMARY = "invalid-provider";
  const selector = new CaptchaProviderSelectorService();
  assert.throws(() => selector.resolveSelection(), /CAPTCHA_PROVIDER_PRIMARY invalido/);
});

test("GoianiaManualCaptchaWaitService waits for token and returns metadata", async () => {
  process.env.GOIANIA_CAPTCHA_MODE = "manual_assisted";
  process.env.MANUAL_CAPTCHA_TIMEOUT_MS = "5000";

  const runtime = createRuntimeStub();
  const service = new GoianiaManualCaptchaWaitService(
    new GoianiaCaptchaEventsService(runtime),
    { async captureReconSnapshot() {} },
    new GoianiaCaptchaModeService()
  );

  const page = {
    async waitForFunction() {
      return {
        async jsonValue() {
          return {
            token: "manual-token-abcdefghijklmnopqrstuvwxyz",
            source: "TEXTAREA"
          };
        }
      };
    }
  };

  const result = await service.waitForManualCaptcha(context, page, {
    siteKey: "site-key"
  });

  assert.equal(result.source, "TEXTAREA");
  assert.equal(result.token.startsWith("manual-token-"), true);
  assert.equal(runtime.events.some((event) => event.type === "MANUAL_CAPTCHA_DETECTED"), true);
  assert.equal(runtime.events.some((event) => event.type === "MANUAL_CAPTCHA_COMPLETED"), true);
});

test("GoianiaNavigationService injects fallback payment date only when explicitly allowed", async () => {
  const service = new GoianiaNavigationService();
  const calls = {
    fill: [],
    selectOption: [],
    evaluate: []
  };

  const page = {
    async fill(selector, value) {
      calls.fill.push({ selector, value });
    },
    locator(selector) {
      if (selector.includes('input[name="insc"]') || selector.includes("#Input_InscricaoCadastral")) {
        return {
          async evaluate(fn) {
            calls.evaluate.push({ selector, registrationReset: true });
            return fn({
              value: "",
              dispatchEvent() {}
            });
          }
        };
      }

      if (selector.includes(".g-recaptcha")) {
        return {
          async count() {
            return 1;
          }
        };
      }

      if (selector.includes('select[name="data"]') || selector.includes("#Input_DataPagamento")) {
        return {
          async inputValue() {
            return "26/05/2026";
          }
        };
      }

      if (selector.includes('select[name="data"] option') || selector.includes("#Input_DataPagamento")) {
        return {
          nth() {
            return {
              async getAttribute() {
                return null;
              }
            };
          }
        };
      }

      throw new Error(`Unexpected locator selector: ${selector}`);
    },
    async waitForFunction() {
      throw new Error("select still empty");
    },
    async evaluate(fn, payload) {
      calls.evaluate.push(payload);
      if (payload && payload.token) {
        return undefined;
      }
      if (payload && payload.target) {
        return true;
      }
      if (payload && payload.selector && !payload.value) {
        return "26/05/2026";
      }
      if (!payload) {
        return {
          paymentDateOptions: [
            {
              value: "26/05/2026",
              text: "26/05/2026",
              selected: true
            }
          ]
        };
      }
      return true;
    },
    async selectOption(selector, value) {
      calls.selectOption.push({ selector, value });
    }
  };

  const result = await service.prepareForm(page, {
    ...context,
    municipalRegistration: "5211476"
  }, {
    paymentDate: "26/05/2026",
    recaptchaToken: "manual-token",
    allowLocalDueDateFallback: true
  });

  assert.deepEqual(calls.fill[0], {
    selector: '#Input_InscricaoCadastral, input[name="insc"]',
    value: ""
  });
  assert.deepEqual(calls.fill[1], {
    selector: '#Input_InscricaoCadastral, input[name="insc"]',
    value: "5211476"
  });
  assert.equal(calls.evaluate.some((entry) => entry && entry.registrationReset === true), true);
  assert.equal(calls.evaluate.some((entry) => entry && entry.value === "26/05/2026"), true);
  assert.equal(
    calls.selectOption.some((entry) =>
      entry.selector === '#Input_DataPagamento, select[name="data"]' &&
      (entry.value === "26/05/2026" || entry.value?.label === "26/05/2026")
    ),
    true
  );
  assert.equal(calls.evaluate.some((entry) => entry && entry.forceHidden === false && entry.value === "26/05/2026"), true);
  assert.equal(result.selectedPaymentDate, "26/05/2026");
  assert.equal(result.hasPaymentDateOptions, true);
  assert.equal(result.usedHiddenPaymentDateFallback, false);
});

test("GoianiaDueDateResolverService blocks real execution when portal dropdown stays empty", async () => {
  process.env.GOIANIA_DUE_DATE_MODE = "real_execution";
  process.env.GOIANIA_ALLOW_LOCAL_DUE_DATE_FALLBACK = "false";

  const runtime = createRuntimeStub();
  const service = new GoianiaDueDateResolverService(runtime);
  const page = {
    async evaluate() {
      return [];
    },
    async waitForTimeout() {}
  };

  await assert.rejects(
    () => service.resolve(context, {
      page,
      metadata: {
        goianiaDueDateWaitTimeoutMs: 1,
        goianiaDueDatePollIntervalMs: 1
      }
    }),
    /PortalTributos vazio ou sem data futura valida/
  );

  assert.equal(runtime.events.some((event) => event.type === "DUE_DATE_OPTIONS_EMPTY"), true);
  assert.equal(runtime.events.some((event) => event.type === "DUE_DATE_REQUIRED_FROM_PORTAL"), true);
});

test("GoianiaDueDateResolverService blocks real execution when portal dropdown only offers today", async () => {
  process.env.GOIANIA_DUE_DATE_MODE = "real_execution";
  process.env.GOIANIA_ALLOW_LOCAL_DUE_DATE_FALLBACK = "false";

  const runtime = createRuntimeStub();
  const service = new GoianiaDueDateResolverService(runtime);
  const page = {
    async evaluate() {
      return [
        {
          value: "01/06/2026",
          label: "01/06/2026"
        }
      ];
    },
    async waitForTimeout() {}
  };

  await assert.rejects(
    () => service.resolve(context, {
      page
    }),
    /sem data futura valida/
  );

  assert.equal(runtime.events.some((event) => event.type === "DUE_DATE_REQUIRED_FROM_PORTAL"), true);
});

test("GoianiaNavigationService inspects emission metadata and hidden fields", async () => {
  const service = new GoianiaNavigationService();
  const page = {
    async evaluate() {
      return {
        hasEmissionAction: true,
        hiddenFields: [
          {
            name: "__VIEWSTATE",
            id: null,
            value: "masked-hidden"
          }
        ],
        candidates: [
          {
            index: 0,
            tagName: "a",
            label: "Emitir DUAM",
            id: "emitir-guia",
            name: "emitir",
            href: "https://example.com/emissao",
            target: "_blank",
            onclick: "emitirGuia();",
            formAction: null,
            formMethod: null
          }
        ]
      };
    }
  };

  const result = await service.inspectEmissionOptions(page);

  assert.equal(result.hasEmissionAction, true);
  assert.equal(result.hiddenFields[0].name, "__VIEWSTATE");
  assert.equal(result.candidates[0].label, "Emitir DUAM");
  assert.equal(result.candidates[0].target, "_blank");
  assert.equal(result.candidates[0].onclick, "emitirGuia();");
});

test("GoianiaCaptchaEventsService records real PDF capture metric", async () => {
  const runtime = createRuntimeStub();
  const events = new GoianiaCaptchaEventsService(runtime);

  await events.pdfCaptured(context, {
    requestUrl: "https://example.com/boleto.pdf"
  });

  assert.equal(runtime.events.some((event) => event.type === "PDF_CAPTURED"), true);
  assert.equal(runtime.metrics.includes("real_pdf_capture_total"), true);
});

test("GoianiaNavigationService triggers first emission action and returns audit metadata", async () => {
  const service = new GoianiaNavigationService();
  const clickedSelectors = [];
  let evaluateCalls = 0;
  let navigated = false;

  const page = {
    url() {
      return navigated ? "https://example.com/emissao-final" : "https://example.com/debitos";
    },
    frames() {
      return [{}, {}];
    },
    context() {
      return {
        waitForEvent() {
          return Promise.reject(new Error("no popup"));
        }
      };
    },
    waitForNavigation() {
      navigated = true;
      return Promise.resolve(true);
    },
    async waitForLoadState() {},
    locator(selector) {
      return {
        first() {
          return {
            async click() {
              clickedSelectors.push(selector);
              navigated = true;
            }
          };
        }
      };
    },
    async evaluate() {
      evaluateCalls += 1;
      if (evaluateCalls === 1) {
        return {
          tagName: "a",
          label: "Emitir DUAM",
          id: "emitir-guia",
          name: "emitir",
          href: "https://example.com/emissao-final",
          target: "_blank",
          onclick: "emitirGuia();",
          formAction: "/emitir",
          formMethod: "post"
        };
      }
      return undefined;
    }
  };

  const result = await service.triggerFirstEmissionAction(page);

  assert.equal(result.triggered, true);
  assert.equal(result.popupDetected, false);
  assert.equal(result.navigated, true);
  assert.equal(result.action.label, "Emitir DUAM");
  assert.equal(result.finalUrl, "https://example.com/emissao-final");
  assert.equal(clickedSelectors[0], '[data-goiania-emission-target="true"]');
});
