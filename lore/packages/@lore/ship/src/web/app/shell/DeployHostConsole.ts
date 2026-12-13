import {
  AccountProviderUiRegistry,
  hasCapability,
  HostConsoleRegistry,
  HostTypeUiRegistry,
} from "@lore/core/web";
import { $inject } from "alepha";
import { Cloud, DoorOpen, Layers } from "lucide-react";

import BayStacksSection from "../components/bay/BayStacksSection.tsx";
import CloudflareAccountConfigFields from "../components/hosts/CloudflareAccountConfigFields.tsx";
import CloudflareHostCreateFields from "../components/hosts/CloudflareHostCreateFields.tsx";
import CloudflareHostDrawerSection from "../components/hosts/CloudflareHostDrawerSection.tsx";

/**
 * Ship's part of core's host console and host types (#E166): the Processes
 * tab (the apps on the machine, whose instance page keeps it lit) and the
 * stacks on the Overview, both shown while the console's project has Ship
 * on, and the `cloudflare` type, offered everywhere. Injected
 * from `LoreShipWeb`'s `register()`.
 */
export class DeployHostConsole {
  protected readonly console = $inject(HostConsoleRegistry);
  protected readonly types = $inject(HostTypeUiRegistry);
  protected readonly accountProviders = $inject(AccountProviderUiRegistry);

  constructor() {
    // The `cloudflare` type (#E166): offered in every project, Ship on or
    // off, with its create fields and its drawer's credential section.
    this.types.register({
      type: "cloudflare",
      order: 20,
      labelKey: "hosts.type.cloudflare",
      descriptionKey: "hosts.type.cloudflare.description",
      icon: Cloud,
      CreateFields: CloudflareHostCreateFields,
      DrawerSection: CloudflareHostDrawerSection,
      // Cloudflare deploys through an account since #Q4959: no new
      // Cloudflare host, and the existing ones keep working until #E207.
      retired: {
        messageKey: "hosts.cloudflare.legacy",
        linkKey: "hosts.cloudflare.legacy.link",
        route: "projectSettingsAccounts",
      },
    });
    // A Cloudflare account's create (#Q4961): its account id and the
    // token template split by the capabilities ticked.
    this.accountProviders.register({
      provider: "cloudflare",
      order: 10,
      labelKey: "accounts.provider.cloudflare",
      capabilities: ["deploy", "ingress"],
      ConfigFields: CloudflareAccountConfigFields,
      configOf: (values) => ({ accountId: textOf(values.accountId) }),
      cliFlags: (values) =>
        `--account-id ${textOf(values.accountId) || "<account-id>"}`,
    });
    this.console.registerTab({
      route: "bayApps",
      labelKey: "bay.nav.apps",
      icon: Layers,
      order: 20,
      activeOn: (routeName) => routeName === "bayApp",
      visible: (project) => hasCapability(project, "ship"),
    });
    // The front door (#E200): a Bay host behind a Cloudflare Tunnel.
    this.console.registerTab({
      route: "bayFrontDoor",
      labelKey: "bay.nav.frontDoor",
      icon: DoorOpen,
      order: 25,
      visible: (project) => hasCapability(project, "ship"),
    });
    this.console.registerSection({
      key: "stacks",
      order: 10,
      Component: BayStacksSection,
      visible: (project) => hasCapability(project, "ship"),
    });
  }
}

/**
 * A form value as text: the account id field holds a string, or nothing yet.
 */
const textOf = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";
