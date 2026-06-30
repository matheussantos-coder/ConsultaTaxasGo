import { Injectable, Logger } from "@nestjs/common";
import { promises as fs } from "fs";
import path from "path";
import IORedis from "ioredis";

@Injectable()
export class OperationNotificationService {
  private readonly logger = new Logger(OperationNotificationService.name);

  async sendAlert(input: {
    code: string;
    environment: string;
    provider?: string | null;
    clientMasked?: string | null;
    consultationId?: string | null;
    batchId?: string | null;
    error: string;
    recommendedAction: string;
    logPath?: string | null;
    reportPath?: string | null;
  }) {
    if (!this.readBoolean("OPERATION_ALERTS_ENABLED", true)) {
      return { sent: false };
    }
    const recipient = process.env.OPERATION_ALERT_EMAIL?.trim();
    if (!recipient) {
      return { sent: false };
    }

    const subject = `[Operacao][${input.code}] ${input.provider ?? "sistema"}`;
    const body = [
      `Ambiente: ${input.environment}`,
      `Data/hora: ${new Date().toISOString()}`,
      `Provider: ${input.provider ?? "-"}`,
      `Cliente: ${input.clientMasked ?? "-"}`,
      `ConsultationId: ${input.consultationId ?? "-"}`,
      `BatchId: ${input.batchId ?? "-"}`,
      `Erro: ${input.error}`,
      `Acao recomendada: ${input.recommendedAction}`,
      `logPath: ${input.logPath ?? "-"}`,
      `reportPath: ${input.reportPath ?? "-"}`
    ].join("\n");

    return this.sendMail(subject, body, recipient);
  }

  async sendSummary(input: {
    subject: string;
    bodyText: string;
    bodyHtml?: string | null;
  }) {
    if (!this.readBoolean("OPERATION_SUMMARY_EMAIL_ENABLED", true)) {
      return { sent: false };
    }
    const recipient = process.env.OPERATION_SUMMARY_EMAIL?.trim();
    if (!recipient) {
      return { sent: false };
    }
    return this.sendMail(input.subject, input.bodyText, recipient, input.bodyHtml ?? null);
  }

  async inspectRedisVersion() {
    const client = new IORedis(process.env.REDIS_URL ?? "redis://localhost:6379", {
      maxRetriesPerRequest: null
    });
    try {
      const info = await client.info("server");
      const line = info.split("\n").find((entry) => entry.startsWith("redis_version:"));
      return line?.split(":")[1]?.trim() ?? "unknown";
    } finally {
      await client.quit().catch(() => undefined);
    }
  }

  async persistSmokeArtifacts(rootDir: string, files: Record<string, unknown>) {
    await fs.mkdir(rootDir, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      await fs.writeFile(path.join(rootDir, name), JSON.stringify(content, null, 2));
    }
  }

  private async sendMail(subject: string, bodyText: string, recipient: string, bodyHtml?: string | null) {
    const token = process.env.LOCAWEB_SMTP_TOKEN?.trim();
    if (!token) {
      return { sent: false };
    }

    try {
      const renderedBody = buildNotificationBody({
        bodyText,
        bodyHtml: bodyHtml ?? null
      });
      const response = await fetch(`${process.env.LOCAWEB_SMTP_API_BASE_URL ?? "https://api.smtplw.com.br"}/v1/messages`, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "x-auth-token": token
        },
        body: JSON.stringify({
          from: process.env.EMAIL_FROM_ADDRESS ?? "alerts@fiscal.local",
          to: [recipient],
          subject,
          body: renderedBody.body,
          headers: renderedBody.headers
        })
      });
      const location = response.headers.get("location");
      return {
        sent: response.status === 201,
        providerMessageId: location?.split("/").at(-1) ?? null,
        httpStatus: response.status
      };
    } catch (error) {
      this.logger.error(`Falha ao enviar notificacao operacional: ${error instanceof Error ? error.message : "unknown"}`);
      return { sent: false };
    }
  }

  private readBoolean(key: string, fallback: boolean) {
    const value = process.env[key]?.trim().toLowerCase();
    return value ? value === "true" : fallback;
  }
}

function buildNotificationBody(input: {
  bodyText: string;
  bodyHtml: string | null;
}) {
  const bodyText = input.bodyText.trim();
  const bodyHtml = input.bodyHtml?.trim() || "";

  if (!bodyHtml) {
    return {
      body: bodyText,
      headers: {
        "Content-Type": "text/plain; charset=utf-8"
      }
    };
  }

  const boundary = `operation-summary-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const body = [
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: 7bit",
    "",
    bodyText,
    "",
    `--${boundary}`,
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: 7bit",
    "",
    bodyHtml,
    "",
    `--${boundary}--`
  ].join("\r\n");

  return {
    body,
    headers: {
      "MIME-Version": "1.0",
      "Content-Type": `multipart/alternative; boundary=${boundary}`
    }
  };
}
