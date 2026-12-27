import { Alepha, AlephaError } from "alepha";
import { CaptchaProvider, MemoryCaptchaProvider } from "alepha/captcha";
import { AlephaEmail, EmailProvider, MemoryEmailProvider } from "alepha/email";
import { AlephaOrmTestPostgres } from "alepha/orm";
import { AlephaSecurity, CryptoProvider } from "alepha/security";
import { AlephaServer, ServerProvider } from "alepha/server";

import type { RealmAuthSettings } from "../atoms/realmAuthSettingsAtom.ts";
import { AlephaApiUsers } from "../index.ts";
import { $realm, type RealmOptions } from "../primitives/$realm.ts";
import { RealmProvider } from "../providers/RealmProvider.ts";

/**
 * A browser: a cookie jar over `fetch`, for routes whose attempt lives in a
 * cookie.
 */
export class CodeBrowser {
  public readonly jar = new Map<string, string>();
  protected readonly hostname: string;
  /**
   * The network address the browser asks from, sent as `cf-connecting-ip`
   * (read with the default `TRUST_PROXY`); the loopback's when absent.
   */
  protected readonly ip?: string;

  constructor(hostname: string, ip?: string) {
    this.hostname = hostname;
    this.ip = ip;
  }

  public async call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: any }> {
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const response = await fetch(`${this.hostname}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(cookie ? { cookie } : {}),
        ...(this.ip ? { "cf-connecting-ip": this.ip } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const header of response.headers.getSetCookie()) {
      const [pair, ...attributes] = header.split(";");
      const at = pair!.indexOf("=");
      const name = pair!.slice(0, at).trim();
      const value = pair!.slice(at + 1).trim();
      const expired = attributes.some((it) =>
        /max-age=0|expires=thu, 01 jan 1970/i.test(it.trim()),
      );
      if (!value || expired) {
        this.jar.delete(name);
      } else {
        this.jar.set(name, value);
      }
    }
    const text = await response.text();
    return {
      status: response.status,
      body: text ? JSON.parse(text) : undefined,
    };
  }
}

/**
 * A realm that signs in by email code, served for real.
 */
export class CodeHarness {
  public alepha!: Alepha;
  public hostname!: string;
  public email!: MemoryEmailProvider;
  public captcha!: MemoryCaptchaProvider;

  public static async boot(
    options: Omit<RealmOptions, "settings"> & {
      settings?: Partial<RealmAuthSettings>;
    } = {},
    email: typeof MemoryEmailProvider = MemoryEmailProvider,
  ): Promise<CodeHarness> {
    const harness = new CodeHarness();
    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } });
    alepha.with({ provide: CaptchaProvider, use: MemoryCaptchaProvider });
    alepha.with(AlephaServer);
    alepha.with(AlephaOrmTestPostgres);
    alepha.with(AlephaSecurity);
    if (email !== MemoryEmailProvider) {
      alepha.with({ provide: EmailProvider, use: email });
    }
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(() => ({
      realm: $realm({
        ...options,
        features: { notifications: true, ...options.features },
        settings: {
          signIn: ["code", "password", "passkey"],
          ...options.settings,
        } as RealmAuthSettings,
      }),
    }));
    await alepha.start();
    harness.alepha = alepha;
    harness.hostname = alepha.inject(ServerProvider).hostname;
    harness.email = alepha.inject(EmailProvider) as MemoryEmailProvider;
    harness.email.records = [];
    harness.captcha = alepha.inject(MemoryCaptchaProvider);
    return harness;
  }

  public browser(ip?: string): CodeBrowser {
    return new CodeBrowser(this.hostname, ip);
  }

  public get realm() {
    return this.alepha.inject(RealmProvider);
  }

  public async user(
    options: {
      enabled?: boolean;
      email?: string;
      emailVerified?: boolean;
    } = {},
  ): Promise<{ id: string; email: string }> {
    const email =
      options.email ?? `code-${Math.floor(Math.random() * 1e12)}@example.test`;
    const user = await this.realm.userRepository().create({
      email,
      emailVerified: options.emailVerified ?? true,
      enabled: options.enabled ?? true,
      roles: ["user"],
      realm: this.realm.getRealm().name,
    });
    await this.realm.identityRepository().create({
      provider: "credentials",
      userId: user.id,
      password: await this.alepha
        .inject(CryptoProvider)
        .hashPassword("Secret-123"),
    });
    return { id: user.id, email };
  }

  /**
   * The mails sent to this address.
   */
  public mailsTo(email: string) {
    return this.email.records.filter((it) => it.to === email);
  }

  /**
   * The code of the latest sign-in mail to this address, from its subject.
   */
  public codeFor(email: string): string {
    const subject = this.mailsTo(email).at(-1)?.subject ?? "";
    const code = /^(\d{6}) is your/.exec(subject)?.[1];
    if (!code) {
      throw new AlephaError(`No sign-in code sent to ${email}: "${subject}"`);
    }
    return code;
  }

  public async usersWith(email: string) {
    return this.realm
      .userRepository()
      .findMany({ where: { email: { eq: email } } });
  }
}
