import { createHash } from "crypto";
import { existsSync } from "fs";
import { rm } from "fs/promises";
import path from "path";
import { Inject, Injectable, OnModuleInit } from "@nestjs/common";
import {
  BlockedProviderError,
  CAPTCHA_PROVIDER_IDS,
  CaptchaRequiredProviderError,
  CONSULTATION_EVIDENCE_TYPES,
  EXECUTION_EVENT_TYPES,
  GOIANIA_FLOW_MODES,
  GOIANIA_DUE_DATE_MODES,
  MAX_CONSULTATION_RETRIES,
  MunicipalProvider,
  PROVIDER_RUNTIME_TOKEN,
  ProviderExecutionContext,
  ProviderExecutionPayload,
  ProviderRuntimeBridge,
  ProviderWindowBusyError,
  RetryableProviderError,
  PortalUnavailableProviderError,
  SessionExpiredProviderError,
  TimeoutProviderError
} from "@fiscal/shared";
import { GoianiaConsultationExtractor } from "./browser/extractors/consultation.extractor";
import { GoianiaConsultationParser } from "./browser/parsers/consultation.parser";
import { GoianiaEvidenceService } from "./browser/screenshots/goiania-evidence.service";
import { GoianiaNavigationService } from "./browser/navigation/goiania-navigation.service";
import { GoianiaPageValidator } from "./browser/validators/goiania-page.validator";
import { GoianiaSessionService } from "./browser/session/goiania-session.service";
import { PlaywrightBrowserService } from "./browser/playwright-browser.service";
import { GoianiaExecutionGateService } from "./browser/goiania-execution-gate.service";
import { GoianiaReverseEngineeringService } from "./browser/reverse-engineering/goiania-reverse-engineering.service";
import { GoianiaDueDateResolverService } from "./browser/protocol/goiania-due-date-resolver.service";
import { GoianiaHttpClientPrototypeService } from "./browser/protocol/goiania-http-client-prototype.service";
import { GoianiaResponseDiffService } from "./browser/protocol/goiania-response-diff.service";
import { GoianiaCaptchaSolverService } from "./captcha/goiania-captcha-solver.service";
import { GoianiaCaptchaTokenManagerService } from "./captcha/goiania-captcha-token-manager.service";
import { GoianiaCaptchaSitekeyService } from "./captcha/goiania-captcha-sitekey.service";
import { GoianiaCaptchaEventsService } from "./captcha/goiania-captcha-events.service";
import { GoianiaCaptchaModeService } from "./captcha/goiania-captcha-mode.service";
import { GoianiaManualCaptchaWaitService } from "./captcha/goiania-manual-captcha-wait.service";
import { CaptchaProviderSelectorService } from "./captcha/captcha-provider-selector.service";
import { TwoCaptchaBootstrapService } from "./captcha/twocaptcha-bootstrap.service";
import { GoianiaPortalTributosDueDateService } from "./portaltributos/goiania-portaltributos-due-date.service";
import { GoianiaDuamKeyService } from "./portaltributos/goiania-duam-key.service";
import { GoianiaPortalTributosDebtService } from "./portaltributos/goiania-portaltributos-debt.service";
import { GoianiaScarrEmissionService } from "./portaltributos/goiania-scarr-emission.service";
import { GoianiaPortalTributosFlowService } from "./portaltributos/goiania-portaltributos-flow.service";

@Injectable()
export class GoianiaProvider implements MunicipalProvider, OnModuleInit {
  readonly code = "goiania";
  private static readonly MIN_AUTOMATIC_EXECUTION_TIMEOUT_MS = 300_000;

  constructor(
    @Inject(PROVIDER_RUNTIME_TOKEN)
    private readonly runtime: ProviderRuntimeBridge,
    private readonly browserService: PlaywrightBrowserService,
    private readonly pageValidator: GoianiaPageValidator,
    private readonly navigationService: GoianiaNavigationService,
    private readonly extractor: GoianiaConsultationExtractor,
    private readonly parser: GoianiaConsultationParser,
    private readonly evidenceService: GoianiaEvidenceService,
    private readonly sessionService: GoianiaSessionService,
    private readonly executionGate: GoianiaExecutionGateService,
    private readonly reverseEngineering: GoianiaReverseEngineeringService,
    private readonly dueDateResolver: GoianiaDueDateResolverService,
    private readonly httpClientPrototype: GoianiaHttpClientPrototypeService,
    private readonly responseDiffService: GoianiaResponseDiffService,
    private readonly captchaSolver: GoianiaCaptchaSolverService,
    private readonly captchaTokens: GoianiaCaptchaTokenManagerService,
    private readonly captchaSitekey: GoianiaCaptchaSitekeyService,
    private readonly captchaEvents: GoianiaCaptchaEventsService,
    private readonly captchaMode: GoianiaCaptchaModeService,
    private readonly manualCaptchaWait: GoianiaManualCaptchaWaitService,
    private readonly captchaProviderSelector: CaptchaProviderSelectorService,
    private readonly twoCaptchaBootstrap: TwoCaptchaBootstrapService,
    private readonly portalTributosDueDateService: GoianiaPortalTributosDueDateService,
    private readonly duamKeyService: GoianiaDuamKeyService,
    private readonly portalTributosDebtService: GoianiaPortalTributosDebtService,
    private readonly scarrEmissionService: GoianiaScarrEmissionService,
    private readonly portalTributosFlowService: GoianiaPortalTributosFlowService
  ) {}

  onModuleInit() {
    this.captchaMode.resolveMode();
    this.captchaProviderSelector.resolveSelection();
    this.twoCaptchaBootstrap.resolveConfig();
  }

