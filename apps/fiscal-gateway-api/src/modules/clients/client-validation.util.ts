export function normalizeDocument(value: string) {
  return value.replace(/\D/g, "");
}

export function isValidDocument(document: string, documentType: "CPF" | "CNPJ") {
  return documentType === "CPF" ? isValidCpf(document) : isValidCnpj(document);
}

function isValidCpf(raw: string) {
  const cpf = normalizeDocument(raw);

  if (!/^\d{11}$/.test(cpf) || /^(\d)\1+$/.test(cpf)) {
    return false;
  }

  const digits = cpf.split("").map(Number);
  const first = calculateCpfDigit(digits.slice(0, 9), 10);
  const second = calculateCpfDigit(digits.slice(0, 10), 11);

  return digits[9] === first && digits[10] === second;
}

function calculateCpfDigit(values: number[], factor: number) {
  const total = values.reduce((sum, value) => sum + value * factor--, 0);
  const remainder = (total * 10) % 11;
  return remainder === 10 ? 0 : remainder;
}

function isValidCnpj(raw: string) {
  const cnpj = normalizeDocument(raw);

  if (!/^\d{14}$/.test(cnpj) || /^(\d)\1+$/.test(cnpj)) {
    return false;
  }

  const digits = cnpj.split("").map(Number);
  const first = calculateCnpjDigit(digits.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const second = calculateCnpjDigit(digits.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);

  return digits[12] === first && digits[13] === second;
}

function calculateCnpjDigit(values: number[], weights: number[]) {
  const total = values.reduce((sum, value, index) => sum + value * weights[index], 0);
  const remainder = total % 11;
  return remainder < 2 ? 0 : 11 - remainder;
}

export function maskDocument(document: string) {
  const normalized = normalizeDocument(document);

  if (normalized.length === 11) {
    return `${normalized.slice(0, 3)}.***.***-${normalized.slice(-2)}`;
  }

  if (normalized.length === 14) {
    return `${normalized.slice(0, 2)}.***.***/****-${normalized.slice(-2)}`;
  }

  return normalized;
}
