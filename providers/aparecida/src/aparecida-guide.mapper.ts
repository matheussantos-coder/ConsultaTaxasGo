import { dirname, join, resolve } from "path";
import {
  ParserFailureProviderError,
  PortalUnavailableProviderError,
  SelectorBrokenProviderError
} from "@fiscal/shared";
import {
  AparecidaGuideArtifactCapture,
  AparecidaGuidePix,
  AparecidaGuideRawDuamPayload,
  AparecidaGuideResult,
  AparecidaGuideSelectionContext,
  AparecidaGuideStoragePaths
} from "./aparecida-guide.types";

export class AparecidaGuideMapper {
  isPdfBuffer(buffer: Buffer | undefined) {
    if (!buffer?.byteLength) {
      return false;
    }

    const header = buffer.subarray(0, 32).toString("utf8").replace(/^\uFEFF/, "").trimStart();
    return header.startsWith("%PDF");
  }

  decodeBufferAsHtml(buffer: Buffer | undefined) {
    if (!buffer?.byteLength) {
      return undefined;
    }

    const header = buffer.subarray(0, 128).toString("utf8").replace(/^\uFEFF/, "").trimStart().toLowerCase();
    if (header.startsWith("<!doctype html") || header.startsWith("<html")) {
      return buffer.toString("utf8");
    }

    return undefined;
  }

  resolveStoragePaths(document: string, duam: number, now = new Date()): AparecidaGuideStoragePaths {
    const baseDir = resolve(
      process.cwd(),
      "storage",
      "guides",
      "aparecida",
      this.formatDateFolder(now),
      this.maskDocumentForPath(document),
      String(duam)
    );

    return {
      rootDir: baseDir,
      screenshotsDir: join(baseDir, "screenshots"),
      metadataPath: join(baseDir, "metadata.json"),
      guideResultPath: join(baseDir, "guide-result.json"),
      duamResponsePath: join(baseDir, "duam-response.json"),
      jasperHtmlPath: join(baseDir, "jasper-response.html"),
      pdfPath: join(baseDir, "duam.pdf")
    };
  }

  mapDuamResponse(payload: unknown): AparecidaGuideRawDuamPayload {
    if (!payload || typeof payload !== "object") {
      throw new ParserFailureProviderError("Aparecida guide DUAM response is not an object");
    }

    return payload as AparecidaGuideRawDuamPayload;
  }

  extractPix(payload: AparecidaGuideRawDuamPayload | undefined): AparecidaGuidePix {
    const enabled = payload?.pix === true || Boolean(payload?.linkPix) || Boolean(payload?.qrcodPix);
    return {
      enabled,
      ...(payload?.linkPix ? { linkPix: payload.linkPix } : {}),
      ...(payload?.qrcodPix ? { qrcodPix: payload.qrcodPix } : {})
    };
  }

  buildMetadata(
    selection: AparecidaGuideSelectionContext,
    duamResponse: AparecidaGuideRawDuamPayload | undefined,
    capture: AparecidaGuideArtifactCapture,
    storagePaths: AparecidaGuideStoragePaths
  ) {
    const pix = this.extractPix(duamResponse);
    const normalizedCapture = this.normalizeCaptureArtifacts(capture);
    const jasperUrl = normalizedCapture.jasperUrl ?? this.extractJasperUrl(normalizedCapture.jasperHtml);
    const format = this.detectArtifactFormat(normalizedCapture.pdfBuffer, normalizedCapture.jasperHtml, jasperUrl);

    return {
      documentMasked: selection.documentMasked,
      storageRoot: storagePaths.rootDir,
      selectedTaxpayer: selection.selectedTaxpayer,
      selectedDebt: selection.selectedDebt,
      report: {
        jasperUrl,
        jasperStatus: capture.jasperStatus ?? null,
        nomeDoRelatorio: duamResponse?.nomeDoRelatorio ?? null,
        extensao: duamResponse?.extensao ?? null,
        formato: duamResponse?.formato ?? null
      },
      pix,
      capture: {
        format,
        hasPdf: Boolean(normalizedCapture.pdfBuffer && this.isPdfBuffer(normalizedCapture.pdfBuffer)),
        hasHtml: Boolean(normalizedCapture.jasperHtml),
        popupOpened: Boolean(normalizedCapture.popupOpened),
        printButtonClicked: Boolean(normalizedCapture.printButtonClicked),
        imprimirDuamCaptured: Boolean(normalizedCapture.imprimirDuamCaptured),
        iniciarImpressaoCaptured: Boolean(normalizedCapture.iniciarImpressaoCaptured),
        jasperservletCaptured: Boolean(normalizedCapture.jasperservletCaptured),
        pdfSourceUrl: normalizedCapture.pdfSourceUrl ?? null,
        pdfContentType: normalizedCapture.pdfContentType ?? null,
        screenshotsDir: storagePaths.screenshotsDir,
        artifactDirectory: dirname(storagePaths.pdfPath)
      }
    };
  }