  async executeConsultation(input: ProviderExecutionPayload) {
    const normalizedRegistration = input.municipalRegistration.toLowerCase();

    if (this.isLegacyTestRegistration(normalizedRegistration)) {
      return this.executeLegacyPlaceholder(input);
    }

    const context = this.toExecutionContext(input);
    const metadata = (input.metadata as Record<string, unknown> | undefined) ?? undefined;
    const executionMetadata = { ...(metadata ?? {}) };
    const reverseEngineeringOptions = this.reverseEngineering.resolveOptions(context, metadata);
    const captchaMode = this.captchaMode.resolveMode();
    const manualAssistedMode = captchaMode === "manual_assisted";
    const flowMode = this.portalTributosFlowService.resolveMode(metadata);
    if (flowMode !== GOIANIA_FLOW_MODES.PORTALTRIBUTOS) {
      throw new BlockedProviderError("legacy_scarr permanece apenas como fallback tecnico/documental; fluxo oficial ativo = portaltributos");
    }
    const dueDateMode = String(
      metadata?.goianiaDueDateMode ??
      process.env.GOIANIA_DUE_DATE_MODE ??
      GOIANIA_DUE_DATE_MODES.REAL_EXECUTION
    ).trim().toLowerCase();
    const allowLocalDueDateFallback = this.resolveBooleanFlag(
      metadata?.allowLocalDueDateFallback,
      process.env.GOIANIA_ALLOW_LOCAL_DUE_DATE_FALLBACK,
      false
    );
    const safeEmissionGuard = false;
    const allowRealEmission =
      this.resolveBooleanFlag(metadata?.allowFinalEmission, process.env.GOIANIA_ALLOW_REAL_EMISSION, true);
    const allowRealPdfCapture =
      this.resolveBooleanFlag(metadata?.allowRealPdfCapture, process.env.GOIANIA_ALLOW_REAL_PDF_CAPTURE, false) &&
      reverseEngineeringOptions.safePdfMode === false;
    const providerWindowAcquireTimeoutMs = this.readPositiveNumber(
      process.env.GOIANIA_PROVIDER_WINDOW_ACQUIRE_TIMEOUT_MS,
      5_000
    );
    const providerCooldownMs = Math.max(
      0,
      Number(process.env.GOIANIA_PROVIDER_COOLDOWN_MS ?? String(process.env.GOIANIA_BATCH_DELAY_MS ?? "5000"))
    );
    const providerExecutionTimeoutMs = this.resolveProviderExecutionTimeoutMs(captchaMode);
    const providerWindowLeaseMs = providerExecutionTimeoutMs + providerCooldownMs + 60_000;
    await this.twoCaptchaBootstrap.assertReady(context);
    const gate = await this.executionGate.enter(context, {
      leaseMs: providerWindowLeaseMs,
      acquireTimeoutMs: providerWindowAcquireTimeoutMs
    });

    if (!gate) {
      throw new ProviderWindowBusyError();
    }

    const captchaProviderSelection = this.captchaProviderSelector.resolveSelection();
    const useNopechaExtensionInConsultationContext =
      captchaMode === "automatic" &&
      captchaProviderSelection.primary === CAPTCHA_PROVIDER_IDS.NOPECHA_EXTENSION;
    const sessionState = await this.sessionService.getStorageState(context);
    const storageState = sessionState.storageState;
    await this.reverseEngineering.ensureStorage(reverseEngineeringOptions);
    const extensionSession = useNopechaExtensionInConsultationContext
      ? this.resolveNopechaExtensionSession(context)
      : null;
    const headlessBrowser = extensionSession ? false : this.resolveHeadlessBrowserMode(manualAssistedMode);
    const browser = extensionSession
      ? await this.browserService.newExtensionPage(storageState, {
          harPath: reverseEngineeringOptions.artifacts.harPath,
          tracePath: reverseEngineeringOptions.artifacts.tracePath
        }, {
          headless: false,
          viewport: {
            width: 1440,
            height: 960
          },
          extensionPath: extensionSession.extensionPath,
          userDataDir: extensionSession.userDataDir
        })
      : await this.browserService.newPage(storageState, {
          harPath: reverseEngineeringOptions.artifacts.harPath,
          tracePath: reverseEngineeringOptions.artifacts.tracePath
        }, {
          headless: headlessBrowser,
          viewport: {
            width: 1440,
            height: 960
          }
        });
    const recon = await this.reverseEngineering.attach(
      context,
      browser.context,
      browser.page,
      reverseEngineeringOptions
    );
    let activePage = browser.page;
    const portalMappings: Array<{ routeUrl: string; hiddenFields: Record<string, unknown> | null }> = [];
    const replayAttempts: Array<{ status: string; requestUrl: string; responseStatus: number | null }> = [];
    let captchaDetected = false;
    let captchaRequestId: string | null = null;
    let captchaSiteKey: string | null = null;
    let operationalFingerprintHash: string | null = null;
    let operationalFingerprintLockScope: string | null = null;
    let operationalFingerprintLockToken: string | null = null;
    let debtsPayload:
      | Awaited<ReturnType<GoianiaPortalTributosDebtService["captureDebtsResponse"]>>
      | null = null;

    try {
      await this.runtime.emitEvent(context, {
        type: EXECUTION_EVENT_TYPES.BROWSER_STARTED,
        level: "INFO",
        message: "Playwright browser session started",
        metadata: {
          mode: "real",
          sessionReused: sessionState.reused,
          sessionRecoveredFromInvalidState: sessionState.invalidated,
          captchaMode,
          flowMode,
          headless: extensionSession ? false : headlessBrowser,
          safeEmissionGuard,
          allowRealEmission,
          allowRealPdfCapture,
          captchaProviderPrimary: captchaProviderSelection.primary,
          extensionLoadedInConsultationContext: Boolean(extensionSession),
          sessionInvalidationReason: sessionState.invalidationReason ?? null
        }
      });

      if (extensionSession) {
        await this.captchaEvents.nopechaExtensionStarted(context, {
          provider: CAPTCHA_PROVIDER_IDS.NOPECHA_EXTENSION,
          extensionPath: extensionSession.extensionPath,
          userDataDir: extensionSession.userDataDir,
          launchedInConsultationContext: true
        });
      }

      await this.navigationService.openConsultation(browser.page);
      await this.runtime.persistProtocolStep(context, {
        stepKey: "landing-open",
        stepKind: "LANDING",
        sequence: 1,
        requestUrl: this.navigationService.consultationUrl,
        requestMethod: "GET",
        responseStatus: 200,
        cookies: {
          items: await browser.context.cookies()
        },
        metadata: {
          safeReconMode: reverseEngineeringOptions.safeReconMode
        }
      });

      const openMapping = await this.reverseEngineering.capturePortalMapping(
        context,
        browser.context,
        browser.page,
        "opened-consultation"
      );
      portalMappings.push({
        routeUrl: openMapping.routeUrl,
        hiddenFields: openMapping.hiddenFields
      });

      await this.pageValidator.ensurePortalAvailable(browser.page);
      await this.pageValidator.ensureConsultationForm(browser.page);
      await this.reverseEngineering.captureReconSnapshot(context, browser.page, "before-captcha");

      const captchaAnalysis = await this.reverseEngineering.analyzeCaptcha(context, browser.page);
      const sitekeyDetection = await this.captchaSitekey.detect(context, browser.page);
      captchaDetected = captchaAnalysis.detected || sitekeyDetection.detected;
      captchaSiteKey = sitekeyDetection.siteKey ?? captchaAnalysis.siteKey ?? null;
      const cookies = await browser.context.cookies();

      const dueDateSelection = await this.portalTributosDueDateService.resolve(context, {
        page: browser.page,
        metadata
      });
      executionMetadata.paymentDate = dueDateSelection.selectedDate;
      executionMetadata.selectedDueDate = dueDateSelection.selectedDate;
      executionMetadata.goianiaFlowMode = flowMode;
      executionMetadata.allowLocalDueDateFallback = allowLocalDueDateFallback;
      executionMetadata.goianiaDueDateMode = dueDateMode;

      if (captchaAnalysis.detected) {
        await this.reverseEngineering.registerCheckpoint(context, browser.page, "before-captcha", {
          ...captchaAnalysis,
          sitekeyDetection,
          dueDateSelection
        });
      }

      if (captchaDetected) {
        if (!this.captchaSitekey.validateSiteKey(captchaSiteKey)) {
          throw new CaptchaRequiredProviderError("Sitekey reCAPTCHA invalida ou ausente no portal de Goiania");
        }
      }
      let preparedForm = await this.navigationService.prepareForm(browser.page, context, executionMetadata);
      const formStateBeforeCaptcha = await this.navigationService.getConsultationFormState(browser.page);

      await this.runtime.persistProtocolStep(context, {
        stepKey: "before-captcha-with-future-due-date",
        stepKind: "LANDING",
        sequence: 2,
        requestUrl: browser.page.url(),
        requestMethod: "GET",
        cookies: {
          items: cookies.map((cookie) => ({
            name: cookie.name,
            domain: cookie.domain,
            path: cookie.path,
            value: this.maskString(cookie.value)
          }))
        },
        metadata: {
          dueDateMode,
          allowLocalDueDateFallback,
          selectedDueDate: dueDateSelection.selectedDate,
          dueDateSource: dueDateSelection.source,
          dueDateSelectionStrategy: dueDateSelection.selectionStrategy,
          dueDateSelectedIsFuture: this.isFutureDate(dueDateSelection.selectedDate),
          formState: formStateBeforeCaptcha
        }
      });
      await this.reverseEngineering.registerCheckpoint(context, browser.page, "before-captcha-with-future-due-date", {
        routeUrl: browser.page.url(),
        selectedDueDate: dueDateSelection.selectedDate,
        dueDateSource: dueDateSelection.source,
        dueDateSelectionStrategy: dueDateSelection.selectionStrategy,
        dueDateSelectedIsFuture: this.isFutureDate(dueDateSelection.selectedDate),
        dueDateMode,
        allowLocalDueDateFallback,
        formState: formStateBeforeCaptcha
      });
      await this.evidenceService.captureReconSnapshot(context, browser.page, "before-captcha-with-future-due-date");

      if (captchaDetected && manualAssistedMode) {
        await this.manualCaptchaWait.markWaitingStatus(context, this.runtime, {
          captchaMode,
          siteKey: captchaSiteKey
        });
        await this.reverseEngineering.registerCheckpoint(context, browser.page, "before-manual-captcha", {
          siteKey: captchaSiteKey,
          selectedDueDate: dueDateSelection.selectedDate,
          captchaMode
        });

        const manualResult = await this.manualCaptchaWait.waitForManualCaptcha(context, browser.page, {
          siteKey: captchaSiteKey,
          selectedDueDate: dueDateSelection.selectedDate
        });
        executionMetadata.recaptchaToken = manualResult.token;
        executionMetadata.manualCaptchaSource = manualResult.source;
        executionMetadata.manualCaptchaDetectedAt = manualResult.detectedAt;
        executionMetadata.manualCaptchaWaitMs = manualResult.waitMs;
        this.captchaTokens.issueToken({
          consultationId: context.consultationId,
          siteKey: captchaSiteKey as string,
          token: manualResult.token,
          requestId: null
        });
        await this.runtime.updateConsultationStatus(context, {
          status: "PROCESSING",
          metadata: {
            captchaMode,
            resumedAfterManualCaptcha: true
          }
        });
        await this.reverseEngineering.registerCheckpoint(context, browser.page, "after-manual-captcha", {
          siteKey: captchaSiteKey,
          detectedAt: manualResult.detectedAt,
          waitMs: manualResult.waitMs,
          source: manualResult.source
        });
        preparedForm = await this.navigationService.prepareForm(browser.page, context, executionMetadata);
      } else if (captchaDetected) {
        const solveResult = extensionSession
          ? await this.waitForNopechaTokenInConsultationPage(context, browser.page, {
              siteKey: captchaSiteKey as string,
              extensionPath: extensionSession.extensionPath,
              userDataDir: extensionSession.userDataDir
            })
          : await this.solveCaptchaWithExternalProvider(context, browser.page, {
              siteKey: captchaSiteKey as string,
              invisible: sitekeyDetection.invisible,
              cookies
            });

        captchaRequestId = solveResult.requestId;
        executionMetadata.recaptchaToken = solveResult.token;
        executionMetadata.captchaRequestId = solveResult.requestId;
        executionMetadata.captchaSolverLatencyMs = solveResult.latencyMs;
        executionMetadata.captchaPollingCount = solveResult.pollingCount;
        executionMetadata.captchaSolverProvider = solveResult.provider;
        executionMetadata.captchaRetriesUsed = solveResult.retriesUsed;
        this.captchaTokens.issueToken({
          consultationId: context.consultationId,
          siteKey: captchaSiteKey as string,
          token: solveResult.token,
          requestId: solveResult.requestId
        });
        preparedForm = await this.navigationService.prepareForm(browser.page, context, executionMetadata);
      }

      const beforeSubmitSnapshot = await this.navigationService.buildConsultationSubmitSnapshot(browser.page);
      await this.runtime.persistProtocolStep(context, {
        stepKey: "before-submit-with-valid-due-date",
        stepKind: "CONSULTATION_SUBMIT",
        sequence: 3,
        requestUrl: beforeSubmitSnapshot.action ?? browser.page.url(),
        requestMethod: beforeSubmitSnapshot.method ?? "POST",
        requestBody: Object.fromEntries(
          beforeSubmitSnapshot.fields.map((field: { name: string; value: string }) => [field.name, field.value])
        ),
        metadata: {
          selectedDueDate: dueDateSelection.selectedDate,
          dueDateSource: dueDateSelection.source,
          dueDateSelectionStrategy: dueDateSelection.selectionStrategy,
          dueDateSelectedIsFuture: this.isFutureDate(dueDateSelection.selectedDate),
          dueDateExistsInDropdown: beforeSubmitSnapshot.paymentDateExistsInDropdown,
          dueDateSelectedInDom: beforeSubmitSnapshot.paymentDateSelectedInDom,
          rawFormUrlEncoded: beforeSubmitSnapshot.rawFormUrlEncoded,
          maskedFormUrlEncoded: beforeSubmitSnapshot.maskedFormUrlEncoded,
          recaptchaTokenMasked: beforeSubmitSnapshot.recaptchaTokenMasked,
          timestamp: beforeSubmitSnapshot.timestamp,
          formHtml: beforeSubmitSnapshot.formHtml
        }
      });
      await this.reverseEngineering.registerCheckpoint(context, browser.page, "before-submit-with-valid-due-date", {
        initialUrl: browser.page.url(),
        selectedDueDate: dueDateSelection.selectedDate,
        dueDateSource: dueDateSelection.source,
        dueDateSelectionStrategy: dueDateSelection.selectionStrategy,
        dueDateSelectedIsFuture: this.isFutureDate(dueDateSelection.selectedDate),
        dueDateExistsInDropdown: beforeSubmitSnapshot.paymentDateExistsInDropdown,
        dueDateSelectedInDom: beforeSubmitSnapshot.paymentDateSelectedInDom,
        rawFormUrlEncoded: beforeSubmitSnapshot.rawFormUrlEncoded,
        maskedFormUrlEncoded: beforeSubmitSnapshot.maskedFormUrlEncoded,
        recaptchaTokenMasked: beforeSubmitSnapshot.recaptchaTokenMasked,
        timestamp: beforeSubmitSnapshot.timestamp
      });

      const preSubmitMapping = await this.reverseEngineering.capturePortalMapping(
        context,
        browser.context,
        browser.page,
        "before-submit",
        {
          preparedForm,
          captchaAnalysis,
          dueDateSelection,
          dueDateServiceResult: {
            ok: null,
            status: null,
            durationMs: null,
            parsedDates: [],
            errorMessage: null
          }
        }
      );
      portalMappings.push({
        routeUrl: preSubmitMapping.routeUrl,
        hiddenFields: preSubmitMapping.hiddenFields
      });

      if (preparedForm.hasCaptchaToken) {
        this.captchaTokens.markInjected(context.consultationId);
        await this.captchaEvents.tokenInjected(context, {
          requestId: captchaRequestId,
          siteKey: captchaSiteKey,
          selectedDueDate: dueDateSelection.selectedDate
        });
      }

      await this.runtime.persistProtocolStep(context, {
        stepKey: "before-captcha-submit",
        stepKind: "CONSULTATION_SUBMIT",
        sequence: 4,
        requestUrl: browser.page.url(),
        requestMethod: "POST",
        requestBody: {
          registration: context.municipalRegistration,
          paymentDate: dueDateSelection.selectedDate,
          hasCaptchaToken: preparedForm.hasCaptchaToken
        },
        metadata: {
          captchaRequestId,
          siteKey: captchaSiteKey,
          selectedPaymentDate: preparedForm.selectedPaymentDate,
          paymentDateSource: dueDateSelection.source,
          paymentDateSelectionStrategy: dueDateSelection.selectionStrategy,
          paymentDateFallbackApplied: dueDateSelection.fallbackApplied,
          paymentDateSelectedIsFuture: this.isFutureDate(dueDateSelection.selectedDate),
          paymentDateOptions: preparedForm.paymentDateOptions,
          usedHiddenPaymentDateFallback: preparedForm.usedHiddenPaymentDateFallback,
          formStateBeforeSubmit: preparedForm.formStateBeforeSubmit
        }
      });
      await this.reverseEngineering.registerCheckpoint(context, browser.page, "before-captcha-submit", {
        siteKey: captchaSiteKey,
        captchaRequestId,
        selectedDueDate: dueDateSelection.selectedDate,
        paymentDateSource: dueDateSelection.source,
        paymentDateSelectionStrategy: dueDateSelection.selectionStrategy,
        paymentDateFallbackApplied: dueDateSelection.fallbackApplied,
        paymentDateSelectedIsFuture: this.isFutureDate(dueDateSelection.selectedDate),
        paymentDateOptions: preparedForm.paymentDateOptions,
        usedHiddenPaymentDateFallback: preparedForm.usedHiddenPaymentDateFallback,
        formStateBeforeSubmit: preparedForm.formStateBeforeSubmit
      });

      const submitResult = await this.navigationService.submitPreparedForm(activePage, {
        registration: context.municipalRegistration,
        paymentDate: dueDateSelection.selectedDate,
        captchaToken: String(executionMetadata.recaptchaToken ?? "")
      });
      activePage = submitResult.activePage;
      await this.reverseEngineering.registerCheckpoint(context, activePage, "after-submit", {
        requestId: captchaRequestId,
        captchaMode,
        siteKey: captchaSiteKey,
        popupDetected: submitResult.popupDetected,
        navigatedInPlace: submitResult.navigatedInPlace,
        routeUrl: activePage.url(),
        initialUrl: submitResult.initialUrl,
        finalUrl: submitResult.finalUrl,
        controllerExecution: submitResult.controllerExecution,
        formStateAfterSubmit: submitResult.formStateAfterSubmit
      });
      debtsPayload = await this.portalTributosDebtService.captureDebtsResponse(
        context,
        submitResult.debtsResponse ?? await this.portalTributosDebtService.waitForDebtsResponse(browser.context)
      );
      executionMetadata.portalTributosDebts = debtsPayload.responseJson;
      executionMetadata.portalTributosDebtsRequest = debtsPayload.requestJson;
      executionMetadata.portalTributosContributorName = debtsPayload.ownerName;
      const debtsMessage = this.extractPortalTributosDebtMessage(debtsPayload.responseJson);
      if (debtsPayload.debts.length <= 0) {
        if (debtsMessage && this.isTemporaryMunicipalMessage(debtsMessage)) {
          throw new PortalUnavailableProviderError(
            `PortalTributos retornou lista vazia para ${dueDateSelection.selectedDate}: ${debtsMessage}`
          );
        }

        if (debtsMessage) {
          throw new BlockedProviderError(
            `PortalTributos retornou lista vazia para ${dueDateSelection.selectedDate}: ${debtsMessage}`
          );
        }

        await this.runtime.recordMetric("goiania_no_debts_total");
        await this.runtime.emitEvent(context, {
          type: EXECUTION_EVENT_TYPES.PORTALTRIBUTOS_DEBTS_DETECTED,
          level: "INFO",
          message: "PortalTributos returned empty debts list",
          metadata: {
            selectedDueDate: dueDateSelection.selectedDate,
            ownerName: debtsPayload.ownerName,
            debtsCount: 0
          }
        });
        await this.evidenceService.captureScreenshot(
          context,
          activePage,
          CONSULTATION_EVIDENCE_TYPES.SCREENSHOT_SUCCESS,
          "no-debts"
        );
        await this.evidenceService.captureHtml(
          context,
          activePage,
          CONSULTATION_EVIDENCE_TYPES.HTML_RECON,
          "no-debts"
        );

        return this.buildNoDebtsResult(context, {
          dueDateSelection,
          ownerName: debtsPayload.ownerName,
          requestPayload: debtsPayload.requestJson,
          metadata: executionMetadata,
          captchaMode,
          flowMode,
          sessionReused: sessionState.reused,
          captchaProviderPrimary: captchaProviderSelection.primary,
          extensionLoadedInConsultationContext: Boolean(extensionSession),
          allowRealEmission,
          allowRealPdfCapture
        });
      }
      await this.navigationService.assertSuccessfulResult(activePage);
      this.captchaTokens.consumeToken(context.consultationId);
      this.captchaTokens.markValidationResult(context.consultationId, true);
      await this.captchaEvents.validationSucceeded(context, {
        requestId: captchaRequestId,
        siteKey: captchaSiteKey
      });
      await this.reverseEngineering.registerCheckpoint(context, activePage, "after-captcha-validation", {
        requestId: captchaRequestId,
        siteKey: captchaSiteKey
      });
      await this.evidenceService.captureScreenshot(
        context,
        activePage,
        CONSULTATION_EVIDENCE_TYPES.SCREENSHOT_AFTER_CAPTCHA,
        "after-captcha"
      );
      await this.evidenceService.captureScreenshot(
        context,
        activePage,
        CONSULTATION_EVIDENCE_TYPES.SCREENSHOT_DEBTS_PAGE,
        "debts-page"
      );
      await this.evidenceService.captureHtml(
        context,
        activePage,
        CONSULTATION_EVIDENCE_TYPES.HTML_DEBTS_PAGE,
        "debts-page"
      );
      await this.reverseEngineering.registerCheckpoint(context, activePage, "after-debts-page", {
        routeUrl: activePage.url(),
        captchaMode,
        selectedDueDate: dueDateSelection.selectedDate
      });
      await this.runtime.recordMetric("goiania_debts_page_total");
      await this.reverseEngineering.captureReconSnapshot(context, activePage, "before-emission");

      const resultMapping = await this.reverseEngineering.capturePortalMapping(
        context,
        browser.context,
        activePage,
        "before-emission"
      );
      portalMappings.push({
        routeUrl: resultMapping.routeUrl,
        hiddenFields: resultMapping.hiddenFields
      });

      await this.runtime.persistProtocolStep(context, {
        stepKey: "debts-screen",
        stepKind: "DEBTS_SCREEN",
        sequence: 4,
        requestUrl: activePage.url(),
        requestMethod: "GET",
        responseStatus: 200,
        cookies: {
          items: await browser.context.cookies()
        },
        metadata: {
          selectedDueDate: dueDateSelection.selectedDate,
          debtsScreenDetected: true
        }
      });

      const safeEmissionGuardHash = this.buildSafeEmissionGuardHash(context, {
        selectedDueDate: dueDateSelection.selectedDate,
        captchaRequestId,
        routeUrl: browser.page.url()
      });
      await this.runtime.upsertCheckpointState(context, {
        checkpointKey: `safe-emission-guard-${safeEmissionGuardHash}`,
        stage: "before-pdf-download",
        status: "PENDING",
        payload: {
          guard: "SAFE_EMISSION_GUARD",
          operationalHash: safeEmissionGuardHash,
          selectedDueDate: dueDateSelection.selectedDate
        }
      });
      await this.reverseEngineering.registerCheckpoint(context, activePage, "before-emission", {
        routeUrl: activePage.url(),
        selectedDueDate: dueDateSelection.selectedDate,
        note: "Dangerous post-result actions must remain manual in SAFE_RECON_MODE"
      });
      await this.evidenceService.captureHtml(
        context,
        activePage,
        CONSULTATION_EVIDENCE_TYPES.HTML_EMISSION_PAGE,
        "emission-page"
      );

      const emissionOptions = await this.navigationService.inspectEmissionOptions(activePage);
      executionMetadata.emissionOptions = emissionOptions;
      await this.captchaEvents.emissionSurfaceDiscovered(context, {
        routeUrl: activePage.url(),
        ...emissionOptions
      });

      let debtDetailPayload: Awaited<ReturnType<GoianiaPortalTributosDebtService["captureDebtDetailResponse"]>> | null = null;
      let duamKey: string | null = null;
      let finalArtifactType: "HTML" | "PDF" | "PDF_PREVIEW" | null = null;
      const operationalFingerprints = this.buildOperationalFingerprints(
        context,
        dueDateSelection.selectedDate,
        debtsPayload?.debts ?? []
      );
      operationalFingerprintHash = this.buildOperationalFingerprintHash(operationalFingerprints);
      executionMetadata.operationalFingerprints = operationalFingerprints;
      executionMetadata.operationalFingerprintHash = operationalFingerprintHash;

      if (operationalFingerprintHash) {
        operationalFingerprintLockScope = `goiania:duam:${operationalFingerprintHash}`;
        operationalFingerprintLockToken = await this.runtime.acquireScopedLock(
          operationalFingerprintLockScope,
          120_000
        );

        if (!operationalFingerprintLockToken) {
          throw new RetryableProviderError(
            "Emissao DUAM bloqueada por idempotencia operacional: fingerprint em processamento"
          );
        }
      }

      if (allowRealEmission) {
        await this.reverseEngineering.registerCheckpoint(context, activePage, "before-pdf-download", {
          operationalHash: safeEmissionGuardHash,
          operationalFingerprintHash,
          operationalFingerprints,
          emissionOptions,
          allowRealPdfCapture
        });
        await this.runtime.persistProtocolStep(context, {
          stepKey: "before-pdf-download",
          stepKind: "EMISSION",
          sequence: 5,
          requestUrl: activePage.url(),
          requestMethod: "POST",
          metadata: {
            operationalHash: safeEmissionGuardHash,
            operationalFingerprintHash,
            operationalFingerprints,
            emissionOptions,
            allowRealPdfCapture
          }
        });
        const emissionResult = await this.scarrEmissionService.emitFirstDuam(context, activePage, {
          duamKey: "pending",
          allowRealEmission,
          allowRealPdfCapture,
          operationalFingerprintHash
        });
        if (emissionResult.detailResponse) {
          debtDetailPayload = await this.portalTributosDebtService.captureDebtDetailResponse(
            context,
            emissionResult.detailResponse
          );
          const detailRequest = ((debtDetailPayload.requestJson.inputParameters as Record<string, unknown> | undefined) ?? {});
          duamKey = this.duamKeyService.generate({
            inscription: String(detailRequest.Inscricao ?? context.municipalRegistration),
            paymentDate: String(detailRequest.DataPagamento ?? dueDateSelection.selectedDate),
            rubrica: String(detailRequest.Rubrica ?? ""),
            year: String(detailRequest.Ano ?? ""),
            installment: String(detailRequest.Parcela ?? ""),
            refam: String(detailRequest.REFAM ?? "0")
          });
          executionMetadata.duamKey = duamKey;
          executionMetadata.duamKeyValidated = this.duamKeyService.validateKnownKey({
            inscription: String(detailRequest.Inscricao ?? context.municipalRegistration),
            paymentDate: String(detailRequest.DataPagamento ?? dueDateSelection.selectedDate),
            rubrica: String(detailRequest.Rubrica ?? ""),
            year: String(detailRequest.Ano ?? ""),
            installment: String(detailRequest.Parcela ?? ""),
            refam: String(detailRequest.REFAM ?? "0")
          }, duamKey);
          executionMetadata.portalTributosDebtDetail = debtDetailPayload.responseJson;
          executionMetadata.portalTributosDebtDetailRequest = debtDetailPayload.requestJson;
          await this.runtime.emitEvent(context, {
            type: EXECUTION_EVENT_TYPES.DUAM_KEY_GENERATED,
            level: "INFO",
            message: "DUAM key generated from PortalTributos debt detail",
            metadata: {
              duamKey,
              validatedAgainstKnownFormula: executionMetadata.duamKeyValidated,
              operationalFingerprintHash
            }
          });
        }
        if (!duamKey) {
          duamKey = this.extractDuamKeyFromUrl(emissionResult.activePage.url());
          executionMetadata.duamKey = duamKey;
        }
        await this.runtime.recordMetric("real_emission_total");
        await this.captchaEvents.emissionRequestCaptured(context, {
          routeUrl: activePage.url(),
          ...emissionResult.emissionResult
        });
        finalArtifactType = emissionResult.finalArtifactType;
        executionMetadata.duamFinalUrl = emissionResult.activePage.url();
        executionMetadata.duamFinalArtifactType = finalArtifactType;
        executionMetadata.duamPdfGenerationError = emissionResult.pdfError;
        await this.reverseEngineering.registerCheckpoint(context, activePage, "after-emission", {
          operationalHash: safeEmissionGuardHash,
          operationalFingerprintHash,
          emissionTriggered: emissionResult.emissionResult.triggered,
          routeUrl: emissionResult.activePage.url(),
          duamKey,
          finalArtifactType,
          pdfError: emissionResult.pdfError
        });
      }

      const extracted = await this.extractor.extract(activePage);
      const parsed = this.parser.parse(context, extracted);
      if (debtsPayload) {
        parsed.responsePayload.ownerName = debtsPayload.ownerName ?? parsed.responsePayload.ownerName;
      }
      const detailRequestParameters = (executionMetadata.portalTributosDebtDetailRequest as Record<string, unknown> | undefined)?.inputParameters as Record<string, unknown> | undefined;
      const detailResponsePayload = (executionMetadata.portalTributosDebtDetail as Record<string, unknown> | undefined)?.data as Record<string, unknown> | undefined;
      const detailDebt = (detailResponsePayload?.Debito as Record<string, unknown> | undefined) ?? undefined;
      parsed.responsePayload.debts = parsed.responsePayload.debts.map((debt, index) => {
        const rawDebt = debtsPayload?.debts?.[index];
        return {
          ...debt,
          installment: rawDebt?.Parcela ?? debt.installment,
          rubrica: rawDebt?.Rubrica ?? debt.rubrica,
          refam: Number(detailRequestParameters?.REFAM ?? 0),
          municipalKey: duamKey ?? undefined,
          municipalMetadata: {
            dueDateSource: dueDateSelection.source,
            dueDateSelected: dueDateSelection.selectedDate,
            contributorName: debtsPayload?.ownerName ?? parsed.responsePayload.ownerName ?? null,
            rubrica: rawDebt?.Rubrica ?? null,
            ano: rawDebt?.Ano ?? debt.year,
            parcela: rawDebt?.Parcela ?? null,
            vencimento: rawDebt?.Vencimento ?? debt.dueDate ?? null,
            debitoOriginal: rawDebt?.Debito ?? null,
            acrescimos: rawDebt?.Acrescimos ?? null,
            refam: Number(detailRequestParameters?.REFAM ?? 0),
            debitoCodigo: detailDebt?.DebitoCodigo ?? null
          }
        };
      });

      await this.sessionService.persistStorageState(context, browser.context);
      await this.evidenceService.captureScreenshot(
        context,
        activePage,
        CONSULTATION_EVIDENCE_TYPES.SCREENSHOT_SUCCESS,
        "success"
      );
      await this.evidenceService.captureHtml(
        context,
        activePage,
        CONSULTATION_EVIDENCE_TYPES.HTML_RECON,
        "after-success"
      );

      if (manualAssistedMode) {
        await this.holdManualBrowserForInspection(activePage);
      }

      const initialReplay = await this.reverseEngineering.runControlledReplay(
        context,
        {
          traceId: "consultation-entrypoint",
          requestUrl: this.navigationService.consultationUrl,
          requestMethod: "GET",
          requestHeaders: null,
          requestBody: null,
          traceType: "PAGE_NAVIGATION"
        },
        reverseEngineeringOptions
      );
      replayAttempts.push({
        status: initialReplay.status,
        requestUrl: initialReplay.requestUrl,
        responseStatus: initialReplay.responseStatus
      });
      await this.reverseEngineering.evaluatePotentialBypass(context, {
        captchaDetected,
        mappings: portalMappings,
        replays: replayAttempts
      });

      return {
        ...parsed,
        metadata: {
          ...(parsed.metadata ?? {}),
          mode: "real",
          safeReconMode: reverseEngineeringOptions.safeReconMode,
          safeDownloadMode: reverseEngineeringOptions.safeDownloadMode,
          captchaMode,
          flowMode,
          selectedDueDate: dueDateSelection.selectedDate,
          dueDateSelectionStrategy: dueDateSelection.selectionStrategy,
          dueDateSource: dueDateSelection.source,
          dueDateSelectedIsFuture: this.isFutureDate(dueDateSelection.selectedDate),
          debtsDetected: Boolean(debtsPayload?.debts?.length),
          debtsCount: debtsPayload?.debts?.length ?? parsed.responsePayload.debts.length,
          duamKey,
          duamFinalArtifactType: finalArtifactType,
          operationalFingerprintHash,
          operationalFingerprints,
          sessionReused: sessionState.reused,
          captchaProviderPrimary: captchaProviderSelection.primary,
          extensionLoadedInConsultationContext: Boolean(extensionSession),
          safeEmissionGuard,
          allowRealEmission,
          allowRealPdfCapture,
          retryable: input.retryCount < MAX_CONSULTATION_RETRIES
        }
      };
    } catch (error) {
      await this.handleOperationalFailure(context, error, {
        captchaMode,
        extensionSessionActive: Boolean(extensionSession),
        operationalFingerprintHash
      });
      await this.captureFailureEvidence(context, activePage, error);
      if (manualAssistedMode) {
        await this.holdManualBrowserForInspection(activePage);
      }

      if (error instanceof CaptchaRequiredProviderError) {
        this.captchaTokens.markValidationResult(context.consultationId, false);
        await this.captchaEvents.validationFailed(context, {
          requestId: captchaRequestId,
          siteKey: captchaSiteKey
        });
        const initialReplay = await this.reverseEngineering.runControlledReplay(
          context,
          {
            traceId: "consultation-entrypoint",
            requestUrl: this.navigationService.consultationUrl,
            requestMethod: "GET",
            requestHeaders: null,
            requestBody: null,
            traceType: "PAGE_NAVIGATION"
          },
          reverseEngineeringOptions
        );
        replayAttempts.push({
          status: initialReplay.status,
          requestUrl: initialReplay.requestUrl,
          responseStatus: initialReplay.responseStatus
        });
        await this.reverseEngineering.evaluatePotentialBypass(context, {
          captchaDetected,
          mappings: portalMappings,
          replays: replayAttempts
        });
        await this.runtime.emitEvent(context, {
          type: EXECUTION_EVENT_TYPES.CAPTCHA_DETECTED,
          level: "WARN",
          message: error.message,
          metadata: {
            mode: "real"
          }
        });
      }

      throw error;
    } finally {
      await this.runBoundedCleanup(context, "browser-finalize-artifacts", () => browser.finalizeArtifacts());
      await this.runBoundedCleanup(context, "recon-finalize", () => recon.finalize());
      await this.runBoundedCleanup(context, "browser-context-close", () => browser.context.close(), 10_000);
      if (extensionSession) {
        await this.runBoundedCleanup(context, "extension-user-data-cleanup", () => rm(extensionSession.userDataDir, {
          recursive: true,
          force: true
        }).catch(() => undefined));
      }
      await this.runBoundedCleanup(
        context,
        "persist-browser-artifacts",
        () => this.reverseEngineering.persistBrowserArtifacts(context, reverseEngineeringOptions),
        10_000
      );
      if (operationalFingerprintLockScope && operationalFingerprintLockToken) {
        const scope = operationalFingerprintLockScope;
        const token = operationalFingerprintLockToken;
        await this.runBoundedCleanup(
          context,
          "operational-fingerprint-release",
          () => this.runtime.releaseScopedLock(scope, token).catch(() => undefined)
        );
      }
      await this.runBoundedCleanup(
        context,
        "execution-gate-leave",
        () => this.executionGate.leave(
          context,
          gate,
          Number(metadata?.goianiaCooldownMs ?? process.env.GOIANIA_PROVIDER_COOLDOWN_MS ?? 5000)
        ),
        10_000
      );
    }
  }

