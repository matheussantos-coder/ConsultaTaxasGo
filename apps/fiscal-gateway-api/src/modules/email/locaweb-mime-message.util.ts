import { readFile } from "fs/promises";
import path from "path";
import { validatePdfFile } from "./email-pdf.util";

type AttachmentInput = {
  fileName: string;
  filePath: string;
  mimeType: string;
};

export async function buildLocawebBody(input: {
  bodyText: string;
  bodyHtml: string | null;
  attachments: AttachmentInput[];
}): Promise<{ body: string; headers: Record<string, string> }> {
  const bodyText = input.bodyText.trim();
  const bodyHtml = input.bodyHtml?.trim() || "";
  const preferredBody = bodyHtml || bodyText;
  const preferredContentType = bodyHtml ? "text/html; charset=utf-8" : "text/plain; charset=utf-8";

  if (!input.attachments.length) {
    return {
      body: preferredBody,
      headers: {
        "Content-Type": preferredContentType
      }
    };
  }

  const mixedBoundary = `fiscal-boundary-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const parts: string[] = [
    `--${mixedBoundary}`,
    `Content-Type: ${preferredContentType}`,
    "Content-Transfer-Encoding: 7bit",
    "",
    preferredBody,
    ""
  ];

  for (const attachment of input.attachments) {
    const validation = validatePdfFile(attachment.filePath);
    if (!validation.valid) {
      throw new Error(validation.reason);
    }

    const buffer = await readFile(attachment.filePath);
    const encoded = buffer.toString("base64").replace(/(.{76})/g, "$1\r\n");
    const safeFileName = path.basename(attachment.fileName || attachment.filePath);

    parts.push(
      `--${mixedBoundary}`,
      `Content-Type: ${attachment.mimeType}; name="${safeFileName}"`,
      "Content-Transfer-Encoding: base64",
      `Content-Disposition: attachment; filename="${safeFileName}"`,
      "",
      encoded,
      ""
    );
  }

  parts.push(`--${mixedBoundary}--`);

  return {
    body: parts.join("\r\n"),
    headers: {
      "MIME-Version": "1.0",
      "Content-Type": `multipart/mixed; boundary=${mixedBoundary}`
    } as Record<string, string>
  };
}
