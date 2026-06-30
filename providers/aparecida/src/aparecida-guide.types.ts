import { AparecidaMappedDebt, AparecidaTaxpayer } from "./aparecida-types";

export interface AparecidaGuideRequest {
  document: string;
  duam: number;
  parcela?: number;
  paymentDate?: string;
  headless?: boolean;
  slowMo?: number;
}

export interface AparecidaGuidePix {
  enabled: boolean;
  linkPix?: string;
  qrcodPix?: string;
}

export interface AparecidaGuideResult {
  providerCode: "aparecida";
  mode: "browser-assisted";
  duam: number;
  parcela: number;
  paymentDate: string;
  format: "pdf" | "html" | "unknown";
  pdfPath?: string;
  htmlPath?: string;
  jasperUrl?: string;
  pix?: AparecidaGuidePix;
  metadata: Record<string, unknown>;
}

export interface AparecidaGuideStoragePaths {
  rootDir: string;
  screenshotsDir: string;
  metadataPath: string;
  guideResultPath: string;
  duamResponsePath: string;
  jasperHtmlPath: string;
  pdfPath: string;
}

export interface AparecidaGuideRawDuamPayload {
  extensao?: string | null;
  formato?: string | null;
  nomeDoRelatorio?: string | null;
  endereco?: string | null;
  ds_cidade?: string | null;
  ds_estado?: string | null;
  nomeDoUsuarioLogado?: string | null;
  pix?: boolean | null;
  linkPix?: string | null;
  qrcodPix?: string | null;
  duam?: {
    duam?: number | string | null;
    parcelas?: number | string | null;
    parcela?: number | string | null;
    ccp?: number | string | null;
    insc_municipal?: number | string | null;
    vl_divida?: number | string | null;
    data_base?: string | null;
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
}

export interface AparecidaGuideSelectionContext {
  documentMasked: string;
  documentPathToken: string;
  selectedTaxpayer: Pick<
    AparecidaTaxpayer,
    "nome" | "ccp" | "inscricao" | "endereco" | "formato" | "nomeRelatorioOriginal"
  > & {
    documentMasked?: string;
  };
  selectedDebt: Pick<
    AparecidaMappedDebt,
    "municipalKey" | "amount" | "dueDate" | "installment" | "description" | "type" | "year"
  >;
}

export interface AparecidaGuideArtifactCapture {
  duamResponse?: AparecidaGuideRawDuamPayload;
  jasperUrl?: string;
  jasperHtml?: string;
  jasperStatus?: number | null;
  pdfBuffer?: Buffer;
  pdfSourceUrl?: string;
  pdfContentType?: string | null;
  fetchError?: string | null;
  navigationError?: string | null;
  popupOpened?: boolean;
  printButtonClicked?: boolean;
  imprimirDuamCaptured?: boolean;
  iniciarImpressaoCaptured?: boolean;
  jasperservletCaptured?: boolean;
}