  private async solveCaptchaWithExternalProvider(
    context: ProviderExecutionContext,
    page: Parameters<GoianiaNavigationService["openConsultation"]>[0],
    input: {
      siteKey: string;
      invisible: boolean;
      cookies: Array<{ name: string; value: string }>;
    }
  ) {
    const userAgent = await page.evaluate(() => navigator.userAgent);
    return this.captchaSolver.solveRecaptcha(context, {
      pageUrl: page.url(),
      siteKey: input.siteKey,
      invisible: input.invisible,
      userAgent,
      cookies: input.cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ")
    });
  }

  private resolveNopechaExtensionSession(context: ProviderExecutionContext) {
    const extensionPath = process.env.NOPECHA_EXTENSION_PATH?.trim();
    if (!extensionPath) {
      void this.captchaEvents.nopechaExtensionNotFound(context, {
        provider: CAPTCHA_PROVIDER_IDS.NOPECHA_EXTENSION,
        reason: "NOPECHA_EXTENSION_PATH_NOT_CONFIGURED"
      });
      throw new BlockedProviderError("NOPECHA_EXTENSION_PATH nao configurado para o fluxo PortalTributos");
    }

    const resolvedExtensionPath = path.resolve(extensionPath);
    if (!existsSync(resolvedExtensionPath)) {
      void this.captchaEvents.nopechaExtensionNotFound(context, {
        provider: CAPTCHA_PROVIDER_IDS.NOPECHA_EXTENSION,
        extensionPath: resolvedExtensionPath,
        reason: "NOPECHA_EXTENSION_PATH_NOT_FOUND"
      });
      throw new BlockedProviderError(`NOPECHA extension nao encontrada em ${resolvedExtensionPath}`);
    }

    const userDataDirRoot = process.env.NOPECHA_EXTENSION_USER_DATA_DIR?.trim()
      ? path.resolve(process.env.NOPECHA_EXTENSION_USER_DATA_DIR.trim())
      : path.resolve(process.cwd(), "storage", "browser-profiles", "nopecha");

    return {
      extensionPath: resolvedExtensionPath,
      userDataDir: path.join(userDataDirRoot, context.consultationId)
    };
  }

