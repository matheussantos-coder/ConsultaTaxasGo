import { create } from "zustand";
import { persist } from "zustand/middleware";

interface AuthState {
  token: string | null;
  tenantId: string | null;
  workspaceId: string | null;
  hydrated: boolean;
  setSession: (session: {
    token: string;
    tenantId: string;
    workspaceId: string;
  }) => void;
  clearSession: () => void;
  markHydrated: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      tenantId: null,
      workspaceId: null,
      hydrated: false,
      setSession: (session) => set(session),
      clearSession: () =>
        set({
          token: null,
          tenantId: null,
          workspaceId: null
        }),
      markHydrated: () => set({ hydrated: true })
    }),
    {
      name: "fiscal-admin-auth",
      onRehydrateStorage: () => (state) => {
        state?.markHydrated();
      }
    }
  )
);

export function isUsableAdminToken(token: string | null) {
  if (!token) {
    return false;
  }

  const parts = token.split(".");
  if (parts.length !== 3) {
    return false;
  }

  try {
    const normalized = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const decoded =
      typeof window === "undefined"
        ? ""
        : decodeURIComponent(
            Array.from(window.atob(padded))
              .map((char) => `%${char.charCodeAt(0).toString(16).padStart(2, "0")}`)
              .join("")
          );
    const payload = JSON.parse(decoded) as {
      exp?: number;
    };
    if (typeof payload.exp !== "number") {
      return true;
    }

    return payload.exp * 1000 > Date.now() + 5_000;
  } catch {
    return false;
  }
}
