import { $inject } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { $repository } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import { type AppInstance, appInstances } from "../entities/appInstances.ts";
import type { PersonaMode } from "../schemas/personaModeSchema.ts";
import { AppRedeployService } from "./AppRedeployService.ts";
import { AppSecretService } from "./AppSecretService.ts";

/**
 * A copy's persona access mode, and the two rows it travels as (#Q4596).
 *
 * The mode is a column of the copy, read by Lore (tickets, the copy page);
 * `LORE_PERSONA_KEY` and `LORE_PERSONA_MODE` are what the app reads, written
 * as Lore-managed rows of the copy's secret set, so the Cloudflare deploy and
 * a Bay machine's pull carry them with no per-host code. Both go live when
 * the copy redeploys, on its own about a minute later (#Q4603), and that
 * deployment records the mode it shipped with.
 *
 * - `off` deletes both rows; turning a mode on again mints a fresh key, so a
 *   key that was ever exposed dies with the mode.
 * - `agents` ⇄ `public` keeps the key and rewrites the mode row.
 * - On an env named `production` any mode but `off` needs an explicit
 *   confirmation, which is stored and cleared with the mode.
 */
export class AppPersonaModeService {
  protected readonly instances = $repository(appInstances);
  protected readonly secrets = $inject(AppSecretService);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly redeploys = $inject(AppRedeployService);

  public static readonly KEY = "LORE_PERSONA_KEY";
  public static readonly MODE = "LORE_PERSONA_MODE";
  public static readonly SNAPSHOT = "LORE_PERSONAS";

  /**
   * Characters of base64url: 48 random bytes, like `APP_SECRET`.
   */
  public static readonly KEY_LENGTH = 64;

  /**
   * The env name whose copies need a confirmation. The one place besides
   * `defaultAppInstance` where `production` means anything, and only as a
   * guard: a copy named otherwise is never refused.
   */
  public static readonly PRODUCTION_ENV = "production";

  /**
   * The copy's mode, `off` when none was ever set.
   */
  public static modeOf(
    instance: Pick<AppInstance, "personaMode">,
  ): PersonaMode {
    return instance.personaMode ?? "off";
  }

  /**
   * Whether `instance` needs a confirmation for a mode other than `off`.
   */
  public static needsConfirmation(instance: Pick<AppInstance, "env">): boolean {
    return instance.env === AppPersonaModeService.PRODUCTION_ENV;
  }

  /**
   * Set the mode, and the rows that carry it.
   */
  public async setMode(
    instance: AppInstance,
    mode: PersonaMode,
    options: { confirmProduction?: boolean; updatedBy?: string } = {},
  ): Promise<AppInstance> {
    const current = AppPersonaModeService.modeOf(instance);
    const confirm = AppPersonaModeService.needsConfirmation(instance);

    if (mode !== "off" && confirm && !options.confirmProduction) {
      throw new BadRequestError(
        `${instance.app}/${instance.env} is a production copy: persona sign-in there lets anyone with a ticket${mode === "public" ? ", or anyone reaching its login page," : ""} sign in as its personas. Confirm it explicitly to turn it on (confirmProduction).`,
      );
    }

    if (mode === "off") {
      await this.secrets.removeManaged(instance.id, AppPersonaModeService.KEY);
      await this.secrets.removeManaged(instance.id, AppPersonaModeService.MODE);
      // The snapshot (#Q4605) only exists in `public` mode; it goes too.
      await this.secrets.removeManaged(
        instance.id,
        AppPersonaModeService.SNAPSHOT,
      );
    } else {
      if (
        current === "off" ||
        !(await this.secrets.has(instance.id, AppPersonaModeService.KEY))
      ) {
        // Fresh on every turn-on: `off` deleted the old one.
        await this.secrets.setManaged({
          instanceId: instance.id,
          key: AppPersonaModeService.KEY,
          value: this.crypto.randomText(AppPersonaModeService.KEY_LENGTH),
        });
      }
      await this.secrets.setManaged({
        instanceId: instance.id,
        key: AppPersonaModeService.MODE,
        value: mode,
        readable: true,
        updatedBy: options.updatedBy,
      });
      if (mode !== "public") {
        await this.secrets.removeManaged(
          instance.id,
          AppPersonaModeService.SNAPSHOT,
        );
      }
    }

    const updated = await this.instances.updateById(instance.id, {
      personaMode: mode,
      personaModeConfirmed: mode !== "off" && confirm ? true : null,
    });
    // The copy runs the old mode until it is deployed again (#Q4603).
    if (mode !== current) {
      await this.redeploys.schedule(updated, "persona mode changed");
    }
    return updated;
  }
}