  private async waitForNopechaTokenInConsultationPage(
    context: ProviderExecutionContext,
    page: Parameters<GoianiaNavigationService["openConsultation"]>[0],
    input: {
      siteKey: string;
      extensionPath: string;
      userDataDir: string;
    }
  ) {
    const timeoutMs = this.readPositiveNumber(process.env.NOPECHA_EXTENSION_TIMEOUT_MS, 180_000);
    const serviceWorkers = await this.waitForNopechaExtensionBoot(page.context(), Math.min(timeoutMs, 15_000));

    if (serviceWorkers <= 0) {
      await this.captchaEvents.nopechaExtensionFailed(context, {
        provider: CAPTCHA_PROVIDER_IDS.NOPECHA_EXTENSION,
        extensionPath: input.extensionPath,
        userDataDir: input.userDataDir,
        reason: "EXTENSION_NOT_LOADED"
      });
      throw new RetryableProviderError("NOPECHA extension nao carregou service worker no contexto da consulta");
    }

    await this.captchaEvents.nopechaExtensionReady(context, {
      provider: CAPTCHA_PROVIDER_IDS.NOPECHA_EXTENSION,
      extensionPath: input.extensionPath,
      userDataDir: input.userDataDir,
      launchedInConsultationContext: true,
      serviceWorkers
    });

    const initialTokenState = await this.readRecaptchaTokenState(page);
    const tokenState = await this.waitForRecaptchaToken(page, timeoutMs, initialTokenState.token).catch(async (error) => {
      await this.captchaEvents.nopechaExtensionTimeout(context, {
        provider: CAPTCHA_PROVIDER_IDS.NOPECHA_EXTENSION,
        siteKey: input.siteKey,
        extensionPath: input.extensionPath,
        userDataDir: input.userDataDir
      });
      throw error;
    });
    const latencyMs = tokenState.pollingCount * 1000;

    await this.captchaEvents.nopechaExtensionTokenDetected(context, {
      provider: CAPTCHA_PROVIDER_IDS.NOPECHA_EXTENSION,
      siteKey: input.siteKey,
      latencyMs,
      tokenLength: tokenState.token.length,
      detectionSource: tokenState.source,
      launchedInConsultationContext: true
    });

    return {
      provider: CAPTCHA_PROVIDER_IDS.NOPECHA_EXTENSION,
      requestId: `ext-${context.consultationId.slice(0, 12)}`,
      token: tokenState.token,
      latencyMs,
      pollingCount: tokenState.pollingCount,
      retriesUsed: 1,
      solveStatus: "TOKEN_RECEIVED" as const,
      metadata: {
        extensionPath: input.extensionPath,
        userDataDir: input.userDataDir,
        launchedInConsultationContext: true,
        detectionSource: tokenState.source,
        tokenMetadata: {
          length: tokenState.token.length
        }
      }
    };
  }

