import { $atom, type Infer, z } from "alepha";

import { capacitorIdentitySchema } from "../schemas/capacitorIdentitySchema.ts";

/**
 * What `capacitor({ ... })` in `alepha.config.ts` declared.
 *
 * Unset until the plugin runs, which is how every `alepha capacitor` command
 * tells "this project has no native app" from a misconfigured one.
 */
export const capacitorOptions = $atom({
  name: "alepha.capacitor.options",
  description: "Native app configuration of @alepha/capacitor",
  schema: capacitorIdentitySchema
    .extend({
      /**
       * The native projects this app has. Both by default.
       */
      platforms: z.array(z.enum(["ios", "android"])).optional(),

      /**
       * The iOS app talks to devices on the local network and ships
       * `NSAllowsLocalNetworking` on purpose, so a build lets that key
       * through. Without this it is refused as development residue, since
       * `alepha capacitor dev` adds the same key. This declares the key and
       * does not write it: `Info.plist` is the app's to edit.
       */
      iosLocalNetworking: z.boolean().optional(),

      /**
       * Extra Capacitor configuration merged into the generated
       * `capacitor.config.ts`, typically plugin settings. `appId`, `appName`
       * and `webDir` are the plugin's and cannot be set here, and neither can
       * `server.url`, which would ship a WebView pointed at a server.
       */
      config: z.record(z.string(), z.any()).optional(),

      /**
       * Live updates of the web layer from the app's own server
       * (`@alepha/capacitor/ota-api`), through `@capgo/capacitor-updater`.
       * Written by `alepha capacitor init --ota`.
       *
       * - `publicKey`: the publisher's RSA public key, PKCS#1 PEM, or the
       *   path of a `.pem` file holding it, relative to the project. Public:
       *   it ships in the native config. Its private half stays with the
       *   publisher (`OTA_SIGNING_KEY`), never here;
       * - `url`: the origin of the server mounting `ota-api`, `apiUrl` by
       *   default.
       */
      ota: z
        .object({
          publicKey: z.string(),
          url: z.string().optional(),
        })
        .optional(),

      /**
       * Firebase push notifications configuration. When set, `alepha capacitor
       * sync` copies the platform config files into the native projects and
       * ensures iOS push entitlements, background modes, and AppDelegate token
       * forwarding are wired.
       */
      push: z
        .object({
          androidConfig: z.string().optional(),
          iosConfig: z.string().optional(),
        })
        .optional(),

      /**
       * Sign-in with the phone's own sheets, for `NativeSignIn`. The server
       * takes their ID tokens once `APPLE_NATIVE_CLIENT_IDS` and
       * `GOOGLE_NATIVE_CLIENT_IDS` name this app.
       *
       * - `apple`: Apple's sheet on iOS. Sync adds the "Sign in with Apple"
       *   entitlement, which the App ID needs too. Android has no such sheet;
       * - `google.iosClientId`: the OAuth client of type iOS, for this `appId`;
       * - `google.webClientId`: the server's own `GOOGLE_CLIENT_ID`, which
       *   Android asks the token for. An OAuth client of type Android, with
       *   this `appId` and the signing key's SHA-1, must exist beside it.
       */
      signIn: z
        .object({
          apple: z.boolean().optional(),
          google: z
            .object({
              iosClientId: z
                .string()
                .regex(
                  /^[\w-]+\.apps\.googleusercontent\.com$/,
                  "iosClientId looks like 123-abc.apps.googleusercontent.com",
                )
                .optional(),
              webClientId: z.string().optional(),
            })
            .optional(),
        })
        .optional(),

      /**
       * Other installable apps built from this one, by name: each overrides
       * identity keys of the base (`appId`, `appName`, `scheme`, `apiUrl`,
       * `icon`, `iosTeamId`, `env`). Once any is declared, every command
       * names the one it works on with `--variant`, `base` included.
       */
      variants: z
        .record(z.string(), capacitorIdentitySchema.partial())
        .optional(),
    })
    .optional(),
});

/**
 * What `capacitor({ ... })` in `alepha.config.ts` takes: the base app's
 * identity, its native settings and its variants.
 */
export type CapacitorOptions = NonNullable<
  Infer<typeof capacitorOptions.schema>
>;

/**
 * A native platform the commands build and run for.
 */
export type CapacitorPlatform = "ios" | "android";
