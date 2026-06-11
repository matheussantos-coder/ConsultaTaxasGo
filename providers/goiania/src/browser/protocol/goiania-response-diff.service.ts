import { Inject, Injectable } from "@nestjs/common";
import {
  PROVIDER_RUNTIME_TOKEN,
  ProviderExecutionContext,
  ProviderRuntimeBridge,
  RESPONSE_DIFF_STATUSES
} from "@fiscal/shared";

@Injectable()
export class GoianiaResponseDiffService {
  constructor(
    @Inject(PROVIDER_RUNTIME_TOKEN)
    private readonly runtime: ProviderRuntimeBridge
  ) {}

  async compareAndPersist(
    context: ProviderExecutionContext,
    input: {
      diffKey: string;
      leftSource: string;
      rightSource: string;
      leftHtml: string;
      rightHtml: string;
      metadata?: Record<string, unknown>;
    }
  ) {
    const leftSummary = this.summarizeHtml(input.leftHtml);
    const rightSummary = this.summarizeHtml(input.rightHtml);
    const equivalent = JSON.stringify(leftSummary) === JSON.stringify(rightSummary);

    return this.runtime.persistResponseDiff(context, {
      diffKey: input.diffKey,
      leftSource: input.leftSource,
      rightSource: input.rightSource,
      status: equivalent
        ? RESPONSE_DIFF_STATUSES.EQUIVALENT
        : RESPONSE_DIFF_STATUSES.DIFFERENT,
      summary: equivalent
        ? "Responses are structurally equivalent"
        : "Responses differ in title, forms, hidden fields or semantic markers",
      diffJson: {
        left: leftSummary,
        right: rightSummary
      },
      metadata: input.metadata
    });
  }

  private summarizeHtml(html: string) {
    const normalized = html.replace(/\s+/g, " ").trim();
    return {
      hasCaptcha: /captcha|recaptcha/i.test(normalized),
      hasDebtTable: /descri.{0,4}o do tributo|descricao do tributo/i.test(normalized),
      hasGuideButton: /gerar guia|imprimir/i.test(normalized),
      hasSessionExpired: /sess.{0,10}expir/i.test(normalized),
      hasMaintenance: /indispon|manuten/i.test(normalized),
      hiddenFieldNames: [...normalized.matchAll(/type=["']hidden["'][^>]*name=["']([^"']+)["']/gi)].map((match) => match[1]),
      title: normalized.match(/<title>(.*?)<\/title>/i)?.[1] ?? null
    };
  }
}