  private async waitForNopechaExtensionBoot(
    browserContext: Awaited<ReturnType<PlaywrightBrowserService["newPage"]>>["context"],
    timeoutMs: number
  ) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const serviceWorkers = browserContext.serviceWorkers().length;
      if (serviceWorkers > 0) {
        return serviceWorkers;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    return browserContext.serviceWorkers().length;
  }

  private async readRecaptchaTokenState(
    page: Parameters<GoianiaNavigationService["openConsultation"]>[0]
  ) {
    return page.evaluate(() => {
      const textarea = document.querySelector('[name="g-recaptcha-response"]') as HTMLTextAreaElement | null;
      const textareaToken = textarea?.value?.trim() ?? "";
      const grecaptchaToken =
        typeof window !== "undefined" &&
        typeof (window as Window & { grecaptcha?: { getResponse?: () => string } }).grecaptcha?.getResponse === "function"
          ? ((window as Window & { grecaptcha?: { getResponse?: () => string } }).grecaptcha?.getResponse?.() ?? "").trim()
          : "";
      const token = grecaptchaToken || textareaToken;

      return {
        token,
        source: grecaptchaToken ? "grecaptcha.getResponse" : "textarea"
      };
    });
  }

  private async waitForRecaptchaToken(
    page: Parameters<GoianiaNavigationService["openConsultation"]>[0],
    timeoutMs: number,
    initialToken: string
  ) {
    const pollingIntervalMs = 1000;
    const maxPolls = Math.max(1, Math.ceil(timeoutMs / pollingIntervalMs));
    let pollingCount = 0;

    while (pollingCount < maxPolls) {
      pollingCount += 1;
      const state = await this.readRecaptchaTokenState(page);
      if (state.token && state.token.length >= 32 && state.token !== initialToken) {
        return {
          ...state,
          pollingCount
        };
      }
      await page.waitForTimeout(pollingIntervalMs).catch(() => undefined);
    }

    throw new RetryableProviderError("NOPECHA extension nao gerou token no mesmo contexto da consulta");
  }

