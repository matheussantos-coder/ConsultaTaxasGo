const TARGET_CITIES = new Set(["GOIANIA", "APARECIDA DE GOIANIA"]);

export function normalizeCity(value: unknown): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[._,;:()]+/g, " ")
    .replace(/\s*[-/]\s*GO\s*$/i, "")
    .replace(/\s+GO\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function isTargetCity(value: unknown): boolean {
  return TARGET_CITIES.has(normalizeCity(value));
}

export const ALLOWED_CITY_CODES = [...TARGET_CITIES] as const;
