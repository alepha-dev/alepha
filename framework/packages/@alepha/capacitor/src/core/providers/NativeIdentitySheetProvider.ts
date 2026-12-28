import { Capacitor, registerPlugin } from "@capacitor/core";
import { $inject } from "alepha";
import { $logger } from "alepha/logger";

import { CapacitorConfigProvider } from "./CapacitorConfigProvider.ts";
import {
  type IdentitySheetName,
  IdentitySheetProvider,
  type IdentitySheetResult,
} from "./IdentitySheetProvider.ts";

/**
 * The sheets through this package's own plugin, `IdentitySheet`:
 *
 * - Apple on iOS: `ASAuthorizationController`;
 * - Google on iOS: Google's flow for installed apps, in the system's
 *   authentication session (`ASWebAuthenticationSession`);
 * - Google on Android: Credential Manager, which needs Google services.
 */
export class NativeIdentitySheetProvider extends IdentitySheetProvider {
  protected readonly log = $logger();
  protected readonly config = $inject(CapacitorConfigProvider);
  protected readonly plugin =
    registerPlugin<IdentitySheetPlugin>("IdentitySheet");

  public override async available(): Promise<IdentitySheetName[]> {
    const signIn = this.config.get()?.signIn;
    // Also false in a shell built before the plugin, which a live update can
    // hand this code to.
    if (!signIn || !Capacitor.isPluginAvailable("IdentitySheet")) {
      return [];
    }
    const { apple, google } = await this.plugin.available();
    return [
      ...(apple && signIn.apple ? (["apple"] as const) : []),
      ...(google && this.googleClientId() ? (["google"] as const) : []),
    ];
  }

  public override async show(
    name: IdentitySheetName,
    nonce: string,
  ): Promise<IdentitySheetResult | "cancelled" | "unavailable"> {
    try {
      return name === "apple"
        ? await this.plugin.apple({ nonce })
        : await this.plugin.google({
            nonce,
            clientId: this.googleClientId() ?? "",
          });
    } catch (error) {
      switch ((error as { code?: string } | undefined)?.code) {
        case "CANCELLED":
          return "cancelled";
        case "UNAVAILABLE":
          this.log.warn(`The ${name} sheet is not available`, error);
          return "unavailable";
      }
      throw error;
    }
  }

  protected googleClientId(): string | undefined {
    const google = this.config.get()?.signIn?.google;
    return Capacitor.getPlatform() === "ios"
      ? google?.iosClientId
      : google?.webClientId;
  }
}

interface IdentitySheetPlugin {
  available(): Promise<{ apple: boolean; google: boolean }>;
  apple(options: { nonce: string }): Promise<IdentitySheetResult>;
  google(options: {
    nonce: string;
    clientId: string;
  }): Promise<IdentitySheetResult>;
}
