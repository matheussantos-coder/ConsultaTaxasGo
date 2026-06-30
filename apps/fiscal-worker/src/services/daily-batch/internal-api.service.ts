import { Injectable } from "@nestjs/common";
import { existsSync } from "fs";

@Injectable()
export class InternalApiService {
  async post<T>(path: string, body: Record<string, unknown>) {
    const baseUrl = this.resolveBaseUrl();
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-api-token": process.env.INTERNAL_API_TOKEN ?? ""
      },
      body: JSON.stringify(body)
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(typeof payload?.message === "string" ? payload.message : `INTERNAL_API_ERROR_${response.status}`);
    }

    return payload as T;
  }

  private resolveBaseUrl() {
    const configured = (
      process.env.INTERNAL_API_BASE_URL ??
      process.env.API_BASE_URL ??
      process.env.NEXT_PUBLIC_API_URL ??
      "http://localhost:3001"
    ).replace(/\/$/, "");

    if (existsSync("/.dockerenv") && configured.includes("localhost:3001")) {
      return configured.replace("localhost:3001", "api:3001");
    }

    return configured;
  }
}
