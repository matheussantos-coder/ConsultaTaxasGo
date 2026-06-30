import { Injectable, Logger } from "@nestjs/common";
import {
  EMAIL_ATTACHMENT_INTENTS,
  EMAIL_ATTACHMENT_SOURCE_TYPES,
  EMAIL_ATTACHMENT_STATUSES
} from "@fiscal/shared";
import { PrismaService } from "../prisma/prisma.service";
import { validatePdfFile } from "./email-pdf.util";
import type { TaxAttachmentValidation, TaxEmailDebtItem } from "./email-tax.types";

type ResolverInput = {
  consultation: {
    id: string;
    provider: { code: string; name: string };
    municipalRegistration: string;
    evidences: Array<{
      id: string;
      evidenceType: string;
      filePath: string;
      checksum: string;
      mimeType: string;
      metadata: unknown;
    }>;
    pdfInterceptions: Array<{
      fileName: string | null;
      finalUrl: string | null;
      metadata: unknown;
    }>;
    rawPayloads: Array<{
      payloadJson: unknown;
    }>;
  };
  client: {
    document: string;
  };
  debts: TaxEmailDebtItem[];
  includeAttachments: boolean;
};

@Injectable()
export class TaxGuideAttachmentResolver {
  private readonly logger = new Logger(TaxGuideAttachmentResolver.name);

  constructor(private readonly prisma: PrismaService) {}

  private readonly attachmentShape = {
    consultationEvidenceId: undefined as string | undefined,
    sourceType: EMAIL_ATTACHMENT_SOURCE_TYPES.STORAGE_PATH as "CONSULTATION_EVIDENCE" | "STORAGE_PATH",
    fileName: "",
    filePath: "",
    mimeType: "application/pdf" as const,
    checksum: null as string | null,
    sizeBytes: null as number | null,
    attachIntent: EMAIL_ATTACHMENT_INTENTS.ATTACHMENT as "ATTACHMENT",
    attachStatus: EMAIL_ATTACHMENT_STATUSES.READY as "READY",
    metadata: {} as Record<string, unknown>
  };

  async resolve(input: ResolverInput) {
    if (!input.includeAttachments) {
      return { attachments: [], validations: [] as TaxAttachmentValidation[] };
    }

    const providerCode = input.consultation.provider.code;
    if (providerCode === "aparecida") {
      return this.resolveAparecida(input);
    }

    if (providerCode === "goiania") {
      return this.resolveGoiania(input);
    }

    return this.resolveFromConsultationEvidence(input.consultation.evidences, providerCode);
  }

  private async resolveAparecida(input: ResolverInput) {
    const documentToken = this.maskDocumentForPath(input.client.document);
    const validations: TaxAttachmentValidation[] = [];
    const seenPaths = new Set<string>();
    const blockedPaths = new Set<string>();
    const attachments: Array<{
      consultationEvidenceId?: string;
      sourceType: "CONSULTATION_EVIDENCE" | "STORAGE_PATH";
      fileName: string;
      filePath: string;
      mimeType: "application/pdf";
      checksum?: string | null;
      sizeBytes?: number | null;
      attachIntent: "ATTACHMENT";
      attachStatus: "READY";
      metadata: Record<string, unknown>;
    }> = [];

    for (const evidence of input.consultation.evidences) {
      if (evidence.evidenceType === "PDF_CAPTURED") {
        this.pushValidatedAttachment({
          providerCode: "aparecida",
          filePath: evidence.filePath,
          fileName: this.basename(evidence.filePath),
          source: "consultation-evidence",
          sourceType: EMAIL_ATTACHMENT_SOURCE_TYPES.CONSULTATION_EVIDENCE,
          consultationEvidenceId: evidence.id,
          checksum: evidence.checksum,
          metadata: {
            evidenceType: evidence.evidenceType
          },
          seenPaths,
          blockedPaths,
          attachments,
          validations
        });
      }

      if (evidence.evidenceType === "HTML_DUAM_CAPTURED") {
        validations.push({
          providerCode: "aparecida",
          source: "consultation-evidence",
          path: evidence.filePath,
          filename: this.basename(evidence.filePath),
          valid: false,
          reason: "MISSING_PDF",
          consultationEvidenceId: evidence.id,
          metadata: {
            evidenceType: evidence.evidenceType
          }
        });
      }
    }

    for (const debt of input.debts) {
      const municipalIdentifier = String(debt.municipalIdentifier ?? debt.reference ?? "").trim();
      if (!municipalIdentifier) {
        continue;
      }

      const candidate = await this.findLatestMatchingPdf(
        "storage/guides/aparecida",
        [documentToken, municipalIdentifier, "duam.pdf"]
      );

      if (!candidate) {
        validations.push({
          providerCode: "aparecida",
          source: "existing-guide",
          path: `storage/guides/aparecida/**/${documentToken}/${municipalIdentifier}/duam.pdf`,
          filename: "duam.pdf",
          valid: false,
          reason: "MISSING_PDF",
          metadata: {
            municipalIdentifier
          }
        });
        continue;
      }

      this.pushValidatedAttachment({
        providerCode: "aparecida",
        filePath: candidate,
        fileName: `aparecida-${municipalIdentifier}.pdf`,
        source: "existing-guide",
        sourceType: EMAIL_ATTACHMENT_SOURCE_TYPES.STORAGE_PATH,
        metadata: {
          municipalIdentifier
        },
        seenPaths,
        blockedPaths,
        attachments,
        validations
      });
    }

    if (!attachments.length && this.shouldGenerateMissingGuides()) {
      const generated = await this.tryGenerateAparecidaGuides(input);
      for (const item of generated) {
        this.pushValidatedAttachment({
          providerCode: "aparecida",
          filePath: item.path,
          fileName: item.filename,
          source: "generated-guide",
          sourceType: EMAIL_ATTACHMENT_SOURCE_TYPES.STORAGE_PATH,
          metadata: item.metadata,
          seenPaths,
          blockedPaths,
          attachments,
          validations
        });
      }
    } else if (!attachments.length) {
      validations.push({
        providerCode: "aparecida",
        source: "generated-guide",
        path: "storage/guides/aparecida",
        filename: "duam.pdf",
        valid: false,
        reason: "GENERATION_DISABLED"
      });
    }

    return { attachments, validations };
  }

