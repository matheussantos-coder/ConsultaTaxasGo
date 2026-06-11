const toBoolean = (value: string | undefined, fallback: boolean) => {
  if (typeof value !== "string" || !value.trim()) {
    return fallback;
  }

  return value.trim().toLowerCase() === "true";
};

export const adminRequireAuth = toBoolean(process.env.NEXT_PUBLIC_ADMIN_REQUIRE_AUTH, true);
export const adminDemoAuthEnabled = toBoolean(process.env.NEXT_PUBLIC_ADMIN_DEMO_AUTH_ENABLED, false);
