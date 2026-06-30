import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { readFile } from "node:fs/promises";
import { PrismaService } from "../prisma/prisma.service";
import { validatePdfFile } from "./email-pdf.util";

type DeliveryAttachment = {
  id: string;
  fileName: string;
  filePath: string;
  mimeType: string;
};

type DeliveryPlanInput = {
  dispatchId: string;
  tenantId: string;
  workspaceId: string;
  clientId: string;
  consultationId: string | null;
  attachments: DeliveryAttachment[];
};

type DownloadTokenPayload = {
  sub: "email-attachment-download";
  attachmentId: string;
  dispatchId: string;
  tenantId: string;
  workspaceId: string;
  clientId: string;
  consultationId: string | null;
};

@Injectable()
export class EmailAttachmentDeliveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService
  ) {}

  buildDeliveryPlan(input: DeliveryPlanInput) {
    const providerSupportsAttachments = this.providerSupportsAttachments();
    const publicBaseUrl = this.resolvePublicBaseUrl();
    const secureLinks = publicBaseUrl
      ? input.attachments.map((attachment) => ({
          attachmentId: attachment.id,
          fileName: attachment.fileName,
          url: `${publicBaseUrl}/api/v1/email-dispatches/download/${this.signDownloadToken({
            attachmentId: attachment.id,
            dispatchId: input.dispatchId,
            tenantId: input.tenantId,
            workspaceId: input.workspaceId,
            clientId: input.clientId,
            consultationId: input.consultationId
          })}`,
          expiresAt: new Date(Date.now() + this.getLinkTtlSeconds() * 1000).toISOString()
        }))
      : [];
    const attachmentDeliveryAvailable = providerSupportsAttachments && input.attachments.length > 0;
    const secureLinkDeliveryAvailable = secureLinks.length > 0;
    const secureLinkExternallyReachable =
      secureLinkDeliveryAvailable && this.isExternallyReachableUrl(publicBaseUrl);
    const deliveryMode: "attachment" | "secure-link" | "unavailable" = attachmentDeliveryAvailable
      ? "attachment"
      : secureLinkDeliveryAvailable
        ? "secure-link"
        : "unavailable";
    const deliveryValidated = attachmentDeliveryAvailable || secureLinkExternallyReachable;

    return {
      deliveryMode,
      deliveryValidated,
      attachmentDeliveryAvailable,
      secureLinkDeliveryAvailable,
      secureLinkExternallyReachable,
      providerSupportsAttachments,
      publicBaseUrl,
      secureLinks,
      blockingReason:
        input.attachments.length > 0 && !deliveryValidated
          ? "BLOCKED_ATTACHMENT_DELIVERY_UNAVAILABLE"
          : null
    };
  }

  async readAttachmentFromToken(token: string) {
    const payload = this.verifyDownloadToken(token);
    const attachment = await this.prisma.emailAttachment.findFirst({
      where: {
        id: payload.attachmentId,
        emailDispatchId: payload.dispatchId,
        emailDispatch: {
          tenantId: payload.tenantId,
          workspaceId: payload.workspaceId,
          clientId: payload.clientId,
          consultationId: payload.consultationId
        }
      }
    });

    if (!attachment) {
      throw new NotFoundException("Anexo de e-mail nao encontrado");
    }

    const validation = validatePdfFile(attachment.filePath);
    if (!validation.valid || attachment.mimeType !== "application/pdf") {
      throw new BadRequestException("BLOCKED_ATTACHMENT_DELIVERY_UNAVAILABLE");
    }

    return {
      attachment,
      content: await readFile(attachment.filePath)
    };
  }

  providerSupportsAttachments() {
    return (process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT ?? "true").trim().toLowerCase() !== "false";
  }

  resolvePublicBaseUrl() {
    const candidate =
      process.env.EMAIL_ATTACHMENT_PUBLIC_BASE_URL?.trim()
      || process.env.API_BASE_URL?.trim()
      || process.env.NEXT_PUBLIC_API_URL?.trim()
      || "";

    if (!candidate) {
      return null;
    }

    return candidate.replace(/\/+$/, "");
  }

  private signDownloadToken(input: Omit<DownloadTokenPayload, "sub">) {
    return this.jwtService.sign(
      {
        sub: "email-attachment-download",
        ...input
      },
      {
        expiresIn: this.getLinkTtlSeconds()
      }
    );
  }

  private verifyDownloadToken(token: string) {
    const payload = this.jwtService.verify<DownloadTokenPayload>(token);
    if (payload.sub !== "email-attachment-download") {
      throw new BadRequestException("Token de download invalido");
    }

    return payload;
  }

  private getLinkTtlSeconds() {
    const ttl = Number(process.env.EMAIL_ATTACHMENT_LINK_TTL_SECONDS ?? 86400);
    return Number.isFinite(ttl) && ttl > 0 ? ttl : 86400;
  }

  private isExternallyReachableUrl(value: string | null) {
    if (!value) {
      return false;
    }

    try {
      const url = new URL(value);
      const hostname = url.hostname.toLowerCase();
      return !(
        hostname === "localhost"
        || hostname === "0.0.0.0"
        || hostname === "127.0.0.1"
        || hostname === "api"
      );
    } catch {
      return false;
    }
  }
}
