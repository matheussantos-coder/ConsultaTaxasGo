import { Page } from "playwright";
import { Injectable } from "@nestjs/common";
import { ProviderExecutionContext } from "@fiscal/shared";
import { GoianiaCaptchaEventsService } from "./goiania-captcha-events.service";
import { GoianiaEvidenceService } from "../browser/screenshots/goiania-evidence.service";

export interface GoianiaCaptchaSitekeyDetection {
  detected: boolean;
  siteKey: string | null;
  widgetCount: number;
  containerSelector: string | null;
  callbackNames: string[];
  invisible: boolean;
  hasResponseField: boolean;
}

@Injectable()
export class GoianiaCaptchaSitekeyService {
  constructor(
    private readonly captchaEvents: GoianiaCaptchaEventsService,
    private readonly evidenceService: GoianiaEvidenceService
  ) {}

  extractFromHtml(html: string): GoianiaCaptchaSitekeyDetection {
    const widgetMatches = [...html.matchAll(/class=["'][^"']*g-recaptcha[^"']*["']/gi)];
    const dataSiteKeyMatch = html.match(/data-sitekey=["']([^"']+)["']/i);
    const iframeSiteKeyMatch = html.match(/recaptcha\/api2\/anchor[^"']*?(?:\?|&|&amp;)k=([^"&']+)/i);
    const siteKey = dataSiteKeyMatch?.[1] ?? iframeSiteKeyMatch?.[1] ?? null;
    const callbackNames = [...html.matchAll(/data-callback=["']([^"']+)["']/gi)].map((match) => match[1]);
    const invisible = /data-size=["']invisible["']/i.test(html);
    const hasResponseField = /name=["']g-recaptcha-response["']/i.test(html);

    return {
      detected: widgetMatches.length > 0 || Boolean(siteKey),
      siteKey,
      widgetCount: widgetMatches.length || (siteKey ? 1 : 0),
      containerSelector: siteKey ? "[data-sitekey], .g-recaptcha iframe[src*='k=']" : widgetMatches[0]?.[0] ?? null,
      callbackNames,
      invisible,
      hasResponseField
    };
  }

  validateSiteKey(siteKey: string | null) {
    return Boolean(siteKey && /^[A-Za-z0-9_-]{20,}$/.test(siteKey));
  }

  async detect(context: ProviderExecutionContext, page: Page) {
    await page.waitForFunction(() => {
      const sitekeyNode = document.querySelector("[data-sitekey]");
      const iframe = document.querySelector("iframe[src*='recaptcha/api2/anchor']");
      return Boolean(sitekeyNode || iframe);
    }, {
      timeout: 120_000
    }).catch(() => undefined);

    const html = await page.content();
    const detection = this.extractFromHtml(html);

    if (detection.detected) {
      await this.captchaEvents.sitekeyDetected(context, {
        siteKey: detection.siteKey,
        validSiteKey: this.validateSiteKey(detection.siteKey),
        widgetCount: detection.widgetCount,
        invisible: detection.invisible,
        hasResponseField: detection.hasResponseField,
        callbackNames: detection.callbackNames
      });

      await this.evidenceService.captureScreenshot(
        context,
        page,
        "SCREENSHOT_CAPTCHA",
        "captcha-sitekey-detected"
      );
      await this.evidenceService.captureHtml(
        context,
        page,
        "HTML_CAPTCHA",
        "captcha-sitekey-detected"
      );
    }

    return detection;
  }
}
