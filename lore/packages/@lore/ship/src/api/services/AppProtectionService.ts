import { $inject } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { BadRequestError } from "alepha/server";

import type { AppInstance } from "../entities/appInstances.ts";
import { SITE_GATE_MIN_PASSWORD_LENGTH } from "../schemas/siteGatePassword.ts";
import { AppRedeployService } from "./AppRedeployService.ts";
import { AppSecretService } from "./AppSecretService.ts";

/**
 * Protect the app (#Q4615): a copy's username and password, which turn on
 * the framework's site gate (`SITE_GATE_USERNAME` / `SITE_GATE_PASSWORD`).
 *
 * A feature of its own, per copy: a staging is usually protected, a
 * production is not, and persona sign-in neither needs nor implies it.
 *
 * The two travel as Lore-managed rows of the copy's secret set, written
 * through the protected path, so the Cloudflare deploy and a Bay machine's
 * pull carry them with no per-host code; off deletes both. Rows a person set
 * by hand before this existed are adopted as they are: the copy reads as
 * protected with them. Either way the change takes effect at the next
 * deploy.
 */
export class AppProtectionService {
  protected readonly secrets = $inject(AppSecretService);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly redeploys = $inject(AppRedeployService);

  public static readonly USERNAME = "SITE_GATE_USERNAME";
  public static readonly PASSWORD = "SITE_GATE_PASSWORD";

  /**
   * The shortest password a person may type.
   */
  public static readonly MIN_PASSWORD_LENGTH = SITE_GATE_MIN_PASSWORD_LENGTH;

  /**
   * Characters of a generated password: 24 of base64url, 18 random bytes.
   */
  public static readonly GENERATED_LENGTH = 24;

  /**
   * Turn protection on, or change its credential. Answers the credential,
   * the password included: the one moment it is shown without asking.
   */
  public async protect(
    instance: AppInstance,
    input: {
      username?: string;
      password?: string;
      projectSlug: string;
      updatedBy?: string;
    },
  ): Promise<{ username: string; password: string; generated: boolean }> {
    const username = (input.username ?? "").trim() || input.projectSlug;
    if (/[:\s]/.test(username) || username.length > 64) {
      throw new BadRequestError(
        "A username has no colon and no space, and at most 64 characters.",
      );
    }
    const typed = input.password ?? "";
    if (typed && typed.length < AppProtectionService.MIN_PASSWORD_LENGTH) {
      throw new BadRequestError(
        `A password is at least ${AppProtectionService.MIN_PASSWORD_LENGTH} characters. Leave it empty and Lore generates one.`,
      );
    }
    const password =
      typed || this.crypto.randomText(AppProtectionService.GENERATED_LENGTH);

    await this.secrets.setManaged({
      instanceId: instance.id,
      key: AppProtectionService.USERNAME,
      value: username,
      readable: true,
      updatedBy: input.updatedBy,
    });
    await this.secrets.setManaged({
      instanceId: instance.id,
      key: AppProtectionService.PASSWORD,
      value: password,
      updatedBy: input.updatedBy,
    });
    // The gate changes with a redeploy, scheduled now (#Q4603): about a
    // minute later, or the first deploy of a copy never deployed.
    await this.redeploys.schedule(instance, "protection changed");
    return { username, password, generated: !typed };
  }

  /**
   * Turn protection off: both rows go.
   */
  public async unprotect(instance: AppInstance): Promise<void> {
    await this.secrets.removeManaged(
      instance.id,
      AppProtectionService.USERNAME,
    );
    await this.secrets.removeManaged(
      instance.id,
      AppProtectionService.PASSWORD,
    );
    await this.redeploys.schedule(instance, "protection changed");
  }

  /**
   * The credential, opened, for a caller holding `app:manage` (the copy
   * page's reveal, `app_instance_get`, the CLI): what a script sends in its
   * `x-site-gate` header. `undefined` when the copy is not protected.
   */
  public async reveal(
    instance: AppInstance,
  ): Promise<{ username: string; password: string } | undefined> {
    const password = await this.secrets.openManaged(
      instance.id,
      AppProtectionService.PASSWORD,
    );
    if (!password) return undefined;
    const username =
      (await this.secrets.openManaged(
        instance.id,
        AppProtectionService.USERNAME,
      )) ?? "";
    return { username, password };
  }
}
