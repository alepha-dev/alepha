import { Alepha, z } from "alepha";
import { AlephaServer, $route, ServerProvider } from "alepha/server";
import {
  exportJWK,
  exportPKCS8,
  generateKeyPair,
  jwtVerify,
  SignJWT,
} from "jose";

export const TEAM_ID = "TEAM123456";
export const KEY_ID = "KEY1234567";
export const SERVICE_ID = "app.example.web";
/**
 * The bundle identifier of the application's own iPhone app.
 */
export const BUNDLE_ID = "app.example";

export interface AppleAccount {
  sub: string;
  /**
   * Absent for a managed work or school account.
   */
  email?: string;
  hidden?: boolean;
  /**
   * Sent in the form, the first time the account authorizes the app only.
   */
  name?: { firstName: string; lastName: string };
}

export interface IdTokenOptions {
  nonce?: string;
  audience: string;
  /**
   * Signs with another key than the one Apple publishes.
   */
  key?: CryptoKey;
  expiresIn?: string;
}

/**
 * Sign in with Apple as Apple documents it, on a port of its own: it posts
 * the answer from another site, checks the signed client secret, holds the
 * redirect URI to the one it was asked with, sends the name once, booleans as
 * strings, and revokes.
 */
class AppleProvider {
  public origin = "";
  public account: AppleAccount = { sub: "apple-1", email: "ada@example.com" };
  /**
   * The person presses Cancel.
   */
  public cancels = false;
  /**
   * Overrides the form's `user` field, as somebody editing the form would.
   */
  public formUser?: unknown;
  public verifyKey?: CryptoKey;

  public readonly secrets: string[] = [];
  public readonly revoked: string[] = [];
  public readonly granted: string[] = [];
  protected readonly authorized = new Set<string>();
  protected readonly codes = new Map<
    string,
    { redirectUri?: string; nonce?: string; clientId: string }
  >();
  protected readonly owners = new Map<string, string>();
  protected counter = 0;

  discovery = $route({
    path: "/.well-known/openid-configuration",
    schema: { response: z.record(z.text(), z.any()) },
    handler: () => ({
      issuer: this.origin,
      authorization_endpoint: `${this.origin}/auth/authorize`,
      token_endpoint: `${this.origin}/auth/token`,
      revocation_endpoint: `${this.origin}/auth/revoke`,
      jwks_uri: `${this.origin}/auth/keys`,
      response_types_supported: ["code"],
      response_modes_supported: ["query", "fragment", "form_post"],
      subject_types_supported: ["pairwise"],
      id_token_signing_alg_values_supported: ["RS256"],
      scopes_supported: ["openid", "email", "name"],
      token_endpoint_auth_methods_supported: ["client_secret_post"],
    }),
  });

  keys = $route({
    path: "/auth/keys",
    schema: { response: z.record(z.text(), z.any()) },
    handler: async () => ({
      keys: [{ ...(await exportJWK(this.publicKey!)), kid: "apple" }],
    }),
  });

  token = $route({
    path: "/auth/token",
    method: "POST",
    schema: {
      body: z.record(z.text(), z.any()),
      response: z.record(z.text(), z.any()),
    },
    handler: async ({ body, reply }) => {
      const code = this.codes.get(body.code);
      this.codes.delete(body.code);
      if (!(await this.authenticated(body))) {
        reply.status = 400;
        return { error: "invalid_client" };
      }
      if (
        !code ||
        code.redirectUri !== body.redirect_uri ||
        code.clientId !== body.client_id
      ) {
        reply.status = 400;
        return { error: "invalid_grant" };
      }
      const refreshToken = `apple-refresh-${++this.counter}`;
      this.owners.set(refreshToken, body.client_id);
      this.granted.push(refreshToken);
      return {
        access_token: `apple-access-${this.counter}`,
        token_type: "Bearer",
        expires_in: 3600,
        refresh_token: refreshToken,
        id_token: await this.idToken({
          nonce: code.nonce,
          audience: code.clientId,
        }),
      };
    },
  });

  revoke = $route({
    path: "/auth/revoke",
    method: "POST",
    schema: { body: z.record(z.text(), z.any()) },
    handler: async ({ body, reply }) => {
      if (!(await this.authenticated(body))) {
        reply.status = 400;
        return;
      }
      // A token is revoked by the client it was issued to, and no other.
      if (this.owners.get(body.token) !== body.client_id) {
        reply.status = 400;
        return;
      }
      this.revoked.push(body.token);
      reply.status = 200;
    },
  });

  /**
   * What Apple's page posts back to the application for this authorize URL.
   */
  public answer(authorizeUrl: URL): { url: string; form: URLSearchParams } {
    const query = authorizeUrl.searchParams;
    // Apple refuses the request outright without these two.
    if (query.get("scope") && query.get("response_mode") !== "form_post") {
      throw new Error("invalid_request: response_mode must be form_post");
    }
    if (query.get("client_id") !== SERVICE_ID) {
      throw new Error("invalid_client");
    }
    const url = query.get("redirect_uri")!;
    const form = new URLSearchParams({ state: query.get("state") ?? "" });
    if (this.cancels) {
      form.set("error", "user_cancelled_authorize");
      return { url, form };
    }

    const code = `code-${++this.counter}`;
    this.codes.set(code, {
      redirectUri: url,
      nonce: query.get("nonce") ?? undefined,
      clientId: SERVICE_ID,
    });
    form.set("code", code);
    const user =
      this.formUser ??
      (this.authorized.has(this.account.sub) || !this.account.name
        ? undefined
        : { name: this.account.name, email: this.account.email });
    if (user) {
      form.set("user", JSON.stringify(user));
    }
    this.authorized.add(this.account.sub);
    return { url, form };
  }