  private async resolveGoiania(input: ResolverInput) {
    const validations: TaxAttachmentValidation[] = [];
    const seenPaths = new Set<string>();
    const blockedPaths = new Set<string>();
    const attachments: Array<{
      consultationEvidenceId?: string;
      sourceType: "CONSULTATION_EVIDENCE" | "STORAGE_PATH";
      fileName: string;
      filePath: string;
      mimeType: "application/pdf";
      checksum?: string | null;
      sizeBytes?: number | null;
      attachIntent: "ATTACHMENT";
      attachStatus: "READY";
      metadata: Record<string, unknown>;
    }> = [];
    let hasGoianiaGuideEvidence = false;

    for (const evidence of input.consultation.evidences) {
      if (["PDF_CAPTURED", "PDF_PREVIEW", "HTML_DUAM_CAPTURED"].includes(evidence.evidenceType)) {
        hasGoianiaGuideEvidence = true;
      }

      if (evidence.evidenceType === "PDF_CAPTURED") {
        this.pushValidatedAttachment({
          providerCode: "goiania",
          filePath: evidence.filePath,
          fileName: this.basename(evidence.filePath),
          source: "consultation-evidence",
          sourceType: EMAIL_ATTACHMENT_SOURCE_TYPES.CONSULTATION_EVIDENCE,
          consultationEvidenceId: evidence.id,
          checksum: evidence.checksum,
          metadata: {
            evidenceType: evidence.evidenceType,
            ...this.asRecord(evidence.metadata)
          },
          seenPaths,
          blockedPaths,
          attachments,
          validations
        });
      }

      if (evidence.evidenceType === "PDF_PREVIEW") {
        blockedPaths.add(this.normalizePath(evidence.filePath));
        validations.push({
          providerCode: "goiania",
          source: "consultation-evidence",
          path: evidence.filePath,
          filename: this.basename(evidence.filePath),
          valid: false,
          reason: "NON_FINAL_GUIDE_PDF",
          consultationEvidenceId: evidence.id,
          metadata: {
            evidenceType: evidence.evidenceType,
            ...this.asRecord(evidence.metadata)
          }
        });
      }

      if (evidence.evidenceType === "HTML_DUAM_CAPTURED") {
        validations.push({
          providerCode: "goiania",
          source: "consultation-evidence",
          path: evidence.filePath,
          filename: this.basename(evidence.filePath),
          valid: false,
          reason: "MISSING_PDF",
          consultationEvidenceId: evidence.id,
          metadata: {
            evidenceType: evidence.evidenceType,
            ...this.asRecord(evidence.metadata)
          }
        });
      }
    }

    const identifiers = new Set<string>([
      input.consultation.municipalRegistration,
      ...input.debts
        .map((debt) => String(debt.municipalIdentifier ?? debt.reference ?? "").trim())
        .filter(Boolean)
    ]);

    if (!hasGoianiaGuideEvidence) {
      for (const identifier of identifiers) {
        for (const root of [
          "storage/taxas-goiania",
          "storage/evidences/goiania",
          "storage/html/goiania",
          "storage/guides/goiania",
          "storage"
        ]) {
          const candidate = await this.findLatestMatchingPdf(root, [identifier]);
          if (!candidate) {
            continue;
          }

          this.pushValidatedAttachment({
            providerCode: "goiania",
            filePath: candidate,
            fileName: this.basename(candidate),
            source: "storage-scan",
            sourceType: EMAIL_ATTACHMENT_SOURCE_TYPES.STORAGE_PATH,
            metadata: {
              identifier,
              root
            },
            seenPaths,
            blockedPaths,
            attachments,
            validations
          });
        }
      }
    }

    if (!attachments.length) {
      validations.push({
        providerCode: "goiania",
        source: "storage-scan",
        path: "storage/taxas-goiania",
        filename: "duam.pdf",
        valid: false,
        reason: "MISSING_PDF"
      });
    }

    return { attachments, validations };
  }

