import { $env, $inject, AlephaError, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import {
  PushProvider,
  type PushSendOptions,
  type PushSendResult,
  PushTokenInvalidError,
} from "./PushProvider.ts";

export interface FcmCredentials {
  projectId: string;
  clientEmail: string;
  privateKey: string;
  tokenUri: string;
}

/**
 * Firebase Cloud Messaging (FCM HTTP v1) push provider built exclusively on
 * Web Standard APIs (`crypto.subtle` + `fetch`), with zero Node/gRPC
 * dependencies so it runs identically on Cloudflare Workers (`workerd`),
 * Node.js, and Bun.
 */
export class FcmPushProvider extends PushProvider {
  protected readonly env = $env(
    z.object({
      /**
       * Full Google Service Account JSON string (the easiest single-secret format
       * for Cloudflare Workers / Lore secrets). Uses `z.string()` because `z.text()`
       * caps at 255 characters while a service account JSON is ~2.4 KB.
       */
      FCM_SERVICE_ACCOUNT_JSON: z.string().optional(),
      FCM_PROJECT_ID: z.text().optional(),
      FCM_CLIENT_EMAIL: z.text().optional(),
      FCM_PRIVATE_KEY: z.string().optional(),
    }),
  );
  protected readonly log = $logger();
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly fcmScope =
    "https://www.googleapis.com/auth/firebase.messaging";
  protected readonly defaultTokenUri = "https://oauth2.googleapis.com/token";
  protected readonly tokenSafetyMarginMs = 5 * 60 * 1000;

  protected cachedAccessToken?: { token: string; expiresAtMs: number };
  protected cachedCryptoKey?: { pem: string; key: CryptoKey };

  /**
   * True when either `FCM_SERVICE_ACCOUNT_JSON` or all three individual
   * `FCM_PROJECT_ID` / `FCM_CLIENT_EMAIL` / `FCM_PRIVATE_KEY` variables are
   * present.
   */
  public isConfigured(): boolean {
    return this.resolveCredentials() !== null;
  }

  public async send(options: PushSendOptions): Promise<PushSendResult> {
    const creds = this.resolveCredentials();
    if (!creds) {
      throw new AlephaError(
        "FcmPushProvider is not configured: set FCM_SERVICE_ACCOUNT_JSON or FCM_PROJECT_ID + FCM_CLIENT_EMAIL + FCM_PRIVATE_KEY.",
      );
    }

    const accessToken = await this.getAccessToken(creds);
    const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(creds.projectId)}/messages:send`;

    const data: Record<string, string> = {};
    if (options.data) {
      for (const [k, v] of Object.entries(options.data)) {
        if (v !== undefined && v !== null) {
          data[k] = String(v);
        }
      }
    }
    if (options.href) {
      data.href = options.href;
    }

    const sound = options.sound ?? "default";
    const aps: Record<string, unknown> = { sound };
    if (typeof options.badge === "number") {
      aps.badge = options.badge;
    }

    const message: Record<string, unknown> = {
      token: options.token,
      notification: {
        title: options.title,
        ...(options.body ? { body: options.body } : {}),
      },
      ...(Object.keys(data).length > 0 ? { data } : {}),
      android: {
        priority: "HIGH",
        notification: { sound },
      },
      apns: {
        payload: { aps },
      },
    };

    const response = await this.fetchFn(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ message }),
    });

    if (response.ok) {
      const json = (await response.json()) as { name?: string };
      return { messageId: json.name };
    }

    const text = await response.text();
    let parsed: {
      error?: {
        code?: number;
        status?: string;
        message?: string;
        details?: Array<{ errorCode?: string }>;
      };
    } | null = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }

    const err = parsed?.error;
    const fcmErrorCode = err?.details?.find((d) => d.errorCode)?.errorCode;
    const status = err?.status;
    const msg = err?.message ?? text;

    if (
      fcmErrorCode === "UNREGISTERED" ||
      status === "NOT_FOUND" ||
      (status === "INVALID_ARGUMENT" &&
        /registration token|not a valid fcm/i.test(msg))
    ) {
      throw new PushTokenInvalidError(
        `FCM rejected token (${fcmErrorCode ?? status}): ${msg}`,
      );
    }

    throw new AlephaError(
      `FCM send failed (${response.status} ${status ?? ""}): ${msg}`.trim(),
    );
  }

  protected resolveCredentials(): FcmCredentials | null {
    const rawJson = this.env.FCM_SERVICE_ACCOUNT_JSON?.trim();
    if (rawJson) {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(rawJson);
      } catch (error) {
        throw new AlephaError("Invalid FCM_SERVICE_ACCOUNT_JSON", {
          cause: error,
        });
      }
      const projectId =
        typeof parsed.project_id === "string" ? parsed.project_id.trim() : "";
      const clientEmail =
        typeof parsed.client_email === "string"
          ? parsed.client_email.trim()
          : "";
      const privateKey =
        typeof parsed.private_key === "string" ? parsed.private_key : "";
      const tokenUri =
        typeof parsed.token_uri === "string" && parsed.token_uri.trim()
          ? parsed.token_uri.trim()
          : this.defaultTokenUri;

      if (!projectId || !clientEmail || !privateKey) {
        throw new AlephaError(
          "FCM_SERVICE_ACCOUNT_JSON must contain project_id, client_email, and private_key",
        );
      }
      return { projectId, clientEmail, privateKey, tokenUri };
    }

    const projectId = this.env.FCM_PROJECT_ID?.trim();
    const clientEmail = this.env.FCM_CLIENT_EMAIL?.trim();
    const privateKey = this.env.FCM_PRIVATE_KEY?.replace(/\\n/g, "\n");
    if (projectId && clientEmail && privateKey) {
      return {
        projectId,
        clientEmail,
        privateKey,
        tokenUri: this.defaultTokenUri,
      };
    }

    return null;
  }

  protected async getAccessToken(creds: FcmCredentials): Promise<string> {
    const nowMs = this.dateTime.nowMillis();
    if (
      this.cachedAccessToken &&
      this.cachedAccessToken.expiresAtMs - this.tokenSafetyMarginMs > nowMs
    ) {
      return this.cachedAccessToken.token;
    }

    const assertion = await this.signJwtAssertion(creds, nowMs);
    const body = new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    });

    const response = await this.fetchFn(creds.tokenUri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new AlephaError(
        `FCM OAuth2 token exchange failed (${response.status}): ${errText}`,
      );
    }

    const json = (await response.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!json.access_token) {
      throw new AlephaError("FCM OAuth2 response missing access_token");
    }

    const expiresInSec =
      typeof json.expires_in === "number" ? json.expires_in : 3600;
    this.cachedAccessToken = {
      token: json.access_token,
      expiresAtMs: nowMs + expiresInSec * 1000,
    };

    this.log.debug("Acquired FCM OAuth2 access token", {
      projectId: creds.projectId,
      expiresInSec,
    });

    return json.access_token;
  }

  protected async signJwtAssertion(
    creds: FcmCredentials,
    nowMs: number,
  ): Promise<string> {
    const iat = Math.floor(nowMs / 1000);
    const exp = iat + 3600;

    const header = this.base64UrlEncodeString(
      JSON.stringify({ alg: "RS256", typ: "JWT" }),
    );
    const claims = this.base64UrlEncodeString(
      JSON.stringify({
        iss: creds.clientEmail,
        scope: this.fcmScope,
        aud: creds.tokenUri,
        iat,
        exp,
      }),
    );

    const signingInput = `${header}.${claims}`;
    const key = await this.importPrivateKey(creds.privateKey);
    const signature = await globalThis.crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      key,
      new TextEncoder().encode(signingInput),
    );

    return `${signingInput}.${this.base64UrlEncodeBytes(new Uint8Array(signature))}`;
  }

  protected async importPrivateKey(pem: string): Promise<CryptoKey> {
    if (this.cachedCryptoKey && this.cachedCryptoKey.pem === pem) {
      return this.cachedCryptoKey.key;
    }

    const normalized = pem
      .replace(/\\n/g, "\n")
      .replace(/-----BEGIN [^-]+-----/g, "")
      .replace(/-----END [^-]+-----/g, "")
      .replace(/\s+/g, "");

    const der = this.base64DecodeToBytes(normalized);
    const key = await globalThis.crypto.subtle.importKey(
      "pkcs8",
      der.buffer as ArrayBuffer,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );

    this.cachedCryptoKey = { pem, key };
    return key;
  }

  /**
   * Wrapper around `globalThis.fetch` so specs can override it cleanly without
   * mutating globals.
   */
  protected fetchFn(input: string, init?: RequestInit): Promise<Response> {
    return globalThis.fetch(input, init);
  }

  protected base64UrlEncodeString(str: string): string {
    return this.base64UrlEncodeBytes(new TextEncoder().encode(str));
  }

  protected base64UrlEncodeBytes(bytes: Uint8Array): string {
    let binary = "";
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]!);
    }
    return btoa(binary)
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
  }

  protected base64DecodeToBytes(base64: string): Uint8Array {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
}
