import { Injectable } from "@nestjs/common";

@Injectable()
export class EmailAutoDispatchConfigService {
  isEnabled() {
    return this.readBoolean("EMAIL_AUTO_DISPATCH_ENABLED", false);
  }

  isSendEnabled() {
    return this.readBoolean("EMAIL_AUTO_DISPATCH_SEND_ENABLED", false);
  }

  resolveTemplateKey() {
    return (process.env.EMAIL_AUTO_DISPATCH_TEMPLATE ?? "municipal_debts_found").trim() || "municipal_debts_found";
  }

  isTestModeEnabled() {
    return this.readBoolean("EMAIL_TEST_MODE", true);
  }

  allowProviderCallsInDryRun() {
    return this.readBoolean("EMAIL_DRY_RUN_PROVIDER_CALLS", false);
  }

  getTestRecipient() {
    return process.env.EMAIL_TEST_RECIPIENT?.trim() || null;
  }

  getFromAddress() {
    return process.env.EMAIL_FROM_ADDRESS?.trim() || null;
  }

  shouldAttachGuides() {
    return this.readBoolean("EMAIL_ATTACH_GUIDES", true);
  }

  requirePdfAttachment() {
    return this.readBoolean("EMAIL_REQUIRE_PDF_ATTACHMENT", false);
  }

  allowRealRecipients() {
    return this.readBoolean("EMAIL_ALLOW_REAL_RECIPIENTS", false);
  }

  getRealRecipientAllowlist() {
    return (process.env.EMAIL_REAL_RECIPIENT_ALLOWLIST ?? "")
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean);
  }

  shouldSendOnlyWhenDebts() {
    return this.readBoolean("EMAIL_SEND_ONLY_WHEN_DEBTS", true);
  }

  shouldGenerateMissingGuides() {
    return this.readBoolean("EMAIL_GENERATE_MISSING_GUIDES", false);
  }

  isProviderDeliveryRequired() {
    return this.readBoolean("EMAIL_PROVIDER_DELIVERY_REQUIRED", true);
  }

  getProviderScope() {
    return (process.env.EMAIL_PROVIDER_SCOPE ?? "goiania,aparecida")
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean);
  }

  isProviderAllowed(providerCode: string) {
    return this.getProviderScope().includes(providerCode.trim().toLowerCase());
  }

  snapshot() {
    return {
      enabled: this.isEnabled(),
      sendEnabled: this.isSendEnabled(),
      templateKey: this.resolveTemplateKey(),
      deliveryMode: (process.env.EMAIL_DELIVERY_MODE ?? "dry-run").trim(),
      realSendEnabled: this.readBoolean("EMAIL_REAL_SEND_ENABLED", false),
      testModeEnabled: this.isTestModeEnabled(),
      dryRunProviderCallsEnabled: this.allowProviderCallsInDryRun(),
      testRecipient: this.getTestRecipient(),
      fromEmail: this.getFromAddress(),
      attachmentSupport: (process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT ?? "true").trim(),
      attachGuides: this.shouldAttachGuides(),
      requirePdfAttachment: this.requirePdfAttachment(),
      providerDeliveryRequired: this.isProviderDeliveryRequired(),
      allowRealRecipients: this.allowRealRecipients(),
      realRecipientAllowlistCount: this.getRealRecipientAllowlist().length,
      sendOnlyWhenDebts: this.shouldSendOnlyWhenDebts(),
      generateMissingGuides: this.shouldGenerateMissingGuides(),
      providerScope: this.getProviderScope()
    };
  }

  private readBoolean(key: string, fallback: boolean) {
    const value = process.env[key]?.trim().toLowerCase();
    if (!value) {
      return fallback;
    }

    return value === "true";
  }
}
