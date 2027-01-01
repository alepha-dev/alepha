import type { PlaywrightTestConfig } from "@playwright/test";
import { $atom, z } from "alepha";

/**
 * Where the servers of an `alepha e2e` run listen. The app under test is the
 * one with no name; the others are named by their key in `e2e.servers`.
 */
export interface E2eAddresses {
  /**
   * `http://localhost:<port>`, with no trailing slash.
   */
  url(server?: string): string;
  port(server?: string): number;
}

/**
 * Variables of a server, or a function of the run's addresses, for a value
 * that names another server.
 */
export type E2eEnv =
  | Record<string, string>
  | ((e2e: E2eAddresses) => Record<string, string>);

/**
 * A server the app under test needs: another Alepha app, or a command. With
 * neither, a port is kept for a server a test starts itself.
 */
export interface E2eServer {
  /**
   * The directory of another Alepha app, relative to this one. It is built,
   * isolated and started the way the app under test is.
   */
  app?: string;

  /**
   * A command to run from the app's directory, for anything else. It is told
   * which port to listen on through `env`.
   */
  command?: string;

  env?: E2eEnv;

  /**
   * A path that answers once a `command` is ready. Without it, the run waits
   * for the port to accept connections.
   */
  path?: string;
}

/**
 * An account the tests sign in with, by its key in `e2e.users`. What is left
 * out is made from that key.
 */
export interface E2eUser {
  name?: string;
  email?: string;
  /**
   * Its one role. Without it, the realm's default roles.
   */
  role?: string;
  /**
   * The realm it signs into, for an app with several.
   */
  realm?: string;
  /**
   * What the app's `testAccount:signIn:before` hook reads.
   */
  attributes?: Record<string, string>;
}

/**
 * Options of `alepha e2e`, set from the `e2e` key of `alepha.config.ts`.
 */
export interface E2eOptions {
  /**
   * The folder of the browser tests.
   *
   * @default "e2e"
   */
  dir?: string;

  /**
   * The Playwright devices every test runs on, by name (`"Desktop Chrome"`,
   * `"Pixel 7"`): one Playwright project each.
   *
   * @default ["Desktop Chrome"]
   */
  devices?: string[];

  /**
   * Variables of the app under test, over the ones the run sets
   * (`APP_SECRET`, `DATABASE_URL`, `DATA_DIR`, `PUBLIC_URL`...).
   *
   * This is the only way in: a variable the app declares never takes its
   * value from the shell or from `.env`.
   */
  env?: E2eEnv;

  /**
   * Other servers the app needs, by name. They start before it.
   */
  servers?: Record<string, E2eServer>;

  /**
   * Accounts the tests sign in with, by name, and with no password. Needs
   * `features: { testAccounts: true }` on the realm.
   *
   * A test importing `test` from `alepha/testing/e2e` starts
   * signed in as the first one. `test.use({ user: "bob" })` picks another,
   * `test.use({ user: null })` none.
   */
  users?: Record<string, E2eUser>;

  /**
   * Playwright options merged over Alepha's. Paths are relative to the app.
   */
  playwright?: Omit<
    PlaywrightTestConfig<{ user: string | null }>,
    "testDir" | "webServer"
  >;
}

const envSchema = z.custom<E2eEnv>(
  (value) =>
    typeof value === "function" ||
    (typeof value === "object" && value !== null && !Array.isArray(value)),
  { message: "Expected an object of variables, or a function returning one" },
);

export const e2eOptions = $atom({
  name: "alepha.cli.e2e.options",
  description: "Browser test options of alepha e2e",
  schema: z.object({
    dir: z.string().min(1).optional(),
    devices: z.array(z.string()).min(1).optional(),
    env: envSchema.optional(),
    servers: z
      .record(
        z.string(),
        z.object({
          app: z.string().optional(),
          command: z.string().optional(),
          env: envSchema.optional(),
          path: z.string().optional(),
        }),
      )
      .optional(),
    users: z
      .record(
        z.string().min(1),
        z.object({
          name: z.string().optional(),
          email: z.string().optional(),
          role: z.string().optional(),
          realm: z.string().optional(),
          attributes: z.record(z.string(), z.string()).optional(),
        }),
      )
      .optional(),
    playwright: z
      .custom<NonNullable<E2eOptions["playwright"]>>(
        (value) =>
          typeof value === "object" && value !== null && !Array.isArray(value),
        { message: "Expected a Playwright configuration object" },
      )
      .optional(),
  }),
  default: {},
  serverOnly: true,
});
