import { Injectable } from "@nestjs/common";
import { TimeoutProviderError } from "@fiscal/shared";

@Injectable()
export class ExecutionTimeoutManagerService {
  async runWithTimeout<T>(operation: Promise<T>, timeoutMs: number) {
    let timer: NodeJS.Timeout | undefined;

    try {
      return await Promise.race([
        operation,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => {
            reject(new TimeoutProviderError(`Execution timed out after ${timeoutMs}ms`));
          }, timeoutMs);
        })
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }
}
