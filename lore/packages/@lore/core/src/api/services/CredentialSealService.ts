import { $inject, AlephaError } from "alepha";
import {
  CryptoProvider,
  DEFAULT_SECRET_KEY_VALUE,
  SecretProvider,
} from "alepha/crypto";

/**
 * Seals a third-party credential so a database that leaks is not a set of
 * cloud accounts that leaks.
 *
 * ## Why this is not `HostTokenService`
 *
 * A `bay` secret is one Lore minted, so it is stored hashed and never read
 * back: nothing needs the cleartext again. A cloudflare token is one its
 * owner pasted, and Lore has to replay it against Cloudflare on every probe
 * and every deploy, so it must be recoverable. Recoverable is not the same
 * as readable: it is encrypted at rest with a key derived from
 * `APP_SECRET`, and the only way back out is {@link open} on a running
 * instance.
 *
 * ## The key derives from `APP_SECRET`, and there is no second variable
 *
 * `key = hmac(purpose, SecretProvider.secretKey)`, which `CryptoProvider`
 * then sha256s into the AES key. Folio #96 designed a second
 * `ALEPHA_SECRETS_KEY`; the owner's ruling of 2026-09-05 removed it, because
 * Lore is an on-premise app one operator runs, not a SaaS with a key
 * hierarchy. Three things follow: the `$APP_SECRET` interpolation trap
 * cannot occur when there is no second variable to interpolate into,
 * `APP_SECRET_FILE` self-hosting keeps working with no second generated
 * file, and the framework's own precedent is weaker than this (`MfaService`
 * seals TOTP secrets with `APP_SECRET` verbatim, with no label at all).
 *
 * `purpose` is the label, and it is what keeps two callers apart: a host
 * token is sealed under `lore:estates:v1` and #1813's app secrets under
 * `lore:app-secrets:v1`, so a ciphertext moved from one column to the other
 * fails to open rather than decrypting into the wrong context. The label is
 * also versioned, so a future scheme change is a new label rather than a
 * silent re-interpretation of old rows.
 *
 * ## Rotating `APP_SECRET` re-seals every row
 *
 * That is the accepted cost of one secret. {@link KEY_VERSION} is written
 * beside each sealed value so the re-seal is a script rather than a crisis:
 * open with the old secret, seal with the new, bump the version. The script
 * is not in this epic; the column is, because it cannot be retrofitted
 * cheaply.
 */
export class CredentialSealService {
  /**
   * The label for a host's cloud credential (#1629).
   *
   * ⚠️ Spelled with the word Lore used before #E147, and staying so: every
   * credential already stored was sealed under this label, and a new one
   * would fail to open them all.
   */
  public static readonly HOST_PURPOSE = "lore:estates:v1";

  /**
   * The label for one deployed copy's environment variables (#1813).
   *
   * Declared here beside its sibling rather than as a literal at the call
   * site, so the two key spaces are visible together: that adjacency is the
   * whole reason a ciphertext moved from one column to the other fails to open
   * instead of decrypting into the wrong context.
   */
  public static readonly APP_SECRETS_PURPOSE = "lore:app-secrets:v1";

  /**
   * Which derivation sealed a value, written to `credentialKeyVersion`.
   *
   * One scheme exists, so every row says `1`. It is stored anyway because a
   * column added after the rows exist cannot say anything true about them.
   */
  /**
   * A project's container registry credentials (#Q2693): opened to verify an
   * image reference and inside a deploy of that project, never for a read.
   */
  public static readonly REGISTRY_PURPOSE = "lore:registry-credentials:v1";

  /**
   * A project's Discord channel webhook URL (#Q3614): opened only by the
   * outbox job that posts to it, never for a read. In core since #Q3614,
   * with Ship's purposes beside it.
   */
  public static readonly DISCORD_PURPOSE = "lore:discord-webhooks:v1";

  /**
   * The instance GitHub App's private key, webhook secret and client secret
   * (#Q4360, epic #E177): opened to sign an App JWT, verify a delivery or
   * exchange a user code, never for a read.
   */
  public static readonly GITHUB_APP_PURPOSE = "lore:github-app:v1";

  /**
   * A front-door host's Cloudflare Tunnel token (#E200, #Q4859): opened only
   * to send it to the machine in its own frame, never for a read.
   */
  public static readonly TUNNEL_PURPOSE = "lore:tunnel-tokens:v1";

  /**
   * An account's secret (#E206): a Cloudflare token, a Claude subscription,
   * a Copilot token. Opened only where it is spent (a deploy, a job spec, a
   * verification), never for a read. The agent accounts sealed before it
   * keep their own label, `AgentAccountBackfill.LEGACY_PURPOSE`, and are sealed
   * again under this one when copied.
   */
  public static readonly ACCOUNTS_PURPOSE = "lore:accounts:v1";

  /**
   * The secrets of a machine's remote configuration (a tunnel token, a
   * bucket's keys), sealed apart from the rest of its config.
   */
  public static readonly MACHINE_PURPOSE = "lore:machines:v1";

  /**
   * Project-level Lore CI secrets (`code_ci_secrets`, #E231, #Q5506): opened
   * only server-side at Bay spec-pull time for `kind: "ci"` jobs, never on
   * reads, MCP, or chat.
   */
  public static readonly CI_SECRETS_PURPOSE = "lore:ci-secrets:v1";

  /**
   * A credential a tool answered to a chat bot (`chat_credentials`, #Q5896):
   * opened only to hide it in what its room stores, never for a read.
   */
  public static readonly CHAT_PURPOSE = "lore:chat-credentials:v1";

  public static readonly KEY_VERSION = 1;

  protected readonly crypto = $inject(CryptoProvider);
  protected readonly secrets = $inject(SecretProvider);

  /**
   * Seals a credential, returning `iv:tag:ciphertext` in hex.
   */
  async seal(plaintext: string, purpose: string): Promise<string> {
    if (!plaintext) {
      throw new AlephaError("Refusing to seal an empty credential");
    }
    return await this.crypto.encrypt(plaintext, await this.keyFor(purpose));
  }

  /**
   * Opens a sealed credential, or throws.
   *
   * A wrong purpose, a tampered ciphertext and a rotated `APP_SECRET` all
   * fail the same way, as an authentication tag mismatch: AES-GCM cannot
   * tell a wrong key from a wrong message, and neither can this.
   */
  async open(sealed: string, purpose: string): Promise<string> {
    return await this.crypto.decrypt(sealed, await this.keyFor(purpose));
  }

  /**
   * Derives the sealing key, refusing the published default secret.
   *
   * ⚠️ Refused in **every** environment, tests included, which is stricter
   * than `SecretProvider` itself: that one throws only under
   * `isProduction()` and warns elsewhere, so a staging or self-hosted Lore
   * would seal real cloud tokens under a constant published in this
   * repository and look perfectly healthy. A credential sealed with a key
   * everyone knows is not sealed. Specs that seal pass an `APP_SECRET` in
   * `Alepha.create({ env })`; `apps/e2e/web/_fixtures.ts` already does.
   */
  protected async keyFor(purpose: string): Promise<string> {
    const secret = this.secrets.secretKey;
    if (!secret || secret === DEFAULT_SECRET_KEY_VALUE) {
      throw new AlephaError(
        "APP_SECRET is the built-in default, so credentials cannot be sealed. " +
          "Set a strong, unique APP_SECRET: the default is public, and a " +
          "credential sealed with it is readable by anyone holding the database.",
      );
    }
    return await this.crypto.hmac(purpose, secret);
  }
}
