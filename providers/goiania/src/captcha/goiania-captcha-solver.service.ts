import { Injectable } from "@nestjs/common";
import { ProviderExecutionContext } from "@fiscal/shared";
import { CaptchaOrchestratorService } from "./captcha-orchestrator.service";
import { CaptchaSolveRecaptchaInput } from "./captcha-provider.interface";

@Injectable()
export class GoianiaCaptchaSolverService {
  constructor(private readonly orchestrator: CaptchaOrchestratorService) {}

  async solveRecaptcha(context: ProviderExecutionContext, input: CaptchaSolveRecaptchaInput) {
    return this.orchestrator.solveRecaptcha(context, input);
  }
}
