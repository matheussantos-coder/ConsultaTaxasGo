import { create } from "zustand";
import { persist } from "zustand/middleware";

interface AuthState {
  token: string | null;
  tenantId: string | null;
  workspaceId: string | null;
  setSession: (session: {
    token: string;
    tenantId: string;
    workspaceId: string;
  }) => void;
  clearSession: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      tenantId: null,
      workspaceId: null,
      setSession: (session) => set(session),
      clearSession: () =>
        set({
          token: null,
          tenantId: null,
          workspaceId: null
        })
    }),
    {
      name: "fiscal-admin-auth"
    }
  )
);