  /**
   * What the iPhone's sheet gives the app: the token and a code, with no
   * redirect, and the name the first time only.
   */
  public async sheet(
    nonce: string,
    token: Partial<IdTokenOptions> = {},
  ): Promise<{
    idToken: string;
    authorizationCode: string;
    givenName?: string;
    familyName?: string;
  }> {
    const authorizationCode = `code-${++this.counter}`;
    this.codes.set(authorizationCode, { nonce, clientId: BUNDLE_ID });
    const first = !this.authorized.has(this.account.sub);
    this.authorized.add(this.account.sub);
    return {
      idToken: await this.idToken({ nonce, audience: BUNDLE_ID, ...token }),
      authorizationCode,
      ...(first && this.account.name
        ? {
            givenName: this.account.name.firstName,
            familyName: this.account.name.lastName,
          }
        : {}),
    };
  }

  protected async authenticated(body: Record<string, string>) {
    try {
      const { payload, protectedHeader } = await jwtVerify(
        body.client_secret!,
        this.verifyKey!,
        {
          algorithms: ["ES256"],
          issuer: TEAM_ID,
          subject: body.client_id,
          audience: "https://appleid.apple.com",
        },
      );
      if (protectedHeader.kid !== KEY_ID) return false;
      if (payload.exp! - Date.now() / 1000 > 15_777_000) return false;
      if (![SERVICE_ID, BUNDLE_ID].includes(body.client_id!)) return false;
    } catch {
      return false;
    }
    this.secrets.push(body.client_secret!);
    return true;
  }

  protected idToken(options: IdTokenOptions): Promise<string> {
    const { account } = this;
    const { nonce, audience, key, expiresIn } = options;
    return new SignJWT({
      ...(account.email
        ? {
            email: account.email,
            email_verified: "true",
            is_private_email: account.hidden ? "true" : "false",
          }
        : {}),
      ...(nonce ? { nonce, nonce_supported: true } : {}),
    })
      .setProtectedHeader({ alg: "RS256", kid: "apple" })
      .setIssuer(this.origin)
      .setAudience(audience)
      .setSubject(account.sub)
      .setIssuedAt()
      .setExpirationTime(expiresIn ?? "10m")
      .sign(key ?? this.signKey!);
  }

  public signKey?: CryptoKey;
  public publicKey?: CryptoKey;
}

export const startApple = async () => {
  const alepha = Alepha.create({
    env: { SERVER_PORT: 0, SERVER_HOST: "127.0.0.1", LOG_LEVEL: "error" },
  });
  alepha.with(AlephaServer).with(AppleProvider);
  const apple = alepha.inject(AppleProvider);

  const p8 = await generateKeyPair("ES256", { extractable: true });
  apple.verifyKey = p8.publicKey;
  const rsa = await generateKeyPair("RS256", { extractable: true });
  apple.signKey = rsa.privateKey;
  apple.publicKey = rsa.publicKey;

  await alepha.start();
  apple.origin = alepha
    .inject(ServerProvider)
    .hostname.replace("localhost", "127.0.0.1");

  return {
    apple,
    privateKey: await exportPKCS8(p8.privateKey),
    stop: () => alepha.stop(),
  };
};

interface JarCookie {
  value: string;
  sameSite: string;
  secure: boolean;
}

/**
 * A browser on `https://app.example.com`, which a proxy serves over plain
 * http: requests go through the web-request entry the Bun and Worker builds
 * use. It keeps `SameSite` and `Secure`, so what Apple's cross-site POST
 * carries is what a real browser sends.
 */
export class WebBrowser {
  public readonly jar = new Map<string, JarCookie>();
  public readonly origin = "https://app.example.com";
  protected readonly alepha: Alepha;

  constructor(alepha: Alepha) {
    this.alepha = alepha;
  }

  public async fetch(
    path: string,
    init: RequestInit & { crossSite?: boolean } = {},
  ): Promise<Response> {
    const { crossSite, ...rest } = init;
    const url = new URL(path, this.origin);
    const headers = new Headers(rest.headers);
    headers.set("host", url.host);
    headers.set("x-forwarded-proto", "https");
    const method = rest.method ?? "GET";
    const cookies = [...this.jar].filter(
      ([, cookie]) =>
        !crossSite ||
        cookie.sameSite === "none" ||
        (cookie.sameSite === "lax" && method === "GET"),
    );
    if (cookies.length > 0) {
      headers.set(
        "cookie",
        cookies.map(([k, c]) => `${k}=${c.value}`).join("; "),
      );
    }
    // The tunnel ends TLS: the server itself is reached over http.
    const inner = new URL(url);
    inner.protocol = "http:";
    const ev = {
      req: new Request(inner, { ...rest, headers }),
      res: undefined as Response | undefined,
    };
    await this.alepha.events.emit("web:request:before", ev);
    const response = ev.res!;
    for (const line of response.headers.getSetCookie()) {
      this.store(line);
    }
    return response;
  }

  protected store(line: string): void {
    const [pair, ...attributes] = line.split(";").map((it) => it.trim());
    const index = pair!.indexOf("=");
    const name = pair!.slice(0, index);
    const value = pair!.slice(index + 1);
    const has = (test: RegExp) => attributes.some((it) => test.test(it));
    if (has(/^(max-age=0|expires=thu, 01 jan 1970)/i) || value === "") {
      this.jar.delete(name);
      return;
    }
    const sameSite =
      attributes
        .find((it) => /^samesite=/i.test(it))
        ?.slice(9)
        .toLowerCase() ?? "lax";
    const secure = has(/^secure$/i);
    // A browser drops these two outright.
    if (sameSite === "none" && !secure) return;
    if (name.startsWith("__Host-") && !secure) return;
    this.jar.set(name, { value, sameSite, secure });
  }
}