  private async resolveFromConsultationEvidence(
    evidences: ResolverInput["consultation"]["evidences"],
    providerCode: string
  ) {
    const validations: TaxAttachmentValidation[] = [];
    const attachments: Array<typeof this.attachmentShape> = [];
    const seenPaths = new Set<string>();
    const blockedPaths = new Set<string>();

    for (const evidence of evidences) {
      this.pushValidatedAttachment({
        providerCode,
        filePath: evidence.filePath,
        fileName: this.basename(evidence.filePath),
        source: "consultation-evidence",
        sourceType: EMAIL_ATTACHMENT_SOURCE_TYPES.CONSULTATION_EVIDENCE,
        consultationEvidenceId: evidence.id,
        checksum: evidence.checksum,
        metadata: {
          evidenceType: evidence.evidenceType
        },
        seenPaths,
        blockedPaths,
        attachments,
        validations
      });
    }

    return { attachments, validations };
  }

  private pushValidatedAttachment(input: {
    providerCode: string;
    filePath: string;
    fileName: string;
    source: TaxAttachmentValidation["source"];
    sourceType: "CONSULTATION_EVIDENCE" | "STORAGE_PATH";
    metadata?: Record<string, unknown>;
    consultationEvidenceId?: string;
    checksum?: string | null;
    seenPaths: Set<string>;
    blockedPaths: Set<string>;
    attachments: Array<{
      consultationEvidenceId?: string;
      sourceType: "CONSULTATION_EVIDENCE" | "STORAGE_PATH";
      fileName: string;
      filePath: string;
      mimeType: "application/pdf";
      checksum?: string | null;
      sizeBytes?: number | null;
      attachIntent: "ATTACHMENT";
      attachStatus: "READY";
      metadata: Record<string, unknown>;
    }>;
    validations: TaxAttachmentValidation[];
  }) {
    const normalizedPath = this.normalizePath(input.filePath);
    if (input.blockedPaths.has(normalizedPath)) {
      input.validations.push({
        providerCode: input.providerCode,
        source: input.source,
        path: input.filePath,
        filename: input.fileName,
        valid: false,
        reason: "NON_FINAL_GUIDE_PDF",
        consultationEvidenceId: input.consultationEvidenceId,
        metadata: input.metadata
      });
      return;
    }

    if (input.seenPaths.has(normalizedPath)) {
      input.validations.push({
        providerCode: input.providerCode,
        source: input.source,
        path: input.filePath,
        filename: input.fileName,
        valid: false,
        reason: "DUPLICATED_PATH",
        consultationEvidenceId: input.consultationEvidenceId,
        metadata: input.metadata
      });
      return;
    }

    const validation = validatePdfFile(input.filePath, {
      providerCode: input.providerCode,
      metadata: input.metadata
    });
    input.validations.push({
      providerCode: input.providerCode,
      source: input.source,
      path: input.filePath,
      filename: input.fileName,
      valid: validation.valid,
      reason: validation.reason,
      consultationEvidenceId: input.consultationEvidenceId,
      sizeBytes: validation.sizeBytes,
      metadata: input.metadata
    });

    if (!validation.valid) {
      if (validation.reason === "NON_FINAL_GUIDE_PDF") {
        input.blockedPaths.add(normalizedPath);
      }
      return;
    }

    input.seenPaths.add(normalizedPath);
    input.attachments.push({
      consultationEvidenceId: input.consultationEvidenceId,
      sourceType: input.sourceType,
      fileName: input.fileName,
      filePath: input.filePath,
      mimeType: "application/pdf",
      checksum: input.checksum ?? null,
      sizeBytes: validation.sizeBytes,
      attachIntent: EMAIL_ATTACHMENT_INTENTS.ATTACHMENT,
      attachStatus: EMAIL_ATTACHMENT_STATUSES.READY,
      metadata: {
        providerCode: input.providerCode,
        source: input.source,
        ...(input.metadata ?? {})
      }
    });
  }

