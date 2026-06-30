"use client";

import { apiBaseUrl } from "../../lib/api";
import { isUsableAdminToken, useAuthStore } from "../../stores/auth-store";

export async function operationFetch<T>(token: string | null, endpoint: string, init?: RequestInit): Promise<T> {
  if (!isUsableAdminToken(token)) {
    useAuthStore.getState().clearSession();
    throw new Error("Sessao administrativa inexistente.");
  }

  const response = await fetch(`${apiBaseUrl}/api/v1/operation${endpoint}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      ...(init?.headers ?? {})
    }
  });

  if (!response.ok) {
    if (response.status === 401) {
      useAuthStore.getState().clearSession();
      if (typeof window !== "undefined") {
        const next = window.location.pathname.startsWith("/login")
          ? ""
          : `?next=${encodeURIComponent(window.location.pathname)}`;
        window.location.replace(`/login${next}`);
      }
      throw new Error("Sessao expirada. Faça login novamente.");
    }

    const payload = await response.json().catch(() => ({ message: "Falha na operacao" }));
    const message =
      typeof payload?.message === "string"
        ? payload.message
        : typeof payload?.message?.message === "string"
          ? payload.message.message
          : "Falha na operacao";
    throw new Error(message);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return response.json() as Promise<T>;
}