  private async holdManualBrowserForInspection(page: Parameters<GoianiaEvidenceService["captureScreenshot"]>[1]) {
    const waitMs = Number(process.env.GOIANIA_MANUAL_BROWSER_HOLD_MS ?? "15000");

    if (!Number.isFinite(waitMs) || waitMs <= 0 || page.isClosed()) {
      return;
    }

    await page.bringToFront().catch(() => undefined);
    await page.waitForTimeout(waitMs).catch(() => undefined);
  }

  private async handleOperationalFailure(
    context: ProviderExecutionContext,
    error: unknown,
    metadata: {
      captchaMode: string;
      extensionSessionActive: boolean;
      operationalFingerprintHash: string | null;
    }
  ) {
    if (error instanceof SessionExpiredProviderError) {
      await this.sessionService.invalidateActiveSession(context, "portal_session_expired");
      await this.runtime.emitEvent(context, {
        type: EXECUTION_EVENT_TYPES.PORTAL_UNAVAILABLE,
        level: "WARN",
        message: "Provider session invalidated after PortalTributos session expiration",
        metadata
      });
      return;
    }

    if (
      error instanceof RetryableProviderError &&
      metadata.extensionSessionActive &&
      error.message.toLowerCase().includes("nopecha extension")
    ) {
      await this.sessionService.invalidateActiveSession(context, "nopecha_extension_runtime_failure");
      await this.captchaEvents.nopechaExtensionFailed(context, {
        ...metadata,
        reason: error.message
      });
    }
  }

