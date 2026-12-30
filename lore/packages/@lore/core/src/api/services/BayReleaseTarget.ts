import { $inject, Alepha } from "alepha";

import type { UpgradeChannel } from "../../machine/schemas/machineConfigSchema.ts";
import { BayUpgrade } from "../schemas/BayUpgrade.ts";
import { BayRegistry } from "./BayRegistry.ts";

/**
 * The Bay version this Lore installs on a machine: on the `stable` channel,
 * the release Lore itself was built from (#E152); on `latest`, the newest
 * build of `main` that is not newer than Lore (#Q6580).
 *
 * Bay, Lore and the framework share one version and one tag, so the release
 * a Lore was deployed from is the newest one it knows to exist. Known lag: a
 * release deploys nothing, so after a tag Lore keeps its old target until
 * its own next deploy.
 *
 * A service of its own, and the one seam a spec substitutes: `alepha.meta`
 * is baked in by the build, and nothing built a spec.
 */
export class BayReleaseTarget {
  protected readonly alepha = $inject(Alepha);
  protected readonly registry = $inject(BayRegistry);

  /**
   * The `stable` channel's version. `undefined` on a Lore with no release
   * behind it, which then offers no upgrade at all.
   */
  version(): string | undefined {
    return BayUpgrade.targetOf(this.alepha.meta.version);
  }

  /**
   * The Bay build of the commit Lore itself was built from, the newest one it
   * may send. `undefined` on a Lore that is a release or a local build: it
   * then offers no build at all.
   */
  build(): string | undefined {
    return BayUpgrade.latestOf(this.alepha.meta.version);
  }

  /**
   * The version a machine of `channel` is upgraded to. Throws when npm does
   * not answer, for `latest` only.
   */
  async of(channel: UpgradeChannel | undefined): Promise<string | undefined> {
    return this.pick(
      channel,
      channel === "latest" && this.build()
        ? await this.registry.latestBuild()
        : undefined,
    );
  }

  /** {@link of} for a page: at once, and never a failure. */
  async shown(
    channel: UpgradeChannel | undefined,
  ): Promise<string | undefined> {
    return this.pick(
      channel,
      channel === "latest" && this.build()
        ? await this.registry.knownBuild()
        : undefined,
    );
  }

  /**
   * npm's build when Lore is at least as new, and the release when that is
   * newer, or while the build waits for Lore's next deploy.
   */
  protected pick(
    channel: UpgradeChannel | undefined,
    published: string | undefined,
  ): string | undefined {
    const stable = this.version();
    const own = this.build();
    if (channel !== "latest" || !own || !BayUpgrade.isVersion(published)) {
      return stable;
    }
    if ((BayUpgrade.compare(published, own) ?? 1) > 0) return stable;
    return (BayUpgrade.compare(stable, published) ?? -1) > 0
      ? stable
      : published;
  }
}