  buildResult(
    duam: number,
    parcela: number,
    paymentDate: string,
    storagePaths: AparecidaGuideStoragePaths,
    capture: AparecidaGuideArtifactCapture,
    metadata: Record<string, unknown>,
    duamResponse?: AparecidaGuideRawDuamPayload
  ): AparecidaGuideResult {
    const normalizedCapture = this.normalizeCaptureArtifacts(capture);
    const jasperUrl = normalizedCapture.jasperUrl ?? this.extractJasperUrl(normalizedCapture.jasperHtml);
    const format = this.detectArtifactFormat(normalizedCapture.pdfBuffer, normalizedCapture.jasperHtml, jasperUrl);

    return {
      providerCode: "aparecida",
      mode: "browser-assisted",
      duam,
      parcela,
      paymentDate,
      format,
      ...(normalizedCapture.pdfBuffer ? { pdfPath: storagePaths.pdfPath } : {}),
      ...(normalizedCapture.jasperHtml ? { htmlPath: storagePaths.jasperHtmlPath } : {}),
      ...(jasperUrl ? { jasperUrl } : {}),
      pix: this.extractPix(duamResponse),
      metadata
    };
  }

  extractJasperUrl(html: string | undefined) {
    if (!html) {
      return undefined;
    }

    const patterns = [
      /original-url="([^"]*jasperservlet[^"]*)"/i,
      /src="([^"]*jasperservlet[^"]*)"/i,
      /embed[^>]+src="([^"]*jasperservlet[^"]*)"/i,
      /iframe[^>]+src="([^"]*jasperservlet[^"]*)"/i
    ];

    for (const pattern of patterns) {
      const match = html.match(pattern);
      if (match?.[1]) {
        return match[1];
      }
    }

    return undefined;
  }

  detectArtifactFormat(pdfBuffer?: Buffer, jasperHtml?: string, jasperUrl?: string) {
    if (pdfBuffer?.byteLength && this.isPdfBuffer(pdfBuffer)) {
      return "pdf" as const;
    }

    if (jasperHtml?.trim() || jasperUrl) {
      return "html" as const;
    }

    return "unknown" as const;
  }

  ensurePdfOrHtmlCaptured(capture: AparecidaGuideArtifactCapture) {
    const normalizedCapture = this.normalizeCaptureArtifacts(capture);

    if (capture.jasperStatus != null && capture.jasperStatus >= 400) {
      throw new PortalUnavailableProviderError(
        `Aparecida jasperservlet failed with HTTP ${capture.jasperStatus}`
      );
    }

    if (!normalizedCapture.pdfBuffer && !normalizedCapture.jasperHtml && !normalizedCapture.jasperUrl) {
      throw new SelectorBrokenProviderError("Aparecida guide flow finished without PDF or Jasper artifact");
    }
  }

  normalizeCaptureArtifacts(capture: AparecidaGuideArtifactCapture): AparecidaGuideArtifactCapture {
    if (!capture.pdfBuffer?.byteLength || this.isPdfBuffer(capture.pdfBuffer)) {
      return capture;
    }

    const viewerHtml = this.decodeBufferAsHtml(capture.pdfBuffer);
    if (!viewerHtml) {
      return {
        ...capture,
        pdfBuffer: undefined
      };
    }

    return {
      ...capture,
      pdfBuffer: undefined,
      jasperHtml: capture.jasperHtml ?? viewerHtml,
      jasperUrl: capture.jasperUrl ?? this.extractJasperUrl(viewerHtml)
    };
  }

  maskDocument(document: string) {
    const digits = document.replace(/\D/g, "");

    if (digits.length === 14) {
      return `${digits.slice(0, 2)}.***.***/****-${digits.slice(-2)}`;
    }

    if (digits.length === 11) {
      return `${digits.slice(0, 3)}.***.***-${digits.slice(-2)}`;
    }

    if (digits.length <= 4) {
      return "*".repeat(Math.max(digits.length, 1));
    }

    return `${digits.slice(0, 2)}***${digits.slice(-2)}`;
  }

  maskDocumentForPath(document: string) {
    return this.maskDocument(document)
      .replace(/\*/g, "x")
      .replace(/[\\/]/g, "_")
      .replace(/[^a-zA-Z0-9._-]/g, "_");
  }

  private formatDateFolder(now: Date) {
    return now.toISOString().slice(0, 10);
  }
}
