import { $atom, type Infer, z } from "alepha";

/**
 * One page render's deadline: no `signal` when `renderTimeout` is off.
 */
export interface RenderDeadline {
  signal?: AbortSignal;
  clear: () => void;
}

/**
 * React server provider configuration atom.
 */
export const reactServerOptions = $atom({
  name: "alepha.react.server.options",
  schema: z.object({
    publicDir: z.string(),
    staticServer: z.object({
      disabled: z.boolean(),
      path: z.string().describe("URL path where static files will be served."),
    }),
    renderTimeout: z
      .integer()
      .min(0)
      .optional()
      .describe(
        "Milliseconds a page render may run, loaders included, before it is aborted, whether or not the visitor is still there. 0 turns it off.",
      ),
  }),
  default: {
    publicDir: "public",
    staticServer: {
      disabled: false,
      path: "/",
    },
    renderTimeout: 60_000,
  },
  serverOnly: true,
});

export type ReactServerProviderOptions = Infer<
  typeof reactServerOptions.schema
>;

declare module "alepha" {
  interface State {
    [reactServerOptions.key]: ReactServerProviderOptions;
  }
}