  private async captureFailureEvidence(
    context: ProviderExecutionContext,
    page: Parameters<GoianiaEvidenceService["captureScreenshot"]>[1],
    error: unknown
  ) {
    const message = error instanceof Error ? error.message.toLowerCase() : "unknown";

    if (message.includes("captcha")) {
      await this.evidenceService.captureScreenshot(
        context,
        page,
        CONSULTATION_EVIDENCE_TYPES.SCREENSHOT_CAPTCHA,
        "captcha"
      );
      await this.evidenceService.captureHtml(
        context,
        page,
        CONSULTATION_EVIDENCE_TYPES.HTML_CAPTCHA,
        "captcha"
      );
      return;
    }

    if (message.includes("timeout")) {
      await this.evidenceService.captureScreenshot(
        context,
        page,
        CONSULTATION_EVIDENCE_TYPES.SCREENSHOT_TIMEOUT,
        "timeout"
      );
      await this.evidenceService.captureHtml(
        context,
        page,
        CONSULTATION_EVIDENCE_TYPES.HTML_TIMEOUT,
        "timeout"
      );
      return;
    }

    if (message.includes("parser")) {
      await this.runtime.emitEvent(context, {
        type: EXECUTION_EVENT_TYPES.PARSER_FAILURE,
        level: "ERROR",
        message: error instanceof Error ? error.message : "Parser failure",
        metadata: {
          mode: "real"
        }
      });
      await this.evidenceService.captureHtml(
        context,
        page,
        CONSULTATION_EVIDENCE_TYPES.HTML_PARSER_FAILURE,
        "parser-failure"
      );
      return;
    }

    if (message.includes("selector")) {
      await this.runtime.emitEvent(context, {
        type: EXECUTION_EVENT_TYPES.SELECTOR_FAILURE,
        level: "ERROR",
        message: error instanceof Error ? error.message : "Selector failure",
        metadata: {
          mode: "real"
        }
      });
    }

    await this.evidenceService.captureScreenshot(
      context,
      page,
      message.includes("bloque")
        ? CONSULTATION_EVIDENCE_TYPES.SCREENSHOT_BLOCKED
        : CONSULTATION_EVIDENCE_TYPES.SCREENSHOT_ERROR,
      "error"
    );
  }

  private isLegacyTestRegistration(registration: string) {
    return ["slow", "hang", "retry", "block", "timeout", "partial", "demo"]
      .some((prefix) => registration.startsWith(prefix));
  }

  private async executeLegacyPlaceholder(input: ProviderExecutionPayload) {
    const normalizedRegistration = input.municipalRegistration.toLowerCase();
    const baseDelay = normalizedRegistration.startsWith("slow") ? 2500 : 600;

    await new Promise((resolve) => setTimeout(resolve, baseDelay));

    if (normalizedRegistration.startsWith("hang")) {
      await new Promise((resolve) => setTimeout(resolve, 20000));
    }

    if (normalizedRegistration.startsWith("retry") && input.retryCount < 1) {
      throw new RetryableProviderError("Simulated retryable provider error");
    }

    if (normalizedRegistration.startsWith("block")) {
      throw new BlockedProviderError("Simulated blocked provider state");
    }

    if (normalizedRegistration.startsWith("timeout")) {
      throw new TimeoutProviderError("Simulated provider timeout");
    }

    const partial = normalizedRegistration.startsWith("partial");

    return {
      requestPayload: {
        provider: this.code,
        consultationId: input.consultationId,
        municipalRegistration: input.municipalRegistration,
        correlationId: input.correlationId,
        retryCount: input.retryCount
      },
      responsePayload: {
        provider: this.code,
        municipalRegistration: input.municipalRegistration,
        generatedAt: new Date().toISOString(),
        correlationId: input.correlationId,
        debts: [
          {
            type: partial ? "IPTU_PARCIAL" : "IPTU",
            year: 2025,
            amount: 1200
          }
        ]
      },
      metadata: {
        mode: "placeholder",
        partial
      },
      partial
    };
  }

  private toExecutionContext(input: ProviderExecutionPayload): ProviderExecutionContext {
    return {
      consultationId: input.consultationId,
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      providerId: input.providerId,
      providerCode: input.providerCode,
      municipalRegistration: input.municipalRegistration,
      correlationId: input.correlationId,
      retryCount: input.retryCount
    };
  }

  private async runCaptchaValidationStudy(
    context: ProviderExecutionContext,
    input: {
      selectedDate: string;
      cookies: Array<{ name: string; value: string; domain: string; path: string }>;
      requestUrl: string;
    }
  ) {
    const baseForm = {
      refam: "0",
      insc: "1234567",
      processo: "",
      ano: "",
      parcela: "",
      data: input.selectedDate
    };

    const scenarios = [
      {
        name: "captcha-complete-without-token",
        form: baseForm,
        cookies: input.cookies
      },
      {
        name: "captcha-invalid-token",
        form: {
          ...baseForm,
          "g-recaptcha-response": "invalid-token"
        },
        cookies: input.cookies
      },
      {
        name: "captcha-absent-without-session",
        form: baseForm,
        cookies: []
      },
      {
        name: "captcha-empty-token-with-session",
        form: {
          ...baseForm,
          "g-recaptcha-response": ""
        },
        cookies: input.cookies
      }
    ];

    const results: Array<{ scenario: string; body: string | null }> = [];
    for (const scenario of scenarios) {
      const replay = await this.httpClientPrototype.replayFormPost(context, {
        requestUrl: input.requestUrl,
        form: scenario.form,
        cookies: scenario.cookies,
        scenario: scenario.name
      });
      results.push({
        scenario: scenario.name,
        body: replay.body
      });
    }

    if (results[0]?.body && results[1]?.body) {
      await this.responseDiffService.compareAndPersist(context, {
        diffKey: "captcha-missing-vs-invalid",
        leftSource: results[0].scenario,
        rightSource: results[1].scenario,
        leftHtml: results[0].body,
        rightHtml: results[1].body,
        metadata: {
          selectedDate: input.selectedDate
        }
      });
    }

    if (results[0]?.body && results[2]?.body) {
      await this.responseDiffService.compareAndPersist(context, {
        diffKey: "captcha-with-session-vs-without-session",
        leftSource: results[0].scenario,
        rightSource: results[2].scenario,
        leftHtml: results[0].body,
        rightHtml: results[2].body,
        metadata: {
          selectedDate: input.selectedDate
        }
      });
    }
  }

