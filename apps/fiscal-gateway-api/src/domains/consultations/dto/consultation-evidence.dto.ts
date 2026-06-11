export class ConsultationEvidenceDto {
  id!: string;
  providerCode!: string;
  evidenceType!: string;
  filePath!: string;
  checksum!: string;
  mimeType!: string;
  metadata!: Record<string, unknown> | null;
  createdAt!: string;
}
