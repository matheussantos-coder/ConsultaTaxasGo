import { Injectable } from "@nestjs/common";

@Injectable()
export class EmailAutoDispatchConfigService {
  isEnabled() {
    return this.readBoolean("EMAIL_AUTO_DISPATCH_ENABLED", false);
  }

  isSendEnabled() {
    return this.readBoolean("EMAIL_AUTO_DISPATCH_SEND_ENABLED", false);
  }

  isClientEmailSendingEnabled() {
    return this.readBoolean("CLIENT_EMAIL_SENDING_ENABLED", false);
  }

  isClientEmailDryRunEnabled() {
    return this.readBoolean("CLIENT_EMAIL_DRY_RUN", true);
  }

  isClientEmailRealRecipientsAllowed() {
    return this.readBoolean("CLIENT_EMAIL_ALLOW_REAL_RECIPIENTS", false);
  }

  resolveTemplateKey() {
    return (process.env.EMAIL_AUTO_DISPATCH_TEMPLATE ?? "municipal_debts_found").trim() || "municipal_debts_found";
  }

  isTestModeEnabled() {
    return this.readBoolean("EMAIL_TEST_MODE", true);
  }

  getTestRecipient() {
    return process.env.EMAIL_TEST_RECIPIENT?.trim() || null;
  }

  getFromAddress() {
    return process.env.EMAIL_FROM_ADDRESS?.trim() || null;
  }

  snapshot() {
    return {
      enabled: this.isEnabled(),
      sendEnabled: this.isSendEnabled(),
      templateKey: this.resolveTemplateKey(),
      deliveryMode: (process.env.EMAIL_DELIVERY_MODE ?? "dry-run").trim(),
      realSendEnabled: this.readBoolean("EMAIL_REAL_SEND_ENABLED", false),
      testModeEnabled: this.isTestModeEnabled(),
      testRecipient: this.getTestRecipient(),
      clientEmailSendingEnabled: this.isClientEmailSendingEnabled(),
      clientEmailDryRun: this.isClientEmailDryRunEnabled(),
      clientEmailAllowRealRecipients: this.isClientEmailRealRecipientsAllowed(),
      fromEmail: this.getFromAddress(),
      attachmentSupport: (process.env.LOCAWEB_SMTP_ATTACHMENT_SUPPORT ?? "false").trim()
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