  private buildSafeEmissionGuardHash(
    context: ProviderExecutionContext,
    payload: Record<string, unknown>
  ) {
    return createHash("sha256")
      .update(
        JSON.stringify({
          consultationId: context.consultationId,
          municipalRegistration: context.municipalRegistration,
          ...payload
        })
      )
      .digest("hex");
  }

  private buildOperationalFingerprints(
    context: ProviderExecutionContext,
    selectedDueDate: string,
    debts: Array<{
      Rubrica: number;
      Ano: number;
      Parcela: number;
    }>
  ) {
    if (!debts.length) {
      return [
        {
          inscription: context.municipalRegistration,
          dataPagamento: selectedDueDate,
          rubrica: null,
          ano: null,
          parcela: null,
          fingerprint: this.buildOperationalFingerprintEntry({
            inscription: context.municipalRegistration,
            dataPagamento: selectedDueDate,
            rubrica: "",
            ano: "",
            parcela: ""
          })
        }
      ];
    }

    return debts.map((debt) => ({
      inscription: context.municipalRegistration,
      dataPagamento: selectedDueDate,
      rubrica: debt.Rubrica,
      ano: debt.Ano,
      parcela: debt.Parcela,
      fingerprint: this.buildOperationalFingerprintEntry({
        inscription: context.municipalRegistration,
        dataPagamento: selectedDueDate,
        rubrica: String(debt.Rubrica ?? ""),
        ano: String(debt.Ano ?? ""),
        parcela: String(debt.Parcela ?? "")
      })
    }));
  }

  private buildOperationalFingerprintEntry(input: {
    inscription: string;
    dataPagamento: string;
    rubrica: string;
    ano: string;
    parcela: string;
  }) {
    return createHash("sha256")
      .update(
        [
          String(input.inscription).replace(/\D/g, ""),
          this.toFingerprintDate(input.dataPagamento),
          String(input.rubrica).replace(/\D/g, ""),
          String(input.ano).replace(/\D/g, ""),
          String(input.parcela).replace(/\D/g, "").padStart(3, "0")
        ].join("|")
      )
      .digest("hex");
  }

  private buildOperationalFingerprintHash(
    fingerprints: Array<{ fingerprint: string }>
  ) {
    if (!fingerprints.length) {
      return null;
    }

    return createHash("sha256")
      .update(fingerprints.map((entry) => entry.fingerprint).sort().join("|"))
      .digest("hex");
  }

  private toFingerprintDate(value: string) {
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(value)) {
      const [day, month, year] = value.split("/");
      return `${year}${month}${day}`;
    }

    return value.replace(/\D/g, "");
  }

  private resolveBooleanFlag(metadataValue: unknown, envValue: string | undefined, fallback: boolean) {
    if (typeof metadataValue === "boolean") {
      return metadataValue;
    }

    if (typeof envValue === "string" && envValue.trim()) {
      return envValue.trim().toLowerCase() === "true";
    }

    return fallback;
  }

  private readPositiveNumber(value: string | undefined, fallback: number) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  }

  private resolveProviderExecutionTimeoutMs(captchaMode: string) {
    const configuredTimeoutMs = this.readPositiveNumber(
      process.env.GOIANIA_PROVIDER_TIMEOUT_MS,
      GoianiaProvider.MIN_AUTOMATIC_EXECUTION_TIMEOUT_MS
    );
    if (captchaMode === "manual_assisted") {
      const manualCaptchaTimeoutMs = this.readPositiveNumber(process.env.MANUAL_CAPTCHA_TIMEOUT_MS, 180_000);
      return Math.max(configuredTimeoutMs, manualCaptchaTimeoutMs + 120_000);
    }

    return Math.max(GoianiaProvider.MIN_AUTOMATIC_EXECUTION_TIMEOUT_MS, configuredTimeoutMs);
  }

  private resolveHeadlessBrowserMode(manualAssistedMode: boolean) {
    const envValue = String(process.env.GOIANIA_BROWSER_HEADLESS ?? "").trim().toLowerCase();
    if (envValue === "true") {
      return true;
    }
    if (envValue === "false") {
      return false;
    }

    return !manualAssistedMode;
  }

  private isFutureDate(value: string) {
    const [day, month, year] = value.split("/").map(Number);
    const candidate = new Date(year, month - 1, day, 12, 0, 0, 0);
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    return candidate.getTime() > today.getTime();
  }

  private extractDuamKeyFromUrl(value: string) {
    try {
      const parsed = new URL(value);
      return parsed.searchParams.get("chave");
    } catch {
      return null;
    }
  }

  private extractPortalTributosDebtMessage(responseJson: unknown) {
    const data = (responseJson as { data?: Record<string, unknown> } | null)?.data;
    if (!data || typeof data !== "object") {
      return null;
    }

    const dadosDebitos = (data.DadosDebitos as Record<string, unknown> | undefined) ?? null;
    const directMessage = typeof data.Mensagem === "string" ? data.Mensagem.trim() : "";
    const nestedMessage = typeof dadosDebitos?.Mensagem === "string" ? dadosDebitos.Mensagem.trim() : "";
    return directMessage || nestedMessage || null;
  }

  private isTemporaryMunicipalMessage(message: string) {
    const normalized = message.trim().toLowerCase();
    return ["tempor", "indispon", "manuten", "tente novamente", "instab"].some((token) =>
      normalized.includes(token)
    );
  }

  private buildNoDebtsResult(
    context: ProviderExecutionContext,
    input: {
      dueDateSelection: { selectedDate: string; selectionStrategy: string; source: string };
      ownerName: string | null;
      requestPayload: Record<string, unknown>;
      metadata: Record<string, unknown>;
      captchaMode: string;
      flowMode: string;
      sessionReused: boolean;
      captchaProviderPrimary: string;
      extensionLoadedInConsultationContext: boolean;
      allowRealEmission: boolean;
      allowRealPdfCapture: boolean;
    }
  ) {
    return {
      requestPayload: input.requestPayload,
      responsePayload: {
        provider: this.code,
        municipalRegistration: context.municipalRegistration,
        generatedAt: new Date().toISOString(),
        correlationId: context.correlationId,
        ownerName: input.ownerName ?? undefined,
        validityDate: input.dueDateSelection.selectedDate,
        debts: []
      },
      metadata: {
        ...(input.metadata ?? {}),
        mode: "real",
        captchaMode: input.captchaMode,
        flowMode: input.flowMode,
        selectedDueDate: input.dueDateSelection.selectedDate,
        dueDateSelectionStrategy: input.dueDateSelection.selectionStrategy,
        dueDateSource: input.dueDateSelection.source,
        debtsDetected: false,
        debtsCount: 0,
        sessionReused: input.sessionReused,
        captchaProviderPrimary: input.captchaProviderPrimary,
        extensionLoadedInConsultationContext: input.extensionLoadedInConsultationContext,
        allowRealEmission: input.allowRealEmission,
        allowRealPdfCapture: input.allowRealPdfCapture,
        retryable: context.retryCount < MAX_CONSULTATION_RETRIES
      },
      partial: false
    };
  }

  private async runBoundedCleanup(
    context: ProviderExecutionContext,
    step: string,
    action: () => Promise<unknown>,
    timeoutMs = 5_000
  ) {
    try {
      await Promise.race([
        action(),
        new Promise((_, reject) => setTimeout(() => reject(new Error(`Cleanup timeout: ${step}`)), timeoutMs))
      ]);
    } catch (error) {
      await this.runtime.emitEvent(context, {
        type: EXECUTION_EVENT_TYPES.PORTAL_UNAVAILABLE,
        level: "WARN",
        message: `Cleanup step skipped: ${step}`,
        metadata: {
          step,
          timeoutMs,
          error: error instanceof Error ? error.message : "unknown"
        }
      }).catch(() => undefined);
    }
  }

  private maskString(value: string) {
    if (value.length <= 8) {
      return "********";
    }

    return `${value.slice(0, 3)}***${value.slice(-3)}`;
  }
}
