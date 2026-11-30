import { $inject } from "alepha";
import { BadRequestError, ForbiddenError } from "alepha/server";

import type { HostCommand } from "../entities/hostCommands.ts";
import type { Host } from "../entities/hosts.ts";
import { BAY_UPGRADABLE_MODES, BayUpgrade } from "../schemas/BayUpgrade.ts";
import { BayReleaseTarget } from "./BayReleaseTarget.ts";
import { HostCommandService } from "./HostCommandService.ts";
import { HostInventoryService } from "./HostInventoryService.ts";
import { HostService } from "./HostService.ts";

/**
 * Sends a Bay host the `upgrade` command, once everything that would make
 * it fail has been ruled out here (#E152).
 *
 * `upgrade` replaces a binary that runs as root, so it is the most powerful
 * verb of the connector. Every refusal below is decided before a row is
 * written, and Bay decides each of them again on its side: a Lore-side bug
 * must not be what stands between a browser and the binary.
 */
export class HostUpgradeService {
  protected readonly commands = $inject(HostCommandService);
  protected readonly inventories = $inject(HostInventoryService);
  protected readonly hosts = $inject(HostService);
  protected readonly target = $inject(BayReleaseTarget);

  /**
   * Queue the upgrade of a host to `version`, or to the version this Lore
   * installs when none is named.
   */
  async enqueue(
    host: Host,
    version: string | undefined,
    requestedBy?: string,
  ): Promise<HostCommand> {
    // The Cloudflare refusal, in the words every other gated verb uses. The
    // switch an upgrade is held to depends on the Bay's mode, checked below
    // once its inventory is read (#Q4640).
    if (host.type === "cloudflare")
      this.commands.assertAccepts(host, "upgrade");

    // An offline host is refused rather than queued, like a log tail: a root
    // binary replaced hours later, when nobody is watching, is the wrong
    // moment.
    if (!this.hosts.isOnline(host)) {
      throw new BadRequestError(
        `Host "${host.slug}" is not connected right now, so its Bay cannot be upgraded: an upgrade waits for it to be back rather than running hours later`,
      );
    }

    const inventory = await this.inventories.findFor(host.id);
    const current = inventory?.bayVersion;
    if (!BayUpgrade.isVersion(current)) {
      throw new BadRequestError(
        current
          ? `Host "${host.slug}" runs a Bay with no release version (${current}), so Lore cannot tell an upgrade from a downgrade. Install a release on the machine with install.sh`
          : `Host "${host.slug}" has not reported which Bay it runs yet`,
      );
    }

    const wanted = version ?? this.target.version();
    if (!wanted) {
      throw new BadRequestError(
        "This Lore was not built from a release, so it has no Bay version to install. Name one with a version",
      );
    }
    const order = BayUpgrade.compare(wanted, current);
    if (order === undefined) {
      throw new BadRequestError(
        `"${wanted}" is not a version: an upgrade names a release as x.y.z`,
      );
    }
    if (order < 0) {
      throw new ForbiddenError(
        `Host "${host.slug}" runs Bay ${current}, and Lore does not take a host back to ${wanted}. An older version is installed on the machine, with install.sh and BAY_VERSION=${wanted}`,
      );
    }
    if (order === 0) {
      throw new BadRequestError(
        `Host "${host.slug}" already runs Bay ${current}`,
      );
    }

    const upgradeMode = inventory?.machine.upgradeMode;
    // `bay agent` deploys nothing: its upgrade is held to the jobs switch,
    // the root daemon's to the deploy one (#Q4640).
    if (
      upgradeMode === "supervised" ? !host.jobsAllowed : !host.deployAllowed
    ) {
      throw new ForbiddenError(
        upgradeMode === "supervised"
          ? `Host "${host.slug}" does not run jobs, so Lore does not upgrade its Bay; its home project has to allow jobs first`
          : `Host "${host.slug}" does not accept deploys; its home project has to allow them first`,
      );
    }
    if (!BAY_UPGRADABLE_MODES.includes(upgradeMode ?? "")) {
      throw new BadRequestError(
        `Host "${host.slug}" cannot be upgraded from Lore: ${BayUpgrade.byHandReason(upgradeMode)}. Upgrade it on the machine, once, and the next upgrade can be started from here: ${BayUpgrade.byHandCommand(wanted)}`,
      );
    }

    return this.commands.enqueue(
      host,
      {
        kind: "upgrade",
        payload: {
          app: "",
          environment: "",
          version: wanted,
          fromVersion: current,
        },
      },
      requestedBy,
    );
  }
}