  private async findLatestMatchingPdf(rootRelative: string, terms: string[]) {
    const root = this.toAbsolute(rootRelative);
    const files = await this.walkFiles(root);
    const normalizedTerms = terms.map((term) => term.toLowerCase()).filter(Boolean);
    const matches = files
      .filter((file) => file.toLowerCase().endsWith(".pdf"))
      .filter((file) => normalizedTerms.every((term) => file.toLowerCase().includes(term)));

    return matches.sort().at(-1) ?? null;
  }

  private async walkFiles(root: string) {
    const fs = await import("fs/promises");
    const path = await import("path");
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    const output: string[] = [];

    for (const entry of entries) {
      const fullPath = path.join(root, entry.name);
      if (entry.isDirectory()) {
        output.push(...await this.walkFiles(fullPath));
      } else if (entry.isFile()) {
        output.push(fullPath);
      }
    }

    return output;
  }

  private async tryGenerateAparecidaGuides(input: ResolverInput) {
    const results: Array<{ path: string; filename: string; metadata: Record<string, unknown> }> = [];
    try {
      const providerModulePath = this.toAbsolute("providers/aparecida/dist/index.js");
      const providerModule = await import(providerModulePath);
      const guideService = new providerModule.AparecidaGuideService(
        new providerModule.AparecidaSessionService(
          new providerModule.AparecidaHttpClient(),
          new providerModule.AparecidaSignatureService()
        ),
        new providerModule.AparecidaTaxpayerService(
          new providerModule.AparecidaHttpClient(),
          new providerModule.AparecidaSignatureService()
        ),
        new providerModule.AparecidaDebtService(
          new providerModule.AparecidaHttpClient(),
          new providerModule.AparecidaSignatureService()
        ),
        new providerModule.AparecidaDebtMapper(),
        new providerModule.AparecidaGuideMapper()
      );

      for (const debt of input.debts) {
        const duam = Number(String(debt.municipalIdentifier ?? "").replace(/\D/g, ""));
        const parcela = Number(String(debt.installment ?? 0).replace(/\D/g, "")) || 0;
        if (!duam) {
          continue;
        }

        const result = await guideService.generateGuide({
          document: input.client.document,
          duam,
          parcela,
          paymentDate: undefined,
          headless: true
        });

        if (result?.pdfPath) {
          results.push({
            path: result.pdfPath,
            filename: `aparecida-${duam}.pdf`,
            metadata: {
              duam,
              parcela
            }
          });
        }
      }
    } catch (error) {
      this.logger.warn(`Aparecida guide generation failed: ${error instanceof Error ? error.message : String(error)}`);
    }

    return results;
  }

  private shouldGenerateMissingGuides() {
    return (process.env.EMAIL_GENERATE_MISSING_GUIDES ?? "false").trim().toLowerCase() === "true";
  }

  private maskDocumentForPath(document: string) {
    const digits = document.replace(/\D/g, "");

    if (digits.length === 14) {
      return `${digits.slice(0, 2)}.xxx.xxx_xxxx-${digits.slice(-2)}`;
    }

    if (digits.length === 11) {
      return `${digits.slice(0, 3)}.xxx.xxx-${digits.slice(-2)}`;
    }

    return digits;
  }

  private basename(filePath: string) {
    return filePath.replaceAll("\\", "/").split("/").pop() ?? filePath;
  }

  private normalizePath(filePath: string) {
    return filePath.replaceAll("\\", "/");
  }

  private toAbsolute(relativePath: string) {
    const path = require("path") as typeof import("path");
    return path.resolve(process.cwd(), relativePath);
  }

  private asRecord(value: unknown) {
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  }
}
