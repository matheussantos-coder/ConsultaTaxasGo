const TEST_SIGNAL_PATTERN = /\b(test|teste|sandbox|homolog|api)\b/i;

function readEnv(name: string) {
  const envProcess =
    typeof globalThis === "object" && "process" in globalThis
      ? (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
      : undefined;
  return envProcess?.env?.[name];
}

export function isTestClientProcessingAllowed() {
  return (readEnv("ALLOW_TEST_CLIENT_PROCESSING") ?? "false").trim().toLowerCase() === "true";
}

export function normalizeOperationalEmail(value: string | null | undefined) {
  return value?.trim().toLowerCase() || null;
}

export function normalizeOperationalPhone(value: string | null | undefined) {
  const digits = (value ?? "").replace(/\D+/g, "");
  return digits || null;
}

export function normalizeOperationalText(value: string | null | undefined) {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function readClientTestSignals(input: {
  name: string;
  source?: string | null;
  importSource?: string | null;
  metadata?: unknown;
  contacts?: Array<{ email: string }>;
}) {
  const signals: string[] = [];
  const metadata = (input.metadata as Record<string, unknown> | null) ?? {};
  const sources = [input.source, input.importSource, typeof metadata.source === "string" ? metadata.source : null]
    .filter((value): value is string => Boolean(value));

  for (const source of sources) {
    if (TEST_SIGNAL_PATTERN.test(source)) {
      signals.push(`source:${source}`);
    }
  }

  if (TEST_SIGNAL_PATTERN.test(input.name)) {
    signals.push(`name:${input.name}`);
  }

  for (const contact of input.contacts ?? []) {
    if (TEST_SIGNAL_PATTERN.test(contact.email)) {
      signals.push(`email:${contact.email}`);
    }
  }

  return [...new Set(signals)];
}

export function isClientMarkedAsTest(input: {
  isTest?: boolean | null;
  name: string;
  source?: string | null;
  importSource?: string | null;
  metadata?: unknown;
  contacts?: Array<{ email: string }>;
}) {
  return Boolean(input.isTest) || readClientTestSignals(input).length > 0;
}
